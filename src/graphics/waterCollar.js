// @ts-check
/**
 * Procedural radial and rock-silhouette waterline foam collar geometry builders (local XY for `RX_NEG` placement).
 *
 * @module graphics/waterCollar
 */

import * as THREE from 'three';

const MIN_RADIAL_SEGS = 8;
const MIN_FOOTPRINT_RADIAL_SEGS = 12;
const CONTOUR_SMOOTH_NEIGHBOR_WEIGHT = 0.18;
const CONTOUR_SMOOTH_CENTER_WEIGHT = 0.64;
const COLLAR_UV_TILE_METERS = 9.5;

/**
 * Builds a flat circular annulus geometry in local XY (`+Z` normal) for generic obstacle waterline collars.
 *
 * @param {number} innerR - Inner radius in meters (`m`).
 * @param {number} outerR - Outer radius in meters (`m`).
 * @param {number} [radialSegs=20] - Circumferential subdivisions (clamped >= 8).
 * @param {number} [ringSegs=2] - Radial subdivisions (clamped >= 1).
 * @returns {THREE.BufferGeometry} Indexed collar BufferGeometry (`position`, `normal`, `uv`).
 */
export function createRadialCollarGeometry(innerR, outerR, radialSegs = 20, ringSegs = 2) {
  const segR = Math.max(MIN_RADIAL_SEGS, radialSegs | 0);
  const segT = Math.max(1, ringSegs | 0);
  const vertCount = (segR + 1) * (segT + 1);
  const pos = new Float32Array(vertCount * 3);
  const norm = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const uTiles = Math.max(2, Math.round(innerR * 0.65));
  for (let ir = 0, vi = 0; ir <= segT; ir++) {
    const v = ir / segT;
    const rad = innerR + (outerR - innerR) * v;
    for (let ia = 0; ia <= segR; ia++, vi++) {
      const af = ia / segR;
      const ang = af * Math.PI * 2;
      pos[vi * 3] = Math.cos(ang) * rad;
      pos[vi * 3 + 1] = Math.sin(ang) * rad;
      norm[vi * 3 + 2] = 1;
      uvs[vi * 2] = af * uTiles;
      uvs[vi * 2 + 1] = v;
    }
  }
  const indices = [];
  const stride = segR + 1;
  for (let ir = 0; ir < segT; ir++) {
    for (let ia = 0; ia < segR; ia++) {
      const a = ir * stride + ia;
      const c = a + stride;
      indices.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function intersectEdgeAtY(pos, i0, i1, waterY, out) {
  const y0 = pos.getY(i0);
  const y1 = pos.getY(i1);
  if ((y0 < waterY && y1 < waterY) || (y0 > waterY && y1 > waterY) || y0 === y1) return;
  const t = (waterY - y0) / (y1 - y0);
  if (t < 0 || t > 1) return;
  // Local collar XY maps via RX_NEG (-PI/2 around X) to world (x, 0, -y), so y_local = -z_world.
  out.push(pos.getX(i0) + t * (pos.getX(i1) - pos.getX(i0)), -(pos.getZ(i0) + t * (pos.getZ(i1) - pos.getZ(i0))));
}

function extractWaterlineSegments(geo, waterY) {
  const pos = geo?.attributes?.position;
  if (!pos) return { segs: [], cx: 0, cy: 0 };
  const idx = geo.index;
  const triCount = Math.floor((idx ? idx.count : pos.count) / 3);
  const segs = [];
  let sumX = 0;
  let sumY = 0;
  let sumW = 0;
  const pts = [];
  for (let t = 0; t < triCount; t++) {
    const b = t * 3;
    const i0 = idx ? idx.getX(b) : b;
    const i1 = idx ? idx.getX(b + 1) : b + 1;
    const i2 = idx ? idx.getX(b + 2) : b + 2;
    pts.length = 0;
    intersectEdgeAtY(pos, i0, i1, waterY, pts);
    intersectEdgeAtY(pos, i1, i2, waterY, pts);
    intersectEdgeAtY(pos, i2, i0, waterY, pts);
    if (pts.length < 4) continue;
    const [ax, ay, bx, by] = pts;
    const len = Math.hypot(bx - ax, by - ay);
    if (len < 1e-4) continue;
    segs.push(ax, ay, bx, by);
    sumX += (ax + bx) * 0.5 * len;
    sumY += (ay + by) * 0.5 * len;
    sumW += len;
  }
  return { segs, cx: sumW > 0 ? sumX / sumW : 0, cy: sumW > 0 ? sumY / sumW : 0 };
}

function rayMaxWaterlineHit(segs, cx, cy, dx, dy) {
  let bestT = 0;
  for (let s = 0; s < segs.length; s += 4) {
    const px = segs[s] - cx;
    const py = segs[s + 1] - cy;
    const sx = segs[s + 2] - segs[s];
    const sy = segs[s + 3] - segs[s + 1];
    const denom = dx * sy - dy * sx;
    if (Math.abs(denom) <= 1e-8) continue;
    const t = (px * sy - py * sx) / denom;
    if (t <= bestT) continue;
    const u = (px * dy - py * dx) / denom;
    if (u >= -1e-3 && u <= 1.001) bestT = t;
  }
  return bestT;
}

function sampleOuterContourRadii(segs, cx, cy, segR, fallbackR) {
  const radii = new Float32Array(segR);
  for (let ia = 0; ia < segR; ia++) {
    const ang = (ia / segR) * Math.PI * 2;
    radii[ia] = rayMaxWaterlineHit(segs, cx, cy, Math.cos(ang), Math.sin(ang));
  }
  for (let ia = 0; ia < segR; ia++) {
    if (radii[ia] > 0.05) continue;
    const prev = radii[(ia - 1 + segR) % segR];
    const next = radii[(ia + 1) % segR];
    radii[ia] = prev > 0.05 && next > 0.05 ? (prev + next) * 0.5 : Math.max(prev, next, fallbackR);
  }
  const smooth = new Float32Array(segR);
  for (let ia = 0; ia < segR; ia++) {
    smooth[ia] =
      radii[(ia - 1 + segR) % segR] * CONTOUR_SMOOTH_NEIGHBOR_WEIGHT +
      radii[ia] * CONTOUR_SMOOTH_CENTER_WEIGHT +
      radii[(ia + 1) % segR] * CONTOUR_SMOOTH_NEIGHBOR_WEIGHT;
  }
  return smooth;
}

/**
 * Builds a contour-hugging waterline foam collar derived directly from `rockGeo`'s horizontal
 * cross-section at `waterY` (in local XY for `RX_NEG` placement). Automatically adapts to
 * irregular fractured multi-block rock silhouettes with zero extra draw calls or shaders.
 *
 * @param {THREE.BufferGeometry | null} rockGeo - Source rock mesh geometry in local space.
 * @param {{
 *   waterY?: number,
 *   innerInset?: number,
 *   outerBand?: number,
 *   radialSegs?: number,
 *   ringSegs?: number,
 *   fallbackR?: number,
 * }} [opts={}] - Cross-section sampling and collar band dimensions in meters (`m`).
 * @returns {THREE.BufferGeometry} Indexed contour collar geometry (falls back to radial collar if no waterline intersection).
 */
export function createFootprintCollarGeometry(
  rockGeo,
  { waterY = 0.08, innerInset = 0.55, outerBand = 4.2, radialSegs = 32, ringSegs = 2, fallbackR = 3.0 } = {}
) {
  const segR = Math.max(MIN_FOOTPRINT_RADIAL_SEGS, radialSegs | 0);
  const segT = Math.max(1, ringSegs | 0);
  const { segs, cx, cy } = extractWaterlineSegments(rockGeo, waterY);
  if (!segs.length) return createRadialCollarGeometry(fallbackR, fallbackR + outerBand, segR, segT);
  const radii = sampleOuterContourRadii(segs, cx, cy, segR, fallbackR);

  const arcU = new Float32Array(segR + 1);
  let perim = 0;
  for (let ia = 0; ia < segR; ia++) {
    const a0 = (ia / segR) * Math.PI * 2;
    const a1 = ((ia + 1) / segR) * Math.PI * 2;
    const r0 = radii[ia];
    const r1 = radii[(ia + 1) % segR];
    perim += Math.hypot(Math.cos(a1) * r1 - Math.cos(a0) * r0, Math.sin(a1) * r1 - Math.sin(a0) * r0);
    arcU[ia + 1] = perim;
  }
  const uTiles = Math.max(2, Math.round(perim / COLLAR_UV_TILE_METERS));
  const invPerim = perim > 1e-4 ? 1 / perim : 1;

  const vertCount = (segR + 1) * (segT + 1);
  const pos = new Float32Array(vertCount * 3);
  const norm = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  for (let ir = 0, vi = 0; ir <= segT; ir++) {
    const v = ir / segT;
    for (let ia = 0; ia <= segR; ia++, vi++) {
      const idxR = ia % segR;
      const ang = (idxR / segR) * Math.PI * 2;
      const rHit = radii[idxR];
      const rIn = Math.max(0.25, rHit - innerInset);
      const rad = rIn + (rHit + outerBand - rIn) * v;
      pos[vi * 3] = cx + Math.cos(ang) * rad;
      pos[vi * 3 + 1] = cy + Math.sin(ang) * rad;
      norm[vi * 3 + 2] = 1;
      uvs[vi * 2] = arcU[ia] * invPerim * uTiles;
      uvs[vi * 2 + 1] = v;
    }
  }
  const indices = [];
  const stride = segR + 1;
  for (let ir = 0; ir < segT; ir++) {
    for (let ia = 0; ia < segR; ia++) {
      const a = ir * stride + ia;
      const c = a + stride;
      indices.push(a, a + 1, c, a + 1, c + 1, c);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}
