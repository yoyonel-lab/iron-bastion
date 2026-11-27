import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z } from '../entities/scenery.js';
import { extractSectorTriangleScene, wrapCorridorZ } from './giSceneExtractor.js';
import { buildCurvilinearProbeLattice, traceAmbientCubeBvh } from './giProbeBaker.js';
import { GI_GRID_NX, GI_GRID_NY, evalCpuCurvilinearGiHalf } from './giBinary.js';
import { SHARED_GI_UNIFORMS } from './giSystem.js';

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3(1, 1, 1);
const _col = new THREE.Color();

const CANONICAL_NORMALS_6 = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

function createStrippedSphereGeo(radius, widthSegments = 8, heightSegments = 6) {
  const geo = new THREE.SphereGeometry(radius, widthSegments, heightSegments);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  return geo;
}

function createStrippedUnitBoxGeo() {
  const geo = new THREE.BoxGeometry(1, 1, 1);
  geo.deleteAttribute('normal');
  geo.deleteAttribute('uv');
  return geo;
}

function rgbLuminance(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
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

function collectCanonicalBvhLeaves(bvh) {
  const leaves = [];
  if (!bvh) return leaves;
  const { nodeCount, isLeaf, bounds } = bvh;
  for (let i = 0; i < nodeCount; i++) {
    if (!isLeaf[i]) continue;
    const o = i * 6;
    const minX = bounds[o];
    const minY = bounds[o + 1];
    const minZ = bounds[o + 2];
    const maxX = bounds[o + 3];
    const maxY = bounds[o + 4];
    const maxZ = bounds[o + 5];
    const cz = 0.5 * (minZ + maxZ);
    if (cz < CORRIDOR_MIN_Z || cz >= CORRIDOR_MAX_Z) continue;
    leaves.push({
      cx: 0.5 * (minX + maxX),
      cy: 0.5 * (minY + maxY),
      cz,
      sx: Math.max(0.12, maxX - minX),
      sy: Math.max(0.12, maxY - minY),
      sz: Math.max(0.12, maxZ - minZ),
    });
  }
  return leaves;
}

function evaluateHalfFloatVsBvhDeltaE(sectorEntry, bounces, bvhScene, worldPos, scrollZ, floorY, rays = 64) {
  if (!sectorEntry || !bvhScene) return null;
  const x = worldPos[0];
  const yRel = worldPos[1] - floorY;
  const zCanon = wrapCorridorZ(worldPos[2] - scrollZ);
  const gt = traceAmbientCubeBvh(x, yRel, zCanon, bvhScene, { rays });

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
    const yGpu = rgbLuminance(gpuRgb[0], gpuRgb[1], gpuRgb[2]);
    const yGt = rgbLuminance(gtR, gtG, gtB);
    smapeYSum += Math.abs(yGpu - yGt) / Math.max(0.05, 0.5 * (yGpu + yGt));
    smapeCSum +=
      (Math.abs(gpuRgb[0] - gtR) + Math.abs(gpuRgb[1] - gtG) + Math.abs(gpuRgb[2] - gtB)) /
      Math.max(0.15, 0.5 * (gpuRgb[0] + gpuRgb[1] + gpuRgb[2] + gtR + gtG + gtB));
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
  };
}

/**
 * Lazy-allocated 3D GI Probe Overlay, BVH Leaf/Emitter Wireframe Overlay & Live BVH
 * Ground-Truth `ΔE` Sampler (`F7`). This module is the ONLY runtime importer of the
 * Triangle BVH & baker (`giSceneExtractor`, `giProbeBaker`) — zero boot/gameplay cost when closed.
 */
export function createGiInspector({ scene, precomputedGi, arwing, state, gpuManager = null }) {
  const debugBvhCache = new Map(); // level -> { bvhScene, lattice, leaves }

  let open = false;
  let overlayMode = 1; // 0=Hidden, 1=Baked Irradiance RGB, 2=Placement Roles
  let bvhMode = 0; // 0=Hidden, 1=BVH Leaves, 2=BVH Leaves + HDR Emitters
  let rootGroup = null;
  let probeMesh = null;
  let probeGeo = null;
  let probeMat = null;
  let bvhMesh = null;
  let bvhGeo = null;
  let bvhMat = null;
  let emitterMesh = null;
  let emitterGeo = null;
  let emitterMat = null;
  let cachedLevel = 0;
  let lastVolRef = null;
  let lastColorMode = -1;
  let lastDeltaE = null;
  let lastDeltaMs = 0;

  function ensureDebugBvhForLevel(level) {
    const existing = debugBvhCache.get(level);
    if (existing) return existing;
    const reg = precomputedGi?.getRegisteredSector?.(level);
    if (!reg?.sceneryList) return null;
    // Shift slots back to canonical baked phase so BVH/lattice match the prebaked IBGI asset 1:1
    const deltaZ = SHARED_GI_UNIFORMS.uGiScrollZ.value;
    const saved = [];
    for (let i = 0; i < reg.sceneryList.length; i++) {
      const s = reg.sceneryList[i];
      if (!s?.currPos) continue;
      saved.push([s, s.currPos.z, s.currPos.y]);
      s.currPos.z = wrapCorridorZ(s.currPos.z - deltaZ);
      if (reg.floorY > 0) s.currPos.y = reg.floorY;
    }
    let bvhScene;
    let lattice;
    try {
      bvhScene = extractSectorTriangleScene(reg.sceneryList, { level, floorY: reg.floorY });
      lattice = buildCurvilinearProbeLattice(bvhScene, { resolveTriangles: true });
    } finally {
      for (let i = 0; i < saved.length; i++) {
        saved[i][0].currPos.z = saved[i][1];
        saved[i][0].currPos.y = saved[i][2];
      }
    }
    const pack = { bvhScene, lattice, leaves: collectCanonicalBvhLeaves(bvhScene.bvh) };
    debugBvhCache.set(level, pack);
    return pack;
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
    emitterMesh = null;
    emitterGeo = null;
    emitterMat = null;
    cachedLevel = 0;
  }

  function disposeOverlay() {
    disposeBvhOverlay();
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

  function ensureBvhMeshes(level, dbgPack) {
    if (cachedLevel === level && bvhMesh) return;
    disposeBvhOverlay();
    cachedLevel = level;
    const root = ensureRootGroup();

    if (dbgPack.leaves.length > 0) {
      bvhGeo = createStrippedUnitBoxGeo();
      bvhMat = new THREE.MeshBasicMaterial({
        color: 0x34d399,
        wireframe: true,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
      });
      bvhMat.customProgramCacheKey = () => 'gi-inspector-bvh-v1';
      bvhMesh = new THREE.InstancedMesh(bvhGeo, bvhMat, dbgPack.leaves.length);
      bvhMesh.frustumCulled = false;
      bvhMesh.name = 'gi_bvh_leaves';
      root.add(bvhMesh);
      gpuManager?.tagResource?.(bvhMesh, { owner: 'giInspector', scope: 'debug-f7' });
    }

    const emitters = dbgPack.bvhScene.emissiveEmitters || [];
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

  function syncBvhTransforms(dbgPack, deltaZ, floorY) {
    if (bvhMesh) {
      const leaves = dbgPack.leaves;
      for (let i = 0; i < leaves.length; i++) {
        const lf = leaves[i];
        _pos.set(lf.cx, lf.cy + floorY, wrapCorridorZ(lf.cz + deltaZ));
        _scale.set(lf.sx, lf.sy, lf.sz);
        _mat4.compose(_pos, _quat, _scale);
        bvhMesh.setMatrixAt(i, _mat4);
      }
      bvhMesh.instanceMatrix.needsUpdate = true;
    }
    if (emitterMesh) {
      emitterMesh.visible = bvhMode >= 2;
      if (emitterMesh.visible) {
        const emitters = dbgPack.bvhScene.emissiveEmitters || [];
        for (let i = 0; i < emitters.length; i++) {
          const em = emitters[i];
          _pos.set(em.x, em.y + floorY, wrapCorridorZ(em.z + deltaZ));
          const r = clamp(em.radius, 0.75, 2.2);
          _scale.set(r, r, r);
          _mat4.compose(_pos, _quat, _scale);
          emitterMesh.setMatrixAt(i, _mat4);
        }
        emitterMesh.instanceMatrix.needsUpdate = true;
      }
    }
  }

  function updateProbeLayer(sectorEntry, dbgPack, bounces, deltaZ, floorY) {
    if (overlayMode <= 0) {
      if (probeMesh) probeMesh.visible = false;
      return;
    }
    const probes = dbgPack.lattice.probes;
    const volHalf = bounces >= 2 ? sectorEntry.vol2bHalf : sectorEntry.vol1bHalf;
    ensureProbeMesh(probes.length);
    probeMesh.visible = true;
    if (lastVolRef !== volHalf || lastColorMode !== overlayMode) {
      syncOverlayColors(probes, volHalf);
    }
    syncProbeTransforms(probes, deltaZ, floorY);
  }

  function updateBvhLayer(level, dbgPack, deltaZ, floorY) {
    if (bvhMode <= 0) {
      if (bvhMesh || emitterMesh) disposeBvhOverlay();
      return;
    }
    ensureBvhMeshes(level, dbgPack);
    if (bvhMesh) bvhMesh.visible = true;
    syncBvhTransforms(dbgPack, deltaZ, floorY);
  }

  function sampleDeltaENow(rays = 64) {
    const sectorEntry = precomputedGi?.getActiveSectorData?.();
    if (!sectorEntry) {
      lastDeltaE = null;
      return null;
    }
    const dbgPack = ensureDebugBvhForLevel(sectorEntry.level, sectorEntry);
    if (!dbgPack) return null;
    const shipPos = arwing?.shipRoot?.position;
    const worldPos = shipPos ? [shipPos.x, shipPos.y, shipPos.z] : [0, 6.5, 0];
    const bounces = precomputedGi.getStats().bounces || 2;
    lastDeltaE = evaluateHalfFloatVsBvhDeltaE(
      sectorEntry,
      bounces,
      dbgPack.bvhScene,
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
      const dbgPack = ensureDebugBvhForLevel(sectorEntry.level, sectorEntry);
      if (dbgPack) {
        if (rootGroup) rootGroup.visible = true;
        const bounces = precomputedGi.getStats().bounces || 2;
        updateProbeLayer(sectorEntry, dbgPack, bounces, deltaZ, floorY);
        updateBvhLayer(sectorEntry.level, dbgPack, deltaZ, floorY);
      }
    }

    const now = performance.now();
    if (!lastDeltaE || now - lastDeltaMs >= 280) {
      sampleDeltaENow(32);
    }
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
    bvhMode = clamp(parseInt(nextMode, 10) || 0, 0, 2);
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
    getBvhLeafCount: () => (cachedLevel ? debugBvhCache.get(cachedLevel)?.leaves.length || 0 : 0),
    getDebugBvhForActive: () => {
      const sec = precomputedGi?.getActiveSectorData?.();
      return sec ? ensureDebugBvhForLevel(sec.level, sec) : null;
    },
    sampleDeltaENow,
    getLastDeltaE: () => lastDeltaE,
    update,
    dispose: disposeOverlay,
  };
}
