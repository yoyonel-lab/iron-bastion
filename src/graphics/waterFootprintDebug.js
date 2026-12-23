// @ts-check
/**
 * ST4D F4 debug helper visualizing physical water splash footprints, vertical column rulers,
 * expanding ripple rings, and rotating debris XZ bounding footprints.
 *
 * @module graphics/waterFootprintDebug
 */

import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SPLASH_ENVELOPE, evalSplashLiveEnvelope } from '../core/waterSurface.js';

const MAX_FOOTPRINTS = 24;
const FOOTPRINT_TTL_S = 2.2;
const SEGS = 20;
const FOOTPRINT_CORRIDOR_MAX_Z_M = 32;
const FOOTPRINT_CORRIDOR_MIN_Z_M = -220;
const COS = /* @__PURE__ */ new Float32Array(SEGS + 1);
const SIN = /* @__PURE__ */ new Float32Array(SEGS + 1);
for (let i = 0; i <= SEGS; i++) {
  const a = (i / SEGS) * Math.PI * 2;
  COS[i] = Math.cos(a);
  SIN[i] = Math.sin(a);
}

const _cObj = /* @__PURE__ */ new THREE.Color(0xff00ff);
const _cCol = /* @__PURE__ */ new THREE.Color(0x22d3ee);
const _cRing = /* @__PURE__ */ new THREE.Color(0xfacc15);
const _cDebris = /* @__PURE__ */ new THREE.Color(0xfbbf24);
const _mRot = /* @__PURE__ */ new THREE.Matrix4();
const _env = { colRadius: 0, colHeight: 0, ringRadius: 0, colAlive: false, ringAlive: false };
const _fp = { hx: 0.5, hz: 0.5 };
const r2 = (v) => Number(v.toFixed(2));

function pushSeg(v, c, x0, y0, z0, x1, y1, z1, col) {
  if (v.count + 2 > v.max) return;
  const i = v.count * 3;
  const va = v.arr;
  const ca = c.arr;
  va[i] = x0;
  va[i + 1] = y0;
  va[i + 2] = z0;
  va[i + 3] = x1;
  va[i + 4] = y1;
  va[i + 5] = z1;
  ca[i] = ca[i + 3] = col.r;
  ca[i + 1] = ca[i + 4] = col.g;
  ca[i + 2] = ca[i + 5] = col.b;
  v.count += 2;
}

function pushEllipseXZ(v, c, cx, y, cz, rx, rz, col) {
  for (let i = 0; i < SEGS; i++) {
    pushSeg(v, c, cx + COS[i] * rx, y, cz + SIN[i] * rz, cx + COS[i + 1] * rx, y, cz + SIN[i + 1] * rz, col);
  }
}

function pushRectAndRuler(v, c, s, z, age) {
  const { x, y, objHx: hx, objHz: hz } = s;
  const y0 = y + 0.22;
  const x0 = x - hx;
  const x1 = x + hx;
  const z0 = z - hz;
  const z1 = z + hz;
  pushSeg(v, c, x0, y0, z0, x1, y0, z0, _cObj);
  pushSeg(v, c, x1, y0, z0, x1, y0, z1, _cObj);
  pushSeg(v, c, x1, y0, z1, x0, y0, z1, _cObj);
  pushSeg(v, c, x0, y0, z1, x0, y0, z0, _cObj);
  pushSeg(v, c, x0, y0, z0, x1, y0, z1, _cObj);
  pushSeg(v, c, x1, y0, z0, x0, y0, z1, _cObj);
  pushEllipseXZ(v, c, x, y0, z, hx, hz, _cObj);
  const env = evalSplashLiveEnvelope(age, s.colLife, s.ringLife, s.widthScale, s.heightScale, _env);
  if (env.colAlive) {
    const cy = y + 0.26;
    pushEllipseXZ(v, c, x, cy, z, env.colRadius, env.colRadius, _cCol);
    if (env.colHeight > 0.05) {
      const y1 = cy + env.colHeight;
      const cap = clamp(env.colHeight * 0.08, 0.28, 1.4);
      const step = env.colHeight > 12 ? 4 : env.colHeight > 5 ? 2 : 1;
      const tick = cap * 0.55;
      pushSeg(v, c, x, cy, z, x, y1, z, _cCol);
      pushSeg(v, c, x - cap, y1, z, x + cap, y1, z, _cCol);
      pushSeg(v, c, x, y1, z - cap, x, y1, z + cap, _cCol);
      for (let h = step; h < env.colHeight - 0.2; h += step)
        pushSeg(v, c, x - tick, cy + h, z, x + tick, cy + h, z, _cCol);
    }
  }
  if (env.ringAlive) pushEllipseXZ(v, c, x, y + 0.16, z, env.ringRadius, env.ringRadius, _cRing);
}

/**
 * Computes the world-space axis-aligned XZ half-extents (`m`) of a potentially rotated debris slot into `out` (zero-GC).
 *
 * @param {{ mesh?: { geometry?: THREE.BufferGeometry }, scale?: number, currQuat?: THREE.Quaternion } | null} d - Debris slot.
 * @param {{ hx: number, hz: number }} out - Pre-allocated XZ half-extent struct.
 * @returns {{ hx: number, hz: number }} Populated `out` struct.
 */
export function computeDebrisFootprintXZ(d, out) {
  const geo = d?.mesh?.geometry;
  const sc = d?.scale || 1;
  if (!geo) {
    out.hx = out.hz = 0.5 * sc;
    return out;
  }
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const lx = ((bb.max.x - bb.min.x) * 0.5 || 0.35) * sc;
  const ly = ((bb.max.y - bb.min.y) * 0.5 || 0.35) * sc;
  const lz = ((bb.max.z - bb.min.z) * 0.5 || 0.35) * sc;
  if (d.currQuat) {
    const e = _mRot.makeRotationFromQuaternion(d.currQuat).elements;
    out.hx = Math.abs(e[0]) * lx + Math.abs(e[4]) * ly + Math.abs(e[8]) * lz;
    out.hz = Math.abs(e[2]) * lx + Math.abs(e[6]) * ly + Math.abs(e[10]) * lz;
  } else {
    out.hx = lx;
    out.hz = lz;
  }
  return out;
}

function drawDebrisBoxes(verts, cols, pool, pushBoxEdges) {
  if (!pool || !pushBoxEdges) return;
  for (let i = 0; i < pool.activeCount; i++) {
    const d = pool.slots[pool.activeIndices[i]];
    if (!d?.mesh?.visible) continue;
    computeDebrisFootprintXZ(d, _fp);
    const p = d.mesh.position || d.currPos;
    pushBoxEdges(verts, cols, p.x, p.y, p.z, _fp.hx * 2, Math.max(_fp.hx, _fp.hz) * 1.4, _fp.hz * 2, _cDebris);
  }
}

/**
 * Creates the ring-buffered water footprint debug recorder and wireframe renderer for ST4D overlay mode.
 *
 * @returns {{
 *   record: (x: number, waterY: number, z: number, widthScale: number, heightScale: number, objHx: number, objHz: number, tag: string, scrollZ: number, simTime: number) => void,
 *   clear: () => void,
 *   render: (verts: { arr: Float32Array, count: number, max: number }, cols: { arr: Float32Array }, arenas: any, state: any, pushBoxEdges: Function, renderScrollZ?: number) => void,
 *   getSnapshot: (state: any, renderScrollZ?: number) => Array<Record<string, any>>,
 * }} Water footprint debug controller.
 */
export function createWaterFootprintDebug() {
  const ringMax0 = SPLASH_ENVELOPE.ringR0 + SPLASH_ENVELOPE.ringGrow;
  const slots = Array.from({ length: MAX_FOOTPRINTS }, () => ({
    active: false,
    x: 0,
    y: 0,
    z: 0,
    scrollZ0: 0,
    simTime0: 0,
    widthScale: 1,
    heightScale: 1,
    objHx: 0.5,
    objHz: 0.5,
    colLife: 0.75,
    ringLife: 1.2,
    ringMaxRadius: ringMax0,
    tag: '',
  }));
  let cursor = 0;

  return {
    record(x, waterY, z, widthScale, heightScale, objHx, objHz, tag, scrollZ, simTime) {
      const wSc = clamp(widthScale || 1.5, 0.35, 18.0);
      const hSc = clamp(heightScale || wSc * 1.4, 0.65, 26.0);
      const s = slots[cursor];
      cursor = (cursor + 1) % MAX_FOOTPRINTS;
      s.active = true;
      s.x = x;
      s.y = waterY;
      s.z = z;
      s.scrollZ0 = scrollZ || 0;
      s.simTime0 = simTime || 0;
      s.widthScale = wSc;
      s.heightScale = hSc;
      s.objHx = Math.max(0.15, objHx || 0.5);
      s.objHz = Math.max(0.15, objHz || objHx || 0.5);
      s.colLife = clamp(0.56 + Math.sqrt(hSc) * 0.14, 0.56, 1.25);
      s.ringLife = clamp(0.88 + Math.sqrt(wSc) * 0.2, 0.88, 1.8);
      s.ringMaxRadius = ringMax0 * wSc;
      s.tag = tag || '';
    },
    clear() {
      for (const s of slots) s.active = false;
    },
    render(verts, cols, arenas, state, pushBoxEdges, renderScrollZ) {
      drawDebrisBoxes(verts, cols, arenas?.debrisPool, pushBoxEdges);
      const now = state?.simTime || 0;
      const scrollZ = Number.isFinite(renderScrollZ) ? renderScrollZ : state?.worldScrollZ || 0;
      let latest = null;
      for (const s of slots) {
        if (!s.active) continue;
        const age = now - s.simTime0;
        if (age < -0.05 || age > FOOTPRINT_TTL_S) {
          s.active = false;
          continue;
        }
        const curZ = s.z + (scrollZ - s.scrollZ0);
        if (curZ > FOOTPRINT_CORRIDOR_MAX_Z_M || curZ < FOOTPRINT_CORRIDOR_MIN_Z_M) continue;
        if (!latest || s.simTime0 >= latest.simTime0) latest = s;
        pushRectAndRuler(verts, cols, s, curZ, age);
      }
      const badge = typeof document !== 'undefined' ? document.getElementById('st4d-debug-pill') : null;
      if (badge) {
        badge.textContent = latest
          ? `ST4D F4 | [${latest.tag || 'obj'}] OBJ ${(latest.objHx * 2).toFixed(1)}x${(latest.objHz * 2).toFixed(1)}u | SPLASH D${(latest.widthScale * 2).toFixed(1)}xH${latest.heightScale.toFixed(1)}u | RING D${(latest.ringMaxRadius * 2).toFixed(1)}u`
          : 'ST4D DEBUG: ON (F4)';
      }
    },
    getSnapshot(state, renderScrollZ) {
      const now = state?.simTime || 0;
      const scrollZ = Number.isFinite(renderScrollZ) ? renderScrollZ : state?.worldScrollZ || 0;
      const out = [];
      for (const s of slots) {
        const age = now - s.simTime0;
        if (!s.active || age < -0.05 || age > FOOTPRINT_TTL_S) continue;
        const env = evalSplashLiveEnvelope(age, s.colLife, s.ringLife, s.widthScale, s.heightScale, _env);
        out.push({
          tag: s.tag,
          x: r2(s.x),
          y: r2(s.y),
          z: r2(s.z + (scrollZ - s.scrollZ0)),
          age: Number(age.toFixed(3)),
          objWidth: r2(s.objHx * 2),
          objDepth: r2(s.objHz * 2),
          splashWidthScale: r2(s.widthScale),
          splashHeightScale: r2(s.heightScale),
          liveColDiam: r2(env.colRadius * 2),
          liveColHeight: r2(env.colHeight),
          liveRingDiam: r2(env.ringRadius * 2),
        });
      }
      return out;
    },
  };
}
