import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SPLASH_ENVELOPE, evalSplashLiveEnvelope } from '../core/waterSurface.js';

const MAX_FOOTPRINTS = 24;
const FOOTPRINT_TTL = 2.2;
const CIRCLE_SEGS = 20;

const CIRCLE_COS = new Float32Array(CIRCLE_SEGS + 1);
const CIRCLE_SIN = new Float32Array(CIRCLE_SEGS + 1);
for (let i = 0; i <= CIRCLE_SEGS; i++) {
  const a = (i / CIRCLE_SEGS) * Math.PI * 2;
  CIRCLE_COS[i] = Math.cos(a);
  CIRCLE_SIN[i] = Math.sin(a);
}

const _cObj = new THREE.Color(0xff00ff);
const _cCol = new THREE.Color(0x22d3ee);
const _cRing = new THREE.Color(0xfacc15);
const _cDebris = new THREE.Color(0xfbbf24);
const _mRot = new THREE.Matrix4();
const _envScratch = { colRadius: 0, colHeight: 0, ringRadius: 0, colAlive: false, ringAlive: false };

function pushSeg(verts, cols, x0, y0, z0, x1, y1, z1, color) {
  if (verts.count + 2 > verts.max) return;
  const i0 = verts.count * 3;
  verts.arr[i0] = x0;
  verts.arr[i0 + 1] = y0;
  verts.arr[i0 + 2] = z0;
  verts.arr[i0 + 3] = x1;
  verts.arr[i0 + 4] = y1;
  verts.arr[i0 + 5] = z1;
  cols.arr[i0] = color.r;
  cols.arr[i0 + 1] = color.g;
  cols.arr[i0 + 2] = color.b;
  cols.arr[i0 + 3] = color.r;
  cols.arr[i0 + 4] = color.g;
  cols.arr[i0 + 5] = color.b;
  verts.count += 2;
}

function pushEllipseXZ(verts, cols, cx, y, cz, rx, rz, color) {
  for (let i = 0; i < CIRCLE_SEGS; i++) {
    pushSeg(
      verts,
      cols,
      cx + CIRCLE_COS[i] * rx,
      y,
      cz + CIRCLE_SIN[i] * rz,
      cx + CIRCLE_COS[i + 1] * rx,
      y,
      cz + CIRCLE_SIN[i + 1] * rz,
      color
    );
  }
}

function pushRectXZWithCross(verts, cols, cx, y, cz, hx, hz, color) {
  const x0 = cx - hx;
  const x1 = cx + hx;
  const z0 = cz - hz;
  const z1 = cz + hz;
  pushSeg(verts, cols, x0, y, z0, x1, y, z0, color);
  pushSeg(verts, cols, x1, y, z0, x1, y, z1, color);
  pushSeg(verts, cols, x1, y, z1, x0, y, z1, color);
  pushSeg(verts, cols, x0, y, z1, x0, y, z0, color);
  pushSeg(verts, cols, x0, y, z0, x1, y, z1, color);
  pushSeg(verts, cols, x1, y, z0, x0, y, z1, color);
}

function pushHeightRuler(verts, cols, cx, y0, cz, height, color) {
  if (height <= 0.05) return;
  const y1 = y0 + height;
  pushSeg(verts, cols, cx, y0, cz, cx, y1, cz, color);
  const cap = clamp(height * 0.08, 0.28, 1.4);
  pushSeg(verts, cols, cx - cap, y1, cz, cx + cap, y1, cz, color);
  pushSeg(verts, cols, cx, y1, cz - cap, cx, y1, cz + cap, color);
  const step = height > 12 ? 4 : height > 5 ? 2 : 1;
  const tick = cap * 0.55;
  for (let h = step; h < height - 0.2; h += step) {
    pushSeg(verts, cols, cx - tick, y0 + h, cz, cx + tick, y0 + h, cz, color);
  }
}

/**
 * Computes exact world-space horizontal XZ half-extents of a tumbling debris mesh
 * using its cached geometry bounding box and current quaternion.
 */
export function computeDebrisFootprintXZ(d, out) {
  const geo = d?.mesh?.geometry;
  const sc = d?.scale || 1;
  if (!geo) {
    out.hx = 0.5 * sc;
    out.hz = 0.5 * sc;
    return out;
  }
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const lx = ((bb.max.x - bb.min.x) * 0.5 || 0.35) * sc;
  const ly = ((bb.max.y - bb.min.y) * 0.5 || 0.35) * sc;
  const lz = ((bb.max.z - bb.min.z) * 0.5 || 0.35) * sc;
  if (d.currQuat) {
    _mRot.makeRotationFromQuaternion(d.currQuat);
    const e = _mRot.elements;
    out.hx = Math.abs(e[0]) * lx + Math.abs(e[4]) * ly + Math.abs(e[8]) * lz;
    out.hz = Math.abs(e[2]) * lx + Math.abs(e[6]) * ly + Math.abs(e[10]) * lz;
  } else {
    out.hx = lx;
    out.hz = lz;
  }
  return out;
}

function renderActiveDebrisBoxes(verts, cols, debrisPool, pushBoxEdges) {
  if (!debrisPool || !pushBoxEdges) return;
  const fp = { hx: 0.5, hz: 0.5 };
  for (let i = 0; i < debrisPool.activeCount; i++) {
    const d = debrisPool.slots[debrisPool.activeIndices[i]];
    if (!d?.mesh?.visible) continue;
    computeDebrisFootprintXZ(d, fp);
    const pos = d.mesh.position || d.currPos;
    const h = Math.max(fp.hx, fp.hz) * 1.4;
    pushBoxEdges(verts, cols, pos.x, pos.y, pos.z, fp.hx * 2, h, fp.hz * 2, _cDebris);
  }
}

function formatPillSummary(slot) {
  const ow = (slot.objHx * 2).toFixed(1);
  const od = (slot.objHz * 2).toFixed(1);
  const sw = (slot.widthScale * 2).toFixed(1);
  const sh = slot.heightScale.toFixed(1);
  const rd = (slot.ringMaxRadius * 2).toFixed(1);
  const tag = slot.tag || 'obj';
  return `ST4D F4 | [${tag}] OBJ ${ow}x${od}u | SPLASH D${sw}xH${sh}u | RING D${rd}u`;
}

function drawWaterFootprintSlot(verts, cols, s, curZ, age) {
  // 1. Exact physical object footprint at water entry (magenta box + X + inscribed ellipse)
  pushRectXZWithCross(verts, cols, s.x, s.y + 0.22, curZ, s.objHx, s.objHz, _cObj);
  pushEllipseXZ(verts, cols, s.x, s.y + 0.22, curZ, s.objHx, s.objHz, _cObj);

  // 2. Live splash column radius & live visible tip height (cyan) + live foam ring (yellow)
  const env = evalSplashLiveEnvelope(age, s.colLife, s.ringLife, s.widthScale, s.heightScale, _envScratch);
  if (env.colAlive) {
    pushEllipseXZ(verts, cols, s.x, s.y + 0.26, curZ, env.colRadius, env.colRadius, _cCol);
    pushHeightRuler(verts, cols, s.x, s.y + 0.26, curZ, env.colHeight, _cCol);
  }
  if (env.ringAlive) {
    pushEllipseXZ(verts, cols, s.x, s.y + 0.16, curZ, env.ringRadius, env.ringRadius, _cRing);
  }
}

function updateDebugPill(latest) {
  const badge = typeof document !== 'undefined' ? document.getElementById('st4d-debug-pill') : null;
  if (badge) {
    badge.textContent = latest ? formatPillSummary(latest) : 'ST4D DEBUG: ON (F4)';
  }
}

/**
 * Zero-GC physical water-entry footprint debug overlay for F4 ST4D mode.
 * Draws exact 1:1 physical object XZ cross-sections (magenta) coaxially with
 * live visible splash column width + height ruler (cyan) and live foam ring (yellow).
 */
export function createWaterFootprintDebug() {
  const slots = new Array(MAX_FOOTPRINTS);
  for (let i = 0; i < MAX_FOOTPRINTS; i++) {
    slots[i] = {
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
      ringMaxRadius: SPLASH_ENVELOPE.ringR0 + SPLASH_ENVELOPE.ringGrow,
      tag: '',
    };
  }
  let cursor = 0;

  function record(x, waterY, z, widthScale, heightScale, objHx, objHz, tag, scrollZ, simTime) {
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
    s.ringMaxRadius = (SPLASH_ENVELOPE.ringR0 + SPLASH_ENVELOPE.ringGrow) * wSc;
    s.tag = tag || '';
  }

  function clear() {
    for (let i = 0; i < MAX_FOOTPRINTS; i++) slots[i].active = false;
  }

  function render(verts, cols, arenas, state, pushBoxEdges, renderScrollZ) {
    renderActiveDebrisBoxes(verts, cols, arenas?.debrisPool, pushBoxEdges);
    const now = state?.simTime || 0;
    const scrollZ = Number.isFinite(renderScrollZ) ? renderScrollZ : state?.worldScrollZ || 0;
    let latest = null;
    for (let i = 0; i < MAX_FOOTPRINTS; i++) {
      const s = slots[i];
      if (!s.active) continue;
      const age = now - s.simTime0;
      if (age < -0.05 || age > FOOTPRINT_TTL) {
        s.active = false;
        continue;
      }
      const curZ = s.z + (scrollZ - s.scrollZ0);
      if (curZ > 32 || curZ < -220) continue;
      if (!latest || s.simTime0 >= latest.simTime0) latest = s;
      drawWaterFootprintSlot(verts, cols, s, curZ, age);
    }
    updateDebugPill(latest);
  }

  function getSnapshot(state, renderScrollZ) {
    const now = state?.simTime || 0;
    const scrollZ = Number.isFinite(renderScrollZ) ? renderScrollZ : state?.worldScrollZ || 0;
    const out = [];
    for (let i = 0; i < MAX_FOOTPRINTS; i++) {
      const s = slots[i];
      if (!s.active) continue;
      const age = now - s.simTime0;
      if (age < -0.05 || age > FOOTPRINT_TTL) continue;
      const env = evalSplashLiveEnvelope(age, s.colLife, s.ringLife, s.widthScale, s.heightScale, _envScratch);
      out.push({
        tag: s.tag,
        x: Number(s.x.toFixed(2)),
        y: Number(s.y.toFixed(2)),
        z: Number((s.z + (scrollZ - s.scrollZ0)).toFixed(2)),
        age: Number(age.toFixed(3)),
        objWidth: Number((s.objHx * 2).toFixed(2)),
        objDepth: Number((s.objHz * 2).toFixed(2)),
        splashWidthScale: Number(s.widthScale.toFixed(2)),
        splashHeightScale: Number(s.heightScale.toFixed(2)),
        liveColDiam: Number((env.colRadius * 2).toFixed(2)),
        liveColHeight: Number(env.colHeight.toFixed(2)),
        liveRingDiam: Number((env.ringRadius * 2).toFixed(2)),
      });
    }
    return out;
  }

  return { record, clear, render, getSnapshot };
}
