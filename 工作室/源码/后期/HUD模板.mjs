import fs from 'node:fs';
import path from 'node:path';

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
    liveCoralRgb: '255, 78, 104',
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
  width: 1920px;
  height: 1080px;
  pointer-events: none;
  z-index: 18;
}
#threeFxCanvas {
  position: fixed;
  inset: 0;
  width: 1920px;
  height: 1080px;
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
  if (t <= s || t >= e) return 0;
  let op = 1;
  if (fi > 0 && t < s + fi) op = Math.min(op, easeDamped((t - s) / fi));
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
  const dtIn = t - start;
  const dtOut = end - t;

  if (dtIn <= 0 || dtOut <= 0) {
    return {
      active: false, plateOp: 0, contentOp: 0, indicatorOp: 0,
      clip: 'inset(0 100% 0 0)', glitchX: 0, scaleX: 0.05, scaleY: 0.85,
      contentShiftX: 0, beamPct: 0, beamOp: 0, collapseLineOp: 0, collapseLineScaleX: 0,
      collapseP: 0, collapseBurstAt: end - collapseDur * 0.72,
    };
  }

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
      flickerMul = frameIdx === 1 ? 0.80 : (frameIdx === 2 ? 0.94 : 1.0);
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

  const botEnd = pad + Math.round(w * 0.94);
  const topAccentEnd = pad + Math.round(w * 0.34);
  const railD = (dx = 0, dy = 0) => \`M \${pad + 0.5 + dx} \${pad + 8 + dy} L \${pad + 0.5 + dx} \${pad + h - c + dy} L \${pad + c + dx} \${pad + h - 0.5 + dy} L \${botEnd + dx} \${pad + h - 0.5 + dy}\`;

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
      <linearGradient id="\${id}_top" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="rgba(\${glowCoreRgb},0.82)"/>
        <stop offset="100%" stop-color="rgba(\${accentRgb},0)"/>
      </linearGradient>
      <filter id="\${id}_near" x="-35%" y="-45%" width="170%" height="190%"><feGaussianBlur stdDeviation="2.5"/></filter>
      <filter id="\${id}_far" x="-45%" y="-65%" width="190%" height="230%"><feGaussianBlur stdDeviation="11.5"/></filter>
    </defs>
    <g class="glow-only">
      <path d="\${railD()}" fill="none" stroke="rgba(\${glowOuterRgb},\${farOp})" stroke-width="5.6" stroke-linecap="round" filter="url(#\${id}_far)"/>
      <path d="\${railD()}" fill="none" stroke="rgba(\${glowCoreRgb},\${nearOp})" stroke-width="2.0" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <path class="rim-sweep-glow" d="\${railD()}" pathLength="100" fill="none" stroke="rgba(235,253,255,\${Math.min(1, 0.86 * g).toFixed(2)})" stroke-width="3.4" stroke-dasharray="18 82" stroke-dashoffset="0" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <circle cx="\${pad + c}" cy="\${pad + h - 0.5}" r="3.8" fill="rgba(\${glowCoreRgb},0.88)" filter="url(#\${id}_near)"/>
    </g>
    <g class="base-only">
      <path d="\${railD(-ca * 0.75, 0)}" fill="none" stroke="rgba(\${redRgb},0.26)" stroke-width="0.8"/>
      <path d="\${railD(ca * 0.75, 0)}" fill="none" stroke="rgba(\${blueRgb},0.30)" stroke-width="0.8"/>
      <path d="\${railD()}" fill="none" stroke="url(#\${id}_rail)" stroke-width="1.4" stroke-linecap="round"/>
      <line x1="\${pad + 0.5}" y1="\${pad + 0.5}" x2="\${topAccentEnd}" y2="\${pad + 0.5}" stroke="url(#\${id}_top)" stroke-width="1.1"/>
      <path class="rim-sweep-core" d="\${railD()}" pathLength="100" fill="none" stroke="rgba(246,254,255,0.95)" stroke-width="1.7" stroke-dasharray="16 84" stroke-dashoffset="0" stroke-linecap="round"/>
      <rect x="\${pad + c - 2.0}" y="\${pad + h - 2.5}" width="4.0" height="4.0" transform="rotate(45 \${pad + c} \${pad + h - 0.5})" fill="rgba(246,254,255,0.98)"/>
      <circle cx="\${pad + 0.5}" cy="\${pad + 0.5}" r="1.5" fill="rgba(\${glowCoreRgb},0.92)"/>
      \${ticks}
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
    ctx.clearRect(0, 0, 1920, 1080);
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
const SHARED_THREE_JS = `
async function initThreeHudEngine(canvasEl, { seed, density, glowIntensity, rgb, altRgb, zones, pass }) {
  if (!canvasEl) return null;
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

  renderer.setPixelRatio(1);
  renderer.setSize(1920, 1080, false);
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NoToneMapping;

  const FOV_DEG = 40;
  const CAM_Z = 540 / Math.tan((FOV_DEG * Math.PI) / 360);
  const camera = new THREE.PerspectiveCamera(FOV_DEG, 1920 / 1080, 10, 4500);
  camera.position.set(0, 0, CAM_Z);
  camera.lookAt(0, 0, 0);

  const scene = new THREE.Scene();
  const baseGroup = new THREE.Group();
  const glowGroup = new THREE.Group();
  scene.add(baseGroup);
  scene.add(glowGroup);

  const toWorld = (sx, sy, z = 0) => new THREE.Vector3(sx - 960, 540 - sy, z);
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
          float alpha = uOpacity * (0.28 + 0.72 * fresnel) * scan;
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
  const zList = (zones && zones.length) ? zones : [{ x: 0, y: 0, w: 1920, h: 1080 }];

  for (let i = 0; i < dustCount; i++) {
    const z = zList[Math.floor(rng() * zList.length)];
    const u = rng();
    const v = rng();
    const depthZ = -180 + rng() * 280;
    dustPos[i * 3 + 0] = z.x + u * z.w - 960;
    dustPos[i * 3 + 1] = 540 - (z.y + v * z.h);
    dustPos[i * 3 + 2] = depthZ;
    dustZone[i * 4 + 0] = z.x - 960;
    dustZone[i * 4 + 1] = 540 - (z.y + z.h);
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
        bPos[idx * 3 + 0] = (b.x - 960) + rx * travel * sx;
        bPos[idx * 3 + 1] = (540 - b.y) + ry * travel * sy + dt * 22;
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
    renderFrame,
  };
}
`;

function safeJson(obj) {
  return JSON.stringify(obj, null, 2).replace(/<\//g, '<\\/');
}

/**
 * 1080p deterministic public livestream HUD + scrolling danmaku + VIP voice cards + optional crystal heart likes dock.
 */
export function renderLiveHudPage(cfg) {
  const tuning = resolveHudTuning(cfg.tuning);
  const theme = resolveHudTheme(cfg.theme, 'glacial');
  const showLikes = cfg.showLikes !== undefined ? Boolean(cfg.showLikes) : tuning.showLikesDefault;
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    channel: cfg.channel ?? '直播主频道',
    nation: cfg.nation ?? '',
    player: cfg.player ?? '主播',
    tempText: cfg.tempText ?? '',
    codeTag: cfg.codeTag || 'CH-01 // LIVE',
    baseLikesWan: Number(cfg.baseLikesWan ?? 842.6),
    showLikes,
    windows: Array.isArray(cfg.windows) ? cfg.windows : [],
    tuning,
    theme,
  };

  const gaugeTicksLeft = Array.from({ length: 19 }, (_, i) => {
    const y = 396 + i * 16;
    const len = i % 4 === 0 ? 13 : 6;
    const op = i % 4 === 0 ? 0.56 : 0.30;
    return `<line x1="20" y1="${y}" x2="${20 + len}" y2="${y}" stroke="rgba(${theme.accentRgb},${op})" stroke-width="${i % 4 === 0 ? 1.2 : 0.9}"/>`;
  }).join('');
  const gaugeTicksRight = Array.from({ length: 19 }, (_, i) => {
    const y = 396 + i * 16;
    const len = i % 4 === 0 ? 13 : 6;
    const op = i % 4 === 0 ? 0.56 : 0.30;
    return `<line x1="${1900 - len}" y1="${y}" x2="1900" y2="${y}" stroke="rgba(${theme.accentRgb},${op})" stroke-width="${i % 4 === 0 ? 1.2 : 0.9}"/>`;
  }).join('');

  return `<!doctype html>
<!-- HUD_DUAL_PASS_V2 -->
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<link rel="modulepreload" href="vendor/three.module.js">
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
.lens-gauge {
  transform-box: fill-box;
  transform-origin: center;
}
.global-scan-hairline {
  position: fixed;
  left: 96px;
  right: 96px;
  height: 2px;
  top: 50%;
  background: linear-gradient(90deg, transparent 0%, rgba(var(--glow-outer-rgb), 0.78) 20%, rgba(235, 253, 255, 0.96) 50%, rgba(var(--glow-outer-rgb), 0.78) 80%, transparent 100%);
  box-shadow: 0 0 16px rgba(var(--glow-core-rgb), 0.94);
  pointer-events: none;
  opacity: 0;
  z-index: 15;
}
.dock-stage {
  position: fixed;
  z-index: 10;
  perspective: var(--hud-persp);
  transform-style: preserve-3d;
}
.live-dock { top: 30px; left: 48px; }
.telemetry-dock { top: 30px; right: 48px; }
.danmaku-dock { left: 48px; bottom: 118px; width: 1140px; height: 298px; }
.likes-dock {
  position: fixed;
  right: 46px;
  bottom: 42px;
  width: 170px;
  height: 360px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  pointer-events: none;
  z-index: 11;
  perspective: var(--hud-persp);
}

/* Light-frame floating broadcast bars: ultra-thin directional fade glacial glass */
.holo-plate {
  position: relative;
  height: 70px;
  display: inline-flex;
  align-items: center;
  transform-style: preserve-3d;
  will-change: transform, clip-path;
}
.live-plate { gap: 16px; padding: 0 42px 2px 20px; transform-origin: left center; }
.telemetry-plate { gap: 16px; padding: 0 20px 2px 42px; transform-origin: right center; }
.live-plate .plate-bg {
  clip-path: polygon(0 0, 100% 0, 100% 100%, 11px 100%, 0 calc(100% - 11px));
  background:
    linear-gradient(118deg, transparent 8%, rgba(190, 246, 255, 0.09) 24%, rgba(210, 252, 255, 0.02) 40%, transparent 56%),
    linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.62) 0%, rgba(${theme.plateMidRgb}, 0.42) 64%, rgba(${theme.plateDeepRgb}, 0.14) 88%, transparent 100%);
  box-shadow: none;
  mask-image: linear-gradient(90deg, #000 0%, #000 72%, transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0%, #000 72%, transparent 100%);
}
.telemetry-plate .plate-bg {
  clip-path: polygon(0 0, 100% 0, 100% calc(100% - 11px), calc(100% - 11px) 100%, 0 100%);
  background:
    linear-gradient(242deg, transparent 8%, rgba(190, 246, 255, 0.09) 24%, rgba(210, 252, 255, 0.02) 40%, transparent 56%),
    linear-gradient(270deg, rgba(${theme.plateTopRgb}, 0.62) 0%, rgba(${theme.plateMidRgb}, 0.42) 64%, rgba(${theme.plateDeepRgb}, 0.14) 88%, transparent 100%);
  box-shadow: none;
  mask-image: linear-gradient(270deg, #000 0%, #000 72%, transparent 100%);
  -webkit-mask-image: linear-gradient(270deg, #000 0%, #000 72%, transparent 100%);
}

.plate-energy-bar {
  position: absolute;
  left: 18px;
  right: 46px;
  bottom: 5px;
  height: 2px;
  background: rgba(var(--accent-rgb), 0.14);
  border-radius: 2px;
  overflow: hidden;
  z-index: 3;
}
.telemetry-plate .plate-energy-bar {
  left: 46px;
  right: 18px;
}
.plate-energy-fill {
  height: 100%;
  width: 68%;
  background: linear-gradient(90deg, rgba(var(--glow-outer-rgb), 0.42), rgba(var(--glow-core-rgb), 0.98), #ffffff);
  box-shadow: 0 0 10px rgba(var(--glow-core-rgb), 0.88);
}

.live-signal { display: inline-flex; align-items: center; gap: 11px; }
.cyan-orb-wrap { position: relative; width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; }
.cyan-orb-core {
  width: 9px; height: 9px; border-radius: 50%;
  background: #ffe8ec;
  box-shadow: 0 0 9px rgba(var(--live-coral-rgb), 1);
}
.cyan-orb-glow {
  position: absolute; width: 38px; height: 38px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--live-coral-rgb), 0.95) 0%, rgba(var(--live-coral-rgb), 0.34) 48%, transparent 72%);
  pointer-events: none;
}
.cyan-orb-ring, .cyan-orb-ring2 {
  position: absolute; width: 22px; height: 22px; border-radius: 50%;
  border: 1.5px solid rgba(var(--live-coral-rgb), 0.92);
}

.live-word {
  color: rgba(var(--live-coral-rgb), 0.99);
  font-size: 20px;
  font-weight: 900;
  letter-spacing: 0.18em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.42),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.44),
    0 2px 8px rgba(0, 8, 16, 0.92);
}
.live-word-glow {
  position: absolute; left: 0; top: 0; color: rgba(var(--live-coral-rgb), 0.68);
  font-size: 20px; font-weight: 900; letter-spacing: 0.18em;
  filter: blur(6px); pointer-events: none;
}
.tick-sep {
  width: 1px;
  height: 26px;
  background: linear-gradient(to bottom, transparent, rgba(var(--glow-core-rgb), 0.62), transparent);
}
.nation-badge {
  color: rgba(var(--glow-core-rgb), 0.72);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-shadow: 0 1px 6px rgba(0, 10, 20, 0.90);
}
.player-name {
  color: rgba(244, 253, 255, var(--hud-primary-alpha));
  font-size: 32px;
  font-weight: 900;
  letter-spacing: 0.06em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.36),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.46),
    0 0 14px rgba(var(--glow-outer-rgb), 0.36),
    0 2px 9px rgba(0, 8, 16, 0.96);
}
.viewer-wrap { display: inline-flex; align-items: baseline; gap: 8px; font-variant-numeric: tabular-nums; }
.viewer-num {
  color: rgba(232, 252, 255, 0.99);
  font-size: 25px;
  font-weight: 900;
  letter-spacing: 0.02em;
  text-shadow: 0 0 10px rgba(var(--glow-outer-rgb), 0.34), 0 2px 7px rgba(0, 8, 16, 0.94);
}
.viewer-unit {
  color: rgba(var(--secondary-rgb), var(--hud-secondary-alpha));
  font-size: 15px;
  font-weight: 700;
  letter-spacing: 0.08em;
}
.eq-bars {
  display: inline-flex; align-items: flex-end; gap: 3px; height: 20px; margin-left: 5px; align-self: center;
}
.eq-bars span {
  width: 3px; border-radius: 1.5px;
  background: linear-gradient(to top, rgba(var(--glow-outer-rgb), 0.72), rgba(226, 253, 255, 0.98));
  box-shadow: 0 0 7px rgba(var(--glow-core-rgb), 0.68);
}

.link-dot-wrap { position: relative; width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; }
.link-dot { width: 8px; height: 8px; border-radius: 50%; background: rgba(var(--signal-rgb), 0.98); box-shadow: 0 0 8px rgba(var(--signal-rgb), 0.9); }
.link-dot-glow {
  position: absolute; width: 32px; height: 32px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--signal-rgb), 0.88) 0%, rgba(var(--signal-rgb), 0.24) 52%, transparent 74%);
}
.sig-bars { display: inline-flex; align-items: flex-end; gap: 3.5px; height: 18px; }
.sig-bars i { display: block; width: 3.5px; border-radius: 1px; }
.channel-col { display: inline-flex; flex-direction: column; gap: 2px; }
.channel-name {
  color: rgba(242, 252, 255, 0.98);
  font-size: 21px;
  font-weight: 800;
  letter-spacing: 0.05em;
  line-height: 1.1;
  text-shadow: 0 0 10px rgba(var(--glow-outer-rgb), 0.28), 0 2px 7px rgba(0, 8, 16, 0.94);
}
.temp-txt {
  color: rgba(var(--highlight-rgb), 0.99);
  font-size: 24px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  text-shadow:
    calc(var(--hud-chroma-px) * -0.85) 0 0 rgba(var(--chroma-red-rgb), 0.30),
    calc(var(--hud-chroma-px) * 0.85) 0 0 rgba(var(--chroma-blue-rgb), 0.44),
    0 0 14px rgba(var(--glow-outer-rgb), 0.44),
    0 2px 7px rgba(0, 8, 16, 0.94);
}

/* Bottom-left Glacial Hologram Danmaku Stream (high interactivity + razor readability) */
.danmaku-caption-wrap { display: inline-flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.danmaku-caption {
  display: inline-flex; align-items: center; gap: 9px; padding: 5px 18px 5px 12px;
  border-left: 2.5px solid rgba(var(--glow-core-rgb), 0.95);
  border-bottom: 1px solid rgba(var(--accent-rgb), 0.36);
  color: rgba(var(--glow-core-rgb), 0.92); font-size: 15px; font-weight: 800; letter-spacing: 0.14em;
}
.danmaku-caption .plate-bg {
  clip-path: polygon(0 0, calc(100% - 10px) 0, 100% 10px, 100% 100%, 0 100%);
  background: linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.62) 0%, rgba(${theme.plateMidRgb}, 0.32) 72%, transparent 100%);
  box-shadow: none;
}
.dc-tick { width: 8px; height: 8px; border-radius: 50%; background: rgba(var(--signal-rgb), 0.98); box-shadow: 0 0 10px rgba(var(--signal-rgb), 0.92); }
.danmaku-viewport {
  position: relative; width: 1140px; height: 248px; overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 12%);
  mask-image: linear-gradient(to bottom, transparent 0%, #000 12%);
}
.bubble {
  position: absolute; left: 0; bottom: 0; max-width: 1120px; white-space: nowrap;
  display: inline-flex; align-items: center; gap: 10px; padding: 9px 48px 9px 18px;
  overflow: visible; opacity: 0; transform-origin: left center;
}
.bubble > :not(.bubble-bg):not(.b-border):not(.b-glow-rim):not(.b-sweep-clip) { position: relative; z-index: 2; }
.bubble-bg {
  position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 0;
  clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 0 100%);
  background: linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.72) 0%, rgba(${theme.plateMidRgb}, 0.48) 68%, rgba(${theme.plateDeepRgb}, 0.12) 92%, transparent 100%);
  backdrop-filter: blur(calc(var(--hud-blur) * 0.75)) saturate(118%);
  -webkit-backdrop-filter: blur(calc(var(--hud-blur) * 0.75)) saturate(118%);
}
.bubble-bg::before {
  content: ""; position: absolute; inset: 0; pointer-events: none;
  background: repeating-linear-gradient(to bottom, transparent 0px, transparent 2px, rgba(186, 246, 255, calc(var(--hud-scanline-op) * 0.9)) 2px, rgba(186, 246, 255, calc(var(--hud-scanline-op) * 0.9)) 3px);
}
.b-border {
  position: absolute; inset: 0;
  clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 0 100%);
  border-top: 1px solid rgba(var(--accent-rgb), 0.56);
  border-bottom: 1px solid rgba(var(--accent-rgb), 0.46);
  border-left: 3px solid rgba(var(--glow-core-rgb), 0.96);
  pointer-events: none;
  -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.96) 0%, rgba(0, 0, 0, 0.52) 66%, transparent 98%);
  mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.96) 0%, rgba(0, 0, 0, 0.52) 66%, transparent 98%);
}
.b-glow-rim {
  position: absolute; left: -3px; top: 0; bottom: 0; width: 12px;
  background: rgba(var(--glow-core-rgb), 0.92); filter: blur(6.5px); pointer-events: none;
}
.b-sweep-clip {
  position: absolute; inset: 0; overflow: hidden; pointer-events: none; z-index: 3;
  clip-path: polygon(0 0, calc(100% - 14px) 0, 100% 14px, 100% 100%, 0 100%);
}
.b-sweep {
  position: absolute; top: -20%; bottom: -20%; width: 100px;
  background: linear-gradient(108deg, transparent 0%, rgba(255, 224, 134, 0.18) 32%, rgba(255, 248, 214, 0.68) 52%, rgba(255, 214, 108, 0.18) 72%, transparent 100%);
  transform: skewX(-18deg); opacity: 0;
}
.b-lvl {
  padding: 1px 7px; border-radius: 3px;
  background: rgba(var(--accent-rgb), 0.14);
  border: 1px solid rgba(var(--accent-rgb), 0.38);
  font-size: 14px; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: 0.04em;
  color: rgba(var(--glow-core-rgb), 0.88);
}
.b-nation { font-size: 18px; font-weight: 700; color: rgba(132, 226, 248, 0.78); }
.nation-us .b-nation { color: rgba(146, 206, 255, 0.76); }
.nation-jp .b-nation { color: rgba(212, 186, 255, 0.76); }
.nation-sys .b-nation { color: rgba(255, 226, 138, 0.88); }
.b-user { color: rgba(var(--secondary-rgb), 0.78); font-size: 19px; font-weight: 700; }
.b-msg {
  color: rgba(244, 252, 255, var(--hud-primary-alpha)); font-size: 27px; font-weight: 700;
  text-shadow: 0 2px 9px rgba(0, 8, 16, 0.98);
}
.bubble.voice-vip .bubble-bg {
  background: linear-gradient(90deg, rgba(28, 24, 14, 0.76) 0%, rgba(12, 22, 30, 0.50) 72%, transparent 100%);
}
.bubble.voice-vip .b-border {
  border-top: 1.2px solid rgba(255, 224, 134, 0.86);
  border-bottom: 1.1px solid rgba(255, 214, 118, 0.68);
  border-left: 3.5px solid rgba(255, 238, 174, 1);
}
.bubble.voice-vip .b-glow-rim { background: rgba(255, 224, 128, 0.98); filter: blur(7.5px); }
.bubble.voice-vip .b-lvl {
  padding: 2px 9px;
  background: rgba(255, 214, 110, 0.22);
  border: 1.2px solid rgba(255, 226, 140, 0.92);
  border-radius: 3px; color: #fff2c2; font-weight: 900;
  box-shadow: 0 0 10px rgba(255, 214, 110, 0.34);
}
.bubble.voice-vip .b-nation { color: rgba(255, 228, 152, 0.86); }
.bubble.voice-vip .b-user { color: rgba(255, 222, 138, 0.92); font-weight: 800; }
.bubble.voice-vip .b-msg {
  color: rgba(255, 253, 244, 0.99); font-size: 29px; font-weight: 800;
  text-shadow: -0.7px 0 0 rgba(255, 116, 86, 0.34), 0.7px 0 0 rgba(82, 232, 255, 0.34), 0 0 12px rgba(255, 218, 122, 0.28), 0 2px 9px rgba(0, 8, 16, 0.98);
}
.post-speaker { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 24px; }

/* Bottom-right High-Energy Glacial Prism Crystal Heart Likes Node */
.likes-stream { position: relative; width: 170px; height: 238px; }
.float-react { position: absolute; left: 50%; bottom: 0; pointer-events: none; opacity: 0; }
.like-node-wrap {
  position: relative; width: 82px; height: 82px;
  display: flex; align-items: center; justify-content: center;
  transform-origin: center center;
}
.like-ripple, .like-ripple2 {
  position: absolute; inset: 2px;
  clip-path: polygon(22% 0, 78% 0, 100% 22%, 100% 78%, 78% 100%, 22% 100%, 0 78%, 0 22%);
  border: 1.8px solid rgba(var(--glow-core-rgb), 0.88);
  box-shadow: inset 0 0 12px rgba(var(--glow-core-rgb), 0.42);
  opacity: 0;
}
.like-ripple2 {
  border-color: rgba(255, 108, 146, 0.82);
}
.like-holo-box {
  position: relative; width: 76px; height: 76px;
  display: flex; align-items: center; justify-content: center;
}
.like-holo-box .plate-bg {
  clip-path: polygon(22% 0, 78% 0, 100% 22%, 100% 78%, 78% 100%, 22% 100%, 0 78%, 0 22%);
  background:
    radial-gradient(circle at 50% 42%, rgba(255, 86, 132, 0.24) 0%, rgba(16, 62, 92, 0.34) 56%, rgba(4, 18, 30, 0.72) 100%);
  box-shadow: inset 0 0 14px rgba(var(--glow-core-rgb), 0.28);
}
.like-oct-svg {
  position: absolute; inset: -10px; width: 96px; height: 96px; pointer-events: none; z-index: 3;
}
.like-core-glow {
  position: absolute; inset: -22px; border-radius: 50%;
  background: radial-gradient(circle, rgba(255, 86, 134, 0.62) 0%, rgba(56, 224, 255, 0.42) 44%, transparent 72%);
  filter: blur(11px); pointer-events: none;
}
.likes-count-tag {
  position: relative; padding: 4px 16px;
  border-top: 1px solid rgba(var(--glow-core-rgb), 0.56);
  border-bottom: 1px solid rgba(var(--accent-rgb), 0.64);
  color: rgba(242, 253, 255, 0.98); font-size: 18px; font-weight: 800;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 0 10px rgba(var(--glow-outer-rgb), 0.44), 0 2px 6px rgba(0, 8, 16, 0.96);
}
.likes-count-tag .plate-bg {
  clip-path: polygon(10px 0, calc(100% - 10px) 0, 100% 50%, calc(100% - 10px) 100%, 10px 100%, 0 50%);
  background: linear-gradient(90deg, rgba(${theme.plateDeepRgb}, 0.52), rgba(${theme.plateTopRgb}, 0.76), rgba(${theme.plateDeepRgb}, 0.52));
  box-shadow: none;
}
</style>
</head>
<body>
<div id="liveLayer">
  <div id="globalScanHairline" class="global-scan-hairline glow-only"></div>

  <!-- Glacial Optical Side Rangefinder Micro-Scale Gauges (clean 4 corners, zero overlap) -->
  <svg class="hud-svg" viewBox="0 0 1920 1080" fill="none">
    <defs>
      <filter id="lensGlow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="2.6"/></filter>
    </defs>
    <g id="lensGaugeL" class="lens-gauge">
      <g class="base-only">
        <line x1="20" y1="396" x2="20" y2="684" stroke="rgba(${theme.accentRgb},0.22)" stroke-width="1"/>
        ${gaugeTicksLeft}
        <circle cx="20" cy="540" r="2.1" fill="rgba(${theme.signalRgb},0.88)"/>
        <g id="lensPtrL">
          <path d="M 38 535 L 45 540 L 38 545 Z" fill="rgba(${theme.glowCoreRgb},0.92)"/>
          <line x1="18" y1="540" x2="36" y2="540" stroke="rgba(${theme.glowCoreRgb},0.80)" stroke-width="1.2"/>
        </g>
      </g>
      <g class="glow-only">
        <line x1="20" y1="450" x2="20" y2="630" stroke="rgba(${theme.glowOuterRgb},0.34)" stroke-width="2.4" filter="url(#lensGlow)"/>
        <g id="lensPtrLGlow">
          <path d="M 38 535 L 45 540 L 38 545 Z" fill="rgba(${theme.glowCoreRgb},0.74)" filter="url(#lensGlow)"/>
          <circle cx="20" cy="540" r="3.4" fill="rgba(${theme.signalRgb},0.64)" filter="url(#lensGlow)"/>
        </g>
      </g>
    </g>
    <g id="lensGaugeR" class="lens-gauge">
      <g class="base-only">
        <line x1="1900" y1="396" x2="1900" y2="684" stroke="rgba(${theme.accentRgb},0.22)" stroke-width="1"/>
        ${gaugeTicksRight}
        <circle cx="1900" cy="540" r="2.1" fill="rgba(${theme.signalRgb},0.88)"/>
        <g id="lensPtrR">
          <path d="M 1882 535 L 1875 540 L 1882 545 Z" fill="rgba(${theme.glowCoreRgb},0.92)"/>
          <line x1="1884" y1="540" x2="1902" y2="540" stroke="rgba(${theme.glowCoreRgb},0.80)" stroke-width="1.2"/>
        </g>
      </g>
      <g class="glow-only">
        <line x1="1900" y1="450" x2="1900" y2="630" stroke="rgba(${theme.glowOuterRgb},0.34)" stroke-width="2.4" filter="url(#lensGlow)"/>
        <g id="lensPtrRGlow">
          <path d="M 1882 535 L 1875 540 L 1882 545 Z" fill="rgba(${theme.glowCoreRgb},0.74)" filter="url(#lensGlow)"/>
          <circle cx="1900" cy="540" r="3.4" fill="rgba(${theme.signalRgb},0.64)" filter="url(#lensGlow)"/>
        </g>
      </g>
    </g>
  </svg>

  <div class="dock-stage live-dock">
    <div id="livePlate" class="holo-plate holo-plate-surface live-plate">
      <div class="plate-bg abs-layer base-only"></div>
      <svg id="liveFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
      <div id="liveScanBeam" class="scan-beam abs-layer glow-only"></div>
      <div id="liveCollapseLine" class="collapse-line abs-layer glow-only"></div>
      <div class="plate-energy-bar abs-layer base-box-hide"><div id="liveEnergyFill" class="plate-energy-fill"></div></div>
      <span id="liveIndicator" class="live-signal">
        <span class="cyan-orb-wrap">
          <span class="cyan-orb-glow glow-only"></span>
          <span id="cyanOrbRing" class="cyan-orb-ring base-only"></span>
          <span id="cyanOrbRing2" class="cyan-orb-ring2 base-only"></span>
          <span class="cyan-orb-core base-only"></span>
        </span>
        <span style="position:relative;display:inline-flex;flex-direction:column;gap:1px;">
          <span class="live-word base-text-hide">LIVE</span>
          <span class="live-word-glow glow-only">LIVE</span>
          <span id="liveCodeTag" class="micro-tag base-only"></span>
        </span>
      </span>
      <span class="tick-sep base-box-hide"></span>
      <span id="liveContent" style="display:inline-flex;align-items:center;gap:15px;">
        <span id="nationBadge" class="nation-badge base-text-hide"></span>
        <span id="playerName" class="player-name base-text-hide"></span>
        <span class="tick-sep base-box-hide"></span>
        <span class="viewer-wrap num-tabular">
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
      <div id="telScanBeam" class="scan-beam abs-layer glow-only"></div>
      <div id="telCollapseLine" class="collapse-line abs-layer glow-only"></div>
      <div class="plate-energy-bar abs-layer base-box-hide"><div id="telEnergyFill" class="plate-energy-fill" style="width:84%"></div></div>
      <span id="telIndicator" style="display:inline-flex;align-items:center;gap:12px;">
        <span class="link-dot-wrap">
          <span class="link-dot-glow glow-only"></span>
          <span id="linkDot" class="link-dot base-only"></span>
        </span>
        <span id="sigBars" class="sig-bars base-box-hide">
          <i style="height:6px;background:rgba(${theme.signalRgb},0.72)"></i>
          <i style="height:10px;background:rgba(${theme.signalRgb},0.86)"></i>
          <i style="height:14px;background:rgba(${theme.accentRgb},0.94)"></i>
          <i style="height:18px;background:rgba(${theme.glowCoreRgb},1)"></i>
        </span>
      </span>
      <span id="telContent" style="display:inline-flex;align-items:center;gap:15px;">
        <span class="channel-col">
          <span id="channelName" class="channel-name base-text-hide"></span>
          <span id="telMicro" class="micro-tag base-only">FEED.SYNC // 1080P</span>
        </span>
        <span class="tick-sep base-box-hide" id="tempSep"></span>
        <span id="tempTxt" class="temp-txt num-tabular base-text-hide"></span>
      </span>
    </div>
  </div>

  <div class="dock-stage danmaku-dock">
    <div id="danmakuStage" style="transform-origin:left bottom;">
      <div class="danmaku-caption-wrap">
        <div class="danmaku-caption holo-plate-surface base-box-hide">
          <div class="plate-bg abs-layer base-only"></div>
          <span class="dc-tick"></span><span>全球实时弹幕</span>
          <span class="micro-tag" style="margin-left:6px;">STREAM.LIVE</span>
        </div>
      </div>
      <div id="danmakuViewport" class="danmaku-viewport"></div>
    </div>
  </div>

  <div id="likesDock" class="likes-dock" style="${showLikes ? '' : 'display:none;'}">
    <div id="likesStream" class="likes-stream fallback-2d-stream"></div>
    <div class="like-node-wrap">
      <div class="like-core-glow glow-only"></div>
      <div id="likeRipple" class="like-ripple glow-only"></div>
      <div id="likeRipple2" class="like-ripple2 glow-only"></div>
      <div id="likeHoloBox" class="like-holo-box holo-plate-surface">
        <div class="plate-bg abs-layer base-only"></div>
        <svg class="like-oct-svg abs-layer" viewBox="0 0 96 96" fill="none">
          <defs>
            <filter id="lkGlow" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="3.2"/></filter>
          </defs>
          <g class="glow-only">
            <polygon points="27,10 69,10 86,27 86,69 69,86 27,86 10,69 10,27" stroke="rgba(${theme.glowCoreRgb},0.85)" stroke-width="2.4" filter="url(#lkGlow)"/>
          </g>
          <g class="base-only">
            <polygon points="27,10 69,10 86,27 86,69 69,86 27,86 10,69 10,27" stroke="rgba(${theme.glowCoreRgb},0.88)" stroke-width="1.35"/>
            <polygon points="30,14 66,14 82,30 82,66 66,82 30,82 14,66 14,30" stroke="rgba(${theme.accentRgb},0.34)" stroke-width="0.8" stroke-dasharray="10 4"/>
          </g>
        </svg>
        <svg class="base-box-hide fallback-2d-icon" width="38" height="34" viewBox="0 0 28 25" fill="none" style="position:relative;z-index:2;filter:drop-shadow(0 0 10px rgba(255,78,128,0.88));">
          <defs>
            <linearGradient id="coreHeartG" x1="3" y1="2" x2="25" y2="23" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#c6f8ff"/>
              <stop offset="32%" stop-color="#ff8fb0"/>
              <stop offset="72%" stop-color="#ff3c76"/>
              <stop offset="100%" stop-color="#9e1446"/>
            </linearGradient>
          </defs>
          <path d="M14 23.2L3.2 12.2L3.2 7.2L7.4 2.8L11.6 2.8L14 5.8L16.4 2.8L20.6 2.8L24.8 7.2L24.8 12.2Z" fill="url(#coreHeartG)" stroke="rgba(232,253,255,0.96)" stroke-width="1.15" stroke-linejoin="round"/>
          <path d="M14 5.8L14 22.4M14 10.2L7.4 2.8M14 10.2L20.6 2.8M3.8 11.4L14 10.2L24.2 11.4" stroke="rgba(235,253,255,0.48)" stroke-width="0.75"/>
        </svg>
      </div>
    </div>
    <div id="likesCountTag" class="likes-count-tag holo-plate-surface base-box-hide"><div class="plate-bg abs-layer base-only"></div><span id="likesCountText" class="num-tabular" style="position:relative;z-index:2;">842.6万</span></div>
  </div>

  <canvas id="threeFxCanvas" width="1920" height="1080"></canvas>
  <canvas id="fxGlowCanvas" width="1920" height="1080"></canvas>
</div>
<script type="module">
${SHARED_RUNTIME_JS}
${SHARED_THREE_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;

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
document.getElementById('liveCodeTag').textContent = TIMELINE_CFG.codeTag;

const liveLayer = document.getElementById('liveLayer');
const globalScanHairline = document.getElementById('globalScanHairline');
const lensGaugeL = document.getElementById('lensGaugeL');
const lensGaugeR = document.getElementById('lensGaugeR');
const lensPtrL = document.getElementById('lensPtrL');
const lensPtrLGlow = document.getElementById('lensPtrLGlow');
const lensPtrR = document.getElementById('lensPtrR');
const lensPtrRGlow = document.getElementById('lensPtrRGlow');
const livePlate = document.getElementById('livePlate');
const telPlate = document.getElementById('telPlate');
const liveFrameSvg = document.getElementById('liveFrameSvg');
const telFrameSvg = document.getElementById('telFrameSvg');
const liveScanBeam = document.getElementById('liveScanBeam');
const telScanBeam = document.getElementById('telScanBeam');
const liveCollapseLine = document.getElementById('liveCollapseLine');
const telCollapseLine = document.getElementById('telCollapseLine');
const liveIndicator = document.getElementById('liveIndicator');
const liveContent = document.getElementById('liveContent');
const telIndicator = document.getElementById('telIndicator');
const telContent = document.getElementById('telContent');
const liveEnergyFill = document.getElementById('liveEnergyFill');
const telEnergyFill = document.getElementById('telEnergyFill');
const linkDot = document.getElementById('linkDot');
const sigBars = Array.from(document.querySelectorAll('#sigBars i'));
const danmakuStage = document.getElementById('danmakuStage');
const cyanOrbRing = document.getElementById('cyanOrbRing');
const cyanOrbRing2 = document.getElementById('cyanOrbRing2');
const viewerVal = document.getElementById('viewerVal');
const tempTxtEl = document.getElementById('tempTxt');
const viewport = document.getElementById('danmakuViewport');
const eqs = ['eq1', 'eq2', 'eq3', 'eq4'].map(id => document.getElementById(id));
const likesDock = document.getElementById('likesDock');
const likesStream = document.getElementById('likesStream');
const likeHoloBox = document.getElementById('likeHoloBox');
const likeRipple = document.getElementById('likeRipple');
const likeRipple2 = document.getElementById('likeRipple2');
const likesCountText = document.getElementById('likesCountText');
const fxCanvas = document.getElementById('fxGlowCanvas');
const fxCtx = fxCanvas.getContext('2d');
const threeCanvas = document.getElementById('threeFxCanvas');

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const winEls = TIMELINE_CFG.windows.map(w => {
  const list = (w.comments || []).map(c => {
    const el = document.createElement('div');
    const cls = c.cls || 'nation-cn';
    el.className = \`bubble \${cls}\${c.voiceVip ? ' voice-vip' : ''}\`;
    el.innerHTML = \`<div class="bubble-bg base-only"></div><div class="b-border base-only"></div><div class="b-glow-rim glow-only"></div>\${c.voiceVip ? '<div class="b-sweep-clip glow-only"><div class="b-sweep"></div></div>' : ''}<span class="b-lvl num-tabular base-box-hide">LV.\${String(c.lvl ?? 12).padStart(2,'0')}</span><span class="b-nation base-text-hide">[\${esc(c.nation || '龙国')}]</span><span class="b-user base-text-hide">\${esc(c.user || '观众')}</span>\${c.voiceVip ? '<span class="post-speaker base-box-hide"><svg width="26" height="22" viewBox="0 0 22 18" fill="none"><path d="M2.5 6.5H6L10.5 2.5V15.5L6 11.5H2.5V6.5Z" fill="#ffe696" stroke="#fff9de" stroke-width="0.8"/><path class="wave1" d="M13.5 5.6C14.8 6.8 14.8 11.2 13.5 12.4" stroke="#ffeba6" stroke-width="1.7" stroke-linecap="round"/><path class="wave2" d="M16.2 3.4C18.3 5.8 18.3 12.2 16.2 14.6" stroke="#ffd970" stroke-width="1.7" stroke-linecap="round"/></svg></span>' : ''}<span class="b-msg base-text-hide">\${esc(c.msg)}</span>\`;
    viewport.appendChild(el);
    return {
      el,
      c,
      sw: el.querySelector('.b-sweep'),
      w1: el.querySelector('.wave1'),
      w2: el.querySelector('.wave2'),
    };
  });
  return { w, list };
});

// Deterministic S-curve high-energy glacial prism reactions (ice-cyan, ice-white, coral-rose, arctic blue — zero muddy cartoon hearts!)
const reactRng = makeRng(T.particleSeed + 555);
const REACT_PALETTES = [
  ['#c4faff', '#16b4ea'],
  ['#ffacc4', '#eb3268'],
  ['#ffffff', '#6eeaff'],
  ['#b4dcff', '#3a7eff'],
];
const FLOAT_REACTIONS = TIMELINE_CFG.showLikes
  ? Array.from({ length: 20 }, (_, i) => {
      const el = document.createElement('div');
      el.className = 'float-react base-box-hide';
      const [c1, c2] = REACT_PALETTES[i % REACT_PALETTES.length];
      const gid = \`rg\${i}\`;
      const shapeType = i % 3;
      if (shapeType === 0) {
        // Faceted holographic crystal heart
        el.innerHTML = \`<svg width="22" height="20" viewBox="0 0 28 25" fill="none"><defs><linearGradient id="\${gid}" x1="3" y1="2" x2="25" y2="23" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="\${c1}" stop-opacity="0.92"/><stop offset="100%" stop-color="\${c2}" stop-opacity="0.84"/></linearGradient></defs><path d="M14 23.2L3.2 12.2L3.2 7.2L7.4 2.8L11.6 2.8L14 5.8L16.4 2.8L20.6 2.8L24.8 7.2L24.8 12.2Z" fill="url(#\${gid})" stroke="rgba(235,253,255,0.92)" stroke-width="1.1"/></svg>\`;
      } else if (shapeType === 1) {
        // 4-point glacial star spark
        el.innerHTML = \`<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="\${gid}" x1="4" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="\${c1}"/><stop offset="100%" stop-color="\${c2}"/></linearGradient></defs><path d="M12 1.5L14.5 9.5L22.5 12L14.5 14.5L12 22.5L9.5 14.5L1.5 12L9.5 9.5L12 1.5Z" fill="url(#\${gid})" stroke="rgba(240,254,255,0.88)" stroke-width="0.9"/></svg>\`;
      } else {
        // Geometric prism diamond
        el.innerHTML = \`<svg width="16" height="20" viewBox="0 0 18 22" fill="none"><defs><linearGradient id="\${gid}" x1="2" y1="2" x2="16" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="\${c1}"/><stop offset="100%" stop-color="\${c2}"/></linearGradient></defs><polygon points="9,1 17,11 9,21 1,11" fill="url(#\${gid})" stroke="rgba(240,254,255,0.90)" stroke-width="1.0"/></svg>\`;
      }
      likesStream.appendChild(el);
      return {
        el,
        phase: i / 20,
        amp: 20 + reactRng() * 28,
        freq: 3.8 + reactRng() * 3.4,
        rotAmp: (reactRng() > 0.5 ? 1 : -1) * (12 + reactRng() * 16),
        baseScale: 0.62 + reactRng() * 0.48,
      };
    })
  : [];

let lastFrameSig = '';
function ensureFrames(force = false) {
  const sig = \`\${livePlate.offsetWidth}x\${livePlate.offsetHeight}|\${telPlate.offsetWidth}x\${telPlate.offsetHeight}\`;
  if (!force && sig === lastFrameSig) return;
  lastFrameSig = sig;
  const common = {
    corner: 11,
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
  };
  syncBroadcastFrame(livePlate, liveFrameSvg, { ...common, id: 'lp', slantSide: 'right' });
  syncBroadcastFrame(telPlate, telFrameSvg, { ...common, id: 'tp', slantSide: 'left' });
}

const LIVE_ZONES = [
  { x: 42, y: 22, w: 560, h: 86 },
  { x: 1360, y: 22, w: 515, h: 86 },
  { x: 42, y: 690, w: 740, h: 265 },
  ...(TIMELINE_CFG.showLikes ? [{ x: 1715, y: 665, w: 175, h: 350 }] : []),
];
const paintParticles = createHudParticleSystem({
  seed: T.particleSeed,
  density: T.particleDensity,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  goldRgb: '255, 134, 174',
  zones: LIVE_ZONES,
});

// Initialize Three.js WebGL 3D Hologram Engine (true 3D faceted crystal heart + tilted gyro rings + 3D spiraling shards + GPU bokeh dust)
let threeCtx = null;
let heartRig = null;
const threeReady = initThreeHudEngine(threeCanvas, {
  seed: T.particleSeed,
  density: T.particleDensity,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  altRgb: '255, 114, 158',
  zones: LIVE_ZONES,
  pass: RENDER_PASS,
}).then(eng => {
  if (!eng) return;
  threeCtx = eng;
  const { THREE, baseGroup, glowGroup, makeHoloFresnelMat, makeHaloBillboard, createFacetedHeartGeometry } = eng;
  if (TIMELINE_CFG.showLikes) {
    const heartBaseRoot = new THREE.Group();
    const heartGlowRoot = new THREE.Group();
    baseGroup.add(heartBaseRoot);
    glowGroup.add(heartGlowRoot);

    const heartGeo = createFacetedHeartGeometry(1.16);
    const heartEdgeGeo = new THREE.EdgesGeometry(heartGeo, 14);
    const heartCoreMat = makeHoloFresnelMat({
      colorA: '#ff6ea2',
      colorB: '#a60e44',
      rimColor: '#8cf6ff',
      opacity: 0.92,
      additive: false,
      fresnelPow: 2.3,
    });
    const heartGlowMat = makeHoloFresnelMat({
      colorA: '#ff4884',
      colorB: '#c81450',
      rimColor: '#76f2ff',
      opacity: 0.48,
      additive: true,
      fresnelPow: 2.8,
    });
    const heartBaseMesh = new THREE.Mesh(heartGeo, heartCoreMat);
    const heartWireBase = new THREE.LineSegments(heartEdgeGeo, new THREE.LineBasicMaterial({ color: 0xbefaff, transparent: true, opacity: 0.85 }));
    const heartGlowMesh = new THREE.Mesh(heartGeo, heartGlowMat);
    const heartWireGlow = new THREE.LineSegments(heartEdgeGeo, new THREE.LineBasicMaterial({ color: 0x62ecff, transparent: true, opacity: 0.62, blending: THREE.AdditiveBlending }));
    heartBaseRoot.add(heartBaseMesh, heartWireBase);
    heartGlowRoot.add(heartGlowMesh, heartWireGlow);

    // Dual tilted 3D orbital gyro rings around the crystal heart
    const ringGeo1 = new THREE.TorusGeometry(37, 1.05, 10, 64);
    const ringGeo2 = new THREE.TorusGeometry(45, 0.78, 8, 64);
    const ringMat1 = new THREE.MeshBasicMaterial({ color: 0x5ceaff, transparent: true, opacity: 0.88, blending: THREE.AdditiveBlending, depthWrite: false });
    const ringMat2 = new THREE.MeshBasicMaterial({ color: 0xff5a8a, transparent: true, opacity: 0.82, blending: THREE.AdditiveBlending, depthWrite: false });
    const ring1 = new THREE.Mesh(ringGeo1, ringMat1);
    const ring2 = new THREE.Mesh(ringGeo2, ringMat2);
    const ring1Base = new THREE.Mesh(ringGeo1, new THREE.MeshBasicMaterial({ color: 0x7ef2ff, transparent: true, opacity: 0.65, depthWrite: false }));
    heartBaseRoot.add(ring1Base);
    heartGlowRoot.add(ring1, ring2);

    // 3D expanding heartbeat shockwave ring
    const waveGeo = new THREE.RingGeometry(23, 26.5, 48);
    const waveMat = new THREE.MeshBasicMaterial({ color: 0x9ef8ff, transparent: true, opacity: 0.8, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
    const waveMesh = new THREE.Mesh(waveGeo, waveMat);
    waveMesh.rotation.x = 0.68;
    heartGlowRoot.add(waveMesh);

    // Volumetric 3D halo behind the crystal core
    const haloCyan = makeHaloBillboard(66, '#3ee4ff', 0.56);
    haloCyan.position.z = -18;
    const haloRose = makeHaloBillboard(48, '#ff407a', 0.68);
    haloRose.position.z = -10;
    heartGlowRoot.add(haloCyan, haloRose);

    // 20 true 3D tumbling crystal shards & mini hearts spiraling upward in 3D helix
    const shardRng = makeRng(T.particleSeed + 888);
    const miniHeartGeo = createFacetedHeartGeometry(0.40);
    const octGeo = new THREE.OctahedronGeometry(5.6, 0);
    const prismGeo = new THREE.OctahedronGeometry(4.4, 0);
    const shardColors = [0x6cf2ff, 0xff548c, 0xdcfcff, 0x529eff];
    const shards = Array.from({ length: 20 }, (_, idx) => {
      const geo = idx % 3 === 0 ? miniHeartGeo : (idx % 3 === 1 ? octGeo : prismGeo);
      const colHex = shardColors[idx % shardColors.length];
      const bMat = new THREE.MeshBasicMaterial({ color: colHex, transparent: true, opacity: 0.82, depthWrite: false });
      const gMat = new THREE.MeshBasicMaterial({ color: colHex, transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending, depthWrite: false });
      const bMesh = new THREE.Mesh(geo, bMat);
      const gMesh = new THREE.Mesh(geo, gMat);
      const wLine = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 12), new THREE.LineBasicMaterial({ color: 0xf0feff, transparent: true, opacity: 0.9 }));
      bMesh.add(wLine);
      heartBaseRoot.add(bMesh);
      heartGlowRoot.add(gMesh);
      return {
        bMesh, gMesh, bMat, gMat, wLine,
        phase: idx / 20,
        radius: 16 + shardRng() * 34,
        turns: 2.2 + shardRng() * 2.2,
        rotSpeedX: (shardRng() > 0.5 ? 1 : -1) * (1.8 + shardRng() * 2.6),
        rotSpeedY: (shardRng() > 0.5 ? 1 : -1) * (2.2 + shardRng() * 3.0),
        scale: 0.65 + shardRng() * 0.62,
      };
    });

    heartRig = {
      heartBaseRoot, heartGlowRoot,
      heartBaseMesh, heartWireBase, heartGlowMesh, heartWireGlow,
      heartCoreMat, heartGlowMat,
      ring1, ring2, ring1Base, waveMesh, waveMat, haloCyan, haloRose, shards,
    };
  }
});

const ROW_STEP = 68;
const fontReady = document.fonts.load('700 27px VerifiedNotoSC').then(() => {
  lastFrameSig = '';
  ensureFrames(true);
});

window.film = {
  duration: TIMELINE_CFG.duration,
  ready: Promise.all([fontReady, threeReady]),
  frame(t) {
    ensureFrames();
    let activeGroup = null;
    for (const g of winEls) {
      if (t > g.w.start && t < g.w.end) { activeGroup = g; break; }
    }

    if (!activeGroup) {
      liveLayer.style.opacity = '0';
      if (threeCtx) {
        if (heartRig) { heartRig.heartBaseRoot.visible = false; heartRig.heartGlowRoot.visible = false; }
        threeCtx.renderFrame(t, 0, []);
      }
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const w = activeGroup.w;
    const lc = computeLifecycle(t, w.start, w.end, {
      fps: TIMELINE_CFG.fps,
      scanFrames: T.entryScanFrames,
      glitchAmpPx: T.entryGlitchAmpPx,
      collapseDur: T.collapseDurationSec,
      skipExpand: Boolean(w.skipExpand),
      skipCollapse: Boolean(w.skipCollapse),
    });

    if (!lc.active) {
      liveLayer.style.opacity = '0';
      if (threeCtx) {
        if (heartRig) { heartRig.heartBaseRoot.visible = false; heartRig.heartGlowRoot.visible = false; }
        threeCtx.renderFrame(t, 0, []);
      }
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    liveLayer.style.opacity = '1';

    // Stage 1: Global center hairline + side optical micro-rangefinder gauges
    const dtIn = t - w.start;
    const dtOut = w.end - t;
    const gExpand = w.skipExpand ? 1 : easeDamped(clamp01(dtIn / 0.24));
    const gCollapse = w.skipCollapse ? 0 : easeInCubic(clamp01((T.collapseDurationSec - dtOut) / T.collapseDurationSec));
    const gOp = clamp01(gExpand * (1 - gCollapse));
    const gScaleY = Math.max(0.08, gExpand * (1 - gCollapse * 0.85));
    const ptrShiftL = Math.sin(t * 0.95) * 18;
    const ptrShiftR = Math.sin(t * 0.95 + 0.9) * 18;
    lensGaugeL.style.opacity = gOp.toFixed(3);
    lensGaugeL.style.transform = \`scaleY(\${gScaleY.toFixed(3)})\`;
    lensGaugeR.style.opacity = gOp.toFixed(3);
    lensGaugeR.style.transform = \`scaleY(\${gScaleY.toFixed(3)})\`;
    lensPtrL.setAttribute('transform', \`translate(0,\${ptrShiftL.toFixed(2)})\`);
    lensPtrLGlow.setAttribute('transform', \`translate(0,\${ptrShiftL.toFixed(2)})\`);
    lensPtrR.setAttribute('transform', \`translate(0,\${ptrShiftR.toFixed(2)})\`);
    lensPtrRGlow.setAttribute('transform', \`translate(0,\${ptrShiftR.toFixed(2)})\`);

    if (!w.skipExpand && dtIn >= 0.01 && dtIn < 0.26) {
      const sp = (dtIn - 0.01) / 0.25;
      globalScanHairline.style.opacity = (Math.sin(sp * Math.PI) * 0.78).toFixed(3);
      globalScanHairline.style.top = (540 - sp * 460).toFixed(1) + 'px';
      globalScanHairline.style.transform = \`scaleX(\${(0.32 + 0.68 * easeDamped(sp)).toFixed(3)})\`;
    } else if (!w.skipCollapse && lc.collapseLineOp > 0.01) {
      globalScanHairline.style.opacity = (lc.collapseLineOp * 0.68).toFixed(3);
      globalScanHairline.style.top = '50%';
      globalScanHairline.style.transform = \`scaleX(\${lc.collapseLineScaleX.toFixed(3)})\`;
    } else {
      globalScanHairline.style.opacity = '0';
    }

    // Subtle sinusoidal breathing float + inward curved 3D visor tilt + 4-step implosion pinch
    const floatOmega = (Math.PI * 2) / Math.max(1, T.floatPeriodSec);
    const floatL = Math.sin(t * floatOmega) * T.floatAmpPx;
    const floatR = Math.sin(t * floatOmega + 1.35) * T.floatAmpPx;
    const breathRx = Math.cos(t * floatOmega * 0.7) * 0.28;

    livePlate.style.opacity = lc.plateOp.toFixed(3);
    livePlate.style.clipPath = lc.clip === 'none' ? '' : lc.clip;
    livePlate.style.transform = \`translate3d(\${lc.glitchX.toFixed(2)}px, \${floatL.toFixed(2)}px, 0) rotateY(\${T.tiltYDeg.toFixed(2)}deg) rotateX(\${(T.tiltXDeg + breathRx).toFixed(2)}deg) scale(\${lc.scaleX.toFixed(3)}, \${lc.scaleY.toFixed(3)})\`;
    liveIndicator.style.opacity = lc.indicatorOp.toFixed(3);
    liveContent.style.opacity = lc.contentOp.toFixed(3);
    liveContent.style.transform = \`translateX(\${(-lc.contentShiftX).toFixed(1)}px)\`;
    liveCollapseLine.style.opacity = lc.collapseLineOp.toFixed(3);
    liveCollapseLine.style.transform = \`scaleX(\${lc.collapseLineScaleX.toFixed(3)})\`;

    telPlate.style.opacity = lc.plateOp.toFixed(3);
    telPlate.style.clipPath = lc.clip === 'none' ? '' : lc.clip;
    telPlate.style.transform = \`translate3d(\${(-lc.glitchX).toFixed(2)}px, \${floatR.toFixed(2)}px, 0) rotateY(\${(-T.tiltYDeg).toFixed(2)}deg) rotateX(\${(T.tiltXDeg - breathRx).toFixed(2)}deg) scale(\${lc.scaleX.toFixed(3)}, \${lc.scaleY.toFixed(3)})\`;
    telIndicator.style.opacity = lc.indicatorOp.toFixed(3);
    telContent.style.opacity = lc.contentOp.toFixed(3);
    telContent.style.transform = \`translateX(\${lc.contentShiftX.toFixed(1)}px)\`;
    telCollapseLine.style.opacity = lc.collapseLineOp.toFixed(3);
    telCollapseLine.style.transform = \`scaleX(\${lc.collapseLineScaleX.toFixed(3)})\`;

    // Light-rail plasma sweep
    updateRimSweep(liveFrameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.0);
    updateRimSweep(telFrameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.48);

    // Embedded micro energy progress bars breathing smoothly
    liveEnergyFill.style.width = (58 + 20 * Math.sin(t * 1.5)).toFixed(1) + '%';
    telEnergyFill.style.width = (74 + 16 * Math.cos(t * 1.8 + 0.8)).toFixed(1) + '%';

    // Sequential signal bar scan shimmer
    const sigPhase = (t * 2.4) % 4;
    sigBars.forEach((barEl, idx) => {
      const dist = Math.abs(sigPhase - idx);
      barEl.style.opacity = (0.62 + 0.38 * Math.max(0, 1 - dist)).toFixed(2);
    });
    linkDot.style.opacity = (0.60 + 0.40 * Math.sin(t * 5.6)).toFixed(2);

    if (lc.beamOp > 0.01) {
      liveScanBeam.style.opacity = lc.beamOp.toFixed(3);
      liveScanBeam.style.left = \`\${lc.beamPct.toFixed(1)}%\`;
      telScanBeam.style.opacity = lc.beamOp.toFixed(3);
      telScanBeam.style.left = \`\${lc.beamPct.toFixed(1)}%\`;
    } else {
      liveScanBeam.style.opacity = '0';
      telScanBeam.style.opacity = '0';
    }

    // Dual-ring LIVE pulse + lively EQ bars
    const orb1 = (t % 1.10) / 1.10;
    const orb2 = ((t + 0.55) % 1.10) / 1.10;
    cyanOrbRing.style.transform = \`scale(\${(0.70 + orb1 * 1.12).toFixed(2)})\`;
    cyanOrbRing.style.opacity = ((1 - orb1) * 0.92).toFixed(2);
    cyanOrbRing2.style.transform = \`scale(\${(0.70 + orb2 * 1.12).toFixed(2)})\`;
    cyanOrbRing2.style.opacity = ((1 - orb2) * 0.60).toFixed(2);
    eqs[0].style.height = (5 + Math.abs(Math.sin(t * 9.0)) * 14).toFixed(1) + 'px';
    eqs[1].style.height = (6 + Math.abs(Math.cos(t * 11.4 + 1.0)) * 13).toFixed(1) + 'px';
    eqs[2].style.height = (4 + Math.abs(Math.sin(t * 13.0 + 2.2)) * 15).toFixed(1) + 'px';
    eqs[3].style.height = (5 + Math.abs(Math.cos(t * 10.0 + 0.5)) * 13).toFixed(1) + 'px';

    // Danmaku container lifecycle
    const dmScaleY = Math.max(0.05, lc.plateOp * lc.scaleY);
    danmakuStage.style.opacity = lc.plateOp.toFixed(3);
    danmakuStage.style.transform = \`\${T.danmakuTiltYDeg ? \`rotateY(\${T.danmakuTiltYDeg.toFixed(2)}deg) \` : ''}translateY(\${((1 - lc.plateOp) * 20).toFixed(1)}px) scaleY(\${dmScaleY.toFixed(3)})\`;

    // Bottom-right High-Energy Holographic Prism Crystal Heart Node
    if (TIMELINE_CFG.showLikes) {
      const lkOp = lc.plateOp;
      likesDock.style.opacity = lkOp.toFixed(3);
      likesDock.style.transform = \`translateY(\${((1 - lkOp) * 24).toFixed(1)}px) scale(\${Math.max(0.25, 0.5 + 0.5 * lc.scaleX).toFixed(3)})\`;
      likesCountText.textContent = \`\${(TIMELINE_CFG.baseLikesWan + dtIn * 5.2).toFixed(1)}万\`;
      const tapCycle = (t % 0.42) / 0.42;
      const tapCycle2 = ((t + 0.21) % 0.42) / 0.42;
      const btnScale = tapCycle < 0.34 ? (1 + 0.12 * Math.sin((tapCycle / 0.34) * Math.PI)) : 1;
      likeHoloBox.style.transform = \`rotateY(\${(-T.tiltYDeg * 0.85).toFixed(2)}deg) scale(\${btnScale.toFixed(3)})\`;
      if (tapCycle < 0.78) {
        const rp = tapCycle / 0.78;
        likeRipple.style.opacity = ((1 - rp) * 0.86 * lc.indicatorOp).toFixed(3);
        likeRipple.style.transform = \`scale(\${(1 + rp * 0.68).toFixed(3)})\`;
      } else {
        likeRipple.style.opacity = '0';
      }
      if (tapCycle2 < 0.74) {
        const rp2 = tapCycle2 / 0.74;
        likeRipple2.style.opacity = ((1 - rp2) * 0.68 * lc.indicatorOp).toFixed(3);
        likeRipple2.style.transform = \`scale(\${(1 + rp2 * 0.54).toFixed(3)})\`;
      } else {
        likeRipple2.style.opacity = '0';
      }
      for (const fr of FLOAT_REACTIONS) {
        const p = ((t * 0.76 + fr.phase) % 1);
        const y = -p * 228;
        const x = -10 + Math.sin(p * fr.freq + fr.phase * 7) * fr.amp;
        const rot = Math.sin(p * fr.freq * 0.8 + fr.phase * 5) * fr.rotAmp;
        const op = Math.sin(Math.pow(p, 0.82) * Math.PI) * 0.94 * lc.contentOp;
        const sc = fr.baseScale * (0.64 + 0.46 * Math.sin(p * Math.PI * 0.72));
        fr.el.style.opacity = op.toFixed(3);
        fr.el.style.transform = \`translate(\${x.toFixed(1)}px, \${y.toFixed(1)}px) rotate(\${rot.toFixed(1)}deg) scale(\${sc.toFixed(2)})\`;
      }
    }

    const bursts = [];
    if (!w.skipExpand) {
      bursts.push({ at: w.start, x: 110, y: 66, seedOffset: 0.4, mul: 1.15 });
      bursts.push({ at: w.start, x: 1805, y: 66, seedOffset: 2.1, mul: 1.15 });
    }
    // Step 4 collapse outward ice-cyan dust dispersion!
    if (!w.skipCollapse && lc.collapseP > 0.25) {
      bursts.push({ at: lc.collapseBurstAt, x: 240, y: 66, seedOffset: 4.1, mul: 1.25, spreadX: 2.4, spreadY: 0.9, ignoreGlobalAlpha: true });
      bursts.push({ at: lc.collapseBurstAt, x: 1680, y: 66, seedOffset: 5.7, mul: 1.25, spreadX: 2.4, spreadY: 0.9, ignoreGlobalAlpha: true });
    }

    for (const g of winEls) {
      if (g !== activeGroup) {
        for (const item of g.list) item.el.style.opacity = '0';
        continue;
      }
      const nextTempText = g.w.tempText ?? TIMELINE_CFG.tempText ?? '';
      if (tempTxtEl.textContent !== nextTempText) {
        tempTxtEl.textContent = nextTempText;
        tempTxtEl.style.display = nextTempText ? '' : 'none';
        tempSepEl.style.display = nextTempText ? '' : 'none';
        ensureFrames();
      } else {
        tempTxtEl.style.display = nextTempText ? '' : 'none';
        tempSepEl.style.display = nextTempText ? '' : 'none';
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
        const y = -(rowsAbove * ROW_STEP) + (1 - cur.enter) * 18 - (1 - retire) * 10;
        const xSlide = (1 - cur.enter) * -18;
        const sc = (0.94 + 0.06 * cur.enter) * (0.94 + 0.06 * retire);
        cur.item.el.style.opacity = (cur.enter * retire * lc.contentOp).toFixed(3);
        cur.item.el.style.transform = \`translate3d(\${xSlide.toFixed(1)}px, \${y.toFixed(1)}px, 0) scale(\${sc.toFixed(3)})\`;

        if (cur.item.c.voiceVip) {
          // VIP champagne-gold diagonal specular sweep
          if (cur.item.sw) {
            if (cur.dt >= 0 && cur.dt < 0.78) {
              const swP = cur.dt / 0.78;
              cur.item.sw.style.opacity = (Math.sin(swP * Math.PI) * 0.96).toFixed(3);
              cur.item.sw.style.left = (-96 + swP * 860).toFixed(1) + 'px';
            } else {
              cur.item.sw.style.opacity = '0';
            }
          }
          // Animated dual-arc speaker waves
          if (cur.item.w1 && cur.item.w2) {
            const ph = (cur.dt * 3.4) % 1;
            cur.item.w1.style.opacity = (ph > 0.14 ? 1 : 0.25).toFixed(2);
            cur.item.w2.style.opacity = (ph > 0.44 && ph < 0.90 ? 1 : 0.20).toFixed(2);
          }
          if (cur.dt >= 0 && cur.dt <= 0.60) {
            bursts.push({ at: Number(cur.item.c.at || 0), x: 88, y: 924 + y, rgb: '255, 226, 138', seedOffset: i * 1.7, mul: 1.3 });
          }
        }
      }
    }

    if (threeCtx) {
      if (heartRig && TIMELINE_CFG.showLikes) {
        const rect = likeHoloBox.getBoundingClientRect();
        const cx = rect.width > 10 ? (rect.left + rect.width * 0.5) : 1789;
        const cy = rect.height > 10 ? (rect.top + rect.height * 0.5) : 956;
        const pos = threeCtx.toWorld(cx, cy, 22);
        const vis = lc.plateOp > 0.01;
        heartRig.heartBaseRoot.visible = vis;
        heartRig.heartGlowRoot.visible = vis;
        if (vis) {
          const tapCycle = (t % 0.42) / 0.42;
          const pulse = tapCycle < 0.34 ? (1 + 0.14 * Math.sin((tapCycle / 0.34) * Math.PI)) : 1;
          const lifeSc = Math.max(0.08, (0.35 + 0.65 * lc.scaleX) * lc.plateOp);
          heartRig.heartBaseRoot.position.copy(pos);
          heartRig.heartGlowRoot.position.copy(pos);
          heartRig.heartBaseRoot.scale.setScalar(lifeSc);
          heartRig.heartGlowRoot.scale.setScalar(lifeSc);

          const rx = Math.sin(t * 1.9) * 0.24;
          const ry = t * 1.65;
          const rz = Math.cos(t * 1.3) * 0.08;
          for (const m of [heartRig.heartBaseMesh, heartRig.heartWireBase, heartRig.heartGlowMesh, heartRig.heartWireGlow]) {
            m.rotation.set(rx, ry, rz);
            m.scale.setScalar(pulse);
          }
          heartRig.heartCoreMat.uniforms.uTime.value = t;
          heartRig.heartCoreMat.uniforms.uOpacity.value = 0.92 * lc.plateOp;
          heartRig.heartGlowMat.uniforms.uTime.value = t;
          heartRig.heartGlowMat.uniforms.uOpacity.value = 0.48 * lc.plateOp;

          heartRig.ring1.rotation.set(1.12 + Math.sin(t * 1.4) * 0.18, t * 1.85, 0.35);
          heartRig.ring1Base.rotation.copy(heartRig.ring1.rotation);
          heartRig.ring2.rotation.set(-0.96 + Math.cos(t * 1.2) * 0.18, -t * 1.45, -0.52);

          if (tapCycle < 0.80) {
            const wp = tapCycle / 0.80;
            heartRig.waveMesh.visible = true;
            heartRig.waveMesh.scale.setScalar(0.95 + wp * 1.35);
            heartRig.waveMesh.rotation.z = t * 1.2;
            heartRig.waveMat.opacity = (1 - wp) * 0.78 * lc.indicatorOp;
          } else {
            heartRig.waveMesh.visible = false;
          }
          heartRig.haloCyan.material.uniforms.uAlpha.value = 0.56 * lc.plateOp;
          heartRig.haloRose.material.uniforms.uAlpha.value = (0.58 + 0.18 * (pulse - 1) * 7) * lc.plateOp;

          for (const sh of heartRig.shards) {
            const p = ((t * 0.68 + sh.phase) % 1);
            const ang = p * Math.PI * 2 * sh.turns + sh.phase * 12;
            const spread = sh.radius * (0.45 + 0.75 * p);
            const sx = Math.cos(ang) * spread;
            const sy = 26 + p * 238;
            const sz = Math.sin(ang) * spread * 0.9;
            const op = Math.sin(Math.pow(p, 0.78) * Math.PI) * lc.contentOp;
            const sc = sh.scale * (0.62 + 0.52 * Math.sin(p * Math.PI * 0.75));
            sh.bMesh.position.set(sx, sy, sz);
            sh.gMesh.position.set(sx, sy, sz);
            sh.bMesh.rotation.set(t * sh.rotSpeedX, t * sh.rotSpeedY, ang * 0.5);
            sh.gMesh.rotation.copy(sh.bMesh.rotation);
            sh.bMesh.scale.setScalar(sc);
            sh.gMesh.scale.setScalar(sc * 1.15);
            sh.bMat.opacity = op * 0.84;
            sh.gMat.opacity = op * 0.92;
            sh.wLine.material.opacity = op * 0.92;
          }
        }
      }
      threeCtx.renderFrame(t, lc.plateOp, bursts);
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
    } else if (RENDER_PASS !== 'base') {
      paintParticles(fxCtx, t, lc.plateOp, bursts);
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic private system bar / national fortune counter / score ticker / crimson warning pod.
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
<link rel="modulepreload" href="vendor/three.module.js">
<style>${buildThemeCssVars(normalTheme, tuning)}${SHARED_STYLE_HEAD}
.sys-stage {
  position: fixed;
  top: 32px;
  right: 48px;
  z-index: 12;
  perspective: var(--hud-persp);
  pointer-events: none;
}
.sys-bar {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 15px;
  min-height: 70px;
  padding: 10px 24px 16px 38px;
  transform-origin: right center;
  opacity: 0;
}
.sys-bar .plate-bg {
  clip-path: polygon(0 0, calc(100% - 12px) 0, 100% 12px, 100% calc(100% - 12px), calc(100% - 12px) 100%, 0 100%);
  background:
    linear-gradient(240deg, transparent 10%, rgba(190, 248, 255, 0.10) 26%, rgba(210, 252, 255, 0.02) 42%, transparent 56%),
    linear-gradient(270deg, rgba(${normalTheme.plateTopRgb}, 0.66) 0%, rgba(${normalTheme.plateMidRgb}, 0.44) 64%, rgba(${normalTheme.plateDeepRgb}, 0.12) 88%, transparent 100%);
  box-shadow: none;
  mask-image: linear-gradient(270deg, #000 0%, #000 72%, transparent 100%);
  -webkit-mask-image: linear-gradient(270deg, #000 0%, #000 72%, transparent 100%);
}
.sys-bar.warn {
  --plate-top: rgba(${warnTheme.plateTopRgb}, ${Math.min(0.68, tuning.plateBgAlpha + 0.18).toFixed(3)});
  --plate-mid: rgba(${warnTheme.plateMidRgb}, ${(tuning.plateBgAlpha * 0.92).toFixed(3)});
  --plate-deep: rgba(${warnTheme.plateDeepRgb}, ${(tuning.plateBgAlpha * 0.56).toFixed(3)});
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
    linear-gradient(240deg, transparent 10%, rgba(255, 160, 174, 0.12) 26%, rgba(255, 192, 198, 0.03) 42%, transparent 56%),
    linear-gradient(270deg, rgba(${warnTheme.plateTopRgb}, 0.72) 0%, rgba(${warnTheme.plateMidRgb}, 0.48) 64%, rgba(${warnTheme.plateDeepRgb}, 0.12) 88%, transparent 100%);
}
.sys-icon-slot {
  position: relative; width: 34px; height: 34px;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.sys-icon-glow {
  position: absolute; inset: -8px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--glow-core-rgb), 0.86) 0%, rgba(var(--glow-outer-rgb), 0.32) 50%, transparent 74%);
  pointer-events: none;
}
.sys-copy { display: inline-flex; flex-direction: column; gap: 2px; }
.sys-txt {
  color: rgba(240, 252, 255, 0.94); font-size: 21px; font-weight: 700;
  letter-spacing: 0.05em; line-height: 1.12;
  text-shadow: 0 0 10px rgba(var(--glow-outer-rgb), 0.30), 0 2px 7px rgba(0, 8, 16, 0.96);
}
.sys-val-wrap {
  position: relative; display: inline-flex; align-items: center; margin-left: 8px;
}
.sys-val {
  color: rgba(var(--highlight-rgb), var(--hud-primary-alpha)); font-size: 32px; font-weight: 900;
  font-variant-numeric: tabular-nums; letter-spacing: 0.03em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.40),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.48),
    0 0 14px rgba(var(--glow-outer-rgb), 0.48),
    0 2px 9px rgba(0, 8, 16, 0.96);
}
.sys-val-glow {
  position: absolute; inset: 0; color: rgba(var(--highlight-rgb), 0.70);
  font-size: 32px; font-weight: 900; font-variant-numeric: tabular-nums; letter-spacing: 0.03em;
  filter: blur(8px); pointer-events: none;
}
/* Synchronized animated energy progress rail tucked right above open bottom light-rail */
.sys-energy-track {
  position: absolute; left: 42px; right: 20px; bottom: 5px; height: 3px;
  background: rgba(var(--accent-rgb), 0.16); border-radius: 2px; overflow: hidden; z-index: 3;
}
.sys-energy-fill {
  height: 100%; width: 0%;
  background: linear-gradient(90deg, rgba(var(--glow-outer-rgb), 0.52), rgba(var(--glow-core-rgb), 0.98), #ffffff);
  box-shadow: 0 0 12px rgba(var(--glow-core-rgb), 0.96);
}
.sys-bar.warn .sys-energy-fill {
  background: repeating-linear-gradient(
    -45deg,
    rgba(255, 74, 96, 0.98) 0px,
    rgba(255, 74, 96, 0.98) 8px,
    rgba(255, 206, 152, 0.98) 8px,
    rgba(255, 206, 152, 0.98) 14px
  );
  background-size: 28px 28px;
}
.sys-lock-flash {
  position: absolute; inset: -12px; pointer-events: none; opacity: 0; z-index: 5;
  background: radial-gradient(ellipse at 78% 50%, rgba(var(--highlight-rgb), 0.58) 0%, rgba(var(--glow-core-rgb), 0.22) 45%, transparent 72%);
  filter: blur(9px);
}
</style>
</head>
<body>
<div class="sys-stage">
  <div id="sysBar" class="sys-bar holo-plate-surface">
    <div class="plate-bg abs-layer base-only"></div>
    <svg id="sysFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
    <div id="sysScanBeam" class="scan-beam abs-layer glow-only"></div>
    <div id="sysCollapseLine" class="collapse-line abs-layer glow-only"></div>
    <div id="sysLockFlash" class="sys-lock-flash abs-layer glow-only"></div>
    <span id="sysIconSlot" class="sys-icon-slot">
      <span class="sys-icon-glow glow-only"></span>
      <!-- Normal mode: rotating glacial crystal diamond node (2D fallback when WebGL unavailable) -->
      <svg id="iconNormal" class="base-box-hide fallback-2d-icon" width="34" height="34" viewBox="0 0 34 34" fill="none">
        <circle cx="17" cy="17" r="14" stroke="rgba(${normalTheme.accentRgb},0.56)" stroke-width="1.2" stroke-dasharray="10 5"/>
        <g id="diamondSpin" style="transform-origin:17px 17px;">
          <polygon points="17,4.5 27,17 17,29.5 7,17" fill="rgba(${normalTheme.accentRgb},0.22)" stroke="rgba(${normalTheme.glowCoreRgb},0.98)" stroke-width="1.5"/>
          <polygon points="17,10.5 22.5,17 17,23.5 11.5,17" fill="rgba(235,253,255,0.96)"/>
        </g>
      </svg>
      <!-- Warn mode: 0.4s pulsing warning triangle + 4 inward-locking corner micro-brackets -->
      <svg id="iconWarn" class="base-box-hide fallback-2d-icon" width="34" height="34" viewBox="0 0 34 34" fill="none" style="display:none;">
        <g id="warnLockBrackets" stroke="rgba(${warnTheme.glowCoreRgb},0.96)" stroke-width="1.5" style="transform-origin:17px 17px;">
          <path d="M 3 10 L 3 3 L 10 3"/>
          <path d="M 24 3 L 31 3 L 31 10"/>
          <path d="M 31 24 L 31 31 L 24 31"/>
          <path d="M 10 31 L 3 31 L 3 24"/>
        </g>
        <g id="warnTri">
          <path d="M 17 7 L 27.5 25.5 L 6.5 25.5 Z" fill="rgba(255,64,86,0.34)" stroke="#ff7486" stroke-width="1.8" stroke-linejoin="round"/>
          <line x1="17" y1="13" x2="17" y2="19.5" stroke="#fff6f2" stroke-width="2.2" stroke-linecap="round"/>
          <circle cx="17" cy="22.6" r="1.35" fill="#fff6f2"/>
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
<canvas id="threeFxCanvas" width="1920" height="1080"></canvas>
<canvas id="fxGlowCanvas" width="1920" height="1080"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
${SHARED_THREE_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const bar = document.getElementById('sysBar');
const frameSvg = document.getElementById('sysFrameSvg');
const scanBeam = document.getElementById('sysScanBeam');
const collapseLine = document.getElementById('sysCollapseLine');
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

const SYS_ZONES = [{ x: 1360, y: 22, w: 520, h: 96 }];
const paintCyanParticles = createHudParticleSystem({
  seed: T.particleSeed + 101,
  density: T.particleDensity * 0.92,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.normalTheme.particleRgb,
  goldRgb: '216, 252, 255',
  zones: SYS_ZONES,
});
const paintWarnParticles = createHudParticleSystem({
  seed: T.particleSeed + 202,
  density: T.particleDensity * 1.05,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.warnTheme.particleRgb,
  goldRgb: '148, 240, 255',
  zones: SYS_ZONES,
});

// Initialize Three.js WebGL 3D Hologram for sys_bar (3D Dual-Shell Octahedron / 3D Crimson Threat Pyramid + Value-Lock Shockwave)
let threeCtx = null;
let sysRig = null;
const threeReady = initThreeHudEngine(threeCanvas, {
  seed: T.particleSeed + 101,
  density: T.particleDensity * 0.95,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.normalTheme.particleRgb,
  altRgb: TIMELINE_CFG.warnTheme.particleRgb,
  zones: SYS_ZONES,
  pass: RENDER_PASS,
}).then(eng => {
  if (!eng) return;
  threeCtx = eng;
  const { THREE, baseGroup, glowGroup, makeHoloFresnelMat, makeHaloBillboard } = eng;
  const normBase = new THREE.Group();
  const normGlow = new THREE.Group();
  const warnBase = new THREE.Group();
  const warnGlow = new THREE.Group();
  baseGroup.add(normBase, warnBase);
  glowGroup.add(normGlow, warnGlow);

  // Normal: nested counter-rotating 3D Octahedron wireframe + Fresnel ice-cyan crystal core + tilted orbital ring
  const octOuterGeo = new THREE.OctahedronGeometry(17.5, 0);
  const octInnerGeo = new THREE.OctahedronGeometry(10.5, 0);
  const octEdgeGeo = new THREE.EdgesGeometry(octOuterGeo);
  const octCoreMatB = makeHoloFresnelMat({ colorA: '#ccfaff', colorB: '#12a8ea', rimColor: '#ffffff', opacity: 0.90, additive: false });
  const octCoreMatG = makeHoloFresnelMat({ colorA: '#8cf4ff', colorB: '#16c8ff', rimColor: '#ffffff', opacity: 0.96, additive: true });
  const octInnerB = new THREE.Mesh(octInnerGeo, octCoreMatB);
  const octWireB = new THREE.LineSegments(octEdgeGeo, new THREE.LineBasicMaterial({ color: 0x9cf8ff, transparent: true, opacity: 0.95 }));
  const octInnerG = new THREE.Mesh(octInnerGeo, octCoreMatG);
  const octWireG = new THREE.LineSegments(octEdgeGeo, new THREE.LineBasicMaterial({ color: 0x62ecff, transparent: true, opacity: 0.92, blending: THREE.AdditiveBlending }));
  const octRing = new THREE.Mesh(new THREE.TorusGeometry(23.5, 0.85, 8, 48), new THREE.MeshBasicMaterial({ color: 0x6cf2ff, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false }));
  const normHalo = makeHaloBillboard(36, '#3ee6ff', 0.62);
  normHalo.position.z = -12;
  normBase.add(octInnerB, octWireB);
  normGlow.add(octInnerG, octWireG, octRing, normHalo);

  // Warn: spinning 3D crimson tactical threat pyramid + glacial-cyan chromatic counter-ring
  const pyrGeo = new THREE.ConeGeometry(15.5, 24, 4);
  pyrGeo.center();
  const pyrEdgeGeo = new THREE.EdgesGeometry(pyrGeo);
  const pyrMatB = makeHoloFresnelMat({ colorA: '#ff96a4', colorB: '#e81e3e', rimColor: '#fff2e8', opacity: 0.92, additive: false });
  const pyrMatG = makeHoloFresnelMat({ colorA: '#ff6478', colorB: '#ff1e42', rimColor: '#ffded8', opacity: 0.98, additive: true });
  const pyrMeshB = new THREE.Mesh(pyrGeo, pyrMatB);
  const pyrWireB = new THREE.LineSegments(pyrEdgeGeo, new THREE.LineBasicMaterial({ color: 0xffd0d6, transparent: true, opacity: 0.96 }));
  const pyrMeshG = new THREE.Mesh(pyrGeo, pyrMatG);
  const pyrWireG = new THREE.LineSegments(pyrEdgeGeo, new THREE.LineBasicMaterial({ color: 0xff546c, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending }));
  const warnRingRed = new THREE.Mesh(new THREE.TorusGeometry(22.5, 1.0, 8, 48), new THREE.MeshBasicMaterial({ color: 0xff445c, transparent: true, opacity: 0.90, blending: THREE.AdditiveBlending, depthWrite: false }));
  const warnRingCyan = new THREE.Mesh(new THREE.TorusGeometry(26.5, 0.65, 8, 48), new THREE.MeshBasicMaterial({ color: 0x56ecff, transparent: true, opacity: 0.68, blending: THREE.AdditiveBlending, depthWrite: false }));
  const warnHalo = makeHaloBillboard(40, '#ff3452', 0.72);
  warnHalo.position.z = -12;
  warnBase.add(pyrMeshB, pyrWireB);
  warnGlow.add(pyrMeshG, pyrWireG, warnRingRed, warnRingCyan, warnHalo);

  // Value-lock expanding 3D shockwave ring (ultra-fine hairline so digits stay 100% crisp)
  const lockRingMat = new THREE.MeshBasicMaterial({ color: 0x9ef8ff, transparent: true, opacity: 0, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
  const lockRing = new THREE.Mesh(new THREE.RingGeometry(24, 25.8, 48), lockRingMat);
  glowGroup.add(lockRing);

  sysRig = {
    normBase, normGlow, warnBase, warnGlow,
    octInnerB, octWireB, octInnerG, octWireG, octCoreMatB, octCoreMatG, octRing,
    pyrMeshB, pyrWireB, pyrMeshG, pyrWireG, pyrMatB, pyrMatG, warnRingRed, warnRingCyan,
    lockRing, lockRingMat,
  };
});

const fontReady = document.fonts.load('700 24px VerifiedNotoSC').then(() => {
  lastLayoutSig = '';
});
window.film = {
  duration: TIMELINE_CFG.duration,
  ready: Promise.all([fontReady, threeReady]),
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t > c.start && t < c.end) { active = c; break; }
    }
    if (!active) {
      bar.style.opacity = '0';
      if (threeCtx) {
        if (sysRig) { sysRig.normBase.visible = sysRig.normGlow.visible = sysRig.warnBase.visible = sysRig.warnGlow.visible = sysRig.lockRing.visible = false; }
        threeCtx.renderFrame(t, 0, []);
      }
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const lc = computeLifecycle(t, active.start, active.end, {
      fps: TIMELINE_CFG.fps,
      scanFrames: T.entryScanFrames,
      glitchAmpPx: T.entryGlitchAmpPx,
      collapseDur: T.collapseDurationSec,
      skipExpand: Boolean(active.skipExpand),
      skipCollapse: Boolean(active.skipCollapse),
    });

    if (!lc.active) {
      bar.style.opacity = '0';
      if (threeCtx) {
        if (sysRig) { sysRig.normBase.visible = sysRig.normGlow.visible = sysRig.warnBase.visible = sysRig.warnGlow.visible = sysRig.lockRing.visible = false; }
        threeCtx.renderFrame(t, 0, []);
      }
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const isWarn = active.variant === 'warn';
    bar.classList.toggle('warn', isWarn);
    iconNormal.style.display = isWarn ? 'none' : 'block';
    iconWarn.style.display = isWarn ? 'block' : 'none';
    codeEl.textContent = active.codeTag || (isWarn ? TIMELINE_CFG.warnCodeTag : TIMELINE_CFG.codeTag);
    txt.textContent = active.text || '';

    // Component micro-icon animation
    if (isWarn) {
      // 0.4s crisp tactical warning pulse + inward locking corner micro-brackets
      const warnPhase = (t % 0.40) / 0.40;
      const triPulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.cos(warnPhase * Math.PI * 2));
      warnTri.style.opacity = triPulse.toFixed(2);
      const lockSc = 0.88 + 0.14 * Math.sin(warnPhase * Math.PI);
      warnLockBrackets.style.transform = \`scale(\${lockSc.toFixed(3)})\`;
    } else {
      diamondSpin.style.transform = \`rotate(\${((t * 58) % 360).toFixed(1)}deg)\`;
    }

    // Value ticker + synchronized energy progress bar + value-lock settle halo
    let lockFlashOp = 0;
    let lockBurstAt = -99;
    if (Number.isFinite(active.fromValue) && Number.isFinite(active.toValue)) {
      const dur = Math.max(0.1, Number(active.animDur ?? (active.end - active.start) * 0.45));
      const rawP = clamp01((t - active.start - 0.10) / dur);
      const p = easeDamped(rawP);
      const cur = Math.round(active.fromValue + (active.toValue - active.fromValue) * p);
      const formatted = \`\${cur}\${active.unit || ''}\`;
      const maxLen = Math.max(
        \`\${Math.round(active.fromValue)}\${active.unit || ''}\`.length,
        \`\${Math.round(active.toValue)}\${active.unit || ''}\`.length,
      );
      valWrap.style.display = 'inline-flex';
      valWrap.style.minWidth = \`\${Math.max(3, maxLen) * 18}px\`;
      valWrap.style.justifyContent = 'flex-end';
      valEl.textContent = formatted;
      valEl.style.display = 'inline';
      valGlowEl.textContent = formatted;
      valGlowEl.style.display = 'inline';

      // Energy progress bar tracks value progression (or danger closeness in warn mode)
      const pct = isWarn ? (28 + p * 68) : (16 + p * 80);
      energyFill.style.width = \`\${pct.toFixed(1)}%\`;
      if (isWarn) {
        energyFill.style.backgroundPosition = \`\${((t * 48) % 28).toFixed(1)}px 0\`;
      }

      // Settle flash when value locks into destination
      lockBurstAt = active.start + 0.10 + dur;
      const dtLock = t - lockBurstAt;
      if (dtLock >= 0 && dtLock <= 0.28) {
        lockFlashOp = Math.sin((dtLock / 0.28) * Math.PI) * 0.94;
      }
      valGlowEl.style.opacity = (0.58 + lockFlashOp * 0.42).toFixed(2);
    } else {
      valWrap.style.display = 'none';
      valEl.textContent = '';
      valEl.style.display = 'none';
      valGlowEl.textContent = '';
      valGlowEl.style.display = 'none';
      energyFill.style.width = (54 + 18 * Math.sin(t * 2.1)).toFixed(1) + '%';
    }

    syncSysFrame(isWarn);
    updateRimSweep(frameSvg, t, isWarn ? T.rimSweepPeriodSec * 0.65 : T.rimSweepPeriodSec, T.rimSweepIntensity, 0.22);

    const floatOmega = (Math.PI * 2) / Math.max(1, T.floatPeriodSec);
    const floatY = Math.sin(t * floatOmega + 0.9) * T.floatAmpPx;

    bar.style.opacity = lc.plateOp.toFixed(3);
    bar.style.clipPath = lc.clip === 'none' ? '' : lc.clip;
    bar.style.transform = \`translate3d(\${(-lc.glitchX).toFixed(2)}px, \${floatY.toFixed(2)}px, 0) rotateY(\${(-T.tiltYDeg).toFixed(2)}deg) rotateX(\${T.tiltXDeg.toFixed(2)}deg) scale(\${lc.scaleX.toFixed(3)}, \${lc.scaleY.toFixed(3)})\`;
    iconSlot.style.opacity = lc.indicatorOp.toFixed(3);
    sysContent.style.opacity = lc.contentOp.toFixed(3);
    sysContent.style.transform = \`translateX(\${lc.contentShiftX.toFixed(1)}px)\`;
    collapseLine.style.opacity = lc.collapseLineOp.toFixed(3);
    collapseLine.style.transform = \`scaleX(\${lc.collapseLineScaleX.toFixed(3)})\`;
    lockFlash.style.opacity = lockFlashOp.toFixed(3);

    if (lc.beamOp > 0.01) {
      scanBeam.style.opacity = lc.beamOp.toFixed(3);
      scanBeam.style.left = \`\${lc.beamPct.toFixed(1)}%\`;
    } else {
      scanBeam.style.opacity = '0';
    }

    const bursts = [];
    const cx = 1860 - bar.offsetWidth * 0.5;
    if (!active.skipExpand) {
      bursts.push({ at: active.start, x: cx, y: 68, seedOffset: isWarn ? 3.2 : 1.1, mul: 1.15 });
    }
    if (lockBurstAt > 0 && t >= lockBurstAt && t <= lockBurstAt + 0.55) {
      bursts.push({
        at: lockBurstAt,
        x: 1815,
        y: 66,
        rgb: isWarn ? '255, 198, 132' : '196, 250, 255',
        seedOffset: 7.4,
        mul: 1.25,
        spreadX: 1.4,
        spreadY: 0.9,
      });
    }
    if (!active.skipCollapse && lc.collapseP > 0.25) {
      bursts.push({ at: lc.collapseBurstAt, x: cx, y: 68, seedOffset: 9.2, mul: 1.25, spreadX: 2.3, spreadY: 0.9, ignoreGlobalAlpha: true });
    }

    if (threeCtx && sysRig) {
      const r = iconSlot.getBoundingClientRect();
      const ix = r.width > 4 ? (r.left + r.width * 0.5) : (1872 - bar.offsetWidth + 55);
      const iy = r.height > 4 ? (r.top + r.height * 0.5) : 66;
      const pos = threeCtx.toWorld(ix, iy, 18);
      const vis = lc.indicatorOp > 0.01;
      const sc = Math.max(0.05, lc.indicatorOp * (0.4 + 0.6 * lc.scaleX));

      sysRig.normBase.visible = vis && !isWarn;
      sysRig.normGlow.visible = vis && !isWarn;
      sysRig.warnBase.visible = vis && isWarn;
      sysRig.warnGlow.visible = vis && isWarn;

      if (vis && !isWarn) {
        sysRig.normBase.position.copy(pos);
        sysRig.normGlow.position.copy(pos);
        sysRig.normBase.scale.setScalar(sc);
        sysRig.normGlow.scale.setScalar(sc);
        sysRig.octWireB.rotation.set(0.45, t * 1.45, 0.2);
        sysRig.octWireG.rotation.copy(sysRig.octWireB.rotation);
        sysRig.octInnerB.rotation.set(-0.35, -t * 2.15, 0.4);
        sysRig.octInnerG.rotation.copy(sysRig.octInnerB.rotation);
        sysRig.octCoreMatB.uniforms.uTime.value = t;
        sysRig.octCoreMatG.uniforms.uTime.value = t;
        sysRig.octRing.rotation.set(1.18, t * 1.3, 0.4);
      } else if (vis && isWarn) {
        const warnPhase = (t % 0.40) / 0.40;
        const wPulse = 0.92 + 0.16 * Math.sin(warnPhase * Math.PI);
        sysRig.warnBase.position.copy(pos);
        sysRig.warnGlow.position.copy(pos);
        sysRig.warnBase.scale.setScalar(sc * wPulse);
        sysRig.warnGlow.scale.setScalar(sc * wPulse);
        sysRig.pyrMeshB.rotation.set(0.22, t * 2.4, 0);
        sysRig.pyrWireB.rotation.copy(sysRig.pyrMeshB.rotation);
        sysRig.pyrMeshG.rotation.copy(sysRig.pyrMeshB.rotation);
        sysRig.pyrWireG.rotation.copy(sysRig.pyrMeshB.rotation);
        sysRig.pyrMatB.uniforms.uTime.value = t;
        sysRig.pyrMatG.uniforms.uTime.value = t;
        sysRig.warnRingRed.rotation.set(1.05, -t * 2.2, 0.3);
        sysRig.warnRingCyan.rotation.set(-0.85, t * 1.7, -0.4);
      }

      const dtLock = lockBurstAt > 0 ? (t - lockBurstAt) : -1;
      if (dtLock >= 0 && dtLock <= 0.34) {
        const lp = dtLock / 0.34;
        sysRig.lockRing.visible = true;
        sysRig.lockRing.position.copy(threeCtx.toWorld(1815, 66, 20));
        sysRig.lockRing.scale.setScalar(1.15 + lp * 2.2);
        sysRig.lockRing.rotation.set(0.55, t * 2.0, 0);
        sysRig.lockRingMat.color.setHex(isWarn ? 0xff7082 : 0x9ef8ff);
        sysRig.lockRingMat.opacity = (1 - lp) * 0.56;
      } else {
        sysRig.lockRing.visible = false;
      }

      threeCtx.renderFrame(t, lc.plateOp, bursts);
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
    } else if (RENDER_PASS !== 'base') {
      const painter = isWarn ? paintWarnParticles : paintCyanParticles;
      painter(fxCtx, t, lc.plateOp, bursts);
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic location / time corner badge with rotating glacial radar reticle & open light-rail.
 */
export function renderLocBadgePage(cfg) {
  const tuning = resolveHudTuning(cfg.tuning);
  const theme = resolveHudTheme(cfg.theme, 'glacial');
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
<link rel="modulepreload" href="vendor/three.module.js">
<style>${buildThemeCssVars(theme, tuning)}${SHARED_STYLE_HEAD}
.loc-stage {
  position: fixed;
  top: 32px;
  left: 48px;
  z-index: 12;
  perspective: var(--hud-persp);
  pointer-events: none;
}
.loc-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 15px;
  min-height: 68px;
  padding: 10px 44px 14px 20px;
  transform-origin: left center;
  opacity: 0;
}
.loc-badge .plate-bg {
  clip-path: polygon(0 0, 100% 0, 100% 100%, 10px 100%, 0 calc(100% - 10px));
  background:
    linear-gradient(118deg, transparent 10%, rgba(190, 248, 255, 0.09) 26%, rgba(210, 252, 255, 0.02) 42%, transparent 56%),
    linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.62) 0%, rgba(${theme.plateMidRgb}, 0.40) 62%, rgba(${theme.plateDeepRgb}, 0.10) 86%, transparent 100%);
  box-shadow: none;
  mask-image: linear-gradient(90deg, #000 0%, #000 68%, transparent 100%);
  -webkit-mask-image: linear-gradient(90deg, #000 0%, #000 68%, transparent 100%);
}
.loc-reticle-slot {
  position: relative; width: 38px; height: 38px;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.loc-reticle-glow {
  position: absolute; inset: -8px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--glow-core-rgb), 0.78) 0%, rgba(var(--glow-outer-rgb), 0.28) 50%, transparent 74%);
  pointer-events: none;
}
.loc-copy { display: inline-flex; flex-direction: column; gap: 2px; }
.loc-text {
  color: rgba(244, 253, 255, var(--hud-primary-alpha)); font-size: 26px; font-weight: 800;
  letter-spacing: 0.08em; line-height: 1.14;
  text-shadow:
    calc(var(--hud-chroma-px) * -0.95) 0 0 rgba(var(--chroma-red-rgb), 0.34),
    calc(var(--hud-chroma-px) * 0.95) 0 0 rgba(var(--chroma-blue-rgb), 0.44),
    0 0 14px rgba(var(--glow-outer-rgb), 0.36),
    0 2px 8px rgba(0, 8, 16, 0.96);
}
</style>
</head>
<body>
<div class="loc-stage">
  <div id="locBadge" class="loc-badge holo-plate-surface">
    <div class="plate-bg abs-layer base-only"></div>
    <svg id="locFrameSvg" class="plate-frame-svg abs-layer" fill="none"></svg>
    <div id="locScanBeam" class="scan-beam abs-layer glow-only"></div>
    <div id="locCollapseLine" class="collapse-line abs-layer glow-only"></div>
    <span id="locReticleSlot" class="loc-reticle-slot">
      <span class="loc-reticle-glow glow-only"></span>
      <svg class="base-box-hide fallback-2d-icon" width="38" height="38" viewBox="0 0 38 38" fill="none">
        <g id="reticleOuter" style="transform-origin:19px 19px;">
          <circle cx="19" cy="19" r="15.5" stroke="rgba(${theme.accentRgb},0.78)" stroke-width="1.3" stroke-dasharray="14 6 4 6"/>
        </g>
        <g id="reticleInner" style="transform-origin:19px 19px;">
          <path d="M 19 8 A 11 11 0 0 1 30 19" stroke="rgba(${theme.signalRgb},0.96)" stroke-width="2.1" stroke-linecap="round"/>
          <path d="M 19 30 A 11 11 0 0 1 8 19" stroke="rgba(${theme.glowCoreRgb},0.70)" stroke-width="1.3" stroke-linecap="round"/>
        </g>
        <line x1="19" y1="11.5" x2="19" y2="15" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <line x1="19" y1="23" x2="19" y2="26.5" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <line x1="11.5" y1="19" x2="15" y2="19" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <line x1="23" y1="19" x2="26.5" y2="19" stroke="rgba(${theme.glowCoreRgb},0.90)" stroke-width="1.15"/>
        <circle id="reticleCore" cx="19" cy="19" r="2.4" fill="#eefdff"/>
      </svg>
    </span>
    <span id="locCopy" class="loc-copy">
      <span id="locSub" class="micro-tag base-only"></span>
      <span id="locText" class="loc-text base-text-hide"></span>
    </span>
  </div>
</div>
<canvas id="threeFxCanvas" width="1920" height="1080"></canvas>
<canvas id="fxGlowCanvas" width="1920" height="1080"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
${SHARED_THREE_JS}
const TIMELINE_CFG = ${safeJson(data)};
const T = TIMELINE_CFG.tuning;
const TH = TIMELINE_CFG.theme;
const badge = document.getElementById('locBadge');
const frameSvg = document.getElementById('locFrameSvg');
const scanBeam = document.getElementById('locScanBeam');
const collapseLine = document.getElementById('locCollapseLine');
const reticleSlot = document.getElementById('locReticleSlot');
const reticleOuter = document.getElementById('reticleOuter');
const reticleInner = document.getElementById('reticleInner');
const reticleCore = document.getElementById('reticleCore');
const locCopy = document.getElementById('locCopy');
const locSub = document.getElementById('locSub');
const locText = document.getElementById('locText');
const fxCtx = document.getElementById('fxGlowCanvas').getContext('2d');
const threeCanvas = document.getElementById('threeFxCanvas');

let lastLayoutSig = '';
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
}

const LOC_ZONES = [{ x: 42, y: 22, w: 540, h: 94 }];
const paintParticles = createHudParticleSystem({
  seed: T.particleSeed + 303,
  density: T.particleDensity * 0.90,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  goldRgb: '216, 252, 255',
  zones: LOC_ZONES,
});

// Initialize Three.js WebGL 3D Geodesic Wireframe Radar Globe + Tilted Equatorial Orbit + Sonar Wave
let threeCtx = null;
let locRig = null;
const threeReady = initThreeHudEngine(threeCanvas, {
  seed: T.particleSeed + 303,
  density: T.particleDensity * 0.92,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  altRgb: '104, 246, 224',
  zones: LOC_ZONES,
  pass: RENDER_PASS,
}).then(eng => {
  if (!eng) return;
  threeCtx = eng;
  const { THREE, baseGroup, glowGroup, makeHoloFresnelMat, makeHaloBillboard } = eng;
  const globeBase = new THREE.Group();
  const globeGlow = new THREE.Group();
  baseGroup.add(globeBase);
  glowGroup.add(globeGlow);

  const icoGeo = new THREE.IcosahedronGeometry(16.5, 1);
  const icoEdges = new THREE.EdgesGeometry(icoGeo);
  const coreGeo = new THREE.OctahedronGeometry(6.8, 0);
  const coreMatB = makeHoloFresnelMat({ colorA: '#dcfcff', colorB: '#1ec4f4', rimColor: '#ffffff', opacity: 0.90, additive: false });
  const coreMatG = makeHoloFresnelMat({ colorA: '#94f8ff', colorB: '#12d2ff', rimColor: '#ffffff', opacity: 0.96, additive: true });

  const wireB = new THREE.LineSegments(icoEdges, new THREE.LineBasicMaterial({ color: 0x8ef4ff, transparent: true, opacity: 0.88 }));
  const coreB = new THREE.Mesh(coreGeo, coreMatB);
  const wireG = new THREE.LineSegments(icoEdges, new THREE.LineBasicMaterial({ color: 0x52e8ff, transparent: true, opacity: 0.90, blending: THREE.AdditiveBlending }));
  const coreG = new THREE.Mesh(coreGeo, coreMatG);
  const orbitRing = new THREE.Mesh(new THREE.TorusGeometry(23.5, 0.85, 8, 56), new THREE.MeshBasicMaterial({ color: 0x58f8d8, transparent: true, opacity: 0.88, blending: THREE.AdditiveBlending, depthWrite: false }));
  const sonarMat = new THREE.MeshBasicMaterial({ color: 0x9cf8ff, transparent: true, opacity: 0.72, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false });
  const sonarRing = new THREE.Mesh(new THREE.RingGeometry(15, 17.5, 48), sonarMat);
  const halo = makeHaloBillboard(36, '#3ee6ff', 0.58);
  halo.position.z = -12;

  globeBase.add(wireB, coreB);
  globeGlow.add(wireG, coreG, orbitRing, sonarRing, halo);
  locRig = { globeBase, globeGlow, wireB, coreB, wireG, coreG, coreMatB, coreMatG, orbitRing, sonarRing, sonarMat };
});

const fontReady = document.fonts.load('700 25px VerifiedNotoSC').then(() => {
  lastLayoutSig = '';
  syncLocFrame();
});
window.film = {
  duration: TIMELINE_CFG.duration,
  ready: Promise.all([fontReady, threeReady]),
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t > c.start && t < c.end) { active = c; break; }
    }
    if (!active) {
      badge.style.opacity = '0';
      if (threeCtx) {
        if (locRig) { locRig.globeBase.visible = locRig.globeGlow.visible = false; }
        threeCtx.renderFrame(t, 0, []);
      }
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const lc = computeLifecycle(t, active.start, active.end, {
      fps: TIMELINE_CFG.fps,
      scanFrames: T.entryScanFrames,
      glitchAmpPx: T.entryGlitchAmpPx,
      collapseDur: T.collapseDurationSec,
      skipExpand: Boolean(active.skipExpand),
      skipCollapse: Boolean(active.skipCollapse),
    });

    if (!lc.active) {
      badge.style.opacity = '0';
      if (threeCtx) {
        if (locRig) { locRig.globeBase.visible = locRig.globeGlow.visible = false; }
        threeCtx.renderFrame(t, 0, []);
      }
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const coordTick = String(Math.floor((t * 17) % 90) + 10);
    locSub.textContent = \`\${active.subLabel || TIMELINE_CFG.subLabel} · N64.\${coordTick}\`;
    locText.textContent = active.text || '';
    syncLocFrame();
    updateRimSweep(frameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.65);

    // Continuously rotating tactical radar reticle
    reticleOuter.style.transform = \`rotate(\${((t * 42) % 360).toFixed(1)}deg)\`;
    reticleInner.style.transform = \`rotate(\${((-(t * 78)) % 360).toFixed(1)}deg)\`;
    reticleCore.style.opacity = (0.65 + 0.35 * Math.sin(t * 5.8)).toFixed(2);

    const floatOmega = (Math.PI * 2) / Math.max(1, T.floatPeriodSec);
    const floatY = Math.sin(t * floatOmega + 0.4) * T.floatAmpPx;

    badge.style.opacity = lc.plateOp.toFixed(3);
    badge.style.clipPath = lc.clip === 'none' ? '' : lc.clip;
    badge.style.transform = \`translate3d(\${lc.glitchX.toFixed(2)}px, \${floatY.toFixed(2)}px, 0) rotateY(\${T.tiltYDeg.toFixed(2)}deg) rotateX(\${T.tiltXDeg.toFixed(2)}deg) scale(\${lc.scaleX.toFixed(3)}, \${lc.scaleY.toFixed(3)})\`;
    reticleSlot.style.opacity = lc.indicatorOp.toFixed(3);
    locCopy.style.opacity = lc.contentOp.toFixed(3);
    locCopy.style.transform = \`translateX(\${(-lc.contentShiftX).toFixed(1)}px)\`;
    collapseLine.style.opacity = lc.collapseLineOp.toFixed(3);
    collapseLine.style.transform = \`scaleX(\${lc.collapseLineScaleX.toFixed(3)})\`;

    if (lc.beamOp > 0.01) {
      scanBeam.style.opacity = lc.beamOp.toFixed(3);
      scanBeam.style.left = \`\${lc.beamPct.toFixed(1)}%\`;
    } else {
      scanBeam.style.opacity = '0';
    }

    const bursts = [];
    const cx = 50 + badge.offsetWidth * 0.48;
    if (!active.skipExpand) {
      bursts.push({ at: active.start, x: cx, y: 68, seedOffset: 0.8, mul: 1.05 });
    }
    if (!active.skipCollapse && lc.collapseP > 0.25) {
      bursts.push({ at: lc.collapseBurstAt, x: cx, y: 68, seedOffset: 6.1, mul: 1.20, spreadX: 2.3, spreadY: 0.9, ignoreGlobalAlpha: true });
    }

    if (threeCtx && locRig) {
      const r = reticleSlot.getBoundingClientRect();
      const rx = r.width > 4 ? (r.left + r.width * 0.5) : 88;
      const ry = r.height > 4 ? (r.top + r.height * 0.5) : 66;
      const pos = threeCtx.toWorld(rx, ry, 18);
      const vis = lc.indicatorOp > 0.01;
      const sc = Math.max(0.05, lc.indicatorOp * (0.4 + 0.6 * lc.scaleX));
      locRig.globeBase.visible = vis;
      locRig.globeGlow.visible = vis;
      if (vis) {
        locRig.globeBase.position.copy(pos);
        locRig.globeGlow.position.copy(pos);
        locRig.globeBase.scale.setScalar(sc);
        locRig.globeGlow.scale.setScalar(sc);
        locRig.wireB.rotation.set(0.41, t * 1.15, 0.22);
        locRig.wireG.rotation.copy(locRig.wireB.rotation);
        locRig.coreB.rotation.set(-0.35, -t * 2.1, 0.3);
        locRig.coreG.rotation.copy(locRig.coreB.rotation);
        locRig.coreMatB.uniforms.uTime.value = t;
        locRig.coreMatG.uniforms.uTime.value = t;
        locRig.orbitRing.rotation.set(1.12, -t * 1.55, 0.38);
        const sp = (t % 1.2) / 1.2;
        locRig.sonarRing.scale.setScalar(0.85 + sp * 1.35);
        locRig.sonarRing.rotation.set(0.55, 0, t * 0.8);
        locRig.sonarMat.opacity = (1 - sp) * 0.72 * lc.indicatorOp;
      }
      threeCtx.renderFrame(t, lc.plateOp, bursts);
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
    } else if (RENDER_PASS !== 'base') {
      paintParticles(fxCtx, t, lc.plateOp, bursts);
    }
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic 2.5D static-image Ken Burns + glacial optical bokeh particle salvage overlay.
 */
export function renderParallax25dPage(cfg) {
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
  <canvas id="threeFxCanvas" width="1920" height="1080"></canvas>
  <canvas id="dust" width="1920" height="1080"></canvas>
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
    x0: rng() * 1920,
    y0: rng() * 1080,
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
  zones: [{ x: 0, y: 0, w: 1920, h: 1080 }],
  pass: 'combined',
}).then(eng => { threeCtx = eng; });

window.film = {
  duration: TIMELINE_CFG.duration,
  ready: threeReady,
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
      ctx.clearRect(0, 0, 1920, 1080);
    } else {
      ctx.clearRect(0, 0, 1920, 1080);
      if (active.particles !== false && T.glowIntensity > 0) {
        ctx.save();
        ctx.globalCompositeOperation = 'lighter';
        for (const m of MOTES) {
          const x = ((m.x0 + m.vx * t + Math.sin(t * m.swayFreq + m.phase) * m.swayAmp) % 1920 + 1920) % 1920;
          const y = ((m.y0 + m.vy * t) % 1080 + 1080) % 1080;
          const shimmer = 0.62 + 0.38 * Math.sin(t * 2.1 + m.phase);
          const edgeY = Math.min(1, Math.min(y, 1080 - y) / 80);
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
