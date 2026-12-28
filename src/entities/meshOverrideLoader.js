// @ts-check
import * as THREE from 'three';
import { STUDIO_ENTITY_SPECS, isAllowedStudioEntityId } from '../core/studioContracts.js';

/** @type {Promise<any> | null} */
let gltfLoaderPromise = null;

/** Lazily loads vendored `GLTFLoader` so static boot pays 0 B when unused. */
export function ensureGltfLoader() {
  if (!gltfLoaderPromise) {
    gltfLoaderPromise = import('three/addons/loaders/GLTFLoader.js').then(({ GLTFLoader }) => new GLTFLoader());
  }
  return gltfLoaderPromise;
}

function fillConstFloatAttr(count, val) {
  const arr = new Float32Array(count);
  arr.fill(val);
  return new THREE.BufferAttribute(arr, 1);
}

function remapFloatAttr(geo, gltfName, shaderName, templateGeo, fallbackVal) {
  const src = geo.attributes[gltfName] || geo.attributes[shaderName];
  if (src) {
    geo.setAttribute(shaderName, src);
    if (gltfName !== shaderName) geo.deleteAttribute(gltfName);
  } else if (templateGeo?.attributes?.[shaderName]) {
    geo.setAttribute(shaderName, fillConstFloatAttr(geo.attributes.position?.count || 0, fallbackVal));
  }
}

/**
 * Normalizes a glTF-imported `BufferGeometry` so Iron Bastion custom shaders
 * (Baked AO R8 `aAoUv`, vertex AO `aAoOcc`, Arwing part damage `aPartId`, vertex colors)
 * stay 100% intact with zero shader recompilation.
 *
 * @param {THREE.BufferGeometry} srcGeo
 * @param {THREE.BufferGeometry | null} [templateGeo]
 * @param {Record<string, any>} [extras]
 * @returns {THREE.BufferGeometry}
 */
export function normalizeStudioGeometry(srcGeo, templateGeo = null, extras = {}) {
  const geo = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo.clone();
  const count = geo.attributes.position?.count || 0;
  if (!geo.attributes.normal) geo.computeVertexNormals();

  const fallbackPart = Number.isFinite(Number(extras?.ibPartId)) ? Number(extras.ibPartId) : 0;
  remapFloatAttr(geo, '_ib_part_id', 'aPartId', templateGeo, fallbackPart);
  remapFloatAttr(geo, '_ib_ao_occ', 'aAoOcc', templateGeo, 1.0);
  remapFloatAttr(geo, '_ib_nozzle_mask', 'aNozzleMask', templateGeo, 0.0);

  if (!geo.attributes.uv && count > 0) {
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
  }
  const aoUvSrc = geo.attributes.uv1 || geo.attributes.aAoUv;
  if (aoUvSrc) geo.setAttribute('aAoUv', aoUvSrc.clone());
  else if (templateGeo?.attributes?.aAoUv && geo.attributes.uv)
    geo.setAttribute('aAoUv', geo.attributes.uv.clone());
  if (!geo.attributes.uv1 && templateGeo?.attributes?.uv1 && geo.attributes.uv) {
    geo.setAttribute('uv1', geo.attributes.uv.clone());
  }
  if (!geo.attributes.color && templateGeo?.attributes?.color && count > 0) {
    const col = new Float32Array(count * 3);
    col.fill(1.0);
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }

  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Extracts named meshes from a parsed glTF scene graph (applying local node transform when not identity).
 * @param {THREE.Object3D} gltfScene
 * @returns {Map<string, { geometry: THREE.BufferGeometry, extras: Record<string, any> }>}
 */
export function extractGlbMeshMap(gltfScene) {
  /** @type {Map<string, { geometry: THREE.BufferGeometry, extras: Record<string, any> }>} */
  const map = new Map();
  if (!gltfScene?.traverse) return map;
  gltfScene.updateMatrixWorld(true);
  gltfScene.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || !m.geometry) return;
    const rawName = String(m.userData?.ibTargetName || m.name || '').trim();
    if (!rawName) return;
    // Strip Blender numeric duplicate suffix only when exact key missing
    const cleanName = rawName.replace(/\.\d{3}$/, '');
    const geo = m.geometry.clone();
    m.updateMatrix();
    const isIdentity = m.matrix.elements.every((v, idx) => Math.abs(v - (idx % 5 === 0 ? 1 : 0)) < 1e-6);
    if (!isIdentity) geo.applyMatrix4(m.matrix);
    map.set(rawName, { geometry: geo, extras: m.userData || {} });
    if (cleanName !== rawName && !map.has(cleanName)) {
      map.set(cleanName, { geometry: geo, extras: m.userData || {} });
    }
  });
  return map;
}

/** Resolves a deterministic Studio target name without mutating `mesh.name` (zero topology baseline drift). */
export function resolveEntityMeshTargetName(mesh, prefix, index) {
  const explicit = mesh?.userData?.ibTargetName;
  if (typeof explicit === 'string' && explicit.length > 0) return explicit;
  if (mesh?.name?.startsWith(prefix)) return mesh.name;
  return `${prefix}m${String(index).padStart(2, '0')}`;
}

const ARWING_EXTRA_TARGETS = [
  'arwing_pilotVisor',
  'arwing_glassMat',
  'arwing_rudder_L',
  'arwing_rudder_R',
  'arwing_aileron_L',
  'arwing_aileron_R',
];

function collectPrefixedChildren(children, prefix, pushTarget) {
  for (const child of children) {
    if (child?.isMesh && child.name?.startsWith(prefix)) pushTarget(child.name, child);
  }
  if (prefix === 'arwing_') {
    for (let i = 0; i < ARWING_EXTRA_TARGETS.length; i++) {
      const ch = children[7 + i];
      const mesh = ch?.isMesh ? ch : ch?.children?.find?.((c) => c?.isMesh);
      if (mesh?.isMesh && !mesh.name) pushTarget(ARWING_EXTRA_TARGETS[i], mesh);
    }
  }
}

function collectRootMeshes(root, prefix, pushTarget, { namedOnly = false } = {}) {
  if (!root?.traverse) return;
  let idx = 0;
  root.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || !m.geometry) return;
    if (namedOnly && !m.name?.startsWith(prefix)) return;
    pushTarget(resolveEntityMeshTargetName(m, prefix, idx), m);
    idx += 1;
  });
}

function collectEnemyTargets(api, enemyKind, prefix, pushTarget) {
  const pool = api?.arenas?.enemyPools?.[enemyKind];
  if (pool) {
    if (pool.slots?.length === 0 && typeof pool.hydrate === 'function') pool.hydrate();
    for (const slot of pool.slots || []) collectRootMeshes(slot?.mesh, prefix, pushTarget);
    return;
  }
  if (!Array.isArray(api?.enemies)) return;
  for (const slot of api.enemies) {
    if (slot?.kind === enemyKind) collectRootMeshes(slot.mesh, prefix, pushTarget);
  }
}

/**
 * Returns `true` when an instanced scenery LOD batch matches `sceneryKind`
 * (via explicit `batchKind` tag or any registered slot, including `'lily'` ↔ `'lilies'`).
 * @param {any} batch
 * @param {string} sceneryKind
 * @returns {boolean}
 */
export function batchMatchesSceneryKind(batch, sceneryKind) {
  if (!batch) return false;
  const alt = sceneryKind === 'lily' ? 'lilies' : null;
  if (batch.batchKind === sceneryKind || (alt && batch.batchKind === alt)) return true;
  return Boolean(batch.slots?.some((s) => s?.kind === sceneryKind || (alt && s?.kind === alt)));
}

function collectInstancedSceneryBatches(sceneryList, sceneryKind, prefix, pushTarget) {
  const batches = sceneryList?.shadowBatches || sceneryList?.lodSys?.batches;
  if (!Array.isArray(batches)) return false;
  let foundInstanced = false;
  for (const batch of batches) {
    if (!batchMatchesSceneryKind(batch, sceneryKind)) continue;
    if (batch.mode === 'instanced') foundInstanced = true;
    const parts = batch.parts || [];
    for (let i = 0; i < parts.length; i++) {
      const inst = parts[i]?.inst;
      if (inst?.isMesh) pushTarget(resolveEntityMeshTargetName(inst, prefix, i), inst);
    }
  }
  return foundInstanced;
}

function collectSceneryTargets(sceneryList, sceneryKind, prefix, pushTarget, namedOnly = false) {
  const hasInstanced = collectInstancedSceneryBatches(sceneryList, sceneryKind, prefix, pushTarget);
  if (hasInstanced) return;
  for (const slot of sceneryList) {
    if (slot?.kind !== sceneryKind || !slot.mesh?.traverse) continue;
    collectRootMeshes(slot.mesh, prefix, pushTarget, { namedOnly });
  }
}

function collectRingPoolTargets(api, prefix, pushTarget) {
  const rp = api?.arenas?.ringPools;
  if (!rp) return;
  for (const pool of [rp.standard, rp.upgrade]) {
    for (const slot of pool?.slots || []) collectRootMeshes(slot?.mesh, prefix, pushTarget);
  }
}

function collectSceneryEntityTargets(api, spec, pushTarget) {
  if (spec.ringPool) return void collectRingPoolTargets(api, spec.meshPrefix, pushTarget);
  if (spec.wildlifeSceneName) {
    const node = api?.scene?.getObjectByName?.(spec.wildlifeSceneName);
    if (node?.isMesh) pushTarget(resolveEntityMeshTargetName(node, spec.meshPrefix, 0), node);
    else if (node) collectRootMeshes(node, spec.meshPrefix, pushTarget);
    return;
  }
  if (spec.sceneryProp && spec.sceneryListKey) {
    collectRootMeshes(api?.[spec.sceneryListKey]?.[spec.sceneryProp], spec.meshPrefix, pushTarget);
    return;
  }
  if (spec.sceneryKind && Array.isArray(api?.[spec.sceneryListKey || 'sceneryList'])) {
    collectSceneryTargets(
      api[spec.sceneryListKey || 'sceneryList'],
      spec.sceneryKind,
      spec.meshPrefix,
      pushTarget,
      Boolean(spec.namedOnly)
    );
  }
}

/**
 * Collects live Three.js target meshes (`Mesh` & `InstancedMesh`) in the running scene for any
 * of the 32 registered Studio entities (`ships`, `enemies`, `bosses`, `scenery`).
 *
 * @param {any} api `window.__IRON_BASTION__` debug API handle.
 * @param {string} entityId Registered entity identifier.
 * @returns {Map<string, THREE.Mesh[]>}
 */
export function collectEntityMeshTargets(api, entityId) {
  /** @type {Map<string, THREE.Mesh[]>} */
  const targets = new Map();
  if (!isAllowedStudioEntityId(entityId)) return targets;
  const spec = /** @type {any} */ (STUDIO_ENTITY_SPECS[entityId]);
  const pushTarget = (name, mesh) => {
    if (!name || !mesh?.isMesh) return;
    let list = targets.get(name);
    if (!list) targets.set(name, (list = []));
    list.push(mesh);
  };

  if (spec.category === 'ships' && api?.arwing?.rollSpinPivot) {
    collectPrefixedChildren(api.arwing.rollSpinPivot.children, spec.meshPrefix, pushTarget);
  } else if (spec.category === 'enemies' && spec.enemyKind) {
    collectEnemyTargets(api, spec.enemyKind, spec.meshPrefix, pushTarget);
  } else if (spec.category === 'bosses' && spec.bossKey) {
    const boss = api?.[spec.bossKey];
    collectRootMeshes(boss?.root || boss, spec.meshPrefix, pushTarget);
  } else if (spec.category === 'scenery') {
    collectSceneryEntityTargets(api, spec, pushTarget);
  }
  return targets;
}

/** Disposes all geometries inside a parsed glTF scene (used when discarding stale/unused parses). */
function disposeGltfSceneGeometries(gltfScene) {
  if (!gltfScene?.traverse) return;
  const seen = new Set();
  gltfScene.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (m?.isMesh && m.geometry && !seen.has(m.geometry)) {
      seen.add(m.geometry);
      m.geometry.dispose?.();
    }
  });
}

/**
 * Swaps geometries in-place onto live meshes (`+0` draw calls, `+0` shader recompile).
 * Preserves `userData._proceduralGeo` for instant rollback and disposes previous override geometries
 * safely (deduplicated across shared multi-instance targets).
 *
 * @param {Map<string, THREE.Mesh[]>} targetMap
 * @param {THREE.Object3D} gltfScene
 * @returns {{ swapped: number, skipped: number, totalTriangles: number, meshNames: string[] }}
 */
export function applyEntityGlbOverride(targetMap, gltfScene) {
  const glbMap = extractGlbMeshMap(gltfScene);
  let swapped = 0;
  let skipped = 0;
  let totalTriangles = 0;
  /** @type {string[]} */
  const meshNames = [];
  /** @type {Set<THREE.BufferGeometry>} */
  const toDispose = new Set();

  for (const [name, meshes] of targetMap.entries()) {
    const entry = glbMap.get(name);
    if (!entry) {
      skipped += 1;
      continue;
    }
    const templateGeo = meshes[0]?.userData?._proceduralGeo || meshes[0]?.geometry || null;
    const normalized = normalizeStudioGeometry(entry.geometry, templateGeo, entry.extras);
    totalTriangles += Math.floor((normalized.attributes.position?.count || 0) / 3);
    meshNames.push(name);
    for (const mesh of meshes) {
      if (!mesh.userData._proceduralGeo) mesh.userData._proceduralGeo = mesh.geometry;
      else if (mesh.geometry !== mesh.userData._proceduralGeo && mesh.geometry !== normalized) {
        toDispose.add(mesh.geometry);
      }
      mesh.geometry = normalized;
    }
    swapped += 1;
  }
  for (const oldGeo of toDispose) oldGeo.dispose?.();
  for (const entry of glbMap.values()) entry.geometry.dispose?.();
  return { swapped, skipped, totalTriangles, meshNames };
}

/**
 * Instantly restores every overridden mesh back to its preserved `_proceduralGeo`
 * and disposes any active override geometries (never disposing `_proceduralGeo`).
 *
 * @param {Map<string, THREE.Mesh[]>} targetMap
 * @returns {{ restored: number, unchanged: number }}
 */
export function restoreProceduralEntity(targetMap) {
  let restored = 0;
  let unchanged = 0;
  /** @type {Set<THREE.BufferGeometry>} */
  const toDispose = new Set();

  for (const meshes of targetMap.values()) {
    let anyRestored = false;
    for (const mesh of meshes) {
      const orig = mesh.userData?._proceduralGeo;
      if (orig && mesh.geometry !== orig) {
        if (mesh.geometry) toDispose.add(mesh.geometry);
        mesh.geometry = orig;
        anyRestored = true;
      }
    }
    if (anyRestored) restored += 1;
    else unchanged += 1;
  }
  for (const oldGeo of toDispose) oldGeo.dispose?.();
  return { restored, unchanged };
}

/**
 * Loads a `.glb` URL via lazy `GLTFLoader` and hot-swaps matching meshes on the live entity.
 * Optional `shouldApply()` guard aborts stale concurrent loads cleanly before mutating scene meshes.
 *
 * @param {string} url
 * @param {Map<string, THREE.Mesh[]>} targetMap
 * @param {{ shouldApply?: () => boolean }} [opts]
 * @returns {Promise<{ ok: boolean, stale?: boolean, swapped: number, skipped: number, totalTriangles: number, meshNames: string[], elapsedMs: number }>}
 */
export async function loadAndApplyGlbOverride(url, targetMap, { shouldApply = null } = {}) {
  const t0 = performance.now();
  const loader = await ensureGltfLoader();
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`glb_fetch_failed_${res.status}`);
  const buffer = await res.arrayBuffer();
  const gltf = await new Promise((resolve, reject) => loader.parse(buffer, '', resolve, reject));
  if (shouldApply && !shouldApply()) {
    disposeGltfSceneGeometries(gltf.scene);
    return {
      ok: false,
      stale: true,
      swapped: 0,
      skipped: 0,
      totalTriangles: 0,
      meshNames: [],
      elapsedMs: +(performance.now() - t0).toFixed(2),
    };
  }
  const stats = applyEntityGlbOverride(targetMap, gltf.scene);
  disposeGltfSceneGeometries(gltf.scene);
  return { ok: stats.swapped > 0, ...stats, elapsedMs: +(performance.now() - t0).toFixed(2) };
}
