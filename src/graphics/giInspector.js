// @ts-check
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { resolveRenderFloorY } from '../core/altitudeContract.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z } from '../core/worldSpecs.js';
import { extractSectorTriangleScene, wrapCorridorZ } from './giSceneExtractor.js';
import { buildCurvilinearProbeLattice, traceAmbientCubeBvh } from './giProbeBaker.js';
import {
  GI_GRID_NX,
  GI_GRID_NY,
  evalCpuCurvilinearGiHalf,
  unpackGiVolumeHalfFloatToCubes,
  getGiProfileForLevel,
} from './giBinary.js';
import { SHARED_GI_UNIFORMS } from './giSystem.js';

const [_mat4, _pos, _quat] = [
  /* @__PURE__ */ new THREE.Matrix4(),
  /* @__PURE__ */ new THREE.Vector3(),
  /* @__PURE__ */ new THREE.Quaternion(),
];
const [_scale, _col] = [/* @__PURE__ */ new THREE.Vector3(1, 1, 1), /* @__PURE__ */ new THREE.Color()];
const [MAX_AUTO_BVH_BOXES, VISIBLE_BVH_MIN_Z, VISIBLE_BVH_MAX_Z, VERTS_PER_BOX] = [1200, -265, 32, 24];
/** Throttle interval (`ms`) between automatic live Delta-E ground-truth probes. */
const DELTA_E_SAMPLE_INTERVAL_MS = 280;
const NORMALS_6 = [1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1, 0, 0, -1];
const AABB_EDGES = [
  -1, -1, -1, 1, -1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, -1, -1, 1, -1, -1, 1, -1, -1, -1, -1, 1, -1, 1, 1, -1, 1,
  1, -1, 1, 1, 1, 1, 1, 1, -1, 1, 1, -1, 1, 1, -1, 1, -1, -1, -1, -1, -1, 1, -1, 1, -1, -1, 1, 1, -1, 1, -1, 1, 1,
  1, 1, -1, -1, 1, -1, 1, 1,
];

const strippedSphere = (r, w = 8, h = 6) => {
  const g = new THREE.SphereGeometry(r, w, h);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  return g;
};
const rgbToYCoCg = (r, g, b) => {
  const co = r - b;
  const tmp = b + co * 0.5;
  const cg = g - tmp;
  return [tmp + cg * 0.5, co, cg];
};
function computeProbeDisplayColor(probe, volHalf, overlayMode, outCol) {
  if (overlayMode === 2) return outCol.setHex(probe.relocated ? 0xf59e0b : probe.iy === 2 ? 0x10b981 : 0x38bdf8);
  let [r, g, b] = [0, 0, 0];
  for (let face = 0; face < 6; face++) {
    const o = (((face * 32 + probe.iz) * GI_GRID_NY + probe.iy) * GI_GRID_NX + probe.ix) * 4;
    r += THREE.DataUtils.fromHalfFloat(volHalf[o]);
    g += THREE.DataUtils.fromHalfFloat(volHalf[o + 1]);
    b += THREE.DataUtils.fromHalfFloat(volHalf[o + 2]);
  }
  const s = 1.65 / 6;
  return outCol.setRGB(clamp(r * s, 0, 2), clamp(g * s, 0, 2), clamp(b * s, 0, 2));
}
function expandBvhFrontier(bvh, maxBoxes) {
  const { isLeaf, leftOrStart, rightOrCount } = bvh;
  let frontier = [0];
  while (frontier.length < maxBoxes) {
    let expanded = false;
    const next = [];
    for (const n of frontier) {
      if (isLeaf[n]) next.push(n);
      else {
        next.push(leftOrStart[n], rightOrCount[n]);
        expanded = true;
      }
    }
    if (!expanded || next.length > maxBoxes) break;
    frontier = next;
  }
  return frontier;
}
function collectBvhDisplayBoxes(bvh, fullLeaves = false, maxBoxes = MAX_AUTO_BVH_BOXES) {
  const boxes = [];
  if (!bvh?.nodeCount) return boxes;
  const { nodeCount, isLeaf, bounds } = bvh;
  const indices = fullLeaves ? [] : expandBvhFrontier(bvh, maxBoxes);
  if (fullLeaves) for (let i = 0; i < nodeCount; i++) if (isLeaf[i]) indices.push(i);
  for (const idx of indices) {
    const o = idx * 6;
    const cz = 0.5 * (bounds[o + 2] + bounds[o + 5]);
    if (cz < CORRIDOR_MIN_Z || cz >= CORRIDOR_MAX_Z) continue;
    const cx = 0.5 * (bounds[o] + bounds[o + 3]);
    const cy = 0.5 * (bounds[o + 1] + bounds[o + 4]);
    const [hx, hy, hz] = [
      Math.max(0.06, 0.5 * (bounds[o + 3] - bounds[o])),
      Math.max(0.06, 0.5 * (bounds[o + 4] - bounds[o + 1])),
      Math.max(0.06, 0.5 * (bounds[o + 5] - bounds[o + 2])),
    ];
    boxes.push({ cx, cy, cz, hx, hy, hz });
  }
  return boxes;
}
function inspectLiveScenerySignature(sceneryList, state) {
  const cur = state?.fsm?.current || '';
  const settledCombat = cur === 'BOSS_COMBAT' || cur === 'BOSS_DEFEATED';
  let [clearedCount, clearedHash, visHash, yLo, yHi] = [0, 0, 0, 0, 0];
  sceneryList.forEach((s, i) => {
    if (!s || s.kind === 'waterfall') return;
    if (s.approachCleared) {
      clearedCount++;
      clearedHash = (clearedHash + (i + 1) * 31) | 0;
      return;
    }
    if (settledCombat && s.mesh?.visible) visHash = (visHash + (i + 1) * 17) | 0;
    if ((s.currPos?.y ?? s.mesh?.position?.y ?? 0) < 7) yLo++;
    else yHi++;
  });
  const ySplit = yLo > 0 && yHi > 0;
  return {
    settledCombat,
    ySplit,
    sig: `${+settledCombat}:${clearedCount}:${clearedHash}:${visHash}:${ySplit ? yLo : 0}`,
  };
}
function evaluateHalfFloatVsBvhDeltaE(sectorEntry, bounces, canonPack, worldPos, scrollZ, floorY, rays = 64) {
  if (!sectorEntry || !canonPack?.bvhScene) return null;
  const [x, yRel, zCanon] = [worldPos[0], worldPos[1] - floorY, wrapCorridorZ(worldPos[2] - scrollZ)];
  const use2b = bounces >= 2 && canonPack.prevCubes1b && canonPack.lattice?.locate;
  const gtOpts = {
    rays,
    prevCubes: use2b ? canonPack.prevCubes1b : null,
    locate: use2b ? canonPack.lattice.locate : null,
  };
  const gt = traceAmbientCubeBvh(x, yRel, zCanon, canonPack.bvhScene, gtOpts);
  let [smapeY, smapeC] = [0, 0];
  const gpuAvg = [0, 0, 0];
  const gtAvg = [0, 0, 0];
  for (let f = 0; f < 6; f++) {
    const n = [NORMALS_6[f * 3], NORMALS_6[f * 3 + 1], NORMALS_6[f * 3 + 2]];
    const gpuRgb = evalCpuCurvilinearGiHalf(sectorEntry, bounces, worldPos, n, scrollZ, floorY);
    const [gtR, gtG, gtB] = [gt.cube[f * 3], gt.cube[f * 3 + 1], gt.cube[f * 3 + 2]];
    const [yGpu, coGpu, cgGpu] = rgbToYCoCg(gpuRgb[0], gpuRgb[1], gpuRgb[2]);
    const [yGt, coGt, cgGt] = rgbToYCoCg(gtR, gtG, gtB);
    smapeY += Math.abs(yGpu - yGt) / (Math.abs(yGpu) + Math.abs(yGt) + 0.04);
    smapeC += Math.hypot(coGpu - coGt, cgGpu - cgGt) / (Math.hypot(coGpu, cgGpu) + Math.hypot(coGt, cgGt) + 0.06);
    for (let c = 0; c < 3; c++) gpuAvg[c] += gpuRgb[c] / 6;
    [gtAvg[0], gtAvg[1], gtAvg[2]] = [gtAvg[0] + gtR / 6, gtAvg[1] + gtG / 6, gtAvg[2] + gtB / 6];
  }
  const out = { canonicalPos: [+x.toFixed(2), +yRel.toFixed(2), +zCanon.toFixed(2)] };
  out.smapeYPct = +((smapeY / 6) * 100).toFixed(2);
  out.smapeCPct = +((smapeC / 6) * 100).toFixed(2);
  Object.assign(out, { gpuRgb: gpuAvg.map((v) => +v.toFixed(3)), gtRgb: gtAvg.map((v) => +v.toFixed(3)) });
  out.backfaceRatio = +gt.backfaceRatio.toFixed(3);
  out.emissiveContrib = +gt.emissiveContrib.toFixed(3);
  out.gtBounces = use2b ? 2 : 1;
  return out;
}
const dropMesh = (m) => {
  if (!m) return;
  m.parent?.remove(m);
  m.geometry?.dispose?.();
  m.material?.dispose?.();
};

/**
 * Creates the F7 GI diagnostic inspector controller: renders 3D probe sphere clouds, BVH wireframe boxes,
 * HDR emissive emitter spheres, and computes live sMAPE Delta-E comparisons against BVH ground truth.
 * @param {{
 *   scene: THREE.Scene,
 *   precomputedGi: ReturnType<import('./giSystem.js').createPrecomputedGiSystem>,
 *   arwing: any,
 *   state: any,
 *   gpuManager?: any,
 * }} opts - Inspector scene and subsystem dependencies.
 * @returns {{
 *   isOpen: () => boolean,
 *   setOpen: (nextOpen: boolean) => boolean,
 *   toggle: () => boolean,
 *   getOverlayMode: () => number,
 *   setOverlayMode: (m: any) => number,
 *   getBvhMode: () => number,
 *   setBvhMode: (m: any) => number,
 *   getBvhLeafCount: () => number,
 *   getLiveBvhPack: () => any,
 *   getDebugBvhForActive: () => any,
 *   sampleDeltaENow: (rays?: number) => Record<string, any> | null,
 *   getLastDeltaE: () => Record<string, any> | null,
 *   invalidate: () => void,
 *   update: (overrideDeltaZ?: number | null) => void,
 *   dispose: () => void,
 * }} GI inspector controller.
 */
export function createGiInspector({ scene, precomputedGi, arwing, state, gpuManager = null }) {
  const canonicalCache = new Map();
  const tag = (res) => gpuManager?.tagResource?.(res, { owner: 'giInspector', scope: 'debug-f7' });
  const s = { open: false, overlayMode: 1, bvhMode: 0, cachedLiveKey: '', lastColorMode: -1, lastDeltaMs: 0 };
  [s.lastDeltaE, s.liveBvh] = [null, null];
  const addTagged = (parent, obj, name, key) => {
    Object.assign(obj, { frustumCulled: false, name });
    if (key) obj.material.customProgramCacheKey = () => key;
    parent.add(obj);
    tag(obj);
    return obj;
  };
  function ensureCanonicalPack(sec) {
    if (!sec) return null;
    const { level, regime = 'corridor' } = sec;
    const key = `${level}:${regime}`;
    if (canonicalCache.has(key)) return canonicalCache.get(key);
    const reg = precomputedGi?.getRegisteredSector?.(level);
    if (!reg?.sceneryList) return null;
    const hasC = Boolean(reg.canonicalPosMap?.size > 0);
    const exOpts = {
      level,
      floorY: reg.floorY,
      zOffset: hasC ? 0 : SHARED_GI_UNIFORMS.uGiScrollZ.value,
      forceZeroY: reg.floorY > 0,
    };
    Object.assign(exOpts, { arenaOnly: regime === 'arena', canonicalPosMap: hasC ? reg.canonicalPosMap : null });
    const bvhScene = extractSectorTriangleScene(reg.sceneryList, exOpts);
    const lattice = buildCurvilinearProbeLattice(bvhScene, {
      resolveTriangles: true,
      profile: getGiProfileForLevel(level),
    });
    const pack = {
      bvhScene,
      lattice,
      prevCubes1b: sec.vol1bHalf ? unpackGiVolumeHalfFloatToCubes(sec.vol1bHalf) : null,
    };
    canonicalCache.clear();
    canonicalCache.set(key, pack);
    return pack;
  }
  function ensureLiveBvhPack(sec, deltaZ) {
    const { level, regime = 'corridor' } = sec;
    const reg = precomputedGi?.getRegisteredSector?.(level);
    if (!reg?.sceneryList) return null;
    const full = s.bvhMode >= 3;
    const sig = inspectLiveScenerySignature(reg.sceneryList, state);
    const key = `${level}:${regime}:${sig.sig}:${+full}`;
    if (s.liveBvh?.key === key) return s.liveBvh;
    const exOpts = {
      level,
      floorY: sig.ySplit ? 0 : reg.floorY,
      zOffset: deltaZ,
      forceZeroY: !sig.ySplit && reg.floorY > 0,
    };
    Object.assign(exOpts, {
      useSlotY: sig.ySplit,
      excludeCleared: true,
      visibleOnly: sig.settledCombat,
      includeGhostWraps: false,
    });
    const bvhScene = extractSectorTriangleScene(reg.sceneryList, exOpts);
    return (s.liveBvh = {
      key,
      bvhScene,
      boxes: collectBvhDisplayBoxes(bvhScene.bvh, full),
      useAbsoluteY: sig.ySplit,
    });
  }
  function disposeBvhOverlay() {
    dropMesh(s.bvhMesh);
    dropMesh(s.emitterMesh);
    s.bvhMesh = s.bvhPosArr = s.emitterMesh = null;
    s.cachedLiveKey = '';
  }
  function disposeOverlay() {
    disposeBvhOverlay();
    canonicalCache.clear();
    s.root?.parent?.remove(s.root);
    dropMesh(s.probeMesh);
    Object.assign(s, { liveBvh: null, root: null, probeMesh: null, lastVolRef: null, lastColorMode: -1 });
  }
  function ensureRoot() {
    if (!s.root) {
      s.root = Object.assign(new THREE.Group(), { name: 'gi_inspector_overlay' });
      tag(s.root);
      scene.add(s.root);
    }
    return s.root;
  }
  function ensureBvhMeshes(livePack) {
    if (s.cachedLiveKey === livePack.key && (s.bvhMesh || !livePack.boxes.length)) return;
    disposeBvhOverlay();
    s.cachedLiveKey = livePack.key;
    const root = ensureRoot();
    if (livePack.boxes.length) {
      s.bvhPosArr = new Float32Array(livePack.boxes.length * VERTS_PER_BOX * 3);
      const geo = new THREE.BufferGeometry().setAttribute(
        'position',
        new THREE.BufferAttribute(s.bvhPosArr, 3).setUsage(THREE.DynamicDrawUsage)
      );
      geo.setDrawRange(0, 0);
      const mat = new THREE.LineBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      s.bvhMesh = addTagged(root, new THREE.LineSegments(geo, mat), 'gi_bvh_leaves', 'gi-inspector-bvh-lines-v2');
    }
    const emitters = livePack.bvhScene.emissiveEmitters || [];
    if (emitters.length) {
      const mat = new THREE.MeshBasicMaterial({ color: 0xf97316, wireframe: true });
      s.emitterMesh = addTagged(
        root,
        new THREE.InstancedMesh(strippedSphere(1, 10, 8), mat, emitters.length),
        'gi_hdr_emitters',
        'gi-inspector-emitters-v1'
      );
    }
  }
  function updateProbeLayer(sec, canonPack, bounces, deltaZ, floorY) {
    if (s.overlayMode <= 0) {
      if (s.probeMesh) s.probeMesh.visible = false;
      return;
    }
    const probes = canonPack.lattice.probes;
    const volHalf = bounces >= 2 ? sec.vol2bHalf : sec.vol1bHalf;
    if (s.probeMesh?.count !== probes.length) {
      dropMesh(s.probeMesh);
      const mesh = new THREE.InstancedMesh(
        strippedSphere(0.55),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
        probes.length
      );
      s.probeMesh = addTagged(ensureRoot(), mesh, 'gi_probe_spheres', 'gi-inspector-probes-v1');
      s.lastVolRef = null;
    }
    s.probeMesh.visible = true;
    if (s.lastVolRef !== volHalf || s.lastColorMode !== s.overlayMode) {
      probes.forEach((p, i) =>
        s.probeMesh.setColorAt(i, computeProbeDisplayColor(p, volHalf, s.overlayMode, _col))
      );
      if (s.probeMesh.instanceColor) s.probeMesh.instanceColor.needsUpdate = true;
      [s.lastVolRef, s.lastColorMode] = [volHalf, s.overlayMode];
    }
    probes.forEach((p, i) => {
      const sc = p.relocated && s.overlayMode === 2 ? 1.3 : 1;
      s.probeMesh.setMatrixAt(
        i,
        _mat4.compose(_pos.set(p.x, p.y + floorY, wrapCorridorZ(p.z + deltaZ)), _quat, _scale.set(sc, sc, sc))
      );
    });
    s.probeMesh.instanceMatrix.needsUpdate = true;
  }
  function syncEmitterMeshes(emitters, deltaZ, yAdd) {
    if (!s.emitterMesh) return;
    if (s.bvhMode < 2) return (s.emitterMesh.visible = false);
    let count = 0;
    for (const em of emitters) {
      const wz = wrapCorridorZ(em.z + deltaZ);
      if (wz < VISIBLE_BVH_MIN_Z || wz > VISIBLE_BVH_MAX_Z) continue;
      const r = clamp(em.radius, 0.75, 2.2);
      s.emitterMesh.setMatrixAt(
        count++,
        _mat4.compose(_pos.set(em.x, em.y + yAdd, wz), _quat, _scale.set(r, r, r))
      );
    }
    Object.assign(s.emitterMesh, { count, visible: count > 0 }).instanceMatrix.needsUpdate = true;
  }
  function updateBvhLayer(sec, deltaZ, floorY) {
    if (s.bvhMode <= 0) {
      if (s.bvhMesh || s.emitterMesh) disposeBvhOverlay();
      s.liveBvh = null;
      return;
    }
    const livePack = ensureLiveBvhPack(sec, deltaZ);
    if (!livePack) return;
    ensureBvhMeshes(livePack);
    const yAdd = livePack.useAbsoluteY ? 0 : floorY;
    if (s.bvhMesh && s.bvhPosArr) {
      let [o, drawn] = [0, 0];
      for (const b of livePack.boxes) {
        const wz = wrapCorridorZ(b.cz + deltaZ);
        if (wz < VISIBLE_BVH_MIN_Z || wz > VISIBLE_BVH_MAX_Z) continue;
        for (let e = 0; e < AABB_EDGES.length; e += 6) {
          const [a, y] = [AABB_EDGES, b.cy + yAdd];
          s.bvhPosArr.set(
            [
              b.cx + a[e] * b.hx,
              y + a[e + 1] * b.hy,
              wz + a[e + 2] * b.hz,
              b.cx + a[e + 3] * b.hx,
              y + a[e + 4] * b.hy,
              wz + a[e + 5] * b.hz,
            ],
            o
          );
          o += 6;
        }
        drawn++;
      }
      s.bvhMesh.geometry.setDrawRange(0, drawn * VERTS_PER_BOX);
      s.bvhMesh.geometry.attributes.position.needsUpdate = true;
      s.bvhMesh.visible = drawn > 0;
    }
    syncEmitterMeshes(livePack.bvhScene.emissiveEmitters || [], deltaZ, yAdd);
  }
  function sampleDeltaENow(rays = 64) {
    const sec = precomputedGi?.getActiveSectorData?.();
    if (!sec) return (s.lastDeltaE = null);
    const pack = ensureCanonicalPack(sec);
    if (!pack) return null;
    const sp = arwing?.shipRoot?.position;
    const wp = sp ? [sp.x, sp.y, sp.z] : [0, 6.5, 0];
    s.lastDeltaE = evaluateHalfFloatVsBvhDeltaE(
      sec,
      precomputedGi.getStats().bounces || 2,
      pack,
      wp,
      SHARED_GI_UNIFORMS.uGiScrollZ.value,
      SHARED_GI_UNIFORMS.uGiParams.value.z,
      rays
    );
    s.lastDeltaMs = performance.now();
    return s.lastDeltaE;
  }
  function update(overrideDeltaZ = null) {
    if (!s.open) return;
    const sec = precomputedGi?.getActiveSectorData?.();
    const [deltaZ, floorY] = [overrideDeltaZ ?? SHARED_GI_UNIFORMS.uGiScrollZ.value, resolveRenderFloorY(state)];
    if (!sec) {
      if (s.root) s.root.visible = false;
    } else {
      const pack = ensureCanonicalPack(sec);
      if (pack) {
        if (s.root) s.root.visible = true;
        updateProbeLayer(sec, pack, precomputedGi.getStats().bounces || 2, deltaZ, floorY);
        updateBvhLayer(sec, deltaZ, floorY);
      }
    }
    if (!s.lastDeltaE || performance.now() - s.lastDeltaMs >= DELTA_E_SAMPLE_INTERVAL_MS) sampleDeltaENow(32);
  }

  return {
    isOpen: () => s.open,
    setOpen(nextOpen) {
      s.open = Boolean(nextOpen);
      if (!s.open) {
        disposeOverlay();
        precomputedGi?.setDebugMode?.(0);
      } else {
        s.lastDeltaE = null;
        update();
      }
      return s.open;
    },
    toggle() {
      return this.setOpen(!s.open);
    },
    getOverlayMode: () => s.overlayMode,
    setOverlayMode(m) {
      s.overlayMode = clamp(parseInt(m, 10) || 0, 0, 2);
      if (s.open) update();
      return s.overlayMode;
    },
    getBvhMode: () => s.bvhMode,
    setBvhMode(m) {
      s.bvhMode = clamp(parseInt(m, 10) || 0, 0, 3);
      if (s.open) update();
      return s.bvhMode;
    },
    getBvhLeafCount: () => (s.bvhMode > 0 && s.liveBvh ? s.liveBvh.boxes.length : 0),
    getLiveBvhPack: () => s.liveBvh,
    getDebugBvhForActive: () => {
      const sec = precomputedGi?.getActiveSectorData?.();
      return sec ? ensureCanonicalPack(sec) : null;
    },
    sampleDeltaENow,
    getLastDeltaE: () => s.lastDeltaE,
    invalidate() {
      canonicalCache.clear();
      s.liveBvh = null;
      disposeBvhOverlay();
      s.lastVolRef = s.lastDeltaE = null;
      if (s.open) update();
    },
    update,
    dispose: disposeOverlay,
  };
}
