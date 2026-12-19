// @ts-check
import * as THREE from 'three';

export function createRadialCollarGeometry(innerR, outerR, radialSegs = 20, ringSegs = 2) {
  const segR = Math.max(8, radialSegs | 0);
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
