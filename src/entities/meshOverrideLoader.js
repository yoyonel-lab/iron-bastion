// @ts-check
import * as THREE from 'three';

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

/**
 * Collects live Three.js target meshes in the running scene for a given Studio entity ID.
 * Supports multi-instance scenery (e.g. every `radar_bastion` in `sceneryList`).
 *
 * @param {any} api `window.__IRON_BASTION__` debug API handle.
 * @param {string} entityId `'arwing_mk4' | 'radar_bastion'`
 * @returns {Map<string, THREE.Mesh[]>}
 */
export function collectEntityMeshTargets(api, entityId) {
  /** @type {Map<string, THREE.Mesh[]>} */
  const targets = new Map();
  const pushTarget = (name, mesh) => {
    if (!name || !mesh?.isMesh) return;
    let list = targets.get(name);
    if (!list) targets.set(name, (list = []));
    list.push(mesh);
  };

  if (entityId === 'arwing_mk4' && api?.arwing?.rollSpinPivot) {
    for (const child of api.arwing.rollSpinPivot.children) {
      if (child?.isMesh && child.name?.startsWith('arwing_')) pushTarget(child.name, child);
    }
    return targets;
  }

  if (entityId === 'radar_bastion' && Array.isArray(api?.sceneryList)) {
    for (const slot of api.sceneryList) {
      if (slot?.kind !== 'bastion' || !slot.mesh?.traverse) continue;
      slot.mesh.traverse((obj) => {
        if (obj?.isMesh && obj.name?.startsWith('bastion_')) pushTarget(obj.name, obj);
      });
    }
  }
  return targets;
}

/**
 * Swaps geometries in-place onto live meshes (`+0` draw calls, `+0` shader recompile).
 * Preserves `userData._proceduralGeo` for instant rollback and disposes previous override geometries.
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
        mesh.geometry.dispose();
      }
      mesh.geometry = normalized;
    }
    swapped += 1;
  }
  return { swapped, skipped, totalTriangles, meshNames };
}

/**
 * Loads a `.glb` URL via lazy `GLTFLoader` and hot-swaps matching meshes on the live entity.
 * @param {string} url
 * @param {Map<string, THREE.Mesh[]>} targetMap
 * @returns {Promise<{ ok: boolean, swapped: number, skipped: number, totalTriangles: number, meshNames: string[], elapsedMs: number }>}
 */
export async function loadAndApplyGlbOverride(url, targetMap) {
  const t0 = performance.now();
  const loader = await ensureGltfLoader();
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`glb_fetch_failed_${res.status}`);
  const buffer = await res.arrayBuffer();
  const gltf = await new Promise((resolve, reject) => loader.parse(buffer, '', resolve, reject));
  const stats = applyEntityGlbOverride(targetMap, gltf.scene);
  return { ok: stats.swapped > 0, ...stats, elapsedMs: +(performance.now() - t0).toFixed(2) };
}
