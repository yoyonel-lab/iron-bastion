import * as THREE from 'three';

const CUBE_EDGES = [
  [0, 1], [2, 3], [4, 5], [6, 7],
  [0, 2], [1, 3], [4, 6], [5, 7],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

function blurAxisX(src, dst, px, py, pz) {
  for (let z = 1; z < pz - 1; z++) {
    const zOff = z * px * py;
    for (let y = 1; y < py - 1; y++) {
      const row = zOff + y * px;
      for (let x = 1; x < px - 1; x++) {
        const i = row + x;
        dst[i] = 0.25 * src[i - 1] + 0.5 * src[i] + 0.25 * src[i + 1];
      }
    }
  }
}

function blurAxisY(src, dst, px, py, pz) {
  for (let z = 1; z < pz - 1; z++) {
    const zOff = z * px * py;
    for (let y = 1; y < py - 1; y++) {
      const row = zOff + y * px;
      for (let x = 1; x < px - 1; x++) {
        const i = row + x;
        dst[i] = 0.25 * src[i - px] + 0.5 * src[i] + 0.25 * src[i + px];
      }
    }
  }
}

function blurAxisZ(src, dst, px, py, pz) {
  const strideZ = px * py;
  for (let z = 1; z < pz - 1; z++) {
    const zOff = z * strideZ;
    for (let y = 1; y < py - 1; y++) {
      const row = zOff + y * px;
      for (let x = 1; x < px - 1; x++) {
        const i = row + x;
        dst[i] = 0.25 * src[i - strideZ] + 0.5 * src[i] + 0.25 * src[i + strideZ];
      }
    }
  }
}

/**
 * Copies a (rx, ry, rt) scalar grid into a 1-voxel zero-padded volume (optionally pooling along time)
 * and runs separable 3D smoothing. Zero padding caps isosurfaces cleanly at the envelope bounds.
 */
export function buildPaddedSmoothedField(src, rx, ry, rt, passes = 1, strideZ = 1, poolMode = 'max') {
  const rz = Math.max(2, Math.ceil(rt / strideZ));
  const px = rx + 2;
  const py = ry + 2;
  const pz = rz + 2;
  const bufA = new Float32Array(px * py * pz);
  const bufB = new Float32Array(px * py * pz);
  const sliceStride = rx * ry;

  for (let kz = 0; kz < rz; kz++) {
    const k0 = kz * strideZ;
    const k1 = Math.min(rt, k0 + strideZ);
    const dZ = (kz + 1) * px * py;
    for (let j = 0; j < ry; j++) {
      const dRow = dZ + (j + 1) * px + 1;
      for (let i = 0; i < rx; i++) {
        let val = poolMode === 'min' ? src[k0 * sliceStride + j * rx + i] : 0;
        for (let k = k0; k < k1; k++) {
          const v = src[k * sliceStride + j * rx + i];
          if (poolMode === 'min') {
            if (v < val) val = v;
          } else if (v > val) {
            val = v;
          }
        }
        bufA[dRow + i] = val;
      }
    }
  }

  for (let p = 0; p < passes; p++) {
    blurAxisX(bufA, bufB, px, py, pz);
    blurAxisY(bufB, bufA, px, py, pz);
    blurAxisZ(bufA, bufB, px, py, pz);
    bufA.set(bufB);
  }
  return { data: bufA, px, py, pz, rz, strideZ };
}

function computeCellVertex(vals, iso, x, y, z, verts) {
  let sx = 0;
  let sy = 0;
  let sz = 0;
  let edges = 0;
  for (let e = 0; e < 12; e++) {
    const c0 = CUBE_EDGES[e][0];
    const c1 = CUBE_EDGES[e][1];
    const v0 = vals[c0];
    const v1 = vals[c1];
    if ((v0 >= iso) === (v1 >= iso)) continue;
    const denom = v1 - v0;
    const t = Math.abs(denom) > 1e-6 ? (iso - v0) / denom : 0.5;
    const x0 = c0 & 1;
    const y0 = (c0 >> 1) & 1;
    const z0 = (c0 >> 2) & 1;
    const x1 = c1 & 1;
    const y1 = (c1 >> 1) & 1;
    const z1 = (c1 >> 2) & 1;
    sx += x0 + t * (x1 - x0);
    sy += y0 + t * (y1 - y0);
    sz += z0 + t * (z1 - z0);
    edges++;
  }
  const inv = edges > 0 ? 1 / edges : 0.5;
  verts.push(x + sx * inv, y + sy * inv, z + sz * inv);
}

function pushQuad(indices, a, b, c, d, flip, verts) {
  if (a < 0 || b < 0 || c < 0 || d < 0) return;
  const ax = verts[a * 3] - verts[c * 3];
  const ay = verts[a * 3 + 1] - verts[c * 3 + 1];
  const az = verts[a * 3 + 2] - verts[c * 3 + 2];
  const bx = verts[b * 3] - verts[d * 3];
  const by = verts[b * 3 + 1] - verts[d * 3 + 1];
  const bz = verts[b * 3 + 2] - verts[d * 3 + 2];
  const splitAC = ax * ax + ay * ay + az * az <= bx * bx + by * by + bz * bz;
  if (flip) {
    if (splitAC) indices.push(a, c, b, a, d, c);
    else indices.push(b, d, c, b, a, d);
  } else if (splitAC) {
    indices.push(a, b, c, a, c, d);
  } else {
    indices.push(b, c, d, b, d, a);
  }
}

function emitCrossings(data, cellVert, px, py, pz, iso, verts, indices) {
  const sZ = px * py;
  for (let z = 0; z < pz - 1; z++) {
    const zIn = z >= 1;
    const zOff = z * sZ;
    for (let y = 0; y < py - 1; y++) {
      const yIn = y >= 1;
      const row = zOff + y * px;
      for (let x = 0; x < px - 1; x++) {
        const idx = row + x;
        if (cellVert[idx] < 0) continue;
        const xIn = x >= 1;
        const in0 = data[idx] >= iso;

        if (yIn && zIn && in0 !== (data[idx + 1] >= iso)) {
          pushQuad(indices, cellVert[idx - px - sZ], cellVert[idx - sZ], cellVert[idx], cellVert[idx - px], !in0, verts);
        }
        if (xIn && zIn && in0 !== (data[idx + px] >= iso)) {
          pushQuad(indices, cellVert[idx - 1 - sZ], cellVert[idx - 1], cellVert[idx], cellVert[idx - sZ], !in0, verts);
        }
        if (xIn && yIn && in0 !== (data[idx + sZ] >= iso)) {
          pushQuad(indices, cellVert[idx - 1 - px], cellVert[idx - px], cellVert[idx], cellVert[idx - 1], !in0, verts);
        }
      }
    }
  }
}

function smoothMeshVertices(verts, indices, passes) {
  const nVerts = verts.length / 3;
  if (!nVerts || !indices.length || passes <= 0) return;
  const accum = new Float32Array(verts.length);
  const counts = new Uint16Array(nVerts);

  for (let p = 0; p < passes; p++) {
    accum.fill(0);
    counts.fill(0);
    for (let t = 0; t < indices.length; t += 3) {
      const a = indices[t];
      const b = indices[t + 1];
      const c = indices[t + 2];
      accumulateEdge(verts, accum, counts, a, b);
      accumulateEdge(verts, accum, counts, b, c);
      accumulateEdge(verts, accum, counts, c, a);
    }
    for (let i = 0; i < nVerts; i++) {
      const k = counts[i];
      if (!k) continue;
      const o = i * 3;
      verts[o] = 0.5 * verts[o] + 0.5 * (accum[o] / k);
      verts[o + 1] = 0.5 * verts[o + 1] + 0.5 * (accum[o + 1] / k);
      verts[o + 2] = 0.5 * verts[o + 2] + 0.5 * (accum[o + 2] / k);
    }
  }
}

function accumulateEdge(verts, accum, counts, a, b) {
  const oa = a * 3;
  const ob = b * 3;
  accum[oa] += verts[ob];
  accum[oa + 1] += verts[ob + 1];
  accum[oa + 2] += verts[ob + 2];
  counts[a]++;
  accum[ob] += verts[oa];
  accum[ob + 1] += verts[oa + 1];
  accum[ob + 2] += verts[oa + 2];
  counts[b]++;
}

/**
 * Extracts a smooth closed Surface Nets BufferGeometry from a padded 3D scalar field.
 * Vertices are mapped from padded grid space to ST4D world coordinates (x, y, z).
 */
export function extractSurfaceNetsGeometry(padded, iso, bounds, smoothPasses = 1) {
  const { data, px, py, pz, rz } = padded;
  const { rx, ry, rt, hw, hh, cellT, ts } = bounds;
  const sZ = px * py;
  const cellVert = new Int32Array(px * py * pz);
  cellVert.fill(-1);
  const verts = [];
  const vals = new Float32Array(8);
  let vCount = 0;

  for (let z = 0; z < pz - 1; z++) {
    const zOff = z * sZ;
    for (let y = 0; y < py - 1; y++) {
      const row = zOff + y * px;
      for (let x = 0; x < px - 1; x++) {
        const idx = row + x;
        const v0 = data[idx];
        const v1 = data[idx + 1];
        const v2 = data[idx + px];
        const v3 = data[idx + px + 1];
        const v4 = data[idx + sZ];
        const v5 = data[idx + sZ + 1];
        const v6 = data[idx + sZ + px];
        const v7 = data[idx + sZ + px + 1];

        const mask =
          (v0 >= iso ? 1 : 0) |
          (v1 >= iso ? 2 : 0) |
          (v2 >= iso ? 4 : 0) |
          (v3 >= iso ? 8 : 0) |
          (v4 >= iso ? 16 : 0) |
          (v5 >= iso ? 32 : 0) |
          (v6 >= iso ? 64 : 0) |
          (v7 >= iso ? 128 : 0);
        if (mask === 0 || mask === 255) continue;

        vals[0] = v0;
        vals[1] = v1;
        vals[2] = v2;
        vals[3] = v3;
        vals[4] = v4;
        vals[5] = v5;
        vals[6] = v6;
        vals[7] = v7;
        cellVert[idx] = vCount++;
        computeCellVertex(vals, iso, x, y, z, verts);
      }
    }
  }

  if (!vCount) return null;
  const indices = [];
  emitCrossings(data, cellVert, px, py, pz, iso, verts, indices);
  if (!indices.length) return null;

  smoothMeshVertices(verts, indices, smoothPasses);

  const pos = new Float32Array(verts.length);
  const sx = (2 * hw) / rx;
  const sy = (2 * hh) / ry;
  const sz = (rt / rz) * cellT * ts;
  for (let i = 0; i < verts.length; i += 3) {
    pos[i] = -hw + (verts[i] - 0.5) * sx;
    pos[i + 1] = -hh + (verts[i + 1] - 0.5) * sy;
    pos[i + 2] = (verts[i + 2] - 0.5) * sz;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}
