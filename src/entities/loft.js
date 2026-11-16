import * as THREE from 'three';
import { lerp } from '../core/math.js';

/**
 * Skins longitudinal aerospace stations into a crisp multi-chine BufferGeometry.
 * Station format: { z, hw, topY, chineY, botY, deckFrac?, keelFrac? }
 */
export function buildLoftedHull(stations, options = {}) {
  const { creased = true, uScale = 1, vScale = 1, closedEnds = true } = options;
  const ringCount = stations.length;
  const zMin = stations[0].z;
  const zSpan = Math.max(0.001, stations[ringCount - 1].z - zMin);

  const getRing = (s) => {
    const df = s.deckFrac ?? 0.34;
    const kf = s.keelFrac ?? 0.42;
    return [
      [0, s.topY, s.z],
      [s.hw * df, lerp(s.topY, s.chineY, 0.28), s.z],
      [s.hw, s.chineY, s.z],
      [s.hw * kf, lerp(s.botY, s.chineY, 0.28), s.z],
      [0, s.botY, s.z],
      [-s.hw * kf, lerp(s.botY, s.chineY, 0.28), s.z],
      [-s.hw, s.chineY, s.z],
      [-s.hw * df, lerp(s.topY, s.chineY, 0.28), s.z],
    ];
  };

  const rings = stations.map(getRing);
  const ptsPerRing = 8;
  const pos = [];
  const uvs = [];
  const indices = [];

  if (creased) {
    let vOffset = 0;
    const pushTri = (a, b, c, ua, va, ub, vb, uc, vc) => {
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      uvs.push(ua, va, ub, vb, uc, vc);
      indices.push(vOffset, vOffset + 1, vOffset + 2);
      vOffset += 3;
    };

    for (let r = 0; r < ringCount - 1; r++) {
      const r0 = rings[r];
      const r1 = rings[r + 1];
      const v0 = ((stations[r].z - zMin) / zSpan) * vScale;
      const v1 = ((stations[r + 1].z - zMin) / zSpan) * vScale;

      for (let j = 0; j < ptsPerRing; j++) {
        const jn = (j + 1) % ptsPerRing;
        const u0 = (j / ptsPerRing) * uScale;
        const u1 = ((j + 1) / ptsPerRing) * uScale;
        const p00 = r0[j], p01 = r0[jn], p10 = r1[j], p11 = r1[jn];
        pushTri(p00, p10, p11, u0, v0, u0, v1, u1, v1);
        pushTri(p00, p11, p01, u0, v0, u1, v1, u1, v0);
      }
    }

    if (closedEnds) {
      const front = rings[0];
      const fc = [0, (stations[0].topY + stations[0].botY) * 0.5, stations[0].z];
      for (let j = 0; j < ptsPerRing; j++) {
        const jn = (j + 1) % ptsPerRing;
        pushTri(fc, front[j], front[jn], 0.5, 0, j / ptsPerRing, 0, (j + 1) / ptsPerRing, 0);
      }
      const back = rings[ringCount - 1];
      const bs = stations[ringCount - 1];
      const bc = [0, (bs.topY + bs.botY) * 0.5, bs.z];
      for (let j = 0; j < ptsPerRing; j++) {
        const jn = (j + 1) % ptsPerRing;
        pushTri(bc, back[jn], back[j], 0.5, 1, (j + 1) / ptsPerRing, 1, j / ptsPerRing, 1);
      }
    }
  } else {
    for (let r = 0; r < ringCount; r++) {
      const v = ((stations[r].z - zMin) / zSpan) * vScale;
      for (let j = 0; j <= ptsPerRing; j++) {
        const pt = rings[r][j % ptsPerRing];
        pos.push(pt[0], pt[1], pt[2]);
        uvs.push((j / ptsPerRing) * uScale, v);
      }
    }
    const stride = ptsPerRing + 1;
    for (let r = 0; r < ringCount - 1; r++) {
      for (let j = 0; j < ptsPerRing; j++) {
        const a = r * stride + j;
        const b = (r + 1) * stride + j;
        const c = (r + 1) * stride + j + 1;
        const d = r * stride + j + 1;
        indices.push(a, b, c, a, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds a swept, tapered airfoil wing blade between two 3D airfoil chords.
 */
export function buildSweptAirfoil(rootPos, rootChord, rootThick, tipPos, tipChord, tipThick) {
  const profile = (origin, chord, thick) => {
    const x = origin[0], y = origin[1], z = origin[2];
    return [
      [x, y, z],
      [x, y + thick * 0.52, z + chord * 0.28],
      [x, y + thick * 0.18, z + chord * 0.72],
      [x, y, z + chord],
      [x, y - thick * 0.14, z + chord * 0.72],
      [x, y - thick * 0.42, z + chord * 0.28],
    ];
  };
  const r0 = profile(rootPos, rootChord, rootThick);
  const r1 = profile(tipPos, tipChord, tipThick);
  const mirrorSign = tipPos[0] >= rootPos[0] ? 1 : -1;

  const pos = [];
  const uvs = [];
  const indices = [];
  let vOff = 0;
  const addTri = (a, b, c, ua, va, ub, vb, uc, vc) => {
    if (mirrorSign < 0) {
      pos.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2]);
      uvs.push(ua, va, uc, vc, ub, vb);
    } else {
      pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
      uvs.push(ua, va, ub, vb, uc, vc);
    }
    indices.push(vOff, vOff + 1, vOff + 2);
    vOff += 3;
  };

  const n = 6;
  for (let i = 0; i < n; i++) {
    const inx = (i + 1) % n;
    addTri(r0[i], r0[inx], r1[inx], 0, i / n, 0, (i + 1) / n, 1, (i + 1) / n);
    addTri(r0[i], r1[inx], r1[i], 0, i / n, 1, (i + 1) / n, 1, i / n);
  }
  const rc = [rootPos[0], rootPos[1], rootPos[2] + rootChord * 0.45];
  const tc = [tipPos[0], tipPos[1], tipPos[2] + tipChord * 0.45];
  for (let i = 0; i < n; i++) {
    const inx = (i + 1) % n;
    addTri(rc, r0[inx], r0[i], 0, 0.5, 0, (i + 1) / n, 0, i / n);
    addTri(tc, r1[i], r1[inx], 1, 0.5, 1, i / n, 1, (i + 1) / n);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
