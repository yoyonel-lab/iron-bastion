import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z } from '../entities/scenery.js';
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

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

const MAX_AUTO_BVH_BOXES = 1200;
const VISIBLE_BVH_MIN_Z = -265;
const VISIBLE_BVH_MAX_Z = 32;
const VERTS_PER_BOX = 24;

const CANONICAL_NORMALS_6 = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

const AABB_EDGE_OFFSETS = [
  [-1, -1, -1, 1, -1, -1],
  [1, -1, -1, 1, -1, 1],
  [1, -1, 1, -1, -1, 1],
  [-1, -1, 1, -1, -1, -1],
  [-1, 1, -1, 1, 1, -1],
  [1, 1, -1, 1, 1, 1],
  [1, 1, 1, -1, 1, 1],
  [-1, 1, 1, -1, 1, -1],
  [-1, -1, -1, -1, 1, -1],
  [1, -1, -1, 1, 1, -1],
  [1, -1, 1, 1, 1, 1],
  [-1, -1, 1, -1, 1, 1],
];

function createStrippedSphereGeo(radius, widthSegments = 8, heightSegments = 6) {
  const geo = new THREE.SphereGeometry(radius, widthSegments, heightSegments);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  return geo;
}

function rgbToYCoCg(r, g, b) {
  const co = r - b;
  const tmp = b + co * 0.5;
  const cg = g - tmp;
  return [tmp + cg * 0.5, co, cg];
}

function readProbeHalfRgb(volHalf, probe) {
  let r = 0;
  let g = 0;
  let b = 0;
  for (let face = 0; face < 6; face++) {
    const layer = face * 32 + probe.iz;
    const o = ((layer * GI_GRID_NY + probe.iy) * GI_GRID_NX + probe.ix) * 4;
    r += THREE.DataUtils.fromHalfFloat(volHalf[o]);
    g += THREE.DataUtils.fromHalfFloat(volHalf[o + 1]);
    b += THREE.DataUtils.fromHalfFloat(volHalf[o + 2]);
  }
  return [r / 6, g / 6, b / 6];
}

function computeProbeDisplayColor(probe, volHalf, overlayMode, outCol) {
  if (overlayMode === 2) {
    if (probe.relocated) return outCol.setHex(0xf59e0b);
    if (probe.iy === 2) return outCol.setHex(0x10b981);
    return outCol.setHex(0x38bdf8);
  }
  const [r, g, b] = readProbeHalfRgb(volHalf, probe);
  const gain = 1.65;
  return outCol.setRGB(clamp(r * gain, 0, 2.0), clamp(g * gain, 0, 2.0), clamp(b * gain, 0, 2.0));
}

function expandBvhFrontier(bvh, maxBoxes) {
  const { isLeaf, leftOrStart, rightOrCount } = bvh;
  let frontier = [0];
  while (frontier.length < maxBoxes) {
    let expanded = false;
    const next = [];
    for (let i = 0; i < frontier.length; i++) {
      const n = frontier[i];
      if (isLeaf[n]) {
        next.push(n);
      } else {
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
  if (!bvh || bvh.nodeCount === 0) return boxes;
  const { nodeCount, isLeaf, bounds } = bvh;
  const indices = fullLeaves ? [] : expandBvhFrontier(bvh, maxBoxes);
  if (fullLeaves) {
    for (let i = 0; i < nodeCount; i++) if (isLeaf[i]) indices.push(i);
  }
  for (let k = 0; k < indices.length; k++) {
    const o = indices[k] * 6;
    const minX = bounds[o];
    const minY = bounds[o + 1];
    const minZ = bounds[o + 2];
    const maxX = bounds[o + 3];
    const maxY = bounds[o + 4];
    const maxZ = bounds[o + 5];
    const cz = 0.5 * (minZ + maxZ);
    if (cz < CORRIDOR_MIN_Z || cz >= CORRIDOR_MAX_Z) continue;
    boxes.push({
      cx: 0.5 * (minX + maxX),
      cy: 0.5 * (minY + maxY),
      cz,
      hx: Math.max(0.06, 0.5 * (maxX - minX)),
      hy: Math.max(0.06, 0.5 * (maxY - minY)),
      hz: Math.max(0.06, 0.5 * (maxZ - minZ)),
    });
  }
  return boxes;
}

function writeAabbEdges(arr, floatOff, cx, cy, cz, hx, hy, hz) {
  let o = floatOff;
  for (let e = 0; e < 12; e++) {
    const ed = AABB_EDGE_OFFSETS[e];
    arr[o++] = cx + ed[0] * hx;
    arr[o++] = cy + ed[1] * hy;
    arr[o++] = cz + ed[2] * hz;
    arr[o++] = cx + ed[3] * hx;
    arr[o++] = cy + ed[4] * hy;
    arr[o++] = cz + ed[5] * hz;
  }
  return o;
}

function accumulateLiveSlotSignature(s, idx, settledCombat, acc) {
  if (s.approachCleared) {
    acc.clearedCount++;
    acc.clearedHash = (acc.clearedHash + (idx + 1) * 31) | 0;
    return;
  }
  if (settledCombat && s.mesh?.visible) {
    acc.visHash = (acc.visHash + (idx + 1) * 17) | 0;
  }
  const y = s.currPos?.y ?? s.mesh?.position?.y ?? 0;
  if (y < 7) acc.yLo++;
  else acc.yHi++;
}

function inspectLiveScenerySignature(sceneryList, state) {
  const fsmCur = state?.fsm?.current || '';
  const settledCombat = fsmCur === 'BOSS_COMBAT' || fsmCur === 'BOSS_DEFEATED';
  const acc = { clearedCount: 0, clearedHash: 0, visHash: 0, yLo: 0, yHi: 0 };
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s || s.kind === 'waterfall') continue;
    accumulateLiveSlotSignature(s, i, settledCombat, acc);
  }
  const ySplit = acc.yLo > 0 && acc.yHi > 0;
  return {
    settledCombat,
    ySplit,
    sig: `${settledCombat ? 1 : 0}:${acc.clearedCount}:${acc.clearedHash}:${acc.visHash}:${ySplit ? acc.yLo : 0}`,
  };
}

function evaluateHalfFloatVsBvhDeltaE(sectorEntry, bounces, canonPack, worldPos, scrollZ, floorY, rays = 64) {
  if (!sectorEntry || !canonPack?.bvhScene) return null;
  const x = worldPos[0];
  const yRel = worldPos[1] - floorY;
  const zCanon = wrapCorridorZ(worldPos[2] - scrollZ);
  const useTwoBounce = bounces >= 2 && canonPack.prevCubes1b && canonPack.lattice?.locate;
  const gt = traceAmbientCubeBvh(x, yRel, zCanon, canonPack.bvhScene, {
    rays,
    prevCubes: useTwoBounce ? canonPack.prevCubes1b : null,
    locate: useTwoBounce ? canonPack.lattice.locate : null,
  });

  let smapeYSum = 0;
  let smapeCSum = 0;
  const gpuAvg = [0, 0, 0];
  const gtAvg = [0, 0, 0];
  for (let f = 0; f < 6; f++) {
    const gpuRgb = evalCpuCurvilinearGiHalf(
      sectorEntry,
      bounces,
      worldPos,
      CANONICAL_NORMALS_6[f],
      scrollZ,
      floorY
    );
    const gtR = gt.cube[f * 3];
    const gtG = gt.cube[f * 3 + 1];
    const gtB = gt.cube[f * 3 + 2];
    const [yGpu, coGpu, cgGpu] = rgbToYCoCg(gpuRgb[0], gpuRgb[1], gpuRgb[2]);
    const [yGt, coGt, cgGt] = rgbToYCoCg(gtR, gtG, gtB);
    smapeYSum += Math.abs(yGpu - yGt) / (Math.abs(yGpu) + Math.abs(yGt) + 0.04);
    const cDiff = Math.hypot(coGpu - coGt, cgGpu - cgGt);
    const cNorm = Math.hypot(coGpu, cgGpu) + Math.hypot(coGt, cgGt) + 0.06;
    smapeCSum += cDiff / cNorm;
    gpuAvg[0] += gpuRgb[0] / 6;
    gpuAvg[1] += gpuRgb[1] / 6;
    gpuAvg[2] += gpuRgb[2] / 6;
    gtAvg[0] += gtR / 6;
    gtAvg[1] += gtG / 6;
    gtAvg[2] += gtB / 6;
  }
  return {
    canonicalPos: [+x.toFixed(2), +yRel.toFixed(2), +zCanon.toFixed(2)],
    smapeYPct: +((smapeYSum / 6) * 100).toFixed(2),
    smapeCPct: +((smapeCSum / 6) * 100).toFixed(2),
    gpuRgb: gpuAvg.map((v) => +v.toFixed(3)),
    gtRgb: gtAvg.map((v) => +v.toFixed(3)),
    backfaceRatio: +gt.backfaceRatio.toFixed(3),
    emissiveContrib: +gt.emissiveContrib.toFixed(3),
    gtBounces: useTwoBounce ? 2 : 1,
  };
}

/**
 * Lazy-allocated 3D GI Probe Overlay, Live Clean `LineSegments` BVH Overlay & Live BVH
 * Ground-Truth `ΔE` Sampler (`F7`). This module is the ONLY runtime importer of the
 * Triangle BVH & baker (`giSceneExtractor`, `giProbeBaker`) — zero boot/gameplay cost when closed.
 */
export function createGiInspector({ scene, precomputedGi, arwing, state, gpuManager = null }) {
  const canonicalCache = new Map(); // `${level}:${regime}` -> { bvhScene, lattice, prevCubes1b }
  let liveBvhCache = null; // { key, bvhScene, boxes, useAbsoluteY }

  let open = false;
  let overlayMode = 1; // 0=Hidden, 1=Baked Irradiance RGB, 2=Placement Roles
  let bvhMode = 0; // 0=Hidden, 1=BVH Volumes, 2=BVH + Emitters, 3=Full Leaves + Emitters
  let rootGroup = null;
  let probeMesh = null;
  let probeGeo = null;
  let probeMat = null;
  let bvhMesh = null;
  let bvhGeo = null;
  let bvhMat = null;
  let bvhPosArr = null;
  let emitterMesh = null;
  let emitterGeo = null;
  let emitterMat = null;
  let cachedLiveKey = '';
  let lastVolRef = null;
  let lastColorMode = -1;
  let lastDeltaE = null;
  let lastDeltaMs = 0;

  function ensureCanonicalPack(sectorEntry) {
    if (!sectorEntry) return null;
    const level = sectorEntry.level;
    const regime = sectorEntry.regime || 'corridor';
    const key = `${level}:${regime}`;
    const existing = canonicalCache.get(key);
    if (existing) return existing;
    const reg = precomputedGi?.getRegisteredSector?.(level);
    if (!reg?.sceneryList) return null;

    // Build exact canonical BVH & lattice from initial un-mutated coordinates so F7 probes match IBGI v2 1:1
    const hasCanon = Boolean(reg.canonicalPosMap && reg.canonicalPosMap.size > 0);
    const bvhScene = extractSectorTriangleScene(reg.sceneryList, {
      level,
      floorY: reg.floorY,
      zOffset: hasCanon ? 0 : SHARED_GI_UNIFORMS.uGiScrollZ.value,
      forceZeroY: reg.floorY > 0,
      arenaOnly: regime === 'arena',
      canonicalPosMap: hasCanon ? reg.canonicalPosMap : null,
    });
    const lattice = buildCurvilinearProbeLattice(bvhScene, {
      resolveTriangles: true,
      profile: getGiProfileForLevel(level),
    });
    const prevCubes1b = sectorEntry.vol1bHalf ? unpackGiVolumeHalfFloatToCubes(sectorEntry.vol1bHalf) : null;
    const pack = { bvhScene, lattice, prevCubes1b };
    canonicalCache.clear();
    canonicalCache.set(key, pack);
    return pack;
  }

  function ensureLiveBvhPack(sectorEntry, deltaZ) {
    const level = sectorEntry.level;
    const regime = sectorEntry.regime || 'corridor';
    const reg = precomputedGi?.getRegisteredSector?.(level);
    if (!reg?.sceneryList) return null;

    const fullLeaves = bvhMode >= 3;
    const sigInfo = inspectLiveScenerySignature(reg.sceneryList, state);
    const key = `${level}:${regime}:${sigInfo.sig}:${fullLeaves ? 1 : 0}`;
    if (liveBvhCache && liveBvhCache.key === key) return liveBvhCache;

    const bvhScene = extractSectorTriangleScene(reg.sceneryList, {
      level,
      floorY: sigInfo.ySplit ? 0 : reg.floorY,
      zOffset: deltaZ,
      forceZeroY: !sigInfo.ySplit && reg.floorY > 0,
      useSlotY: sigInfo.ySplit,
      excludeCleared: true,
      visibleOnly: sigInfo.settledCombat,
      includeGhostWraps: false,
    });
    const boxes = collectBvhDisplayBoxes(bvhScene.bvh, fullLeaves, MAX_AUTO_BVH_BOXES);
    liveBvhCache = { key, bvhScene, boxes, useAbsoluteY: sigInfo.ySplit };
    return liveBvhCache;
  }

  function disposeBvhOverlay() {
    if (bvhMesh && bvhMesh.parent) bvhMesh.parent.remove(bvhMesh);
    if (emitterMesh && emitterMesh.parent) emitterMesh.parent.remove(emitterMesh);
    bvhGeo?.dispose?.();
    bvhMat?.dispose?.();
    emitterGeo?.dispose?.();
    emitterMat?.dispose?.();
    bvhMesh = null;
    bvhGeo = null;
    bvhMat = null;
    bvhPosArr = null;
    emitterMesh = null;
    emitterGeo = null;
    emitterMat = null;
    cachedLiveKey = '';
  }

  function disposeOverlay() {
    disposeBvhOverlay();
    canonicalCache.clear();
    liveBvhCache = null;
    if (rootGroup && rootGroup.parent) rootGroup.parent.remove(rootGroup);
    probeGeo?.dispose?.();
    probeMat?.dispose?.();
    rootGroup = null;
    probeMesh = null;
    probeGeo = null;
    probeMat = null;
    lastVolRef = null;
    lastColorMode = -1;
  }

  function ensureRootGroup() {
    if (rootGroup) return rootGroup;
    rootGroup = new THREE.Group();
    rootGroup.name = 'gi_inspector_overlay';
    gpuManager?.tagResource?.(rootGroup, { owner: 'giInspector', scope: 'debug-f7' });
    scene.add(rootGroup);
    return rootGroup;
  }

  function ensureProbeMesh(count) {
    if (probeMesh && probeMesh.count === count) return;
    if (probeMesh && probeMesh.parent) probeMesh.parent.remove(probeMesh);
    probeGeo?.dispose?.();
    probeMat?.dispose?.();
    const root = ensureRootGroup();
    probeGeo = createStrippedSphereGeo(0.55, 8, 6);
    probeMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    probeMat.customProgramCacheKey = () => 'gi-inspector-probes-v1';
    probeMesh = new THREE.InstancedMesh(probeGeo, probeMat, count);
    probeMesh.frustumCulled = false;
    probeMesh.name = 'gi_probe_spheres';
    root.add(probeMesh);
    gpuManager?.tagResource?.(probeMesh, { owner: 'giInspector', scope: 'debug-f7' });
    lastVolRef = null;
  }

  function ensureBvhMeshes(livePack) {
    if (cachedLiveKey === livePack.key && (bvhMesh || livePack.boxes.length === 0)) return;
    disposeBvhOverlay();
    cachedLiveKey = livePack.key;
    const root = ensureRootGroup();

    if (livePack.boxes.length > 0) {
      bvhPosArr = new Float32Array(livePack.boxes.length * VERTS_PER_BOX * 3);
      bvhGeo = new THREE.BufferGeometry();
      const posAttr = new THREE.BufferAttribute(bvhPosArr, 3);
      posAttr.setUsage(THREE.DynamicDrawUsage);
      bvhGeo.setAttribute('position', posAttr);
      bvhGeo.setDrawRange(0, 0);
      bvhMat = new THREE.LineBasicMaterial({
        color: 0x34d399,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
      });
      bvhMat.customProgramCacheKey = () => 'gi-inspector-bvh-lines-v2';
      bvhMesh = new THREE.LineSegments(bvhGeo, bvhMat);
      bvhMesh.frustumCulled = false;
      bvhMesh.name = 'gi_bvh_leaves';
      root.add(bvhMesh);
      gpuManager?.tagResource?.(bvhMesh, { owner: 'giInspector', scope: 'debug-f7' });
    }

    const emitters = livePack.bvhScene.emissiveEmitters || [];
    if (emitters.length > 0) {
      emitterGeo = createStrippedSphereGeo(1.0, 10, 8);
      emitterMat = new THREE.MeshBasicMaterial({ color: 0xf97316, wireframe: true });
      emitterMat.customProgramCacheKey = () => 'gi-inspector-emitters-v1';
      emitterMesh = new THREE.InstancedMesh(emitterGeo, emitterMat, emitters.length);
      emitterMesh.frustumCulled = false;
      emitterMesh.name = 'gi_hdr_emitters';
      root.add(emitterMesh);
      gpuManager?.tagResource?.(emitterMesh, { owner: 'giInspector', scope: 'debug-f7' });
    }
  }

  function syncOverlayColors(probes, volHalf) {
    for (let i = 0; i < probes.length; i++) {
      computeProbeDisplayColor(probes[i], volHalf, overlayMode, _col);
      probeMesh.setColorAt(i, _col);
    }
    if (probeMesh.instanceColor) probeMesh.instanceColor.needsUpdate = true;
    lastVolRef = volHalf;
    lastColorMode = overlayMode;
  }

  function syncProbeTransforms(probes, deltaZ, floorY) {
    for (let i = 0; i < probes.length; i++) {
      const p = probes[i];
      _pos.set(p.x, p.y + floorY, wrapCorridorZ(p.z + deltaZ));
      const s = p.relocated && overlayMode === 2 ? 1.3 : 1.0;
      _scale.set(s, s, s);
      _mat4.compose(_pos, _quat, _scale);
      probeMesh.setMatrixAt(i, _mat4);
    }
    probeMesh.instanceMatrix.needsUpdate = true;
  }

  function syncBvhLineGeometry(boxes, deltaZ, yAdd) {
    if (!bvhMesh || !bvhPosArr) return;
    let floatOff = 0;
    let drawnBoxes = 0;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i];
      const wz = wrapCorridorZ(b.cz + deltaZ);
      if (wz < VISIBLE_BVH_MIN_Z || wz > VISIBLE_BVH_MAX_Z) continue;
      floatOff = writeAabbEdges(bvhPosArr, floatOff, b.cx, b.cy + yAdd, wz, b.hx, b.hy, b.hz);
      drawnBoxes++;
    }
    bvhGeo.setDrawRange(0, drawnBoxes * VERTS_PER_BOX);
    bvhGeo.attributes.position.needsUpdate = true;
    bvhMesh.visible = drawnBoxes > 0;
  }

  function syncEmitterInstances(emitters, deltaZ, yAdd) {
    if (!emitterMesh) return;
    if (bvhMode < 2) {
      emitterMesh.visible = false;
      return;
    }
    let activeCount = 0;
    for (let i = 0; i < emitters.length; i++) {
      const em = emitters[i];
      const wz = wrapCorridorZ(em.z + deltaZ);
      if (wz < VISIBLE_BVH_MIN_Z || wz > VISIBLE_BVH_MAX_Z) continue;
      _pos.set(em.x, em.y + yAdd, wz);
      const r = clamp(em.radius, 0.75, 2.2);
      _scale.set(r, r, r);
      _mat4.compose(_pos, _quat, _scale);
      emitterMesh.setMatrixAt(activeCount++, _mat4);
    }
    emitterMesh.count = activeCount;
    emitterMesh.visible = activeCount > 0;
    emitterMesh.instanceMatrix.needsUpdate = true;
  }

  function syncBvhTransforms(livePack, deltaZ, floorY) {
    const yAdd = livePack.useAbsoluteY ? 0 : floorY;
    syncBvhLineGeometry(livePack.boxes, deltaZ, yAdd);
    syncEmitterInstances(livePack.bvhScene.emissiveEmitters || [], deltaZ, yAdd);
  }

  function updateProbeLayer(sectorEntry, canonPack, bounces, deltaZ, floorY) {
    if (overlayMode <= 0) {
      if (probeMesh) probeMesh.visible = false;
      return;
    }
    const probes = canonPack.lattice.probes;
    const volHalf = bounces >= 2 ? sectorEntry.vol2bHalf : sectorEntry.vol1bHalf;
    ensureProbeMesh(probes.length);
    probeMesh.visible = true;
    if (lastVolRef !== volHalf || lastColorMode !== overlayMode) {
      syncOverlayColors(probes, volHalf);
    }
    syncProbeTransforms(probes, deltaZ, floorY);
  }

  function updateBvhLayer(sectorEntry, deltaZ, floorY) {
    if (bvhMode <= 0) {
      if (bvhMesh || emitterMesh) disposeBvhOverlay();
      liveBvhCache = null;
      return;
    }
    const livePack = ensureLiveBvhPack(sectorEntry, deltaZ);
    if (!livePack) return;
    ensureBvhMeshes(livePack);
    syncBvhTransforms(livePack, deltaZ, floorY);
  }

  function sampleDeltaENow(rays = 64) {
    const sectorEntry = precomputedGi?.getActiveSectorData?.();
    if (!sectorEntry) {
      lastDeltaE = null;
      return null;
    }
    const canonPack = ensureCanonicalPack(sectorEntry);
    if (!canonPack) return null;
    const shipPos = arwing?.shipRoot?.position;
    const worldPos = shipPos ? [shipPos.x, shipPos.y, shipPos.z] : [0, 6.5, 0];
    const bounces = precomputedGi.getStats().bounces || 2;
    lastDeltaE = evaluateHalfFloatVsBvhDeltaE(
      sectorEntry,
      bounces,
      canonPack,
      worldPos,
      SHARED_GI_UNIFORMS.uGiScrollZ.value,
      SHARED_GI_UNIFORMS.uGiParams.value.z,
      rays
    );
    lastDeltaMs = performance.now();
    return lastDeltaE;
  }

  function update(overrideDeltaZ = null) {
    if (!open) return;
    const sectorEntry = precomputedGi?.getActiveSectorData?.();
    const deltaZ = overrideDeltaZ !== null ? overrideDeltaZ : SHARED_GI_UNIFORMS.uGiScrollZ.value;
    const floorY = state?.plateauY || 0;

    if (!sectorEntry) {
      if (rootGroup) rootGroup.visible = false;
    } else {
      const canonPack = ensureCanonicalPack(sectorEntry);
      if (canonPack) {
        if (rootGroup) rootGroup.visible = true;
        const bounces = precomputedGi.getStats().bounces || 2;
        updateProbeLayer(sectorEntry, canonPack, bounces, deltaZ, floorY);
        updateBvhLayer(sectorEntry, deltaZ, floorY);
      }
    }

    const now = performance.now();
    if (!lastDeltaE || now - lastDeltaMs >= 280) {
      sampleDeltaENow(32);
    }
  }

  function invalidate() {
    canonicalCache.clear();
    liveBvhCache = null;
    disposeBvhOverlay();
    lastVolRef = null;
    lastDeltaE = null;
    if (open) update();
  }

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    if (!open) {
      disposeOverlay();
      precomputedGi?.setDebugMode?.(0);
    } else {
      lastDeltaE = null;
      update();
    }
    return open;
  }

  function setOverlayMode(nextMode) {
    overlayMode = clamp(parseInt(nextMode, 10) || 0, 0, 2);
    if (open) update();
    return overlayMode;
  }

  function setBvhMode(nextMode) {
    bvhMode = clamp(parseInt(nextMode, 10) || 0, 0, 3);
    if (open) update();
    return bvhMode;
  }

  return {
    isOpen: () => open,
    setOpen,
    toggle: () => setOpen(!open),
    getOverlayMode: () => overlayMode,
    setOverlayMode,
    getBvhMode: () => bvhMode,
    setBvhMode,
    getBvhLeafCount: () => (bvhMode > 0 && liveBvhCache ? liveBvhCache.boxes.length : 0),
    getLiveBvhPack: () => liveBvhCache,
    getDebugBvhForActive: () => {
      const sec = precomputedGi?.getActiveSectorData?.();
      return sec ? ensureCanonicalPack(sec) : null;
    },
    sampleDeltaENow,
    getLastDeltaE: () => lastDeltaE,
    invalidate,
    update,
    dispose: disposeOverlay,
  };
}
