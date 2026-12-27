// @ts-check
import * as THREE from 'three';
import { getStateCaps } from '../core/gameFsm.js';

const _nearWorld = new THREE.Vector3();
const _farWorld = new THREE.Vector3();
const CX = 110;
const RETICLE_OVERLAY_HIT_FLASH_SEC = 0.12;
const FAR_SVG =
  '<svg viewBox="0 0 28 28" width="24" height="24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M14 5 L23 14 L14 23 L5 14 Z" stroke="#ffbe4d" stroke-width="1.0"/><circle cx="14" cy="14" r="1.2" fill="#ffbe4d"/></svg>';

const polar = (r, deg) => {
  const rad = (deg * Math.PI) / 180;
  return [CX + Math.cos(rad) * r, CX + Math.sin(rad) * r];
};
const arc = (r, a0, a1) => {
  const [x0, y0] = polar(r, a0),
    [x1, y1] = polar(r, a1);
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${Math.abs(a1 - a0) > 180 ? 1 : 0} ${a1 > a0 ? 1 : 0} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};
const ticks = (rIn, rOut, angles) =>
  angles
    .map((a) => {
      const [x0, y0] = polar(rIn, a),
        [x1, y1] = polar(rOut, a);
      return `M ${x0.toFixed(1)} ${y0.toFixed(1)} L ${x1.toFixed(1)} ${y1.toFixed(1)}`;
    })
    .join(' ');
const tabLine = (r0, a0, r1, a1, extra = '') => {
  const [x0, y0] = polar(r0, a0),
    [x1, y1] = polar(r1, a1);
  return `<line x1="${x0.toFixed(1)}" y1="${y0.toFixed(1)}" x2="${x1.toFixed(1)}" y2="${y1.toFixed(1)}" ${extra}/>`;
};

function buildNearReticleMarkup() {
  const amber = Array.from(
    { length: 5 },
    (_, i) => `<path data-seg="${i}" d="${arc(74, 142 + i * 10, 150 + i * 10)}" />`
  ).join('');
  return `<svg viewBox="0 0 220 220" width="184" height="184" fill="none" xmlns="http://www.w3.org/2000/svg"><defs><filter id="ret-glow" x="-15%" y="-15%" width="130%" height="130%"><feGaussianBlur stdDeviation="0.65" result="b" /><feMerge><feMergeNode in="b" /><feMergeNode in="SourceGraphic" /></feMerge></filter></defs><g filter="url(#ret-glow)"><g stroke="#9ef79a" stroke-width="1.05" stroke-linecap="round" opacity="0.86"><line x1="86" y1="86" x2="101" y2="101" /><line x1="134" y1="86" x2="119" y2="101" /><line x1="86" y1="134" x2="101" y2="119" /><line x1="134" y1="134" x2="119" y2="119" /><circle cx="110" cy="110" r="1.25" fill="#d9ff9e" stroke="none" /></g><g stroke="#df58ff" stroke-linecap="round"><path d="${arc(74, -128, -52)}" stroke-width="1.3" opacity="0.88" /><path d="${arc(69, -124, -56)}" stroke-width="0.8" stroke-dasharray="4 3" opacity="0.52" /><path d="${arc(74, 52, 128)}" stroke-width="1.3" opacity="0.88" /><path d="${arc(69, 56, 124)}" stroke-width="0.8" stroke-dasharray="4 3" opacity="0.52" /><path d="${ticks(74, 79, [-122, -108, -90, -72, -58, 58, 72, 90, 108, 122])}" stroke-width="0.95" opacity="0.72" /></g><g stroke="#4de8ff" stroke-linecap="round"><path d="${arc(62, 140, 220)}" stroke-width="1.2" opacity="0.88" /><path d="${arc(67, 148, 212)}" stroke-width="0.8" opacity="0.44" /><path d="${ticks(57, 62, [148, 158, 168, 178, 188, 198, 208])}" stroke-width="0.85" opacity="0.62" />${tabLine(62, 220, 73, 226, 'stroke-width="1.1"')}${tabLine(62, 140, 73, 134, 'stroke-width="1.1"')}</g><g id="ret-amber-segs" stroke="#ff9d2e" stroke-width="2.7" stroke-linecap="butt">${amber}</g><g stroke-linecap="round"><path d="${arc(62, -40, 40)}" stroke="#4de8ff" stroke-width="1.15" opacity="0.85" /><path d="${arc(74, -36, 36)}" stroke="#52f7b0" stroke-width="1.8" opacity="0.84" /><path d="${arc(80, -24, 24)}" stroke="#4de8ff" stroke-width="0.8" opacity="0.48" /><path d="${ticks(62, 68, [-32, -16, 0, 16, 32])}" stroke="#6ff7c6" stroke-width="0.85" opacity="0.65" /><line x1="184" y1="110" x2="200" y2="110" stroke="#7ff7c8" stroke-width="1.05" opacity="0.74" />${tabLine(62, -40, 74, -46, 'stroke="#4de8ff" stroke-width="1.05"')}${tabLine(62, 40, 74, 46, 'stroke="#52f7b0" stroke-width="1.05"')}</g></g></svg>`;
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
 * Razor-sharp 1:1 SVG vector aiming reticle projected from 3D laser aim ray.
 * Falls back to a no-op `{ update() {} }` when DOM or `#hud` is unavailable.
 * @returns {{ update: (arwing: any, camera: THREE.Camera|null|undefined, state: any) => void }}
 */
export function createReticleOverlay() {
  if (typeof document === 'undefined') return { update() {} };
  const hudEl = document.getElementById?.('hud');
  if (!hudEl || typeof hudEl.appendChild !== 'function' || typeof document.createElement !== 'function')
    return { update() {} };

  const mkDiv = (css, id = '') => {
    const el = document.createElement('div');
    if (id) el.id = id;
    if (el.style) el.style.cssText = css;
    return el;
  };
  const root = mkDiv(
    'position:fixed;inset:0;pointer-events:none;z-index:11;overflow:hidden;contain:strict;',
    'hud-reticle-layer'
  );
  root.setAttribute?.('aria-hidden', 'true');
  const nearEl = mkDiv(
    'position:absolute;left:0;top:0;width:184px;height:184px;margin-left:-92px;margin-top:-92px;will-change:transform,opacity;opacity:0.52;display:none;'
  );
  const farEl = mkDiv(
    'position:absolute;left:0;top:0;width:24px;height:24px;margin-left:-12px;margin-top:-12px;will-change:transform;display:none;opacity:0.38;'
  );
  mountSvgMarkup(nearEl, buildNearReticleMarkup());
  mountSvgMarkup(farEl, FAR_SVG);
  root.appendChild?.(farEl);
  root.appendChild?.(nearEl);
  hudEl.appendChild(root);

  const amberSegEls = /** @type {SVGElement[]} */ ([...(nearEl.querySelectorAll?.('#ret-amber-segs path') || [])]);
  let lastBoostLit = -1,
    visible = false,
    lastNearTf = '',
    lastNearOp = '',
    lastFarTf = '';

  const setVisible = (show) => {
    if (visible === show) return;
    visible = show;
    nearEl.style.display = farEl.style.display = show ? 'block' : 'none';
  };

  function syncFarReticle(arwing, camera, w, h) {
    if (!arwing.reticleFar) return;
    arwing.reticleFar.getWorldPosition(_farWorld);
    _farWorld.project(camera);
    const farTf = `translate3d(${((_farWorld.x * 0.5 + 0.5) * w).toFixed(1)}px, ${((-_farWorld.y * 0.5 + 0.5) * h).toFixed(1)}px, 0)`;
    if (farTf === lastFarTf) return;
    lastFarTf = farTf;
    farEl.style.transform = farTf;
  }

  function update(arwing, camera, state) {
    if (
      !arwing?.reticleNear ||
      !camera ||
      !state ||
      !getStateCaps(state.fsm.current).canFire ||
      document.body.classList.contains('photo-mode')
    )
      return setVisible(false);
    arwing.reticleNear.getWorldPosition(_nearWorld);
    _nearWorld.project(camera);
    if (_nearWorld.z > 1) return setVisible(false);

    const w = window.innerWidth,
      h = window.innerHeight;
    const hitU = Math.min(1, Math.max(0, (state.reticleHitTimer || 0) / RETICLE_OVERLAY_HIT_FLASH_SEC));
    const hasLock = Boolean(state.lockedTarget?.alive);
    const scale = hitU > 0 ? (state.reticleHitKind === 'armor' ? 1 - 0.1 * hitU : 1 + 0.1 * hitU) : 1;
    const nearTf = `translate3d(${((_nearWorld.x * 0.5 + 0.5) * w).toFixed(1)}px, ${((-_nearWorld.y * 0.5 + 0.5) * h).toFixed(1)}px, 0) scale(${scale.toFixed(3)})`;
    if (nearTf !== lastNearTf) {
      lastNearTf = nearTf;
      nearEl.style.transform = nearTf;
    }
    const nearOp = Math.min(0.88, 0.5 + hitU * 0.36 + (hasLock ? 0.24 : 0)).toFixed(2);
    if (nearOp !== lastNearOp) {
      lastNearOp = nearOp;
      nearEl.style.opacity = nearOp;
    }
    syncFarReticle(arwing, camera, w, h);
    const boostLit = Math.max(1, Math.ceil(((state.boost ?? 100) / 100) * amberSegEls.length));
    if (boostLit !== lastBoostLit) {
      lastBoostLit = boostLit;
      for (let i = 0; i < amberSegEls.length; i++) amberSegEls[i].style.opacity = i < boostLit ? '0.96' : '0.2';
    }
    setVisible(true);
  }

  return { update };
}
