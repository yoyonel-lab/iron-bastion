import * as THREE from 'three';
import { getStateCaps } from '../core/gameFsm.js';

const _nearWorld = new THREE.Vector3();
const _farWorld = new THREE.Vector3();

function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return [cx + Math.cos(rad) * r, cy + Math.sin(rad) * r];
}

function arcPath(cx, cy, r, startDeg, endDeg) {
  const [x0, y0] = polar(cx, cy, r, startDeg);
  const [x1, y1] = polar(cx, cy, r, endDeg);
  const large = Math.abs(endDeg - startDeg) > 180 ? 1 : 0;
  const sweep = endDeg > startDeg ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} ${sweep} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function buildTicks(cx, cy, rIn, rOut, angles) {
  let d = '';
  for (let i = 0; i < angles.length; i++) {
    const [x0, y0] = polar(cx, cy, rIn, angles[i]);
    const [x1, y1] = polar(cx, cy, rOut, angles[i]);
    d += `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)} `;
  }
  return d.trim();
}

function buildNearReticleMarkup() {
  const cx = 110;
  const cy = 110;
  const magTopOuter = arcPath(cx, cy, 74, -128, -52);
  const magTopInner = arcPath(cx, cy, 69, -124, -56);
  const magBotOuter = arcPath(cx, cy, 74, 52, 128);
  const magBotInner = arcPath(cx, cy, 69, 56, 124);
  const magTicks = buildTicks(cx, cy, 74, 79, [-122, -108, -90, -72, -58, 58, 72, 90, 108, 122]);

  // Left sleek cyan curved rail + outward angled end tabs + fine inner ticks
  const leftCyan = arcPath(cx, cy, 62, 140, 220);
  const leftCyanOuter = arcPath(cx, cy, 67, 148, 212);
  const leftTicks = buildTicks(cx, cy, 57, 62, [148, 158, 168, 178, 188, 198, 208]);
  const [lt0x, lt0y] = polar(cx, cy, 62, 220);
  const [lt1x, lt1y] = polar(cx, cy, 73, 226);
  const [lb0x, lb0y] = polar(cx, cy, 62, 140);
  const [lb1x, lb1y] = polar(cx, cy, 73, 134);

  // Lower-left segmented amber-orange charge/boost arc (5 crisp segments matching Pics!)
  const amberSegs = [
    arcPath(cx, cy, 74, 142, 150),
    arcPath(cx, cy, 74, 152, 160),
    arcPath(cx, cy, 74, 162, 170),
    arcPath(cx, cy, 74, 172, 180),
    arcPath(cx, cy, 74, 182, 190),
  ];

  // Right nested cyan + mint-green targeting brackets + horizontal wing hairline
  const rightCyan = arcPath(cx, cy, 62, -40, 40);
  const rightMint = arcPath(cx, cy, 74, -36, 36);
  const rightOuter = arcPath(cx, cy, 80, -24, 24);
  const rightTicks = buildTicks(cx, cy, 62, 68, [-32, -16, 0, 16, 32]);
  const [rt0x, rt0y] = polar(cx, cy, 62, -40);
  const [rt1x, rt1y] = polar(cx, cy, 74, -46);
  const [rb0x, rb0y] = polar(cx, cy, 62, 40);
  const [rb1x, rb1y] = polar(cx, cy, 74, 46);

  return `
    <svg viewBox="0 0 220 220" width="184" height="184" fill="none" xmlns="http://www.w3.org/2000/svg">
      <defs>
        <filter id="ret-glow" x="-15%" y="-15%" width="130%" height="130%">
          <feGaussianBlur stdDeviation="0.65" result="b" />
          <feMerge>
            <feMergeNode in="b" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>
      <g filter="url(#ret-glow)">
        <!-- Center ultra-fine diagonal X crosshair + pinpoint dot -->
        <g stroke="#9ef79a" stroke-width="1.05" stroke-linecap="round" opacity="0.86">
          <line x1="86" y1="86" x2="101" y2="101" />
          <line x1="134" y1="86" x2="119" y2="101" />
          <line x1="86" y1="134" x2="101" y2="119" />
          <line x1="134" y1="134" x2="119" y2="119" />
          <circle cx="110" cy="110" r="1.25" fill="#d9ff9e" stroke="none" />
        </g>

        <!-- Top & Bottom Crisp Broken Magenta Arcs -->
        <g stroke="#df58ff" stroke-linecap="round">
          <path d="${magTopOuter}" stroke-width="1.3" opacity="0.88" />
          <path d="${magTopInner}" stroke-width="0.8" stroke-dasharray="4 3" opacity="0.52" />
          <path d="${magBotOuter}" stroke-width="1.3" opacity="0.88" />
          <path d="${magBotInner}" stroke-width="0.8" stroke-dasharray="4 3" opacity="0.52" />
          <path d="${magTicks}" stroke-width="0.95" opacity="0.72" />
        </g>

        <!-- Left Cyan Curved Bracket + Angled Tabs -->
        <g stroke="#4de8ff" stroke-linecap="round">
          <path d="${leftCyan}" stroke-width="1.2" opacity="0.88" />
          <path d="${leftCyanOuter}" stroke-width="0.8" opacity="0.44" />
          <path d="${leftTicks}" stroke-width="0.85" opacity="0.62" />
          <line x1="${lt0x.toFixed(1)}" y1="${lt0y.toFixed(1)}" x2="${lt1x.toFixed(1)}" y2="${lt1y.toFixed(1)}" stroke-width="1.1" />
          <line x1="${lb0x.toFixed(1)}" y1="${lb0y.toFixed(1)}" x2="${lb1x.toFixed(1)}" y2="${lb1y.toFixed(1)}" stroke-width="1.1" />
        </g>

        <!-- Lower-Left Segmented Amber-Orange Gauge -->
        <g id="ret-amber-segs" stroke="#ff9d2e" stroke-width="2.7" stroke-linecap="butt">
          ${amberSegs.map((d, idx) => `<path data-seg="${idx}" d="${d}" />`).join('')}
        </g>

        <!-- Right Nested Cyan & Mint-Emerald Brackets + Wing Hairline -->
        <g stroke-linecap="round">
          <path d="${rightCyan}" stroke="#4de8ff" stroke-width="1.15" opacity="0.85" />
          <path d="${rightMint}" stroke="#52f7b0" stroke-width="1.8" opacity="0.84" />
          <path d="${rightOuter}" stroke="#4de8ff" stroke-width="0.8" opacity="0.48" />
          <path d="${rightTicks}" stroke="#6ff7c6" stroke-width="0.85" opacity="0.65" />
          <line x1="184" y1="110" x2="200" y2="110" stroke="#7ff7c8" stroke-width="1.05" opacity="0.74" />
          <line x1="${rt0x.toFixed(1)}" y1="${rt0y.toFixed(1)}" x2="${rt1x.toFixed(1)}" y2="${rt1y.toFixed(1)}" stroke="#4de8ff" stroke-width="1.05" />
          <line x1="${rb0x.toFixed(1)}" y1="${rb0y.toFixed(1)}" x2="${rb1x.toFixed(1)}" y2="${rb1y.toFixed(1)}" stroke="#52f7b0" stroke-width="1.05" />
        </g>
      </g>
    </svg>
  `;
}

function mountSvgMarkup(container, svgMarkup) {
  if (typeof DOMParser !== 'undefined' && typeof container.appendChild === 'function') {
    const doc = new DOMParser().parseFromString(svgMarkup.trim(), 'image/svg+xml');
    if (doc?.documentElement) {
      container.appendChild(
        document.importNode ? document.importNode(doc.documentElement, true) : doc.documentElement
      );
      return;
    }
  }
  container.dataset = { ...(container.dataset || {}), svgMounted: '1' };
}

/**
 * Razor-sharp 1:1 SVG vector aiming reticle projected directly from the 3D laser aim ray
 * (`arwing.reticleNear` at 30m and subtle depth cue `arwing.reticleFar` at 65m).
 * Self-mounted inside `#hud` so `index.html` and `styles/main.css` stay conflict-free.
 */
export function createReticleOverlay() {
  if (typeof document === 'undefined') {
    return { update() {} };
  }
  const hudEl = document.getElementById?.('hud');
  if (!hudEl || typeof hudEl.appendChild !== 'function' || typeof document.createElement !== 'function') {
    return { update() {} };
  }

  const root = document.createElement('div');
  root.id = 'hud-reticle-layer';
  root.setAttribute?.('aria-hidden', 'true');
  if (root.style) {
    root.style.cssText =
      'position:fixed;inset:0;pointer-events:none;z-index:11;overflow:hidden;contain:layout style paint;';
  }

  const nearEl = document.createElement('div');
  if (nearEl.style) {
    nearEl.style.cssText =
      'position:absolute;left:0;top:0;width:184px;height:184px;margin-left:-92px;margin-top:-92px;will-change:transform,opacity;contain:layout style;opacity:0.52;display:none;';
  }
  mountSvgMarkup(nearEl, buildNearReticleMarkup());

  const farEl = document.createElement('div');
  if (farEl.style) {
    farEl.style.cssText =
      'position:absolute;left:0;top:0;width:24px;height:24px;margin-left:-12px;margin-top:-12px;will-change:transform;contain:layout style;display:none;opacity:0.38;';
  }
  mountSvgMarkup(
    farEl,
    '<svg viewBox="0 0 28 28" width="24" height="24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M14 5 L23 14 L14 23 L5 14 Z" stroke="#ffbe4d" stroke-width="1.0"/><circle cx="14" cy="14" r="1.2" fill="#ffbe4d"/></svg>'
  );

  root.appendChild?.(farEl);
  root.appendChild?.(nearEl);
  hudEl.appendChild(root);

  const amberSegEls = [...(nearEl.querySelectorAll?.('#ret-amber-segs path') || [])];
  let lastBoostLit = -1;
  let visible = false;
  let lastNearTf = '';
  let lastNearOp = '';
  let lastFarTf = '';
  let cachedW = typeof window !== 'undefined' ? window.innerWidth : 1280;
  let cachedH = typeof window !== 'undefined' ? window.innerHeight : 720;
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener(
      'resize',
      () => {
        cachedW = window.innerWidth;
        cachedH = window.innerHeight;
      },
      { passive: true }
    );
  }

  function setVisible(show) {
    if (visible === show) return;
    visible = show;
    const d = show ? 'block' : 'none';
    nearEl.style.display = d;
    farEl.style.display = d;
  }

  function syncNearStyle(nx, ny, state) {
    const hitT = state.reticleHitTimer || 0;
    const hitU = Math.min(1, Math.max(0, hitT / 0.12));
    const hasLock = Boolean(state.lockedTarget && state.lockedTarget.alive);
    const scale = hitU > 0 ? (state.reticleHitKind === 'armor' ? 1 - 0.1 * hitU : 1 + 0.1 * hitU) : 1;
    const nearTf = `translate3d(${nx.toFixed(1)}px, ${ny.toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
    if (nearTf !== lastNearTf) {
      lastNearTf = nearTf;
      nearEl.style.transform = nearTf;
    }
    const nearOp = Math.min(0.88, 0.5 + hitU * 0.36 + (hasLock ? 0.24 : 0)).toFixed(2);
    if (nearOp !== lastNearOp) {
      lastNearOp = nearOp;
      nearEl.style.opacity = nearOp;
    }
  }

  function syncFarStyle(arwing, camera, w, h) {
    if (!arwing.reticleFar) return;
    arwing.reticleFar.getWorldPosition(_farWorld);
    _farWorld.project(camera);
    const fx = (_farWorld.x * 0.5 + 0.5) * w;
    const fy = (-_farWorld.y * 0.5 + 0.5) * h;
    const farTf = `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0)`;
    if (farTf !== lastFarTf) {
      lastFarTf = farTf;
      farEl.style.transform = farTf;
    }
  }

  function syncBoostSegments(boost) {
    const boostLit = Math.max(1, Math.ceil(((boost ?? 100) / 100) * amberSegEls.length));
    if (boostLit === lastBoostLit) return;
    lastBoostLit = boostLit;
    for (let i = 0; i < amberSegEls.length; i++) {
      amberSegEls[i].style.opacity = i < boostLit ? '0.96' : '0.2';
    }
  }

  function update(arwing, camera, state) {
    const show = Boolean(
      arwing?.reticleNear &&
      camera &&
      state &&
      getStateCaps(state.fsm.current).canFire &&
      !document.body.classList.contains('photo-mode')
    );
    if (!show) {
      setVisible(false);
      return;
    }

    arwing.reticleNear.getWorldPosition(_nearWorld);
    _nearWorld.project(camera);
    if (_nearWorld.z > 1) {
      setVisible(false);
      return;
    }

    const w = cachedW || window.innerWidth;
    const h = cachedH || window.innerHeight;
    syncNearStyle((_nearWorld.x * 0.5 + 0.5) * w, (-_nearWorld.y * 0.5 + 0.5) * h, state);
    syncFarStyle(arwing, camera, w, h);
    syncBoostSegments(state.boost);
    setVisible(true);
  }

  return { update };
}
