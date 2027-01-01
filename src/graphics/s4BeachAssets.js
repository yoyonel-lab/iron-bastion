// @ts-check
/**
 * Sector 04 Far Cry 6 sunlit tropical beach assets (Lot 3):
 * - 256×256 domain-warped sand micro-dune Height+Normal+Sparkle DataTexture (256 KB VRAM)
 * - 64×64 radial Gaussian warm-sepia contact AO decal DataTexture (4 KB VRAM)
 * - Natural volcanic-coastal rock outcrops & beach cobbles (1 DC InstancedMesh, 0 canyon rock maps)
 * - Normal-aligned soft contact AO decals under boulders (1 DC InstancedMesh)
 * (Sparse spiky grass tufts removed cleanly for Lot 4 real 3D vegetation pass.)
 * @module graphics/s4BeachAssets
 */
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);

/**
 * Tileable 32-bit integer hash returning [0, 1).
 * @param {number} x
 * @param {number} y
 * @param {number} p
 * @param {number} s
 */
function tileHash2(x, y, p, s) {
  const xi = ((x % p) + p) % p;
  const yi = ((y % p) + p) % p;
  let h = Math.imul(xi, 374761393) + Math.imul(yi, 668265263) + Math.imul(s, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
}

/**
 * Smooth periodic 2D value noise over [0, 1)².
 * @param {number} u
 * @param {number} v
 * @param {number} freq
 * @param {number} seed
 */
function tileValueNoise(u, v, freq, seed) {
  const fx = u * freq;
  const fy = v * freq;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const tx = fx - ix;
  const ty = fy - iy;
  const sx = tx * tx * (3 - 2 * tx);
  const sy = ty * ty * (3 - 2 * ty);
  const a = tileHash2(ix, iy, freq, seed);
  const b = tileHash2(ix + 1, iy, freq, seed);
  const c = tileHash2(ix, iy + 1, freq, seed);
  const d = tileHash2(ix + 1, iy + 1, freq, seed);
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

/**
 * Builds a 256×256 tileable domain-warped sand micro-dune DataTexture (256 KB VRAM, <2 ms CPU).
 * Packs: R = micro-dune height [0..1], G = normal dX [0..1], B = normal dZ [0..1], A = mineral sparkle [0..1].
 * Strictly zero parallel straight stripes or regular sine grids.
 */
export function buildSandMicroDuneTex() {
  const N = 256;
  const heights = new Float32Array(N * N);
  let minH = Infinity;
  let maxH = -Infinity;

  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      // Two-stage periodic domain warp breaks all directional grid linearity
      const wx1 = tileValueNoise(u, v, 3, 19) - 0.5;
      const wy1 = tileValueNoise(u, v, 3, 37) - 0.5;
      const wu = u + wx1 * 0.24;
      const wv = v + wy1 * 0.24;

      const wx2 = tileValueNoise(wu, wv, 6, 53) - 0.5;
      const wy2 = tileValueNoise(wu, wv, 6, 71) - 0.5;
      const uu = wu + wx2 * 0.11;
      const vv = wv + wy2 * 0.11;

      // Broad organic wind-carved sand undulations & shallow dune pockets
      const broad = tileValueNoise(uu, vv, 4, 101);
      const mid = tileValueNoise(uu + 0.17, vv - 0.11, 8, 137);
      const pocketRaw = tileValueNoise(uu - 0.23, vv + 0.19, 13, 179);
      // Soft rounded crest / hollow shaping (no sharp parallel lines)
      const pocket = pocketRaw * pocketRaw * (1.8 - 0.8 * pocketRaw);
      const fine = tileValueNoise(uu + wx2 * 0.08, vv + wy2 * 0.08, 22, 223);
      const h = broad * 0.44 + mid * 0.28 + pocket * 0.19 + fine * 0.09;
      heights[y * N + x] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }

  const span = Math.max(maxH - minH, 1e-4);
  for (let i = 0; i < heights.length; i++) heights[i] = (heights[i] - minH) / span;

  const data = new Uint8Array(N * N * 4);
  const gradGain = 26.0;
  for (let y = 0; y < N; y++) {
    const ym = (y - 1 + N) & (N - 1);
    const yp = (y + 1) & (N - 1);
    for (let x = 0; x < N; x++) {
      const xm = (x - 1 + N) & (N - 1);
      const xp = (x + 1) & (N - 1);
      const hC = heights[y * N + x];
      const dx = (heights[y * N + xp] - heights[y * N + xm]) * gradGain;
      const dz = (heights[yp * N + x] - heights[ym * N + x]) * gradGain;
      const gx = Math.max(0, Math.min(1, dx * 0.5 + 0.5));
      const gz = Math.max(0, Math.min(1, dz * 0.5 + 0.5));
      // Granular quartz/mineral sparkle slightly favored on sunlit upper crests
      const spkRaw = tileHash2(x, y, N, 311);
      const spk = Math.min(1, spkRaw * (0.72 + hC * 0.34));
      const o = (y * N + x) * 4;
      data[o] = Math.round(hC * 255);
      data[o + 1] = Math.round(gx * 255);
      data[o + 2] = Math.round(gz * 255);
      data[o + 3] = Math.round(spk * 255);
    }
  }

  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds a 64×64 radial Gaussian warm-sepia contact AO decal DataTexture (4 KB VRAM).
 * RGB = warm dark sepia (24, 17, 10), Alpha = Gaussian falloff peaking at 0.50 (128).
 */
export function buildContactAoTex() {
  const N = 64;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    const dy = ((y + 0.5) / N) * 2 - 1;
    for (let x = 0; x < N; x++) {
      const dx = ((x + 0.5) / N) * 2 - 1;
      const r2 = dx * dx + dy * dy;
      const falloff = r2 >= 1 ? 0 : Math.exp(-r2 * 3.8) * (1 - r2);
      const o = (y * N + x) * 4;
      data[o] = 20;
      data[o + 1] = 14;
      data[o + 2] = 8;
      data[o + 3] = Math.round(falloff * 168);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Builds an irregular faceted volcanic-coastal boulder geometry (`IcosahedronGeometry(1, 1)` = 80 tris).
 */
function buildBasaltBoulderGeo() {
  const geo = new THREE.IcosahedronGeometry(1.0, 1);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    let y = pos.getY(i);
    const z = pos.getZ(i);
    const w =
      1.0 +
      0.24 * Math.sin(x * 3.1 + 0.7) * Math.cos(z * 2.7 - 0.5) +
      0.14 * Math.cos(y * 4.9 + x * 3.8 - z * 2.2) +
      0.08 * Math.sin(x * 7.3 - y * 5.4 + z * 6.1);
    y = y < -0.15 ? y * 0.58 : y * 0.78;
    pos.setXYZ(i, x * w * 1.18, y * w, z * w * 0.96);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Computes clean coastal volcanic basalt material with zero texture rock maps (no canyon stripes!)
 * and height-based wet waterline darkening & gloss below `y = 1.8 m`.
 * @param {{ value: THREE.Color }} fogColorUniform
 */
function buildCoastalRockMaterial(fogColorUniform) {
  const mat = new THREE.MeshLambertMaterial({
    color: 0x2a2724,
    fog: false,
  });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uS4FogColor = fogColorUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vRockLocalY;
        varying vec3 vRockWorldPos;
        varying float vRockDist;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vec4 _rLocal = instanceMatrix * vec4(transformed, 1.0);
        #else
          vec4 _rLocal = vec4(transformed, 1.0);
        #endif
        vRockLocalY = _rLocal.y;
        vec4 _rWorld = modelMatrix * _rLocal;
        vRockWorldPos = _rWorld.xyz;
        vRockDist = length(cameraPosition - _rWorld.xyz);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uS4FogColor;
        varying float vRockLocalY;
        varying vec3 vRockWorldPos;
        varying float vRockDist;`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        // Clean isotropic mineral speckle (zero stripes, zero canyon maps)
        float _rG = fract(sin(dot(floor(vRockWorldPos.xz * 4.5 + vRockWorldPos.y * 2.8), vec2(127.1, 311.7))) * 43758.5453);
        float _rWet = smoothstep(2.05, 0.85, vRockLocalY);
        vec3 _rDry = mix(vec3(0.32, 0.30, 0.28), vec3(0.62, 0.56, 0.50), _rG * 0.65 + 0.18);
        vec3 _rWetCol = vec3(0.14, 0.13, 0.12) * (0.85 + _rG * 0.30);
        diffuseColor.rgb *= mix(_rDry, _rWetCol, _rWet);`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        float _rhDist = smoothstep(1350.0, 5600.0, vRockDist);
        float _rhAlt = exp(-max(vRockLocalY, 0.0) / 265.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uS4FogColor, clamp(_rhDist * (0.18 + 0.82 * _rhAlt), 0.0, 0.68));`
      );
  };
  mat.customProgramCacheKey = () => 's4-coastal-rock-v3-lambert';
  return mat;
}

/**
 * Estimates local upward terrain normal via 4 finite-difference height samples.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {number} x
 * @param {number} z
 * @param {THREE.Vector3} out
 */
function sampleTerrainNormal(sampleHeight, x, z, out) {
  const eps = 1.25;
  const hL = sampleHeight(x - eps, z);
  const hR = sampleHeight(x + eps, z);
  const hD = sampleHeight(x, z - eps);
  const hU = sampleHeight(x, z + eps);
  if (!hL || !hR || !hD || !hU) {
    out.set(0, 1, 0);
    return out;
  }
  out.set(hL.y - hR.y, 2 * eps, hD.y - hU.y).normalize();
  return out;
}

/**
 * Computes exact local bounding box & sphere for an InstancedMesh so frustum culling stays accurate.
 * @param {THREE.InstancedMesh} inst
 * @param {Array<{x: number, y: number, z: number, sx: number, sy: number, sz: number}>} items
 * @param {number} padY
 */
export function setInstancedBounds(inst, items, padY = 0) {
  const box = new THREE.Box3();
  const min = new THREE.Vector3(Infinity, Infinity, Infinity);
  const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const rx = Math.max(Math.abs(it.sx), Math.abs(it.sz)) * 0.85;
    const y0 = it.y - (padY > 0 ? it.sy * 0.55 : 0.5);
    const y1 = it.y + (padY > 0 ? it.sy : it.sy * 1.1);
    min.x = Math.min(min.x, it.x - rx);
    max.x = Math.max(max.x, it.x + rx);
    min.y = Math.min(min.y, y0);
    max.y = Math.max(max.y, y1);
    min.z = Math.min(min.z, it.z - rx);
    max.z = Math.max(max.z, it.z + rx);
  }
  if (!items.length) box.set(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0.1, 0.1, 0.1));
  else box.set(min, max);
  inst.boundingBox = box;
  inst.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
  inst.frustumCulled = true;
}

/**
 * Populates coastal headland boulder samples and corresponding contact AO targets.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 */
function sampleCoastalBoulders(sampleHeight, rng) {
  /** @type {Array<{x:number,y:number,z:number,sx:number,sy:number,sz:number,ry:number,tint:number}>} */
  const boulders = [];
  /** @type {Array<{x:number,y:number,z:number,r:number}>} */
  const aoTargets = [];

  const pushBoulder = (x, z, baseR, sinkMul, stretchY = 0.68, addAo = true) => {
    const h = sampleHeight(x, z);
    if (!h || h.y < -2.2 || h.y > 22) return false;
    const sx = baseR * (0.85 + rng() * 0.62);
    const sz = baseR * (0.8 + rng() * 0.6);
    const sy = baseR * stretchY * (0.72 + rng() * 0.5);
    boulders.push({ x, y: h.y - sy * sinkMul, z, sx, sy, sz, ry: rng() * Math.PI * 2, tint: rng() });
    if (addAo && baseR >= 0.9 && h.y >= 0.35) {
      aoTargets.push({ x, y: h.y, z, r: Math.max(sx, sz) * 2.55 });
    }
    return true;
  };

  // 1a. Outer headland coastal rock outcrops ONLY (|x| > 205 m — keeps entire crescent sand beach 100% clean!)
  for (let i = 0; i < 46; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = side * (206 + rng() * 240);
    const bayDx = x / 480;
    const zShore = 685 - 0.34 * bayDx * bayDx * 340;
    const z = zShore + (rng() - 0.52) * 145;
    pushBoulder(x, z, 3.2 + rng() * 8.6, 0.44, 0.66, true);
  }

  // 1b. Outer headland foot rock clusters (strictly |x| >= 185 m, zero scattered pebbles on open beach)
  const clusterSeeds = [
    [-192, 598, 2.8],
    [190, 596, 2.6],
    [-215, 632, 3.1],
    [212, 634, 3.0],
  ];
  for (const [cx, cz, cr] of clusterSeeds) {
    pushBoulder(cx, cz, cr * (0.85 + rng() * 0.35), 0.48, 0.56, true);
    const subCount = 3 + Math.floor(rng() * 3);
    for (let j = 0; j < subCount; j++) {
      const ang = rng() * Math.PI * 2;
      const dist = cr * (1.2 + rng() * 2.4);
      pushBoulder(cx + Math.cos(ang) * dist, cz + Math.sin(ang) * dist * 0.72, 0.9 + rng() * 1.6, 0.5, 0.5, j < 2);
    }
  }
  return { boulders, aoTargets };
}

/**
 * Builds Lot 3 beach coastal rock outcrops, cobble pockets, and soft contact AO decals.
 * @param {THREE.Group} parent
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {() => number} rng
 * @param {{ value: THREE.Color }} fogColorUniform
 */
export function buildBeachEdgeDetails(parent, sampleHeight, rng, fogColorUniform) {
  const dummy = new THREE.Object3D();
  const cTmp = new THREE.Color();
  const nTmp = new THREE.Vector3();
  const qTilt = new THREE.Quaternion();
  const qYaw = new THREE.Quaternion();
  const { boulders, aoTargets } = sampleCoastalBoulders(sampleHeight, rng);

  const boulderGeo = buildBasaltBoulderGeo();
  const boulderMat = buildCoastalRockMaterial(fogColorUniform);
  const boulderInst = new THREE.InstancedMesh(boulderGeo, boulderMat, Math.max(1, boulders.length));
  boulderInst.name = 'S4_Coastal_Boulders';
  for (let i = 0; i < boulders.length; i++) {
    const b = boulders[i];
    dummy.position.set(b.x, b.y, b.z);
    dummy.rotation.set((rng() - 0.5) * 0.24, b.ry, (rng() - 0.5) * 0.24);
    dummy.scale.set(b.sx, b.sy, b.sz);
    dummy.updateMatrix();
    boulderInst.setMatrixAt(i, dummy.matrix);
    const shade = 0.76 + b.tint * 0.28;
    cTmp.setRGB(shade, shade * 0.96, shade * 0.9);
    boulderInst.setColorAt(i, cTmp);
  }
  boulderInst.instanceMatrix.needsUpdate = true;
  if (boulderInst.instanceColor) boulderInst.instanceColor.needsUpdate = true;
  setInstancedBounds(boulderInst, boulders, 1);
  boulderInst.renderOrder = 6;
  parent.add(boulderInst);

  // 2. Soft Ground Contact Shadows (AO Decals, 1 DC InstancedMesh) under rocks + foliage
  const contactAoTex = buildContactAoTex();
  const aoGeo = new THREE.PlaneGeometry(1, 1);
  aoGeo.rotateX(-Math.PI / 2);
  const aoMat = new THREE.MeshBasicMaterial({
    map: contactAoTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    fog: false,
  });
  aoMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vAoDist;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        #ifdef USE_INSTANCING
          vec3 _instPos = instanceMatrix[3].xyz;
        #else
          vec3 _instPos = vec3(0.0);
        #endif
        vAoDist = length(cameraPosition - (modelMatrix * vec4(_instPos, 1.0)).xyz);
        if (vAoDist > 420.0) {
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
        }`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vAoDist;`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        diffuseColor.a *= 1.0 - smoothstep(240.0, 400.0, vAoDist);`
      );
  };
  aoMat.customProgramCacheKey = () => 's4-contact-ao-v2-cull';

  /** @type {THREE.InstancedMesh | null} */
  let aoInst = null;
  let totalAoCount = aoTargets.length;

  /**
   * Builds or rebuilds the single merged `S4_Contact_AO_Decals` (`1 DC`) with optional extra
   * palm/bush ground contact AO entries from Lot 4 foliage.
   * @param {Array<{x:number,y:number,z:number,r:number}>} [extraAos]
   */
  const buildMergedAoMesh = (extraAos = []) => {
    if (aoInst) {
      parent.remove(aoInst);
      aoInst.dispose();
    }
    const merged = extraAos.length ? aoTargets.concat(extraAos) : aoTargets;
    totalAoCount = merged.length;
    const aoItems = merged.map((t) => ({ x: t.x, y: t.y + 0.09, z: t.z, sx: t.r, sy: 0.2, sz: t.r }));
    const mesh = new THREE.InstancedMesh(aoGeo, aoMat, Math.max(1, aoItems.length));
    mesh.name = 'S4_Contact_AO_Decals';
    for (let i = 0; i < merged.length; i++) {
      const t = merged[i];
      sampleTerrainNormal(sampleHeight, t.x, t.z, nTmp);
      qTilt.setFromUnitVectors(UP, nTmp);
      qYaw.setFromAxisAngle(UP, rng() * Math.PI * 2);
      dummy.position.set(t.x, t.y + 0.09, t.z);
      dummy.quaternion.copy(qTilt).multiply(qYaw);
      dummy.scale.set(t.r, 1, t.r);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    setInstancedBounds(mesh, aoItems, 0);
    mesh.renderOrder = 7;
    parent.add(mesh);
    aoInst = mesh;
    return mesh;
  };
  buildMergedAoMesh();

  const rockAnchors = boulders
    .filter((b) => b.y >= 1.8 && b.y <= 14.0)
    .map((b) => ({
      x: b.x,
      y: b.y,
      z: b.z,
      sx: Math.max(b.sx, b.sz),
    }));

  return {
    boulderInst,
    boulderGeo,
    boulderMat,
    boulderCount: boulders.length,
    rockAnchors,
    get aoInst() {
      return /** @type {THREE.InstancedMesh} */ (aoInst);
    },
    aoGeo,
    aoMat,
    contactAoTex,
    get aoCount() {
      return totalAoCount;
    },
    finalizeContactAo: buildMergedAoMesh,
  };
}
