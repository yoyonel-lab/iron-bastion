// @ts-check
/**
 * Low-poly reflection proxy geometry builders and per-frame instanced transform sync
 * for sector scenery, enemies, bosses, sky dome, and ship reflection water floor.
 *
 * @module graphics/waterReflectionProxies
 */

import * as THREE from 'three';
import { SUN_DIR, clamp } from '../core/math.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z } from '../core/worldSpecs.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import * as BossSh from './bossShadows.js';
import {
  REFL_PROXY_VERT,
  REFL_PROXY_FRAG,
  mkReflShader,
  SHIP_WATER_FLOOR_VERT,
  SHIP_WATER_FLOOR_FRAG,
} from './waterReflectionShaders.js';

const JUNGLE_BANK_SKIP_HALF_X_M = 42;
const ENEMY_REFL_MIN_Z_M = -190;
const ENEMY_REFL_MAX_Z_M = 28;
const ENEMY_REFL_MAX_HEIGHT_M = 28;
const REFLECTION_SKY_RADIUS_M = 460;
const REFLECTION_FLOOR_SIZE_M = 920;

/** Fixed instanced proxy capacities for enemies and Sector 3 Boa articulated segments. */
export const [MAX_ENEMY_REFL_SLOTS, MAX_BOA_REFL_SLOTS] = [32, 20];

const [_tmpVec, _tmpNorm, _tmpPos, _tmpScale] = Array.from(
  { length: 4 },
  () => /* @__PURE__ */ new THREE.Vector3()
);
const [_tmpMat4, _localMat4, _zeroMat4] = [0, 0, 0].map(() => /* @__PURE__ */ new THREE.Matrix4());
_zeroMat4.makeScale(0, 0, 0);
const [_tmpQuat, _normMat3, _tmpColor] = [
  /* @__PURE__ */ new THREE.Quaternion(),
  /* @__PURE__ */ new THREE.Matrix3(),
  /* @__PURE__ */ new THREE.Color(),
];

const packS8 = (v) => Math.max(-127, Math.min(127, Math.round(v * 127)));
const packU8 = (v) => Math.max(0, Math.min(255, Math.round(clamp(v, 0, 1) * 255)));

/**
 * Counts triangles in an indexed or non-indexed `BufferGeometry`.
 *
 * @param {THREE.BufferGeometry | null | undefined} g - Geometry to inspect.
 * @returns {number} Triangle count.
 */
export const countTris = (g) =>
  g ? Math.round((g.index ? g.index.count : g.attributes?.position?.count || 0) / 3) : 0;

/**
 * Creates a hidden, non-culled, manual-matrix reflection proxy `Mesh`.
 *
 * @param {THREE.BufferGeometry} g - Merged reflection proxy geometry.
 * @param {THREE.Material} m - Reflection proxy material.
 * @returns {THREE.Mesh} Configured proxy mesh.
 */
export const makeProxyMesh = (g, m) =>
  Object.assign(new THREE.Mesh(g, m), { visible: false, frustumCulled: false, matrixAutoUpdate: false });

/**
 * Creates a hidden, non-culled `InstancedMesh` with `count = 0` for reflection proxies.
 *
 * @param {THREE.BufferGeometry} g - Proxy geometry.
 * @param {THREE.Material} m - Reflection proxy material.
 * @param {number} n - Maximum instance capacity.
 * @returns {THREE.InstancedMesh} Configured instanced proxy mesh.
 */
export const makeProxyInst = (g, m, n) => {
  const inst = Object.assign(new THREE.InstancedMesh(g, m, n), {
    count: 0,
    visible: false,
    frustumCulled: false,
    matrixAutoUpdate: false,
  });
  inst.updateMatrixWorld(true);
  return inst;
};

function extractMaterialLinearRgb(mat, fallbackHex) {
  _tmpColor.setHex(fallbackHex);
  if (mat?.color?.isColor) _tmpColor.copy(mat.color);
  if (mat?.emissive?.isColor && (mat.emissiveIntensity ?? 1.0) > 0.01) {
    const k = (mat.emissiveIntensity ?? 1.0) * 0.65;
    _tmpColor.setRGB(
      clamp(_tmpColor.r + mat.emissive.r * k, 0, 1),
      clamp(_tmpColor.g + mat.emissive.g * k, 0, 1),
      clamp(_tmpColor.b + mat.emissive.b * k, 0, 1)
    );
  }
  return [_tmpColor.r, _tmpColor.g, _tmpColor.b];
}

function collectOpaqueReflectionEntries(root, invRoot, skipMaterials, fallbackHex) {
  const entries = [];
  let [totalVerts, totalIndices] = [0, 0];
  root.traverse((obj) => {
    if (obj.userData?.reflectionExclude || !isOpaqueCasterMaterial(obj, skipMaterials)) return;
    const pos = obj.geometry?.attributes?.position;
    if (!pos || pos.count <= 0) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const idx = obj.geometry.index;
    const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    entries.push({
      pos,
      norm: obj.geometry.attributes.normal || null,
      vcol: obj.geometry.attributes.color || null,
      idx,
      relMat,
      rgb: extractMaterialLinearRgb(mat, fallbackHex),
    });
    totalVerts += pos.count;
    totalIndices += idx ? idx.count : pos.count;
  });
  return { entries, totalVerts, totalIndices };
}

function copyReflectionEntryVertices(entry, vOff, positions, normals, colors) {
  const { pos, norm, vcol, relMat, rgb } = entry;
  _normMat3.getNormalMatrix(relMat);
  for (let i = 0; i < pos.count; i++) {
    const o = (vOff + i) * 3;
    _tmpVec.fromBufferAttribute(pos, i).applyMatrix4(relMat);
    [positions[o], positions[o + 1], positions[o + 2]] = [_tmpVec.x, _tmpVec.y, _tmpVec.z];
    if (norm) _tmpNorm.fromBufferAttribute(norm, i).applyMatrix3(_normMat3).normalize();
    else _tmpNorm.set(0, 1, 0);
    [normals[o], normals[o + 1], normals[o + 2]] = [packS8(_tmpNorm.x), packS8(_tmpNorm.y), packS8(_tmpNorm.z)];
    colors[o] = packU8(vcol ? rgb[0] * vcol.getX(i) : rgb[0]);
    colors[o + 1] = packU8(vcol ? rgb[1] * vcol.getY(i) : rgb[1]);
    colors[o + 2] = packU8(vcol ? rgb[2] * vcol.getZ(i) : rgb[2]);
  }
}

/**
 * Traverses `root`, merges all opaque reflection-eligible meshes into a compact `BufferGeometry`
 * with Float32 positions, packed Int8 normals, and Uint8 `aReflColor` (including emissive lift).
 *
 * @param {THREE.Object3D | null} root - Template or rig root object.
 * @param {{ skipMaterials?: Set<THREE.Material> | null, defaultColor?: number }} [opts={}] - Material filter and fallback color hex.
 * @returns {THREE.BufferGeometry | null} Merged reflection geometry or `null` if no opaque vertices exist.
 */
export function buildMergedReflectionGeometry(root, { skipMaterials = null, defaultColor = 0x7e8a9a } = {}) {
  if (!root) return null;
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const { entries, totalVerts, totalIndices } = collectOpaqueReflectionEntries(
    root,
    invRoot,
    skipMaterials,
    defaultColor
  );
  if (totalVerts === 0) return null;
  const [positions, normals, colors] = [
    new Float32Array(totalVerts * 3),
    new Int8Array(totalVerts * 3),
    new Uint8Array(totalVerts * 3),
  ];
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);
  for (let e = 0, vOff = 0, iOff = 0; e < entries.length; e++) {
    const en = entries[e];
    const n = en.idx ? en.idx.count : en.pos.count;
    copyReflectionEntryVertices(en, vOff, positions, normals, colors);
    for (let i = 0; i < n; i++) indices[iOff++] = (en.idx ? en.idx.getX(i) : i) + vOff;
    vOff += en.pos.count;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
  geo.setAttribute('aReflColor', new THREE.BufferAttribute(colors, 3, true));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Converts a low-poly boss/enemy proxy geometry into reflection-shader format (`Int8` normals, `Uint8` `aReflColor`)
 * and disposes `srcGeo`.
 *
 * @param {THREE.BufferGeometry} srcGeo - Source proxy geometry (disposed after packing).
 * @param {number} hexColor - Uniform proxy base color hex.
 * @returns {THREE.BufferGeometry} Packed proxy geometry.
 */
export function decorateLowPolyProxyGeometry(srcGeo, hexColor) {
  srcGeo.computeVertexNormals();
  const [pos, srcNorm] = [srcGeo.attributes.position, srcGeo.attributes.normal];
  const [normals, colors] = [new Int8Array(pos.count * 3), new Uint8Array(pos.count * 3)];
  _tmpColor.setHex(hexColor);
  const [cr, cg, cb] = [packU8(_tmpColor.r), packU8(_tmpColor.g), packU8(_tmpColor.b)];
  for (let i = 0; i < pos.count; i++) {
    const o = i * 3;
    [normals[o], normals[o + 1], normals[o + 2]] = [
      packS8(srcNorm.getX(i)),
      packS8(srcNorm.getY(i)),
      packS8(srcNorm.getZ(i)),
    ];
    [colors[o], colors[o + 1], colors[o + 2]] = [cr, cg, cb];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.array), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
  geo.setAttribute('aReflColor', new THREE.BufferAttribute(colors, 3, true));
  if (srcGeo.index) geo.setIndex(new THREE.BufferAttribute(new Uint16Array(srcGeo.index.array), 1));
  srcGeo.dispose();
  geo.computeBoundingSphere();
  return geo;
}

function commitInstanceRange(inst, count, zeroOnEmpty = false) {
  if (count === 0 && zeroOnEmpty) inst.setMatrixAt(0, _zeroMat4);
  inst.count = count;
  inst.visible = count > 0;
  if (count > 0) {
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, count * 16);
    inst.instanceMatrix.needsUpdate = true;
  }
  return count;
}

function isSlotInReflectionRange(slot, phase, scrolling, thirdCam) {
  if (!slot?.mesh || slot.approachCleared || slot.v2Culled || slot.kind === 'waterfall') return false;
  if (slot.kind === 'junglebank' && Math.abs(slot.currPos?.x ?? 0) > JUNGLE_BANK_SKIP_HALF_X_M) return false;
  if (phase === 1 || scrolling) {
    const z = slot.currPos?.z ?? slot.mesh.position.z;
    return z > EXTENDED_SCENERY_MIN_Z && z < (thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z);
  }
  return Boolean(slot.mesh.visible);
}

function syncSectorBatchInstances(batch, phase, scrolling, thirdCam) {
  let count = 0;
  for (let i = 0; i < batch.slots.length && count < batch.maxCount; i++) {
    const slot = batch.slots[i];
    if (!isSlotInReflectionRange(slot, phase, scrolling, thirdCam)) continue;
    slot.mesh.updateMatrix();
    if (slot.partMats?.[0]) {
      _localMat4.copy(slot.mesh.matrix).multiply(slot.partMats[0]);
      batch.inst.setMatrixAt(count++, _localMat4);
    } else {
      batch.inst.setMatrixAt(count++, slot.mesh.matrix);
    }
  }
  return commitInstanceRange(batch.inst, count, true);
}

/**
 * Syncs instanced proxy matrices for Sector 3 Boa head and above-water spine segments.
 *
 * @param {any} boa - Boa boss rig containing `root`, `headGroup`, and `spineSegments`.
 * @param {THREE.InstancedMesh} inst - Target Boa proxy `InstancedMesh`.
 * @param {number} waterY - Active water plane elevation in meters (`m`).
 * @returns {number} Active proxy instance count.
 */
export function syncBoaReflInstances(boa, inst, waterY) {
  if (!boa?.root?.visible) return commitInstanceRange(inst, 0);
  boa.root.updateWorldMatrix(true, false, true);
  let count = 0;
  if (boa.headGroup && count < MAX_BOA_REFL_SLOTS) {
    boa.headGroup.updateWorldMatrix(true, false, true);
    _localMat4.compose(_tmpPos.set(0, 0.2, 1.45), _tmpQuat.identity(), _tmpScale.set(2.55, 1.65, 7.2));
    inst.setMatrixAt(count++, _tmpMat4.multiplyMatrices(boa.headGroup.matrixWorld, _localMat4));
  }
  for (const seg of boa.spineSegments || []) {
    if (count >= MAX_BOA_REFL_SLOTS || !seg?.group) continue;
    seg.group.updateWorldMatrix(true, false, true);
    if (_tmpPos.setFromMatrixPosition(seg.group.matrixWorld).y < waterY - 2.5) continue;
    const r = Math.max(0.46, seg.girth ?? 0.85);
    _localMat4.compose(_tmpPos.set(0, 0.05, 0), _tmpQuat.identity(), _tmpScale.set(2.05 * r, 1.9 * r, 5.1));
    inst.setMatrixAt(count++, _tmpMat4.multiplyMatrices(seg.group.matrixWorld, _localMat4));
  }
  return commitInstanceRange(inst, count);
}

/**
 * Syncs instanced proxy matrices for visible enemies within reflection elevation and Z bounds (`m`).
 *
 * @param {any} arenas - Arena manager holding `enemyPoolList`.
 * @param {THREE.InstancedMesh} inst - Target enemy proxy `InstancedMesh`.
 * @param {number} waterY - Active water plane elevation in meters (`m`).
 * @returns {number} Active enemy proxy instance count.
 */
export function syncEnemyReflInstances(arenas, inst, waterY) {
  const pools = arenas?.enemyPoolList;
  if (!pools) return commitInstanceRange(inst, 0);
  let count = 0;
  for (let pi = 0; pi < pools.length && count < MAX_ENEMY_REFL_SLOTS; pi++) {
    const pool = pools[pi];
    for (let i = 0; i < pool.activeCount && count < MAX_ENEMY_REFL_SLOTS; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      const p = e?.mesh?.position;
      if (
        !e?.mesh?.visible ||
        p.y < waterY - 0.5 ||
        p.y > waterY + ENEMY_REFL_MAX_HEIGHT_M ||
        p.z < ENEMY_REFL_MIN_Z_M ||
        p.z > ENEMY_REFL_MAX_Z_M
      )
        continue;
      e.mesh.updateMatrix();
      inst.setMatrixAt(count++, e.mesh.matrix);
    }
  }
  return commitInstanceRange(inst, count);
}

/**
 * Updates all instanced scenery batches and extra static proxy meshes for a sector reflection record.
 *
 * @param {any} rec - Built sector reflection record.
 * @param {any} state - Simulation state (`fsm`, `bossApproachActive`, `debugThirdCamActive`).
 * @returns {{ drawCalls: number, triangles: number }} Estimated draw calls and triangle count.
 */
export function syncSectorReflProxies(rec, state) {
  let [drawCalls, triangles] = [0, 0];
  if (!rec) return { drawCalls, triangles };
  const [phase, scrolling, thirdCam] = [
    state?.fsm?.activePhase ?? 1,
    Boolean(state?.bossApproachActive),
    Boolean(state?.debugThirdCamActive),
  ];
  for (const b of rec.batches) {
    const n = syncSectorBatchInstances(b, phase, scrolling, thirdCam);
    if (n > 0) {
      drawCalls++;
      triangles += n * b.triCount;
    }
  }
  for (const ex of rec.extras) {
    if ((ex.mesh.visible = Boolean(ex.sourceVisibility?.visible))) {
      ex.root.updateMatrixWorld(true);
      ex.mesh.matrix.copy(ex.root.matrixWorld);
      ex.mesh.matrixWorld.copy(ex.root.matrixWorld);
      drawCalls++;
      triangles += ex.triCount;
    }
  }
  return { drawCalls, triangles };
}

/**
 * Builds the 920x920 m attribute-stripped water floor mesh used by the ship reflection cubemap pass (`renderOrder = -5`).
 *
 * @param {THREE.ShaderMaterial | null} skyMat - Shared sky material providing biome mix uniforms.
 * @param {Record<string, THREE.IUniform>} pu - Proxy lighting/fog uniforms.
 * @returns {{ mesh: THREE.Mesh, geo: THREE.PlaneGeometry, mat: THREE.ShaderMaterial }} Water floor mesh and resources.
 */
export function createShipWaterFloorMesh(skyMat, pu) {
  const geo = new THREE.PlaneGeometry(REFLECTION_FLOOR_SIZE_M, REFLECTION_FLOOR_SIZE_M);
  geo.rotateX(-Math.PI / 2);
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const u = {
    uSunDir: pu.uSunDir,
    uSunColor: pu.uSunColor,
    uHemiSky: pu.uHemiSky,
    uFogColor: pu.uFogColor,
    uFogNear: pu.uFogNear,
    uFogFar: pu.uFogFar,
  };
  Object.assign(u, {
    uBiomeMix: skyMat?.uniforms?.uBiomeMix || { value: 0 },
    uJungleMix: skyMat?.uniforms?.uJungleMix || { value: 0 },
  });
  Object.assign(u, { uTime: SHARED_WATER_UNIFORMS.uTime, uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ });
  const mat = mkReflShader(u, SHIP_WATER_FLOOR_VERT, SHIP_WATER_FLOOR_FRAG, 'ship-refl-water-floor-v1', {
    side: THREE.FrontSide,
  });
  const mesh = Object.assign(new THREE.Mesh(geo, mat), {
    name: 'shipReflWaterFloor',
    visible: false,
    frustumCulled: false,
    renderOrder: -5,
  });
  return { mesh, geo, mat };
}

/**
 * Allocates shared proxy material, sky sphere (`renderOrder = -10`), water floor, boss proxies, and enemy proxies
 * inside `reflectionScene`.
 *
 * @param {THREE.ShaderMaterial | null} skyMat - Optional sky dome material.
 * @param {THREE.Scene} reflectionScene - Dedicated offscreen reflection scene.
 * @returns {Record<string, any>} Static reflection scene assets and triangle counts.
 */
export function createReflectionStaticAssets(skyMat, reflectionScene) {
  const proxyUniforms = {
    uWaterY: { value: 0.0 },
    uSunDir: { value: SUN_DIR.clone() },
    uSunColor: { value: new THREE.Color(0xffcf94) },
    uHemiSky: { value: new THREE.Color(0x8bb6e0) },
    uHemiGnd: { value: new THREE.Color(0x223a4e) },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  const proxyMat = mkReflShader(proxyUniforms, REFL_PROXY_VERT, REFL_PROXY_FRAG, 'water-refl-proxy-v1', {
    side: THREE.FrontSide,
  });
  let reflSkyMesh = null;
  if (skyMat) {
    const g = new THREE.SphereGeometry(REFLECTION_SKY_RADIUS_M, 16, 10);
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    reflSkyMesh = Object.assign(new THREE.Mesh(g, skyMat), {
      name: 'waterReflSky',
      frustumCulled: false,
      renderOrder: -10,
    });
    reflectionScene.add(reflSkyMesh);
  }
  const waterFloor = createShipWaterFloorMesh(skyMat, proxyUniforms);
  const ironGeo = decorateLowPolyProxyGeometry(BossSh.buildIronBastionShadowProxyGeometry(), 0x5c6876);
  const goliathGeo = decorateLowPolyProxyGeometry(BossSh.buildGoliathShadowProxyGeometry(), 0x9b4b32);
  const boaGeo = decorateLowPolyProxyGeometry(BossSh.buildBoaShadowProxyGeometry(), 0x3b8e4c);
  const dartRaw = new THREE.ConeGeometry(1.15, 3.6, 4, 1);
  dartRaw.rotateX(-Math.PI / 2);
  dartRaw.scale(1.45, 0.42, 1.0);
  const enemyGeo = decorateLowPolyProxyGeometry(dartRaw, 0xc8d2de);
  const [ironMesh, goliathMesh] = [makeProxyMesh(ironGeo, proxyMat), makeProxyMesh(goliathGeo, proxyMat)];
  const [boaInst, enemyInst] = [
    makeProxyInst(boaGeo, proxyMat, MAX_BOA_REFL_SLOTS),
    makeProxyInst(enemyGeo, proxyMat, MAX_ENEMY_REFL_SLOTS),
  ];
  const [ironTris, goliathTris, boaSegTris, enemyTris] = [ironGeo, goliathGeo, boaGeo, enemyGeo].map(countTris);
  reflectionScene.add(waterFloor.mesh, ironMesh, goliathMesh, boaInst, enemyInst);
  return {
    proxyUniforms,
    proxyMat,
    reflSkyMesh,
    waterFloor,
    ironGeo,
    goliathGeo,
    boaGeo,
    enemyGeo,
    ironMesh,
    goliathMesh,
    boaInst,
    enemyInst,
    ironTris,
    goliathTris,
    boaSegTris,
    enemyTris,
  };
}

/**
 * Lazily compiles merged instanced batches and static extra meshes for a registered sector record.
 *
 * @param {any} rec - Mutable sector reflection record (`built` flag updated in place).
 * @param {THREE.Material} proxyMat - Shared reflection proxy material.
 * @returns {void}
 */
export function buildSectorReflRecord(rec, proxyMat) {
  if (!rec || rec.built) return;
  for (const src of rec.sceneryList?.shadowBatches || []) {
    const geo = buildMergedReflectionGeometry(src.reflectionTemplateGroup || src.templateGroup, {
      skipMaterials: rec.skipMaterials,
    });
    if (!geo) continue;
    const maxCount = Math.max(1, src.slots?.length || src.capacity || 1);
    rec.batches.push({
      inst: makeProxyInst(geo, proxyMat, maxCount),
      slots: src.slots || [],
      maxCount,
      triCount: countTris(geo),
    });
  }
  for (const entry of rec.extraStaticMeshes) {
    const geo = buildMergedReflectionGeometry(entry.root, { skipMaterials: rec.skipMaterials });
    if (geo)
      rec.extras.push({
        mesh: makeProxyMesh(geo, proxyMat),
        root: entry.root,
        sourceVisibility: entry.sourceVisibility || entry.root,
        triCount: countTris(geo),
      });
  }
  rec.built = true;
}

const syncMatrixTarget = (mesh, src) => {
  src.updateWorldMatrix(true, false, true);
  mesh.matrix.copy(src.matrixWorld);
  mesh.matrixWorld.copy(src.matrixWorld);
  mesh.visible = true;
};

/**
 * Updates active boss and enemy proxy meshes/instances for the current sector and returns draw/triangle counts.
 *
 * @param {Record<string, any>} assets - Reflection static assets returned by `createReflectionStaticAssets`.
 * @param {{ level: number, arenas: any, boss: any, canyonBoss: any, boaBoss: any, waterY: number }} args - Frame entities and water elevation (`m`).
 * @returns {{ drawCalls: number, triangles: number }} Dynamic proxy draw/triangle counts.
 */
export function syncDynamicReflProxies(assets, args) {
  const { level, arenas, boss, canyonBoss, boaBoss, waterY } = args;
  const { reflSkyMesh, ironMesh, goliathMesh, boaInst, enemyInst, ironTris, goliathTris, boaSegTris, enemyTris } =
    assets;
  let [drawCalls, triangles] = reflSkyMesh ? [1, 320] : [0, 0];
  ironMesh.visible = goliathMesh.visible = boaInst.visible = false;
  if ((level === 1 || level >= 4) && boss?.root?.visible && boss?.carrierHull) {
    syncMatrixTarget(ironMesh, boss.carrierHull);
    drawCalls++;
    triangles += ironTris;
  } else if ((level === 2 || level >= 4) && canyonBoss?.root?.visible && canyonBoss?.hullRig) {
    syncMatrixTarget(goliathMesh, canyonBoss.hullRig);
    drawCalls++;
    triangles += goliathTris;
  } else if ((level === 3 || level >= 4) && boaBoss?.root?.visible) {
    const n = syncBoaReflInstances(boaBoss, boaInst, waterY);
    if (n > 0) {
      drawCalls++;
      triangles += n * boaSegTris;
    }
  }
  const nE = syncEnemyReflInstances(arenas, enemyInst, waterY);
  if (nE > 0) {
    drawCalls++;
    triangles += nE * enemyTris;
  }
  return { drawCalls, triangles };
}
