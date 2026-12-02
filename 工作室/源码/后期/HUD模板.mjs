import fs from 'node:fs';
import path from 'node:path';

/**
 * 电影级战术全息 HUD v3 顶部可调常量（默认：电影级战术全息档）
 * 修改本常量全局生效，也可在单条 overlay JSON 中传 `tuning: { ... }` 局部覆盖。
 */
export const HUD_OPTICAL_TUNING = Object.freeze({
  // 1. 光影与底板材质
  glowIntensity: 1.45,      // 双层光学辉光强度倍率（0 = 关闭，1.45 = 电影级饱满全息光感）
  backdropBlurPx: 14,       // 毛玻璃模糊半径 px（CSS 与 FFmpeg 合流 gblur 同步换算）
  noiseOpacity: 0.042,      // 微噪点纹理透明度（推荐 0.03~0.05）
  scanlineOpacity: 0.046,   // 细密扫描线透明度（推荐 0.03~0.05）
  gridOpacity: 0.09,        // 面板内部 20px 科幻战术微网格透明度（消除极简卡片感）
  plateBgAlpha: 0.54,       // 深色半透明底板不透明度（压住复杂 3D 背景同时保留折射透光）
  edgeHairlineAlpha: 0.94,  // 极细亮边核心不透明度

  // 2. 光学融合与空间感
  perspectivePx: 1200,      // 3D 透视景深（px）
  tiltYDeg: 5.5,            // 左右顶栏对称内倾角（度，强化弧面全息视窗包裹感）
  tiltXDeg: 2.0,            // 轻微俯仰倾角（度）
  danmakuTiltYDeg: 0.0,     // 弹幕区倾角（默认 0° 保手机端小字锐利清晰）
  floatAmpPx: 2.0,          // 正弦呼吸悬浮幅度（px）
  floatPeriodSec: 5.4,      // 正弦呼吸悬浮周期（秒）
  chromaOffsetPx: 0.85,     // 核心边框与主标题红蓝光学色散偏移（0.5px~1px）

  // 3. 排版与视觉层级
  primaryInkAlpha: 0.99,    // 主数值 / 关键结论高亮不透明度（95%~100%）
  secondaryInkAlpha: 0.46,  // 次级参数 / 装饰编号 / 刻度压暗透明度（35%~50%）

  // 4. 动效编排与确定性粒子（纯时间 t + 固定种子无状态计算）
  entryScanFrames: 5,       // 入场扫描展开帧数（按 24fps ≈ 0.21s，零白闪安全）
  entryGlitchAmpPx: 3.6,    // 入场前几帧克制微抖位移（px）
  rimSweepPeriodSec: 3.2,   // 细轮廓边缘游走扫光周期（秒）
  rimSweepIntensity: 0.92,  // 边缘游走扫光强度
  collapseDurationSec: 0.34,// 四步同频坍缩退场总时长（秒）
  particleDensity: 1.35,    // 粒子密度倍率（边框溢出 + 入场/退场微爆 + 上浮微光尘埃）
  particleSeed: 20261202,   // 固定随机种子（确保 frame(t) 100% 确定性）
  parallaxMoteCount: 42,    // 2.5D 静帧补救层散景尘埃基数
  showLikesDefault: true,   // 公播直播右下角全息水晶点赞核心默认开关（可用 showLikes 覆盖）
});

/**
 * 内置配色主题表（100% 兼容旧版 variant / cls / voiceVip，同时支持 cfg.theme 预设名或自定义色板）
 */
export const HUD_THEMES = Object.freeze({
  cyan: Object.freeze({
    plateTopRgb: '7, 22, 36',
    plateMidRgb: '4, 13, 24',
    plateDeepRgb: '2, 9, 18',
    accentHex: '#5ce6ff',
    accentRgb: '92, 230, 255',
    glowCoreRgb: '158, 246, 255',
    glowOuterRgb: '20, 174, 244',
    secondaryRgb: '158, 212, 232',
    highlightHex: '#ffe284',
    highlightRgb: '255, 226, 132',
    chromaRedRgb: '255, 72, 108',
    chromaBlueRgb: '52, 232, 255',
    signalRgb: '64, 245, 194',
    particleRgb: '174, 240, 255',
  }),
  gold: Object.freeze({
    plateTopRgb: '28, 19, 7',
    plateMidRgb: '17, 11, 4',
    plateDeepRgb: '11, 7, 3',
    accentHex: '#ffd978',
    accentRgb: '255, 217, 120',
    glowCoreRgb: '255, 238, 180',
    glowOuterRgb: '238, 158, 42',
    secondaryRgb: '228, 204, 158',
    highlightHex: '#fff5d4',
    highlightRgb: '255, 245, 212',
    chromaRedRgb: '255, 96, 80',
    chromaBlueRgb: '92, 220, 255',
    signalRgb: '255, 212, 102',
    particleRgb: '255, 226, 146',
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
    particleRgb: '255, 206, 128',
  }),
  crimson: Object.freeze({
    plateTopRgb: '34, 9, 14',
    plateMidRgb: '21, 6, 10',
    plateDeepRgb: '14, 4, 7',
    accentHex: '#ff645c',
    accentRgb: '255, 100, 92',
    glowCoreRgb: '255, 160, 146',
    glowOuterRgb: '238, 42, 34',
    secondaryRgb: '232, 168, 164',
    highlightHex: '#ffd994',
    highlightRgb: '255, 217, 148',
    chromaRedRgb: '255, 56, 82',
    chromaBlueRgb: '78, 212, 255',
    signalRgb: '255, 88, 78',
    particleRgb: '255, 164, 148',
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

/* Dedicated .plate-bg holds glass + scanlines + 20px tactical micro-grid + fractal noise
   so outer .plate-frame-svg double-layer bloom is NEVER clipped! */
.holo-plate-surface {
  position: relative;
}
.plate-bg {
  position: absolute;
  inset: 0;
  pointer-events: none;
  z-index: 0;
  background:
    linear-gradient(126deg, rgba(var(--glow-core-rgb), 0.11) 0%, transparent 34%, transparent 72%, rgba(var(--glow-outer-rgb), 0.10) 100%),
    linear-gradient(142deg, var(--plate-top) 0%, var(--plate-mid) 56%, var(--plate-deep) 100%);
  backdrop-filter: blur(var(--hud-blur)) saturate(118%);
  -webkit-backdrop-filter: blur(var(--hud-blur)) saturate(118%);
  clip-path: polygon(14px 0, calc(100% - 14px) 0, 100% 14px, 100% calc(100% - 14px), calc(100% - 14px) 100%, 14px 100%, 0 calc(100% - 14px), 0 14px);
  box-shadow: inset 0 1px 0 rgba(var(--glow-core-rgb), 0.30), inset 0 -1px 0 rgba(0, 0, 0, 0.42);
}
.plate-bg::before {
  content: "";
  position: absolute;
  inset: 0;
  pointer-events: none;
  background-image:
    repeating-linear-gradient(
      to bottom,
      transparent 0px,
      transparent 2px,
      rgba(220, 246, 255, var(--hud-scanline-op)) 2px,
      rgba(220, 246, 255, var(--hud-scanline-op)) 3px
    ),
    linear-gradient(to right, rgba(var(--accent-rgb), var(--hud-grid-op)) 1px, transparent 1px),
    linear-gradient(to bottom, rgba(var(--accent-rgb), var(--hud-grid-op)) 1px, transparent 1px);
  background-size: 100% 3px, 20px 20px, 20px 20px;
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
  inset: -24px;
  width: calc(100% + 48px);
  height: calc(100% + 48px);
  pointer-events: none;
  overflow: visible;
  z-index: 4;
}
.scan-beam {
  position: absolute;
  top: -10px;
  bottom: -10px;
  width: 34px;
  pointer-events: none;
  opacity: 0;
  z-index: 6;
  background: linear-gradient(90deg, transparent 0%, rgba(var(--glow-outer-rgb), 0.44) 42%, rgba(var(--glow-core-rgb), 0.88) 76%, transparent 100%);
  filter: blur(2.6px);
}
.collapse-line {
  position: absolute;
  left: 6%;
  right: 6%;
  top: 50%;
  height: 2px;
  margin-top: -1px;
  pointer-events: none;
  opacity: 0;
  z-index: 7;
  background: linear-gradient(90deg, transparent 0%, rgba(var(--glow-outer-rgb), 0.85) 22%, rgba(240, 252, 255, 0.96) 50%, rgba(var(--glow-outer-rgb), 0.85) 78%, transparent 100%);
  box-shadow: 0 0 12px rgba(var(--glow-core-rgb), 0.92);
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

// Build pixel-exact 45-deg double-layer tactical chamfered SVG frame + animated rim sweep + corner nodes
function syncChamferFrame(plateEl, svgEl, opts) {
  if (!plateEl || !svgEl) return;
  const w = Math.max(64, Math.round(plateEl.offsetWidth));
  const h = Math.max(36, Math.round(plateEl.offsetHeight));
  const pad = 24;
  const c = opts.chamfer ?? 14;
  const ci = Math.max(6, c - 4);
  const ca = opts.chromaPx ?? 0.85;
  const g = Math.max(0, opts.glowIntensity ?? 1.45);
  const edgeOp = opts.edgeOp ?? 0.94;
  const secOp = opts.secOp ?? 0.46;
  const id = opts.id || 'pf';
  const accentRgb = opts.accentRgb || '92, 230, 255';
  const glowCoreRgb = opts.glowCoreRgb || '158, 246, 255';
  const glowOuterRgb = opts.glowOuterRgb || '20, 174, 244';
  const redRgb = opts.chromaRedRgb || '255, 72, 108';
  const blueRgb = opts.chromaBlueRgb || '52, 232, 255';
  const secRgb = opts.secondaryRgb || '158, 212, 232';

  const outerPts = (dx = 0, dy = 0) => [
    \`\${pad + c + dx},\${pad + 0.5 + dy}\`,
    \`\${pad + w - c + dx},\${pad + 0.5 + dy}\`,
    \`\${pad + w - 0.5 + dx},\${pad + c + dy}\`,
    \`\${pad + w - 0.5 + dx},\${pad + h - c + dy}\`,
    \`\${pad + w - c + dx},\${pad + h - 0.5 + dy}\`,
    \`\${pad + c + dx},\${pad + h - 0.5 + dy}\`,
    \`\${pad + 0.5 + dx},\${pad + h - c + dy}\`,
    \`\${pad + 0.5 + dx},\${pad + c + dy}\`,
  ].join(' ');

  const ins = 4.5;
  const innerPts = [
    \`\${pad + ins + ci},\${pad + ins}\`,
    \`\${pad + w - ins - ci},\${pad + ins}\`,
    \`\${pad + w - ins},\${pad + ins + ci}\`,
    \`\${pad + w - ins},\${pad + h - ins - ci}\`,
    \`\${pad + w - ins - ci},\${pad + h - ins}\`,
    \`\${pad + ins + ci},\${pad + h - ins}\`,
    \`\${pad + ins},\${pad + h - ins - ci}\`,
    \`\${pad + ins},\${pad + ins + ci}\`,
  ].join(' ');

  svgEl.setAttribute('viewBox', \`0 0 \${w + pad * 2} \${h + pad * 2}\`);

  // Stepped tactical micro-calibration ruler ticks along bottom & top
  let ticks = '';
  const tickCount = Math.min(10, Math.max(4, Math.floor((w - 90) / 42)));
  for (let i = 0; i < tickCount; i++) {
    const tx = pad + 32 + i * 7;
    const th = i % 3 === 0 ? 4.8 : 2.6;
    ticks += \`<line x1="\${tx}" y1="\${pad + h - th - 1.2}" x2="\${tx}" y2="\${pad + h - 1.2}" stroke="rgba(\${secRgb},\${(secOp * 0.92).toFixed(2)})" stroke-width="1"/>\`;
  }
  const topBarLen = Math.min(72, Math.max(28, Math.round(w * 0.18)));
  const botBarLen = Math.min(54, Math.max(22, Math.round(w * 0.13)));

  // Corner specular nodes (4 corners)
  const cornerNodes = [
    [pad + c, pad + 0.5],
    [pad + w - c, pad + 0.5],
    [pad + w - c, pad + h - 0.5],
    [pad + c, pad + h - 0.5],
  ];
  const nodesGlowSvg = cornerNodes.map(([cx, cy]) =>
    \`<circle cx="\${cx}" cy="\${cy}" r="3.4" fill="rgba(\${glowCoreRgb},\${Math.min(0.95, 0.72 * g).toFixed(2)})" filter="url(#\${id}_near)"/>\`
  ).join('');
  const nodesBaseSvg = cornerNodes.map(([cx, cy]) =>
    \`<circle cx="\${cx}" cy="\${cy}" r="1.7" fill="rgba(244,253,255,0.96)"/>\`
  ).join('');

  // Armored L-brackets at all 4 chamfer corners
  const arm = 16;
  const cornerBracketsPath = [
    \`M \${pad + 0.5} \${pad + c + arm} L \${pad + 0.5} \${pad + c} L \${pad + c} \${pad + 0.5} L \${pad + c + arm + 4} \${pad + 0.5}\`,
    \`M \${pad + w - c - arm - 4} \${pad + 0.5} L \${pad + w - c} \${pad + 0.5} L \${pad + w - 0.5} \${pad + c} L \${pad + w - 0.5} \${pad + c + arm}\`,
    \`M \${pad + w - 0.5} \${pad + h - c - arm} L \${pad + w - 0.5} \${pad + h - c} L \${pad + w - c} \${pad + h - 0.5} L \${pad + w - c - arm - 4} \${pad + h - 0.5}\`,
    \`M \${pad + c + arm + 4} \${pad + h - 0.5} L \${pad + c} \${pad + h - 0.5} L \${pad + 0.5} \${pad + h - c} L \${pad + 0.5} \${pad + h - c - arm}\`,
  ].join(' ');

  const nearOp = Math.min(0.92, 0.58 * g).toFixed(3);
  const farOp = Math.min(0.68, 0.34 * g).toFixed(3);

  svgEl.innerHTML = \`
    <defs>
      <linearGradient id="\${id}_rim" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="rgba(\${glowCoreRgb},\${edgeOp})"/>
        <stop offset="26%" stop-color="rgba(\${accentRgb},\${(edgeOp * 0.62).toFixed(2)})"/>
        <stop offset="70%" stop-color="rgba(\${accentRgb},\${(edgeOp * 0.44).toFixed(2)})"/>
        <stop offset="100%" stop-color="rgba(\${glowCoreRgb},\${(edgeOp * 0.90).toFixed(2)})"/>
      </linearGradient>
      <filter id="\${id}_near" x="-35%" y="-45%" width="170%" height="190%">
        <feGaussianBlur stdDeviation="2.4"/>
      </filter>
      <filter id="\${id}_far" x="-45%" y="-65%" width="190%" height="230%">
        <feGaussianBlur stdDeviation="11.0"/>
      </filter>
    </defs>
    <!-- Dual-layer additive optical bloom + animated rim specular sweep + corner glow nodes -->
    <g class="glow-only">
      <polygon points="\${outerPts()}" fill="none" stroke="rgba(\${glowOuterRgb},\${farOp})" stroke-width="5.2" filter="url(#\${id}_far)"/>
      <polygon points="\${outerPts()}" fill="none" stroke="rgba(\${glowCoreRgb},\${nearOp})" stroke-width="2.0" filter="url(#\${id}_near)"/>
      <path d="\${cornerBracketsPath}" fill="none" stroke="rgba(\${glowCoreRgb},\${Math.min(0.95, 0.72 * g).toFixed(2)})" stroke-width="2.6" filter="url(#\${id}_near)"/>
      <polygon points="\${outerPts(-ca, 0)}" fill="none" stroke="rgba(\${redRgb},\${Math.min(0.55, 0.34 * g).toFixed(3)})" stroke-width="1.05"/>
      <polygon points="\${outerPts(ca, 0)}" fill="none" stroke="rgba(\${blueRgb},\${Math.min(0.62, 0.40 * g).toFixed(3)})" stroke-width="1.05"/>
      <polygon class="rim-sweep-glow" points="\${outerPts()}" pathLength="100" fill="none" stroke="rgba(232,252,255,\${Math.min(0.96, 0.78 * g).toFixed(2)})" stroke-width="3.2" stroke-dasharray="15 85" stroke-dashoffset="0" stroke-linecap="round" filter="url(#\${id}_near)"/>
      <line x1="\${pad + c + 12}" y1="\${pad + 0.5}" x2="\${pad + c + 12 + topBarLen}" y2="\${pad + 0.5}" stroke="rgba(\${glowCoreRgb},\${Math.min(0.98, 0.88 * g).toFixed(2)})" stroke-width="2.4" filter="url(#\${id}_near)"/>
      \${nodesGlowSvg}
    </g>
    <!-- Crisp double-layer tactical frame + armored brackets + micro-ticks + specular sweep core -->
    <g class="base-only">
      <polygon points="\${outerPts(-ca * 0.85, 0)}" fill="none" stroke="rgba(\${redRgb},0.28)" stroke-width="0.85"/>
      <polygon points="\${outerPts(ca * 0.85, 0)}" fill="none" stroke="rgba(\${blueRgb},0.32)" stroke-width="0.85"/>
      <polygon points="\${outerPts()}" fill="none" stroke="url(#\${id}_rim)" stroke-width="1.2"/>
      <polygon points="\${innerPts}" fill="none" stroke="rgba(\${accentRgb},0.26)" stroke-width="0.75" stroke-dasharray="18 5 6 5"/>
      <path d="\${cornerBracketsPath}" fill="none" stroke="rgba(\${glowCoreRgb},0.96)" stroke-width="2.2" stroke-linecap="square"/>
      <polygon class="rim-sweep-core" points="\${outerPts()}" pathLength="100" fill="none" stroke="rgba(244,253,255,0.88)" stroke-width="1.5" stroke-dasharray="14 86" stroke-dashoffset="0" stroke-linecap="round"/>
      <!-- Stepped tactical top/bottom armor accent tabs -->
      <path d="M \${pad + c + 16} \${pad + 0.5} L \${pad + c + 16 + topBarLen} \${pad + 0.5} L \${pad + c + 12 + topBarLen} \${pad + 3.8} L \${pad + c + 20} \${pad + 3.8} Z" fill="rgba(\${glowCoreRgb},0.48)"/>
      <path d="M \${pad + w - c - 16 - botBarLen} \${pad + h - 0.5} L \${pad + w - c - 16} \${pad + h - 0.5} L \${pad + w - c - 20} \${pad + h - 3.6} L \${pad + w - c - 12 - botBarLen} \${pad + h - 3.6} Z" fill="rgba(\${accentRgb},0.42)"/>
      \${ticks}
      \${nodesBaseSvg}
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
  const ambientCount = Math.round(16 * d);
  const edgeCount = Math.round(12 * d);

  const ambient = Array.from({ length: ambientCount }, () => {
    const z = zones[Math.floor(rng() * zones.length)] || { x: 40, y: 20, w: 460, h: 110 };
    return {
      zx: z.x, zy: z.y, zw: z.w, zh: z.h,
      u: rng(), v: rng(),
      vy: 11 + rng() * 15,
      swayAmp: 3.5 + rng() * 7.5,
      swayFreq: 0.65 + rng() * 1.25,
      phase: rng() * Math.PI * 2,
      r: 1.0 + rng() * 1.5,
      a: Math.min(0.68, (0.24 + rng() * 0.26) * g),
      isGold: rng() < 0.20,
    };
  });

  const edgeBleed = Array.from({ length: edgeCount }, () => {
    const z = zones[Math.floor(rng() * zones.length)] || { x: 40, y: 20, w: 460, h: 110 };
    const side = Math.floor(rng() * 4);
    return {
      zx: z.x, zy: z.y, zw: z.w, zh: z.h,
      side,
      pos: rng(),
      life: 1.3 + rng() * 1.5,
      phase: rng() * 3.0,
      drift: 12 + rng() * 18,
      r: 0.9 + rng() * 1.25,
      a: Math.min(0.72, (0.28 + rng() * 0.28) * g),
    };
  });

  const burstTemplates = Array.from({ length: 14 }, () => ({
    angle: rng() * Math.PI * 2,
    speed: 55 + rng() * 115,
    r: 1.0 + rng() * 1.55,
    a: Math.min(0.92, (0.50 + rng() * 0.36) * g),
    life: 0.30 + rng() * 0.22,
  }));

  return function paint(ctx, t, globalAlpha, bursts = []) {
    ctx.clearRect(0, 0, 1920, 1080);
    if (d <= 0 || g <= 0 || (globalAlpha <= 0.005 && bursts.length === 0)) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';

    if (globalAlpha > 0.005) {
      for (const m of ambient) {
        const spanH = m.zh + 72;
        const yRel = ((m.v * spanH - t * m.vy) % spanH + spanH) % spanH;
        const x = m.zx + m.u * m.zw + Math.sin(t * m.swayFreq + m.phase) * m.swayAmp;
        const y = m.zy - 28 + yRel;
        const edgeFade = Math.sin(clamp01(yRel / spanH) * Math.PI);
        const twinkle = 0.62 + 0.38 * Math.sin(t * 2.9 + m.phase);
        drawOpticalMote(ctx, x, y, m.r, m.isGold ? goldRgb : rgb, m.a * edgeFade * twinkle * globalAlpha);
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
        const fade = Math.sin(p * Math.PI) * (1 - p * 0.42);
        drawOpticalMote(ctx, x, y, e.r * (1 - p * 0.35), rgb, e.a * fade * globalAlpha);
      }
    }

    const burstLimit = Math.max(5, Math.min(burstTemplates.length, Math.round(9 * d)));
    for (const b of bursts) {
      const dt = t - b.at;
      if (dt < 0 || dt > 0.60) continue;
      const bRgb = b.rgb || rgb;
      const bMul = b.mul ?? 1;
      const spreadX = b.spreadX ?? 1.5;
      const spreadY = b.spreadY ?? 0.72;
      const baseAlpha = b.ignoreGlobalAlpha ? 1 : Math.max(globalAlpha, 0.35);
      for (let i = 0; i < burstLimit; i++) {
        const sp = burstTemplates[i];
        if (dt > sp.life) continue;
        const p = dt / sp.life;
        const travel = sp.speed * (1 - Math.exp(-7.0 * dt)) / 7.0;
        const x = b.x + Math.cos(sp.angle + (b.seedOffset || 0)) * travel * spreadX;
        const y = b.y + Math.sin(sp.angle + (b.seedOffset || 0)) * travel * spreadY - dt * 16;
        const alpha = sp.a * bMul * (1 - p) * (1 - p) * Math.min(1, dt / 0.025) * baseAlpha;
        drawOpticalMote(ctx, x, y, sp.r * (1 - p * 0.45), bRgb, alpha);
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
 * 1080p deterministic public livestream HUD + scrolling danmaku + VIP voice cards + optional crystal heart likes dock.
 */
export function renderLiveHudPage(cfg) {
  const tuning = resolveHudTuning(cfg.tuning);
  const theme = resolveHudTheme(cfg.theme, 'cyan');
  const showLikes = cfg.showLikes !== undefined ? Boolean(cfg.showLikes) : tuning.showLikesDefault;
  const data = {
    duration: Number(cfg.duration || 10),
    fps: Number(cfg.fps || 24),
    channel: cfg.channel || '蓝星联播 · 主频道',
    nation: cfg.nation || '龙国',
    player: cfg.player || '田啸',
    tempText: cfg.tempText || '冻林 -18℃',
    codeTag: cfg.codeTag || 'CH-01 // LIVE',
    baseLikesWan: Number(cfg.baseLikesWan ?? 842.6),
    showLikes,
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
.corner-group { transform-box: fill-box; transform-origin: center; }
.global-scan-hairline {
  position: fixed;
  left: 96px;
  right: 96px;
  height: 2px;
  top: 50%;
  background: linear-gradient(90deg, transparent 0%, rgba(var(--glow-outer-rgb), 0.72) 20%, rgba(236, 252, 255, 0.92) 50%, rgba(var(--glow-outer-rgb), 0.72) 80%, transparent 100%);
  box-shadow: 0 0 14px rgba(var(--glow-core-rgb), 0.88);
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
.live-dock { top: 32px; left: 50px; }
.telemetry-dock { top: 32px; right: 50px; }
.danmaku-dock { left: 50px; bottom: 120px; width: 1120px; height: 298px; }
.likes-dock {
  position: fixed;
  right: 48px;
  bottom: 44px;
  width: 156px;
  height: 332px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  pointer-events: none;
  z-index: 11;
  perspective: var(--hud-persp);
}

.holo-plate {
  position: relative;
  height: 74px;
  display: inline-flex;
  align-items: center;
  transform-style: preserve-3d;
  will-change: transform, clip-path;
}
.live-plate { gap: 16px; padding: 0 28px 0 22px; transform-origin: left center; }
.telemetry-plate { gap: 16px; padding: 0 26px 0 22px; transform-origin: right center; }

.plate-energy-bar {
  position: absolute;
  left: 20px;
  right: 20px;
  bottom: 5px;
  height: 2px;
  background: rgba(var(--accent-rgb), 0.16);
  border-radius: 2px;
  overflow: hidden;
  z-index: 3;
}
.plate-energy-fill {
  height: 100%;
  width: 68%;
  background: linear-gradient(90deg, rgba(var(--glow-outer-rgb), 0.35), rgba(var(--glow-core-rgb), 0.96));
  box-shadow: 0 0 8px rgba(var(--glow-core-rgb), 0.78);
}

.live-signal { display: inline-flex; align-items: center; gap: 11px; }
.cyan-orb-wrap { position: relative; width: 18px; height: 18px; display: inline-flex; align-items: center; justify-content: center; }
.cyan-orb-core {
  width: 9px; height: 9px; border-radius: 50%;
  background: #e2fcff;
  box-shadow: 0 0 7px rgba(var(--glow-core-rgb), 0.98);
}
.cyan-orb-glow {
  position: absolute; width: 32px; height: 32px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--glow-core-rgb), 0.88) 0%, rgba(var(--glow-outer-rgb), 0.34) 48%, transparent 72%);
  pointer-events: none;
}
.cyan-orb-ring, .cyan-orb-ring2 {
  position: absolute; width: 22px; height: 22px; border-radius: 50%;
  border: 1.5px solid rgba(var(--accent-rgb), 0.88);
}

.live-word {
  color: rgba(var(--accent-rgb), 0.98);
  font-size: 20px;
  font-weight: 900;
  letter-spacing: 0.16em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.38),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.46),
    0 2px 6px rgba(0, 0, 0, 0.85);
}
.live-word-glow {
  position: absolute; left: 0; top: 0; color: rgba(var(--glow-core-rgb), 0.62);
  font-size: 20px; font-weight: 900; letter-spacing: 0.16em;
  filter: blur(5.5px); pointer-events: none;
}
.tick-sep {
  width: 1px;
  height: 28px;
  background: linear-gradient(to bottom, transparent, rgba(var(--accent-rgb), 0.56), transparent);
}
.nation-badge {
  color: rgba(var(--secondary-rgb), 0.58);
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-shadow: 0 1px 4px rgba(0, 0, 0, 0.85);
}
.player-name {
  color: rgba(250, 254, 255, var(--hud-primary-alpha));
  font-size: 32px;
  font-weight: 900;
  letter-spacing: 0.06em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.34),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.42),
    0 2px 8px rgba(0, 0, 0, 0.94);
}
.viewer-wrap { display: inline-flex; align-items: baseline; gap: 8px; font-variant-numeric: tabular-nums; }
.viewer-num {
  color: rgba(248, 253, 255, 0.98);
  font-size: 25px;
  font-weight: 900;
  letter-spacing: 0.02em;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.92);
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
  background: linear-gradient(to top, rgba(var(--glow-outer-rgb), 0.55), rgba(var(--glow-core-rgb), 0.98));
  box-shadow: 0 0 6px rgba(var(--glow-core-rgb), 0.55);
}

.link-dot-wrap { position: relative; width: 14px; height: 14px; display: inline-flex; align-items: center; justify-content: center; }
.link-dot { width: 8px; height: 8px; border-radius: 50%; background: rgba(var(--signal-rgb), 0.98); }
.link-dot-glow {
  position: absolute; width: 28px; height: 28px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--signal-rgb), 0.85) 0%, rgba(var(--signal-rgb), 0.22) 52%, transparent 74%);
}
.sig-bars { display: inline-flex; align-items: flex-end; gap: 3.5px; height: 18px; }
.sig-bars i { display: block; width: 3.5px; border-radius: 1px; }
.channel-col { display: inline-flex; flex-direction: column; gap: 2px; }
.channel-name {
  color: rgba(244, 251, 255, 0.96);
  font-size: 21px;
  font-weight: 800;
  letter-spacing: 0.05em;
  line-height: 1.1;
  text-shadow: 0 2px 6px rgba(0, 0, 0, 0.92);
}
.temp-txt {
  color: rgba(var(--highlight-rgb), 0.98);
  font-size: 24px;
  font-weight: 900;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.03em;
  text-shadow:
    calc(var(--hud-chroma-px) * -0.8) 0 0 rgba(var(--chroma-red-rgb), 0.28),
    calc(var(--hud-chroma-px) * 0.8) 0 0 rgba(var(--chroma-blue-rgb), 0.34),
    0 2px 6px rgba(0, 0, 0, 0.92);
}

/* Bottom-left Danmaku stream */
.danmaku-caption-wrap { display: inline-flex; align-items: center; gap: 10px; margin-bottom: 12px; }
.danmaku-caption {
  display: inline-flex; align-items: center; gap: 10px; padding: 6px 16px 6px 12px;
  border: 1px solid rgba(var(--accent-rgb), 0.48); border-radius: 4px;
  color: rgba(var(--glow-core-rgb), 0.78); font-size: 16px; font-weight: 800; letter-spacing: 0.14em;
}
.danmaku-caption .plate-bg { clip-path: none; border-radius: 4px; }
.dc-tick { width: 12px; height: 3px; background: rgba(var(--glow-core-rgb), 0.96); box-shadow: 0 0 8px rgba(var(--glow-core-rgb), 0.8); }
.danmaku-viewport {
  position: relative; width: 1120px; height: 246px; overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 12%);
  mask-image: linear-gradient(to bottom, transparent 0%, #000 12%);
}
.bubble {
  position: absolute; left: 0; bottom: 0; max-width: 1100px; white-space: nowrap;
  display: inline-flex; align-items: center; gap: 10px; padding: 9px 42px 9px 18px;
  border-radius: 7px; overflow: visible; opacity: 0; transform-origin: left center;
}
.bubble > :not(.bubble-bg):not(.b-border):not(.b-glow-rim):not(.b-sweep-clip) { position: relative; z-index: 2; }
.bubble-bg {
  position: absolute; inset: 0; border-radius: 7px; overflow: hidden; pointer-events: none; z-index: 0;
  background: linear-gradient(90deg, rgba(${theme.plateTopRgb}, 0.62) 0%, rgba(${theme.plateMidRgb}, 0.40) 68%, transparent 98%);
  backdrop-filter: blur(calc(var(--hud-blur) * 0.75)) saturate(114%);
  -webkit-backdrop-filter: blur(calc(var(--hud-blur) * 0.75)) saturate(114%);
}
.bubble-bg::before {
  content: ""; position: absolute; inset: 0; pointer-events: none;
  background: repeating-linear-gradient(to bottom, transparent 0px, transparent 2px, rgba(220, 246, 255, calc(var(--hud-scanline-op) * 0.8)) 2px, rgba(220, 246, 255, calc(var(--hud-scanline-op) * 0.8)) 3px);
}
.b-border {
  position: absolute; inset: 0;
  border: 1.1px solid rgba(var(--accent-rgb), 0.52);
  border-left: 3px solid rgba(var(--glow-core-rgb), 0.90);
  border-radius: 7px; pointer-events: none;
  -webkit-mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.92) 0%, rgba(0, 0, 0, 0.40) 68%, transparent 98%);
  mask-image: linear-gradient(90deg, rgba(0, 0, 0, 0.92) 0%, rgba(0, 0, 0, 0.40) 68%, transparent 98%);
}
.b-glow-rim {
  position: absolute; left: -2px; top: 1px; bottom: 1px; width: 10px;
  background: rgba(var(--glow-core-rgb), 0.82); filter: blur(5.5px); pointer-events: none;
}
.b-sweep-clip {
  position: absolute; inset: 0; border-radius: 7px; overflow: hidden; pointer-events: none; z-index: 3;
}
.b-sweep {
  position: absolute; top: -20%; bottom: -20%; width: 92px;
  background: linear-gradient(108deg, transparent 0%, rgba(255, 224, 134, 0.16) 32%, rgba(255, 244, 196, 0.56) 52%, rgba(255, 214, 108, 0.16) 72%, transparent 100%);
  transform: skewX(-18deg); opacity: 0;
}
.b-lvl {
  font-size: 16px; font-weight: 800; font-variant-numeric: tabular-nums; letter-spacing: 0.04em;
  color: rgba(var(--secondary-rgb), var(--hud-secondary-alpha));
}
.b-nation { font-size: 18px; font-weight: 700; color: rgba(114, 214, 244, 0.58); }
.nation-us .b-nation { color: rgba(148, 192, 250, 0.60); }
.nation-jp .b-nation { color: rgba(206, 172, 248, 0.60); }
.nation-sys .b-nation { color: rgba(255, 222, 132, 0.78); }
.b-user { color: rgba(var(--secondary-rgb), 0.62); font-size: 20px; font-weight: 700; }
.b-msg {
  color: rgba(250, 253, 255, var(--hud-primary-alpha)); font-size: 27px; font-weight: 700;
  text-shadow: 0 2px 8px rgba(0, 0, 0, 0.96);
}
.bubble.voice-vip .bubble-bg {
  background: linear-gradient(90deg, rgba(34, 21, 6, 0.72) 0%, rgba(18, 11, 4, 0.44) 74%, transparent 100%);
}
.bubble.voice-vip .b-border {
  border: 1.2px solid rgba(255, 218, 116, 0.78);
  border-left: 3.5px solid rgba(255, 232, 148, 0.98);
}
.bubble.voice-vip .b-glow-rim { background: rgba(255, 222, 118, 0.95); filter: blur(7px); }
.bubble.voice-vip .b-lvl {
  padding: 2px 10px; background: linear-gradient(135deg, #e5aa2b, #ffe48c);
  border-radius: 3px; color: #1f1202; font-weight: 900;
}
.bubble.voice-vip .b-nation { color: rgba(255, 226, 142, 0.76); }
.bubble.voice-vip .b-user { color: rgba(255, 220, 128, 0.84); font-weight: 800; }
.bubble.voice-vip .b-msg {
  color: rgba(255, 253, 244, 0.99); font-size: 29px; font-weight: 800;
  text-shadow: -0.7px 0 0 rgba(255, 116, 86, 0.30), 0.7px 0 0 rgba(120, 226, 255, 0.26), 0 2px 9px rgba(0, 0, 0, 0.96);
}
.post-speaker { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 24px; }

/* Bottom-right Holographic Crystal Heart Likes Node */
.likes-stream { position: relative; width: 156px; height: 220px; }
.float-react { position: absolute; left: 50%; bottom: 0; pointer-events: none; opacity: 0; }
.like-node-wrap {
  position: relative; width: 76px; height: 76px;
  display: flex; align-items: center; justify-content: center;
  transform-origin: center center;
}
.like-ripple {
  position: absolute; inset: 0; border-radius: 20px;
  border: 1.8px solid rgba(255, 150, 180, 0.82); opacity: 0;
}
.like-holo-box {
  position: relative; width: 72px; height: 72px;
  display: flex; align-items: center; justify-content: center;
  border-radius: 18px;
}
.like-holo-box .plate-bg {
  clip-path: none; border-radius: 18px;
  background: linear-gradient(145deg, rgba(48, 16, 32, 0.56) 0%, rgba(10, 26, 48, 0.48) 100%);
  border: 1.2px solid rgba(255, 162, 192, 0.66);
}
.like-core-glow {
  position: absolute; inset: -14px; border-radius: 26px;
  background: radial-gradient(circle, rgba(255, 116, 158, 0.62) 0%, rgba(92, 226, 255, 0.24) 48%, transparent 74%);
  filter: blur(8px); pointer-events: none;
}
.likes-count-tag {
  position: relative; padding: 4px 14px; border-radius: 999px;
  border: 1px solid rgba(255, 174, 198, 0.52);
  color: rgba(248, 251, 255, 0.96); font-size: 18px; font-weight: 800;
  font-variant-numeric: tabular-nums; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.92);
}
.likes-count-tag .plate-bg { clip-path: none; border-radius: 999px; }
</style>
</head>
<body>
<div id="liveLayer">
  <div id="globalScanHairline" class="global-scan-hairline glow-only"></div>

  <!-- Upgraded Double-Layer Armored 4-Corner Viewfinder Brackets -->
  <svg class="hud-svg" viewBox="0 0 1920 1080" fill="none">
    <defs>
      <filter id="cornerNear" x="-25%" y="-25%" width="150%" height="150%"><feGaussianBlur stdDeviation="2.6"/></filter>
      <filter id="cornerFar" x="-35%" y="-35%" width="170%" height="170%"><feGaussianBlur stdDeviation="11.0"/></filter>
    </defs>
    <g id="cornerTL" class="corner-group">
      <g class="glow-only">
        <path d="M 20 92 L 20 32 L 34 18 L 106 18" stroke="rgba(${theme.glowOuterRgb},${Math.min(0.7, 0.36 * tuning.glowIntensity).toFixed(3)})" stroke-width="6.2" filter="url(#cornerFar)"/>
        <path d="M 20 92 L 20 32 L 34 18 L 106 18" stroke="rgba(${theme.glowCoreRgb},${Math.min(0.92, 0.68 * tuning.glowIntensity).toFixed(3)})" stroke-width="2.4" filter="url(#cornerNear)"/>
        <circle cx="34" cy="18" r="3.6" fill="rgba(${theme.glowCoreRgb},0.85)" filter="url(#cornerNear)"/>
      </g>
      <g class="base-only">
        <path transform="translate(-${tuning.chromaOffsetPx},0)" d="M 20 92 L 20 32 L 34 18 L 106 18" stroke="rgba(${theme.chromaRedRgb},0.32)" stroke-width="1.2"/>
        <path transform="translate(${tuning.chromaOffsetPx},0)" d="M 20 92 L 20 32 L 34 18 L 106 18" stroke="rgba(${theme.chromaBlueRgb},0.38)" stroke-width="1.2"/>
        <path d="M 20 92 L 20 32 L 34 18 L 106 18" stroke="rgba(${theme.glowCoreRgb},0.94)" stroke-width="2.2"/>
        <path d="M 27 80 L 27 36 L 38 25 L 88 25" stroke="rgba(${theme.accentRgb},0.46)" stroke-width="1.0"/>
        <circle cx="34" cy="18" r="2.0" fill="#f4fdff"/>
        <line x1="112" y1="18" x2="132" y2="18" stroke="rgba(${theme.secondaryRgb},${tuning.secondaryInkAlpha})" stroke-width="1.2"/>
      </g>
    </g>
    <g id="cornerTR" class="corner-group">
      <g class="glow-only">
        <path d="M 1900 92 L 1900 32 L 1886 18 L 1814 18" stroke="rgba(${theme.glowOuterRgb},${Math.min(0.7, 0.36 * tuning.glowIntensity).toFixed(3)})" stroke-width="6.2" filter="url(#cornerFar)"/>
        <path d="M 1900 92 L 1900 32 L 1886 18 L 1814 18" stroke="rgba(${theme.glowCoreRgb},${Math.min(0.92, 0.68 * tuning.glowIntensity).toFixed(3)})" stroke-width="2.4" filter="url(#cornerNear)"/>
        <circle cx="1886" cy="18" r="3.6" fill="rgba(${theme.glowCoreRgb},0.85)" filter="url(#cornerNear)"/>
      </g>
      <g class="base-only">
        <path transform="translate(-${tuning.chromaOffsetPx},0)" d="M 1900 92 L 1900 32 L 1886 18 L 1814 18" stroke="rgba(${theme.chromaRedRgb},0.32)" stroke-width="1.2"/>
        <path transform="translate(${tuning.chromaOffsetPx},0)" d="M 1900 92 L 1900 32 L 1886 18 L 1814 18" stroke="rgba(${theme.chromaBlueRgb},0.38)" stroke-width="1.2"/>
        <path d="M 1900 92 L 1900 32 L 1886 18 L 1814 18" stroke="rgba(${theme.glowCoreRgb},0.94)" stroke-width="2.2"/>
        <path d="M 1893 80 L 1893 36 L 1882 25 L 1832 25" stroke="rgba(${theme.accentRgb},0.46)" stroke-width="1.0"/>
        <circle cx="1886" cy="18" r="2.0" fill="#f4fdff"/>
        <line x1="1788" y1="18" x2="1808" y2="18" stroke="rgba(${theme.secondaryRgb},${tuning.secondaryInkAlpha})" stroke-width="1.2"/>
      </g>
    </g>
    <g id="cornerBL" class="corner-group">
      <g class="glow-only">
        <path d="M 20 988 L 20 1048 L 34 1062 L 106 1062" stroke="rgba(${theme.glowOuterRgb},${Math.min(0.7, 0.36 * tuning.glowIntensity).toFixed(3)})" stroke-width="6.2" filter="url(#cornerFar)"/>
        <path d="M 20 988 L 20 1048 L 34 1062 L 106 1062" stroke="rgba(${theme.glowCoreRgb},${Math.min(0.92, 0.68 * tuning.glowIntensity).toFixed(3)})" stroke-width="2.4" filter="url(#cornerNear)"/>
        <circle cx="34" cy="1062" r="3.6" fill="rgba(${theme.glowCoreRgb},0.85)" filter="url(#cornerNear)"/>
      </g>
      <g class="base-only">
        <path transform="translate(-${tuning.chromaOffsetPx},0)" d="M 20 988 L 20 1048 L 34 1062 L 106 1062" stroke="rgba(${theme.chromaRedRgb},0.32)" stroke-width="1.2"/>
        <path transform="translate(${tuning.chromaOffsetPx},0)" d="M 20 988 L 20 1048 L 34 1062 L 106 1062" stroke="rgba(${theme.chromaBlueRgb},0.38)" stroke-width="1.2"/>
        <path d="M 20 988 L 20 1048 L 34 1062 L 106 1062" stroke="rgba(${theme.glowCoreRgb},0.94)" stroke-width="2.2"/>
        <path d="M 27 1000 L 27 1044 L 38 1055 L 88 1055" stroke="rgba(${theme.accentRgb},0.46)" stroke-width="1.0"/>
        <circle cx="34" cy="1062" r="2.0" fill="#f4fdff"/>
        <text x="118" y="1065" fill="rgba(${theme.secondaryRgb},${tuning.secondaryInkAlpha})" font-size="11" font-weight="700" letter-spacing="2">CAM.01 // LIVE.FEED</text>
      </g>
    </g>
    <g id="cornerBR" class="corner-group">
      <g class="glow-only">
        <path d="M 1900 988 L 1900 1048 L 1886 1062 L 1814 1062" stroke="rgba(${theme.glowOuterRgb},${Math.min(0.7, 0.36 * tuning.glowIntensity).toFixed(3)})" stroke-width="6.2" filter="url(#cornerFar)"/>
        <path d="M 1900 988 L 1900 1048 L 1886 1062 L 1814 1062" stroke="rgba(${theme.glowCoreRgb},${Math.min(0.92, 0.68 * tuning.glowIntensity).toFixed(3)})" stroke-width="2.4" filter="url(#cornerNear)"/>
        <circle cx="1886" cy="1062" r="3.6" fill="rgba(${theme.glowCoreRgb},0.85)" filter="url(#cornerNear)"/>
      </g>
      <g class="base-only">
        <path transform="translate(-${tuning.chromaOffsetPx},0)" d="M 1900 988 L 1900 1048 L 1886 1062 L 1814 1062" stroke="rgba(${theme.chromaRedRgb},0.32)" stroke-width="1.2"/>
        <path transform="translate(${tuning.chromaOffsetPx},0)" d="M 1900 988 L 1900 1048 L 1886 1062 L 1814 1062" stroke="rgba(${theme.chromaBlueRgb},0.38)" stroke-width="1.2"/>
        <path d="M 1900 988 L 1900 1048 L 1886 1062 L 1814 1062" stroke="rgba(${theme.glowCoreRgb},0.94)" stroke-width="2.2"/>
        <path d="M 1893 1000 L 1893 1044 L 1882 1055 L 1832 1055" stroke="rgba(${theme.accentRgb},0.46)" stroke-width="1.0"/>
        <circle cx="1886" cy="1062" r="2.0" fill="#f4fdff"/>
        <text x="1696" y="1065" fill="rgba(${theme.secondaryRgb},${tuning.secondaryInkAlpha})" font-size="11" font-weight="700" letter-spacing="2">SYNC.24P // BT709</text>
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
          <i style="height:6px;background:rgba(${theme.signalRgb},0.65)"></i>
          <i style="height:10px;background:rgba(${theme.signalRgb},0.80)"></i>
          <i style="height:14px;background:rgba(${theme.accentRgb},0.90)"></i>
          <i style="height:18px;background:rgba(${theme.glowCoreRgb},0.98)"></i>
        </span>
      </span>
      <span id="telContent" style="display:inline-flex;align-items:center;gap:15px;">
        <span class="channel-col">
          <span id="channelName" class="channel-name base-text-hide"></span>
          <span id="telMicro" class="micro-tag base-only">FEED.SYNC // 1080P</span>
        </span>
        <span class="tick-sep base-box-hide"></span>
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
    <div id="likesStream" class="likes-stream"></div>
    <div class="like-node-wrap">
      <div class="like-core-glow glow-only"></div>
      <div id="likeRipple" class="like-ripple glow-only"></div>
      <div id="likeHoloBox" class="like-holo-box holo-plate-surface">
        <div class="plate-bg abs-layer base-only"></div>
        <svg class="base-box-hide" width="34" height="30" viewBox="0 0 24 22" fill="none" style="position:relative;z-index:2;filter:drop-shadow(0 0 8px rgba(255,112,154,0.75));">
          <defs><linearGradient id="coreHeartG" x1="3" y1="2" x2="21" y2="21" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="#ffb4cc"/><stop offset="55%" stop-color="#ff5286"/><stop offset="100%" stop-color="#d42258"/></linearGradient></defs>
          <path d="M12 20.4C12 20.4 2.5 14.2 2.5 7.4C2.5 4.2 5 1.8 8 1.8C9.9 1.8 11.4 2.8 12 4.1C12.6 2.8 14.1 1.8 16 1.8C19 1.8 21.5 4.2 21.5 7.4C21.5 14.2 12 20.4 12 20.4Z" fill="url(#coreHeartG)" stroke="rgba(255,244,248,0.88)" stroke-width="1.0"/>
        </svg>
      </div>
    </div>
    <div id="likesCountTag" class="likes-count-tag holo-plate-surface base-box-hide"><div class="plate-bg abs-layer base-only"></div><span id="likesCountText" class="num-tabular" style="position:relative;z-index:2;">842.6万</span></div>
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
const globalScanHairline = document.getElementById('globalScanHairline');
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
const likesCountText = document.getElementById('likesCountText');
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

// Deterministic S-curve floating 4-color crystal reactions for bottom-right likes dock
const reactRng = makeRng(T.particleSeed + 555);
const REACT_PALETTES = [
  ['#ffb0c8', '#eb3f6b'],
  ['#78ecff', '#1696e8'],
  ['#ffe48c', '#e59a1c'],
  ['#7af5d0', '#18b892'],
];
const FLOAT_REACTIONS = TIMELINE_CFG.showLikes
  ? Array.from({ length: 14 }, (_, i) => {
      const el = document.createElement('div');
      el.className = 'float-react base-box-hide';
      const [c1, c2] = REACT_PALETTES[i % REACT_PALETTES.length];
      const gid = \`rg\${i}\`;
      const isDiamond = i % 3 === 1;
      el.innerHTML = isDiamond
        ? \`<svg width="22" height="22" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="\${gid}" x1="4" y1="2" x2="20" y2="22" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="\${c1}"/><stop offset="100%" stop-color="\${c2}"/></linearGradient></defs><path d="M12 2L14.8 9.2L22 12L14.8 14.8L12 22L9.2 14.8L2 12L9.2 9.2L12 2Z" fill="url(#\${gid})" stroke="rgba(255,255,255,0.8)" stroke-width="0.9"/></svg>\`
        : \`<svg width="24" height="22" viewBox="0 0 24 22" fill="none"><defs><linearGradient id="\${gid}" x1="4" y1="2" x2="20" y2="20" gradientUnits="userSpaceOnUse"><stop offset="0%" stop-color="\${c1}"/><stop offset="100%" stop-color="\${c2}"/></linearGradient></defs><path d="M12 20.4C12 20.4 2.5 14.2 2.5 7.4C2.5 4.2 5 1.8 8 1.8C9.9 1.8 11.4 2.8 12 4.1C12.6 2.8 14.1 1.8 16 1.8C19 1.8 21.5 4.2 21.5 7.4C21.5 14.2 12 20.4 12 20.4Z" fill="url(#\${gid})" stroke="rgba(255,255,255,0.8)" stroke-width="0.9"/></svg>\`;
      likesStream.appendChild(el);
      return {
        el,
        phase: i / 14,
        amp: 18 + reactRng() * 22,
        freq: 4.0 + reactRng() * 3.0,
        rotAmp: (reactRng() > 0.5 ? 1 : -1) * (10 + reactRng() * 12),
        baseScale: 0.68 + reactRng() * 0.42,
      };
    })
  : [];

let lastFrameSig = '';
function ensureFrames(force = false) {
  const sig = \`\${livePlate.offsetWidth}x\${livePlate.offsetHeight}|\${telPlate.offsetWidth}x\${telPlate.offsetHeight}\`;
  if (!force && sig === lastFrameSig) return;
  lastFrameSig = sig;
  const common = {
    chamfer: 14,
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
  goldRgb: '255, 226, 138',
  zones: [
    { x: 42, y: 24, w: 540, h: 86 },
    { x: 1380, y: 24, w: 495, h: 86 },
    { x: 42, y: 690, w: 720, h: 260 },
    ...(TIMELINE_CFG.showLikes ? [{ x: 1730, y: 740, w: 150, h: 280 }] : []),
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
    for (const g of winEls) {
      if (t > g.w.start && t < g.w.end) { activeGroup = g; break; }
    }

    if (!activeGroup) {
      liveLayer.style.opacity = '0';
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
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    liveLayer.style.opacity = '1';

    // Stage 1: Global center hairline + 4-corner armored brackets easeOutBack lock & retract
    const dtIn = t - w.start;
    const dtOut = w.end - t;
    const cExpand = w.skipExpand ? 1 : easeOutBack(clamp01(dtIn / 0.28));
    const cCollapse = w.skipCollapse ? 0 : easeInCubic(clamp01((T.collapseDurationSec - dtOut) / T.collapseDurationSec));
    const cOp = (w.skipExpand ? 1 : clamp01(dtIn / 0.10)) * (1 - cCollapse);
    const gatherX = (1 - cExpand) * 120 + cCollapse * 140;
    const gatherY = (1 - cExpand) * 72 + cCollapse * 84;
    for (const c of corners) {
      c.el.style.opacity = cOp.toFixed(3);
      c.el.style.transform = \`translate(\${(-c.dx * gatherX).toFixed(1)}px, \${(-c.dy * gatherY).toFixed(1)}px)\`;
    }
    if (!w.skipExpand && dtIn >= 0.01 && dtIn < 0.26) {
      const sp = (dtIn - 0.01) / 0.25;
      globalScanHairline.style.opacity = (Math.sin(sp * Math.PI) * 0.72).toFixed(3);
      globalScanHairline.style.top = (540 - sp * 460).toFixed(1) + 'px';
      globalScanHairline.style.transform = \`scaleX(\${(0.32 + 0.68 * easeDamped(sp)).toFixed(3)})\`;
    } else if (!w.skipCollapse && lc.collapseLineOp > 0.01) {
      globalScanHairline.style.opacity = (lc.collapseLineOp * 0.62).toFixed(3);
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

    // Perimeter specular light trace
    updateRimSweep(liveFrameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.0);
    updateRimSweep(telFrameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.48);

    // Embedded micro energy progress bars breathing smoothly
    liveEnergyFill.style.width = (56 + 18 * Math.sin(t * 1.4)).toFixed(1) + '%';
    telEnergyFill.style.width = (74 + 14 * Math.cos(t * 1.7 + 0.8)).toFixed(1) + '%';

    // Sequential signal bar scan shimmer
    const sigPhase = (t * 2.2) % 4;
    sigBars.forEach((barEl, idx) => {
      const dist = Math.abs(sigPhase - idx);
      barEl.style.opacity = (0.62 + 0.38 * Math.max(0, 1 - dist)).toFixed(2);
    });
    linkDot.style.opacity = (0.58 + 0.42 * Math.sin(t * 5.2)).toFixed(2);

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
    const orb1 = (t % 1.15) / 1.15;
    const orb2 = ((t + 0.575) % 1.15) / 1.15;
    cyanOrbRing.style.transform = \`scale(\${(0.70 + orb1 * 1.05).toFixed(2)})\`;
    cyanOrbRing.style.opacity = ((1 - orb1) * 0.88).toFixed(2);
    cyanOrbRing2.style.transform = \`scale(\${(0.70 + orb2 * 1.05).toFixed(2)})\`;
    cyanOrbRing2.style.opacity = ((1 - orb2) * 0.56).toFixed(2);
    eqs[0].style.height = (5 + Math.abs(Math.sin(t * 8.8)) * 14).toFixed(1) + 'px';
    eqs[1].style.height = (6 + Math.abs(Math.cos(t * 11.2 + 1.0)) * 13).toFixed(1) + 'px';
    eqs[2].style.height = (4 + Math.abs(Math.sin(t * 12.8 + 2.2)) * 15).toFixed(1) + 'px';
    eqs[3].style.height = (5 + Math.abs(Math.cos(t * 9.8 + 0.5)) * 13).toFixed(1) + 'px';

    // Danmaku container lifecycle
    const dmScaleY = Math.max(0.05, lc.plateOp * lc.scaleY);
    danmakuStage.style.opacity = lc.plateOp.toFixed(3);
    danmakuStage.style.transform = \`\${T.danmakuTiltYDeg ? \`rotateY(\${T.danmakuTiltYDeg.toFixed(2)}deg) \` : ''}translateY(\${((1 - lc.plateOp) * 20).toFixed(1)}px) scaleY(\${dmScaleY.toFixed(3)})\`;

    // Bottom-right Holographic Crystal Heart Likes Node
    if (TIMELINE_CFG.showLikes) {
      const lkOp = lc.plateOp;
      likesDock.style.opacity = lkOp.toFixed(3);
      likesDock.style.transform = \`translateY(\${((1 - lkOp) * 24).toFixed(1)}px) scale(\${Math.max(0.25, 0.5 + 0.5 * lc.scaleX).toFixed(3)})\`;
      likesCountText.textContent = \`\${(TIMELINE_CFG.baseLikesWan + dtIn * 4.8).toFixed(1)}万\`;
      const tapCycle = (t % 0.42) / 0.42;
      const btnScale = tapCycle < 0.34 ? (1 + 0.11 * Math.sin((tapCycle / 0.34) * Math.PI)) : 1;
      likeHoloBox.style.transform = \`rotateY(\${(-T.tiltYDeg * 0.85).toFixed(2)}deg) scale(\${btnScale.toFixed(3)})\`;
      if (tapCycle < 0.72) {
        const rp = tapCycle / 0.72;
        likeRipple.style.opacity = ((1 - rp) * 0.76 * lc.indicatorOp).toFixed(3);
        likeRipple.style.transform = \`scale(\${(1 + rp * 0.56).toFixed(3)})\`;
      } else {
        likeRipple.style.opacity = '0';
      }
      for (const fr of FLOAT_REACTIONS) {
        const p = ((t * 0.72 + fr.phase) % 1);
        const y = -p * 205;
        const x = -12 + Math.sin(p * fr.freq + fr.phase * 7) * fr.amp;
        const rot = Math.sin(p * fr.freq * 0.8 + fr.phase * 5) * fr.rotAmp;
        const op = Math.sin(Math.pow(p, 0.85) * Math.PI) * 0.90 * lc.contentOp;
        const sc = fr.baseScale * (0.66 + 0.40 * Math.sin(p * Math.PI * 0.72));
        fr.el.style.opacity = op.toFixed(3);
        fr.el.style.transform = \`translate(\${x.toFixed(1)}px, \${y.toFixed(1)}px) rotate(\${rot.toFixed(1)}deg) scale(\${sc.toFixed(2)})\`;
      }
    }

    const bursts = [];
    if (!w.skipExpand) {
      bursts.push({ at: w.start, x: 110, y: 68, seedOffset: 0.4, mul: 1.0 });
      bursts.push({ at: w.start, x: 1805, y: 68, seedOffset: 2.1, mul: 1.0 });
    }
    // Step 4 collapse outward ice-cyan dust dispersion!
    if (!w.skipCollapse && lc.collapseP > 0.25) {
      bursts.push({ at: lc.collapseBurstAt, x: 240, y: 68, seedOffset: 4.1, mul: 1.15, spreadX: 2.4, spreadY: 0.9, ignoreGlobalAlpha: true });
      bursts.push({ at: lc.collapseBurstAt, x: 1680, y: 68, seedOffset: 5.7, mul: 1.15, spreadX: 2.4, spreadY: 0.9, ignoreGlobalAlpha: true });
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
              cur.item.sw.style.opacity = (Math.sin(swP * Math.PI) * 0.92).toFixed(3);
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
            bursts.push({ at: Number(cur.item.c.at || 0), x: 88, y: 924 + y, rgb: '255, 226, 138', seedOffset: i * 1.7, mul: 1.2 });
          }
        }
      }
    }

    if (RENDER_PASS !== 'base') {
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
<style>${buildThemeCssVars(normalTheme, tuning)}${SHARED_STYLE_HEAD}
.sys-stage {
  position: fixed;
  top: 34px;
  right: 50px;
  z-index: 12;
  perspective: var(--hud-persp);
  pointer-events: none;
}
.sys-bar {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 15px;
  min-height: 74px;
  padding: 12px 28px 16px 20px;
  transform-origin: right center;
  opacity: 0;
}
.sys-bar.warn {
  --plate-top: rgba(${warnTheme.plateTopRgb}, ${Math.min(0.72, tuning.plateBgAlpha + 0.08).toFixed(3)});
  --plate-mid: rgba(${warnTheme.plateMidRgb}, ${(tuning.plateBgAlpha * 0.86).toFixed(3)});
  --plate-deep: rgba(${warnTheme.plateDeepRgb}, ${(tuning.plateBgAlpha * 0.70).toFixed(3)});
  --accent-hex: ${warnTheme.accentHex};
  --accent-rgb: ${warnTheme.accentRgb};
  --glow-core-rgb: ${warnTheme.glowCoreRgb};
  --glow-outer-rgb: ${warnTheme.glowOuterRgb};
  --secondary-rgb: ${warnTheme.secondaryRgb};
  --highlight-hex: ${warnTheme.highlightHex};
  --highlight-rgb: ${warnTheme.highlightRgb};
}
.sys-accent-blade {
  width: 4px; height: 34px; border-radius: 2px;
  background: linear-gradient(to bottom, rgba(var(--glow-core-rgb), 0.98), rgba(var(--glow-outer-rgb), 0.78));
}
.sys-accent-blade-glow {
  position: absolute; left: 16px; top: 15px; width: 14px; height: 40px;
  background: rgba(var(--glow-core-rgb), 0.78); filter: blur(7px); pointer-events: none;
}
.sys-icon-slot {
  position: relative; width: 34px; height: 34px;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.sys-icon-glow {
  position: absolute; inset: -6px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--glow-core-rgb), 0.74) 0%, rgba(var(--glow-outer-rgb), 0.24) 52%, transparent 74%);
  pointer-events: none;
}
.sys-copy { display: inline-flex; flex-direction: column; gap: 2px; }
.sys-txt {
  color: rgba(238, 250, 255, 0.88); font-size: 21px; font-weight: 700;
  letter-spacing: 0.05em; line-height: 1.12; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.94);
}
.sys-val-wrap {
  position: relative; display: inline-flex; align-items: center; margin-left: 8px;
}
.sys-val {
  color: rgba(var(--highlight-rgb), var(--hud-primary-alpha)); font-size: 31px; font-weight: 900;
  font-variant-numeric: tabular-nums; letter-spacing: 0.03em;
  text-shadow:
    calc(var(--hud-chroma-px) * -1) 0 0 rgba(var(--chroma-red-rgb), 0.36),
    var(--hud-chroma-px) 0 0 rgba(var(--chroma-blue-rgb), 0.40),
    0 2px 8px rgba(0, 0, 0, 0.95);
}
.sys-val-glow {
  position: absolute; inset: 0; color: rgba(var(--highlight-rgb), 0.56);
  font-size: 31px; font-weight: 900; font-variant-numeric: tabular-nums; letter-spacing: 0.03em;
  filter: blur(7px); pointer-events: none;
}
/* Synchronized animated energy progress bar along bottom edge */
.sys-energy-track {
  position: absolute; left: 22px; right: 24px; bottom: 6px; height: 4px;
  background: rgba(var(--accent-rgb), 0.16); border-radius: 2px; overflow: hidden; z-index: 3;
}
.sys-energy-fill {
  height: 100%; width: 0%;
  background: linear-gradient(90deg, rgba(var(--glow-outer-rgb), 0.65), rgba(var(--glow-core-rgb), 0.98), #ffffff);
  box-shadow: 0 0 10px rgba(var(--glow-core-rgb), 0.9);
}
.sys-bar.warn .sys-energy-fill {
  background: repeating-linear-gradient(
    -45deg,
    rgba(255, 92, 82, 0.95) 0px,
    rgba(255, 92, 82, 0.95) 8px,
    rgba(255, 198, 128, 0.95) 8px,
    rgba(255, 198, 128, 0.95) 14px
  );
  background-size: 28px 28px;
}
.sys-lock-flash {
  position: absolute; inset: -8px; pointer-events: none; opacity: 0; z-index: 5;
  background: radial-gradient(ellipse at 78% 50%, rgba(var(--highlight-rgb), 0.48) 0%, rgba(var(--glow-core-rgb), 0.16) 45%, transparent 72%);
  filter: blur(8px);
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
    <span class="sys-accent-blade base-box-hide"></span>
    <span class="sys-accent-blade-glow abs-layer glow-only"></span>
    <span id="sysIconSlot" class="sys-icon-slot">
      <span class="sys-icon-glow glow-only"></span>
      <!-- Normal mode: rotating crystal diamond node -->
      <svg id="iconNormal" class="base-box-hide" width="32" height="32" viewBox="0 0 32 32" fill="none">
        <circle cx="16" cy="16" r="13" stroke="rgba(${normalTheme.accentRgb},0.46)" stroke-width="1.2" stroke-dasharray="10 5"/>
        <g id="diamondSpin" style="transform-origin:16px 16px;">
          <polygon points="16,5 25,16 16,27 7,16" fill="rgba(${normalTheme.accentRgb},0.22)" stroke="rgba(${normalTheme.glowCoreRgb},0.96)" stroke-width="1.5"/>
          <polygon points="16,10 21,16 16,22 11,16" fill="rgba(232,252,255,0.92)"/>
        </g>
      </svg>
      <!-- Warn mode: 0.4s pulsing warning triangle + 4 inward-locking corner micro-brackets -->
      <svg id="iconWarn" class="base-box-hide" width="34" height="34" viewBox="0 0 34 34" fill="none" style="display:none;">
        <g id="warnLockBrackets" stroke="rgba(${warnTheme.glowCoreRgb},0.92)" stroke-width="1.5" style="transform-origin:17px 17px;">
          <path d="M 3 10 L 3 3 L 10 3"/>
          <path d="M 24 3 L 31 3 L 31 10"/>
          <path d="M 31 24 L 31 31 L 24 31"/>
          <path d="M 10 31 L 3 31 L 3 24"/>
        </g>
        <g id="warnTri">
          <path d="M 17 7 L 27.5 25.5 L 6.5 25.5 Z" fill="rgba(255,78,68,0.28)" stroke="#ff8278" stroke-width="1.8" stroke-linejoin="round"/>
          <line x1="17" y1="13" x2="17" y2="19.5" stroke="#fff3e8" stroke-width="2.2" stroke-linecap="round"/>
          <circle cx="17" cy="22.6" r="1.3" fill="#fff3e8"/>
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
<canvas id="fxGlowCanvas" width="1920" height="1080"></canvas>
<script type="module">
${SHARED_RUNTIME_JS}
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

let lastLayoutSig = '';
function syncSysFrame(isWarn) {
  const th = isWarn ? TIMELINE_CFG.warnTheme : TIMELINE_CFG.normalTheme;
  const sig = \`\${isWarn ? 'w' : 'n'}:\${bar.offsetWidth}x\${bar.offsetHeight}\`;
  if (sig === lastLayoutSig) return;
  lastLayoutSig = sig;
  syncChamferFrame(bar, frameSvg, {
    id: isWarn ? 'sbw' : 'sbn',
    chamfer: 14,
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
  density: T.particleDensity * 0.85,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.normalTheme.particleRgb,
  goldRgb: '255, 226, 138',
  zones: [{ x: 1380, y: 24, w: 500, h: 96 }],
});
const paintWarnParticles = createHudParticleSystem({
  seed: T.particleSeed + 202,
  density: T.particleDensity * 1.0,
  glowIntensity: T.glowIntensity,
  rgb: TIMELINE_CFG.warnTheme.particleRgb,
  goldRgb: '255, 198, 128',
  zones: [{ x: 1380, y: 24, w: 500, h: 96 }],
});

const fontReady = document.fonts.load('700 24px VerifiedNotoSC');
window.film = {
  duration: TIMELINE_CFG.duration,
  ready: fontReady,
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t > c.start && t < c.end) { active = c; break; }
    }
    if (!active) {
      bar.style.opacity = '0';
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
      diamondSpin.style.transform = \`rotate(\${((t * 54) % 360).toFixed(1)}deg)\`;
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
        lockFlashOp = Math.sin((dtLock / 0.28) * Math.PI) * 0.92;
      }
      valGlowEl.style.opacity = (0.52 + lockFlashOp * 0.48).toFixed(2);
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

    if (RENDER_PASS !== 'base') {
      const painter = isWarn ? paintWarnParticles : paintCyanParticles;
      const bursts = [];
      const cx = 1860 - bar.offsetWidth * 0.5;
      if (!active.skipExpand) {
        bursts.push({ at: active.start, x: cx, y: 70, seedOffset: isWarn ? 3.2 : 1.1, mul: 1.05 });
      }
      if (lockBurstAt > 0 && t >= lockBurstAt && t <= lockBurstAt + 0.55) {
        bursts.push({
          at: lockBurstAt,
          x: 1815,
          y: 68,
          rgb: isWarn ? '255, 198, 132' : '255, 226, 138',
          seedOffset: 7.4,
          mul: 1.15,
          spreadX: 1.4,
          spreadY: 0.9,
        });
      }
      if (!active.skipCollapse && lc.collapseP > 0.25) {
        bursts.push({ at: lc.collapseBurstAt, x: cx, y: 70, seedOffset: 9.2, mul: 1.2, spreadX: 2.3, spreadY: 0.9, ignoreGlobalAlpha: true });
      }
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
 * 1080p deterministic location / time corner badge with rotating tactical radar reticle & coordinate ticks.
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
  top: 36px;
  left: 50px;
  z-index: 12;
  perspective: var(--hud-persp);
  pointer-events: none;
}
.loc-badge {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 15px;
  min-height: 70px;
  padding: 12px 28px 15px 18px;
  transform-origin: left center;
  opacity: 0;
}
.loc-bar {
  width: 4px; height: 32px; border-radius: 2px;
  background: linear-gradient(to bottom, rgba(var(--glow-core-rgb), 0.98), rgba(var(--glow-outer-rgb), 0.78));
}
.loc-bar-glow {
  position: absolute; left: 14px; top: 15px; width: 14px; height: 38px;
  background: rgba(var(--glow-core-rgb), 0.78); filter: blur(7px); pointer-events: none;
}
.loc-reticle-slot {
  position: relative; width: 36px; height: 36px;
  display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;
}
.loc-reticle-glow {
  position: absolute; inset: -6px; border-radius: 50%;
  background: radial-gradient(circle, rgba(var(--glow-core-rgb), 0.64) 0%, rgba(var(--glow-outer-rgb), 0.22) 52%, transparent 74%);
  pointer-events: none;
}
.loc-copy { display: inline-flex; flex-direction: column; gap: 2px; }
.loc-text {
  color: rgba(248, 253, 255, var(--hud-primary-alpha)); font-size: 26px; font-weight: 800;
  letter-spacing: 0.08em; line-height: 1.14;
  text-shadow:
    calc(var(--hud-chroma-px) * -0.95) 0 0 rgba(var(--chroma-red-rgb), 0.32),
    calc(var(--hud-chroma-px) * 0.95) 0 0 rgba(var(--chroma-blue-rgb), 0.38),
    0 2px 7px rgba(0, 0, 0, 0.94);
}
.loc-ruler-bar {
  position: absolute; left: 22px; right: 24px; bottom: 5px; height: 2px;
  background: linear-gradient(90deg, rgba(var(--glow-core-rgb), 0.75) 0%, rgba(var(--accent-rgb), 0.28) 55%, transparent 100%);
  z-index: 3;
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
    <span class="loc-bar base-box-hide"></span>
    <span class="loc-bar-glow abs-layer glow-only"></span>
    <span id="locReticleSlot" class="loc-reticle-slot">
      <span class="loc-reticle-glow glow-only"></span>
      <svg class="base-box-hide" width="36" height="36" viewBox="0 0 36 36" fill="none">
        <g id="reticleOuter" style="transform-origin:18px 18px;">
          <circle cx="18" cy="18" r="14.5" stroke="rgba(${theme.accentRgb},0.72)" stroke-width="1.3" stroke-dasharray="14 6 4 6"/>
        </g>
        <g id="reticleInner" style="transform-origin:18px 18px;">
          <path d="M 18 7.5 A 10.5 10.5 0 0 1 28.5 18" stroke="rgba(${theme.glowCoreRgb},0.96)" stroke-width="2.0" stroke-linecap="round"/>
          <path d="M 18 28.5 A 10.5 10.5 0 0 1 7.5 18" stroke="rgba(${theme.accentRgb},0.55)" stroke-width="1.2" stroke-linecap="round"/>
        </g>
        <line x1="18" y1="11" x2="18" y2="14.5" stroke="rgba(${theme.glowCoreRgb},0.85)" stroke-width="1.1"/>
        <line x1="18" y1="21.5" x2="18" y2="25" stroke="rgba(${theme.glowCoreRgb},0.85)" stroke-width="1.1"/>
        <line x1="11" y1="18" x2="14.5" y2="18" stroke="rgba(${theme.glowCoreRgb},0.85)" stroke-width="1.1"/>
        <line x1="21.5" y1="18" x2="25" y2="18" stroke="rgba(${theme.glowCoreRgb},0.85)" stroke-width="1.1"/>
        <circle id="reticleCore" cx="18" cy="18" r="2.2" fill="#eefdff"/>
      </svg>
    </span>
    <span id="locCopy" class="loc-copy">
      <span id="locSub" class="micro-tag base-only"></span>
      <span id="locText" class="loc-text base-text-hide"></span>
    </span>
    <div class="loc-ruler-bar abs-layer base-box-hide"></div>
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
const collapseLine = document.getElementById('locCollapseLine');
const reticleSlot = document.getElementById('locReticleSlot');
const reticleOuter = document.getElementById('reticleOuter');
const reticleInner = document.getElementById('reticleInner');
const reticleCore = document.getElementById('reticleCore');
const locCopy = document.getElementById('locCopy');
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
    chamfer: 14,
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
  density: T.particleDensity * 0.78,
  glowIntensity: T.glowIntensity,
  rgb: TH.particleRgb,
  goldRgb: '255, 226, 138',
  zones: [{ x: 42, y: 24, w: 520, h: 94 }],
});

const fontReady = document.fonts.load('700 25px VerifiedNotoSC');
window.film = {
  duration: TIMELINE_CFG.duration,
  ready: fontReady,
  frame(t) {
    let active = null;
    for (const c of TIMELINE_CFG.cues) {
      if (t > c.start && t < c.end) { active = c; break; }
    }
    if (!active) {
      badge.style.opacity = '0';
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
      if (RENDER_PASS !== 'base') fxCtx.clearRect(0, 0, 1920, 1080);
      return;
    }

    const coordTick = String(Math.floor((t * 17) % 90) + 10);
    locSub.textContent = \`\${active.subLabel || TIMELINE_CFG.subLabel} · N64.\${coordTick}\`;
    locText.textContent = active.text || '';
    syncLocFrame();
    updateRimSweep(frameSvg, t, T.rimSweepPeriodSec, T.rimSweepIntensity, 0.65);

    // Continuously rotating tactical radar reticle
    reticleOuter.style.transform = \`rotate(\${((t * 38) % 360).toFixed(1)}deg)\`;
    reticleInner.style.transform = \`rotate(\${((-(t * 72)) % 360).toFixed(1)}deg)\`;
    reticleCore.style.opacity = (0.65 + 0.35 * Math.sin(t * 5.6)).toFixed(2);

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

    if (RENDER_PASS !== 'base') {
      const bursts = [];
      const cx = 50 + badge.offsetWidth * 0.48;
      if (!active.skipExpand) {
        bursts.push({ at: active.start, x: cx, y: 70, seedOffset: 0.8, mul: 0.95 });
      }
      if (!active.skipCollapse && lc.collapseP > 0.25) {
        bursts.push({ at: lc.collapseBurstAt, x: cx, y: 70, seedOffset: 6.1, mul: 1.15, spreadX: 2.3, spreadY: 0.9, ignoreGlobalAlpha: true });
      }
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
