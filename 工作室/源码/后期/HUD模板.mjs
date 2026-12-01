import fs from 'node:fs';
import path from 'node:path';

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
}
`;

const SHARED_MATH_JS = `
const clamp01 = v => Math.max(0, Math.min(1, v));
const easeOut = x => 1 - Math.pow(1 - clamp01(x), 3);
function winEnv(t, s, e, fi = 0.16, fo = 0.18) {
  if (t <= s || t >= e) return 0;
  let op = 1;
  if (fi > 0 && t < s + fi) op = Math.min(op, easeOut((t - s) / fi));
  if (fo > 0 && t > e - fo) op = Math.min(op, 1 - clamp01((t - (e - fo)) / fo));
  return clamp01(op);
}
`;

function safeJson(obj) {
  return JSON.stringify(obj, null, 2).replace(/<\//g, '<\\/');
}

/**
 * 1080p deterministic public livestream HUD + scrolling danmaku + VIP voice cards.
 */
export function renderLiveHudPage(cfg) {
  const data = {
    duration: Number(cfg.duration || 10),
    channel: cfg.channel || '蓝星联播 · 主频道',
    nation: cfg.nation || '龙国',
    player: cfg.player || '田啸',
    tempText: cfg.tempText || '冻林 -18℃',
    windows: Array.isArray(cfg.windows) ? cfg.windows : [],
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>${SHARED_STYLE_HEAD}
#liveLayer { position: fixed; inset: 0; width: 1920px; height: 1080px; opacity: 0; pointer-events: none; }
.hud-svg { position: fixed; inset: 0; width: 1920px; height: 1080px; z-index: 6; }
.holo-plate {
  position: relative; height: 68px; display: inline-flex; align-items: center;
  background: linear-gradient(135deg, rgba(8, 36, 68, 0.44) 0%, rgba(3, 16, 32, 0.30) 60%, rgba(2, 12, 26, 0.22) 100%);
  clip-path: polygon(12px 0, calc(100% - 12px) 0, 100% 12px, 100% calc(100% - 12px), calc(100% - 12px) 100%, 12px 100%, 0 calc(100% - 12px), 0 12px);
  box-shadow: 0 9px 28px rgba(0, 0, 0, 0.32);
}
.plate-frame { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.live-dock { position: fixed; top: 32px; left: 50px; z-index: 10; }
.live-plate { gap: 16px; padding: 0 26px 0 20px; }
.live-signal { display: inline-flex; align-items: center; gap: 10px; }
.cyan-orb-wrap { position: relative; width: 16px; height: 16px; display: inline-flex; align-items: center; justify-content: center; }
.cyan-orb-core { width: 10px; height: 10px; border-radius: 50%; background: #4ce0ff; box-shadow: 0 0 12px #1ab2ff; }
.cyan-orb-ring { position: absolute; width: 20px; height: 20px; border-radius: 50%; border: 2px solid rgba(48, 200, 255, 0.9); }
.live-word { color: #5ce1ff; font-size: 20px; font-weight: 900; letter-spacing: 0.14em; text-shadow: 0 0 12px rgba(20, 170, 255, 0.78), 0 2px 4px rgba(0,0,0,0.88); }
.tick-sep { width: 1.5px; height: 26px; background: linear-gradient(to bottom, transparent, rgba(46, 196, 255, 0.70), transparent); }
.nation-badge { color: #5ad8ff; font-size: 22px; font-weight: 800; text-shadow: 0 2px 6px rgba(0,0,0,0.88); }
.player-name { color: #f4fbff; font-size: 30px; font-weight: 900; letter-spacing: 0.06em; text-shadow: 0 2px 7px rgba(0,0,0,0.92); }
.viewer-wrap { display: inline-flex; align-items: center; gap: 10px; color: #cdeeff; font-size: 22px; font-weight: 700; font-variant-numeric: tabular-nums; text-shadow: 0 2px 6px rgba(0,0,0,0.9); }
.eq-bars { display: inline-flex; align-items: flex-end; gap: 3.5px; height: 19px; }
.eq-bars span { width: 3px; background: linear-gradient(to top, #1298f0, #66e2ff); }
.telemetry-dock { position: fixed; top: 32px; right: 50px; z-index: 10; }
.telemetry-plate { gap: 16px; padding: 0 24px; }
.link-dot { width: 10px; height: 10px; border-radius: 50%; background: #38f2b8; box-shadow: 0 0 12px rgba(56, 242, 184, 0.92); }
.sig-bars { display: inline-flex; align-items: flex-end; gap: 3.5px; height: 18px; }
.sig-bars i { display: block; width: 3.5px; }
.channel-name { color: #e8f7ff; font-size: 22px; font-weight: 800; letter-spacing: 0.05em; text-shadow: 0 2px 6px rgba(0,0,0,0.92); }
.temp-txt { color: #bceeff; font-size: 22px; font-weight: 800; text-shadow: 0 2px 6px rgba(0,0,0,0.90); }
.danmaku-dock { position: fixed; left: 50px; bottom: 128px; width: 1120px; height: 290px; z-index: 10; }
.danmaku-caption {
  display: inline-flex; align-items: center; gap: 10px; margin-bottom: 12px; padding: 5px 15px 5px 11px;
  background: rgba(4, 20, 38, 0.56); border: 1px solid rgba(43, 194, 255, 0.38); border-radius: 8px;
  color: rgba(154, 232, 255, 0.98); font-size: 19px; font-weight: 800; letter-spacing: 0.12em;
}
.dc-tick { width: 12px; height: 3px; background: #2bc2ff; box-shadow: 0 0 9px #18a8ff; }
.danmaku-viewport {
  position: relative; width: 1120px; height: 238px; overflow: hidden;
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 10%);
  mask-image: linear-gradient(to bottom, transparent 0%, #000 10%);
}
.bubble {
  position: absolute; left: 0; bottom: 0; max-width: 1100px; white-space: nowrap;
  display: inline-flex; align-items: center; gap: 9px; padding: 9px 38px 9px 18px;
  background: linear-gradient(90deg, rgba(4, 20, 38, 0.64) 0%, rgba(4, 20, 38, 0.36) 68%, transparent 98%);
  border-radius: 14px; overflow: hidden; opacity: 0;
}
.b-border {
  position: absolute; inset: 0; border: 1.6px solid rgba(114, 228, 255, 0.58);
  border-left: 3px solid rgba(94, 226, 255, 0.72); border-radius: 14px; pointer-events: none;
  -webkit-mask-image: linear-gradient(90deg, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.35) 65%, transparent 96%);
  mask-image: linear-gradient(90deg, rgba(0,0,0,0.8) 0%, rgba(0,0,0,0.35) 65%, transparent 96%);
}
.b-lvl { font-size: 20px; font-weight: 900; color: #7ae4ff; }
.b-nation { font-size: 21px; font-weight: 800; color: #3cd0ff; }
.nation-us .b-nation { color: #84b6ff; }
.nation-jp .b-nation { color: #cba4ff; }
.nation-sys .b-nation { color: #ffd978; }
.b-user { color: #9ae4ff; font-size: 24px; font-weight: 800; }
.b-msg { color: #ffffff; font-size: 27px; font-weight: 700; text-shadow: 0 2px 8px rgba(0,0,0,1); }
.bubble.voice-vip { background: linear-gradient(90deg, rgba(42, 26, 6, 0.72) 0%, rgba(22, 14, 4, 0.38) 74%, transparent 100%); }
.bubble.voice-vip .b-border { border: 1.8px solid rgba(248, 198, 76, 0.68); border-left: 3.2px solid rgba(247, 194, 66, 0.80); }
.bubble.voice-vip .b-lvl { padding: 2px 10px; background: linear-gradient(90deg, #f5b82e, #ffdf73); border-radius: 5px; color: #241400; }
.bubble.voice-vip .b-nation { color: #ffde82; }
.bubble.voice-vip .b-user { color: #ffd466; font-weight: 900; }
.bubble.voice-vip .b-msg { color: #fffdf5; font-size: 29px; font-weight: 800; }
.post-speaker { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 24px; }
</style>
</head>
<body>
<div id="liveLayer">
  <svg class="hud-svg" viewBox="0 0 1920 1080" fill="none">
    <path d="M 21 81 L 21 30 L 33 18 L 93 18" stroke="#22beff" stroke-width="3.2"/>
    <path d="M 1899 81 L 1899 30 L 1887 18 L 1827 18" stroke="#22beff" stroke-width="3.2"/>
    <path d="M 21 999 L 21 1050 L 33 1062 L 93 1062" stroke="#22beff" stroke-width="3.2"/>
    <path d="M 1899 999 L 1899 1050 L 1887 1062 L 1827 1062" stroke="#22beff" stroke-width="3.2"/>
  </svg>
  <div class="live-dock">
    <div class="holo-plate live-plate">
      <svg class="plate-frame" viewBox="0 0 400 46" preserveAspectRatio="none" fill="none">
        <polygon points="8,0.8 392,0.8 399.2,8 399.2,38 392,45.2 8,45.2 0.8,38 0.8,8" stroke="rgba(34,190,255,0.82)" stroke-width="1.2"/>
      </svg>
      <span class="live-signal">
        <span class="cyan-orb-wrap"><span id="cyanOrbRing" class="cyan-orb-ring"></span><span class="cyan-orb-core"></span></span>
        <span class="live-word">LIVE</span>
      </span>
      <span class="tick-sep"></span>
      <span id="nationBadge" class="nation-badge"></span>
      <span id="playerName" class="player-name"></span>
      <span class="tick-sep"></span>
      <span class="viewer-wrap">
        <span id="viewerVal">1.28亿</span><span>在线</span>
        <span class="eq-bars"><span id="eq1"></span><span id="eq2"></span><span id="eq3"></span><span id="eq4"></span></span>
      </span>
    </div>
  </div>
  <div class="telemetry-dock">
    <div class="holo-plate telemetry-plate">
      <svg class="plate-frame" viewBox="0 0 320 46" preserveAspectRatio="none" fill="none">
        <polygon points="8,0.8 312,0.8 319.2,8 319.2,38 312,45.2 8,45.2 0.8,38 0.8,8" stroke="rgba(34,190,255,0.82)" stroke-width="1.2"/>
      </svg>
      <span class="link-dot"></span>
      <span class="sig-bars">
        <i style="height:6px;background:#38f2b8"></i>
        <i style="height:10px;background:#3be6d8"></i>
        <i style="height:14px;background:#3cd8f2"></i>
        <i style="height:18px;background:#46ccff"></i>
      </span>
      <span id="channelName" class="channel-name"></span>
      <span class="tick-sep"></span>
      <span id="tempTxt" class="temp-txt"></span>
    </div>
  </div>
  <div class="danmaku-dock">
    <div class="danmaku-caption"><span class="dc-tick"></span><span>全球实时弹幕</span></div>
    <div id="danmakuViewport" class="danmaku-viewport"></div>
  </div>
</div>
<script type="module">
${SHARED_MATH_JS}
const TIMELINE_CFG = ${safeJson(data)};
document.getElementById('nationBadge').textContent = TIMELINE_CFG.nation;
document.getElementById('playerName').textContent = TIMELINE_CFG.player;
document.getElementById('channelName').textContent = TIMELINE_CFG.channel;
document.getElementById('tempTxt').textContent = TIMELINE_CFG.tempText;

const liveLayer = document.getElementById('liveLayer');
const cyanOrbRing = document.getElementById('cyanOrbRing');
const viewerVal = document.getElementById('viewerVal');
const viewport = document.getElementById('danmakuViewport');
const eqs = ['eq1','eq2','eq3','eq4'].map(id => document.getElementById(id));

function esc(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

const winEls = TIMELINE_CFG.windows.map(w => {
  const list = (w.comments || []).map(c => {
    const el = document.createElement('div');
    const cls = c.cls || 'nation-cn';
    el.className = \`bubble \${cls}\${c.voiceVip ? ' voice-vip' : ''}\`;
    el.innerHTML = \`<div class="b-border"></div><span class="b-lvl">LV.\${String(c.lvl ?? 12).padStart(2,'0')}</span><span class="b-nation">[\${esc(c.nation || '龙国')}]</span><span class="b-user">\${esc(c.user || '观众')}</span>\${c.voiceVip ? '<span class="post-speaker"><svg width="26" height="22" viewBox="0 0 22 18" fill="none"><path d="M2.5 6.5H6L10.5 2.5V15.5L6 11.5H2.5V6.5Z" fill="#ffe696"/><path d="M13.5 5.6C14.8 6.8 14.8 11.2 13.5 12.4" stroke="#ffeba6" stroke-width="1.6" stroke-linecap="round"/><path d="M16.2 3.4C18.3 5.8 18.3 12.2 16.2 14.6" stroke="#ffd970" stroke-width="1.6" stroke-linecap="round"/></svg></span>' : ''}<span class="b-msg">\${esc(c.msg)}</span>\`;
    viewport.appendChild(el);
    return { el, c };
  });
  return { w, list };
});

const ROW_STEP = 68;
window.film = {
  duration: TIMELINE_CFG.duration,
  ready: document.fonts.load('700 27px VerifiedNotoSC'),
  frame(t) {
    let activeGroup = null;
    let liveOp = 0;
    for (const g of winEls) {
      const fi = g.w.skipExpand ? 0 : (g.w.fi ?? 0.16);
      const fo = g.w.skipCollapse ? 0 : (g.w.fo ?? 0.18);
      const op = winEnv(t, g.w.start, g.w.end, fi, fo);
      if (op > 0) { activeGroup = g; liveOp = op; break; }
    }
    liveLayer.style.opacity = liveOp.toFixed(3);
    const orbPhase = (t % 1.1) / 1.1;
    cyanOrbRing.style.transform = \`scale(\${(0.75 + orbPhase * 0.90).toFixed(2)})\`;
    cyanOrbRing.style.opacity = ((1 - orbPhase) * 0.90).toFixed(2);
    eqs[0].style.height = (6 + Math.abs(Math.sin(t * 8.4)) * 12).toFixed(1) + 'px';
    eqs[1].style.height = (7 + Math.abs(Math.cos(t * 10.6 + 1.0)) * 11).toFixed(1) + 'px';
    eqs[2].style.height = (5 + Math.abs(Math.sin(t * 12.2 + 2.2)) * 13).toFixed(1) + 'px';
    eqs[3].style.height = (6 + Math.abs(Math.cos(t * 9.5 + 0.5)) * 11).toFixed(1) + 'px';

    for (const g of winEls) {
      if (g !== activeGroup) {
        for (const item of g.list) item.el.style.opacity = '0';
        continue;
      }
      if (g.w.tempText) document.getElementById('tempTxt').textContent = g.w.tempText;
      const baseYi = Number(g.w.baseYi ?? 1.28);
      viewerVal.textContent = \`\${(baseYi + (t - g.w.start) * 0.004).toFixed(2)}亿\`;
      const act = g.list.map(item => {
        const dt = t - Number(item.c.at || 0);
        return dt < 0 ? { item, vis: false, enter: 0, dt } : { item, vis: true, enter: easeOut(dt / 0.14), dt };
      });
      for (let i = 0; i < act.length; i++) {
        const cur = act[i];
        if (!cur.vis) { cur.item.el.style.opacity = '0'; continue; }
        let rowsAbove = 0;
        for (let j = i + 1; j < act.length; j++) if (act[j].vis) rowsAbove += act[j].enter;
        const retire = rowsAbove <= 2.0 ? 1 : clamp01(1 - (rowsAbove - 2.0) / 0.55);
        const y = -(rowsAbove * ROW_STEP) + (1 - cur.enter) * 18;
        cur.item.el.style.opacity = (cur.enter * retire).toFixed(3);
        cur.item.el.style.transform = \`translateY(\${y.toFixed(1)}px)\`;
      }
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
  const data = {
    duration: Number(cfg.duration || 10),
    cues: Array.isArray(cfg.cues) ? cfg.cues : [],
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>${SHARED_STYLE_HEAD}
.sys-bar {
  position: fixed; top: 36px; right: 52px; display: inline-flex; align-items: center; gap: 12px;
  padding: 13px 26px; background: rgba(12, 34, 46, 0.82); border: 1.8px solid rgba(88, 224, 240, 0.62);
  border-left: 4.5px solid #58e0f0; border-radius: 10px; box-shadow: 0 9px 28px rgba(0, 0, 0, 0.45);
  opacity: 0; transform: translateY(-8px);
}
.sys-bar.warn {
  border-color: rgba(255, 96, 86, 0.82); border-left-color: #ff5648;
  background: rgba(44, 14, 18, 0.84);
}
.sys-orb { width: 10px; height: 10px; border-radius: 50%; background: #58e0f0; box-shadow: 0 0 12px rgba(88, 224, 240, 0.95); }
.sys-bar.warn .sys-orb { background: #ff5648; box-shadow: 0 0 12px rgba(255, 86, 72, 0.95); }
.sys-txt { color: #e6fbff; font-size: 24px; font-weight: 800; letter-spacing: 0.04em; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.92); }
.sys-val { color: #ffd978; font-size: 26px; font-weight: 900; font-variant-numeric: tabular-nums; margin-left: 6px; }
</style>
</head>
<body>
<div id="sysBar" class="sys-bar">
  <span class="sys-orb"></span>
  <span id="sysTxt" class="sys-txt"></span>
  <span id="sysVal" class="sys-val"></span>
</div>
<script type="module">
${SHARED_MATH_JS}
const TIMELINE_CFG = ${safeJson(data)};
const bar = document.getElementById('sysBar');
const txt = document.getElementById('sysTxt');
const valEl = document.getElementById('sysVal');

window.film = {
  duration: TIMELINE_CFG.duration,
  ready: document.fonts.load('700 24px VerifiedNotoSC'),
  frame(t) {
    let active = null;
    let op = 0;
    for (const c of TIMELINE_CFG.cues) {
      const envOp = winEnv(t, c.start, c.end, c.fi ?? 0.16, c.fo ?? 0.18);
      if (envOp > 0) { active = c; op = envOp; break; }
    }
    if (!active) {
      bar.style.opacity = '0';
      return;
    }
    bar.classList.toggle('warn', active.variant === 'warn');
    txt.textContent = active.text || '';
    if (Number.isFinite(active.fromValue) && Number.isFinite(active.toValue)) {
      const dur = Math.max(0.1, Number(active.animDur ?? (active.end - active.start) * 0.45));
      const p = easeOut(clamp01((t - active.start - 0.12) / dur));
      const cur = Math.round(active.fromValue + (active.toValue - active.fromValue) * p);
      valEl.textContent = \`\${cur}\${active.unit || ''}\`;
      valEl.style.display = 'inline';
    } else {
      valEl.textContent = '';
      valEl.style.display = 'none';
    }
    bar.style.opacity = op.toFixed(3);
    bar.style.transform = \`translateY(\${(-8 * (1 - op)).toFixed(2)}px)\`;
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
  const data = {
    duration: Number(cfg.duration || 10),
    cues: Array.isArray(cfg.cues) ? cfg.cues : [],
  };

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<style>${SHARED_STYLE_HEAD}
.loc-wrap { position: fixed; top: 42px; left: 54px; opacity: 0; transform: translateY(-8px); pointer-events: none; }
.loc-badge {
  position: relative; display: inline-flex; align-items: center; gap: 14px; padding: 13px 26px 13px 20px;
  background: linear-gradient(135deg, rgba(6, 26, 48, 0.78) 0%, rgba(4, 16, 30, 0.62) 100%);
  clip-path: polygon(12px 0, calc(100% - 12px) 0, 100% 12px, 100% calc(100% - 12px), calc(100% - 12px) 100%, 12px 100%, 0 calc(100% - 12px), 0 12px);
  box-shadow: 0 9px 28px rgba(0, 0, 0, 0.36);
}
.loc-border { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.loc-bar { width: 4.5px; height: 24px; border-radius: 2px; background: linear-gradient(to bottom, #6ce8ff, #1ca6ff); box-shadow: 0 0 12px rgba(48, 198, 255, 0.85); }
.loc-text { color: #edf8ff; font-size: 25px; font-weight: 700; letter-spacing: 0.08em; text-shadow: 0 2px 6px rgba(0, 0, 0, 0.92); }
</style>
</head>
<body>
<div id="locWrap" class="loc-wrap">
  <div class="loc-badge">
    <svg class="loc-border" viewBox="0 0 360 40" preserveAspectRatio="none" fill="none">
      <polygon points="8,0.8 352,0.8 359.2,8 359.2,32 352,39.2 8,39.2 0.8,32 0.8,8" stroke="rgba(54,202,255,0.72)" stroke-width="1.2"/>
    </svg>
    <span class="loc-bar"></span>
    <span id="locText" class="loc-text"></span>
  </div>
</div>
<script type="module">
${SHARED_MATH_JS}
const TIMELINE_CFG = ${safeJson(data)};
const wrap = document.getElementById('locWrap');
const locText = document.getElementById('locText');

window.film = {
  duration: TIMELINE_CFG.duration,
  ready: document.fonts.load('700 25px VerifiedNotoSC'),
  frame(t) {
    let active = null;
    let op = 0;
    for (const c of TIMELINE_CFG.cues) {
      const envOp = winEnv(t, c.start, c.end, c.fi ?? 0.24, c.fo ?? 0.24);
      if (envOp > 0) { active = c; op = envOp; break; }
    }
    if (!active) { wrap.style.opacity = '0'; return; }
    locText.textContent = active.text || '';
    wrap.style.opacity = op.toFixed(3);
    wrap.style.transform = \`translateY(\${(-8 * (1 - op)).toFixed(2)}px)\`;
  }
};
window.film.frame(0);
</script>
</body>
</html>`;
}

/**
 * 1080p deterministic 2.5D static-image Ken Burns + subtle particle salvage overlay.
 */
export function renderParallax25dPage(cfg) {
  const cues = Array.isArray(cfg.cues) ? cfg.cues : [];
  const data = {
    duration: Number(cfg.duration || 4),
    cues,
  };
  const preloadTags = [...new Set(cues.flatMap(c => [c.bgSrc, c.fgSrc]).filter(Boolean))]
    .map(src => `<link rel="preload" as="image" href="${String(src).replace(/"/g, '&quot;')}">`)
    .join('\n');

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
${preloadTags}
<style>${SHARED_STYLE_HEAD}
#stage { position: fixed; inset: 0; width: 1920px; height: 1080px; overflow: hidden; opacity: 0; }
#bgImg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: center center; }
#fgImg { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; transform-origin: center center; display: none; }
#dust { position: absolute; inset: 0; width: 1920px; height: 1080px; pointer-events: none; }
</style>
</head>
<body>
<div id="stage">
  <img id="bgImg" alt="" />
  <img id="fgImg" alt="" />
  <canvas id="dust" width="1920" height="1080"></canvas>
</div>
<script type="module">
${SHARED_MATH_JS}
const TIMELINE_CFG = ${safeJson(data)};
const stage = document.getElementById('stage');
const bgImg = document.getElementById('bgImg');
const fgImg = document.getElementById('fgImg');
const canvas = document.getElementById('dust');
const ctx = canvas.getContext('2d');

const MOTES = Array.from({ length: 28 }, (_, i) => ({
  x0: ((i * 197) % 1920),
  y0: ((i * 313) % 1080),
  vx: 14 + (i % 5) * 6,
  vy: -18 - (i % 4) * 5,
  r: 1.5 + (i % 3) * 1.1,
  a: 0.25 + (i % 4) * 0.12,
}));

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
    if (active.particles !== false) {
      for (const m of MOTES) {
        const x = ((m.x0 + m.vx * t) % 1920 + 1920) % 1920;
        const y = ((m.y0 + m.vy * t) % 1080 + 1080) % 1080;
        ctx.fillStyle = \`rgba(190, 240, 255, \${m.a})\`;
        ctx.beginPath();
        ctx.arc(x, y, m.r, 0, Math.PI * 2);
        ctx.fill();
      }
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
