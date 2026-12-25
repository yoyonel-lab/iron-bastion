// @ts-check
/**
 * Generic InstancedMesh spawner for extensible `custom:<id>` Studio props (Phase 1.5D).
 * Dynamically imported ONLY when a level JSON places at least one `custom:*` prop,
 * keeping static boot at `0 B` overhead for S1-S3.
 */
import * as THREE from 'three';
import { ensureGltfLoader } from './meshOverrideLoader.js';

const CUSTOM_PROP_ID_RE = /^custom:[a-z0-9_]{1,48}$/;
const GLB_REL_RE = /^assets\/studio\/entities\/[a-z0-9_]+\.glb$/i;

/**
 * Fetches `assets/studio/entities/custom_props.json` and returns its validated `props` list.
 * @param {string} [url='assets/studio/entities/custom_props.json']
 * @param {typeof fetch} [fetchImpl]
 */
export async function loadCustomPropsRegistry(
  url = 'assets/studio/entities/custom_props.json',
  fetchImpl = globalThis.fetch
) {
  if (typeof fetchImpl !== 'function') return [];
  const res = await fetchImpl(url, { cache: 'no-store' });
  if (!res.ok) return [];
  const doc = await res.json();
  return Array.isArray(doc?.props) ? doc.props : [];
}

function extractGltfPrimitives(scene) {
  /** @type {Array<{ geometry: THREE.BufferGeometry, material: THREE.Material }>} */
  const prims = [];
  scene.updateMatrixWorld(true);
  scene.traverse((obj) => {
    const m = /** @type {any} */ (obj);
    if (!m.isMesh || !m.geometry) return;
    const geo = m.geometry.clone();
    m.updateMatrix();
    geo.applyMatrix4(m.matrix);
    const mat = Array.isArray(m.material) ? m.material[0] : m.material;
    prims.push({
      geometry: geo,
      material: mat || new THREE.MeshStandardMaterial({ color: 0xb8c4d0, roughness: 0.6, metalness: 0.2 }),
    });
  });
  return prims;
}

function groupCustomProps(props) {
  /** @type {Map<string, any[]>} */
  const grouped = new Map();
  for (const p of props) {
    if (typeof p?.kind !== 'string' || !CUSTOM_PROP_ID_RE.test(p.kind)) continue;
    let arr = grouped.get(p.kind);
    if (!arr) grouped.set(p.kind, (arr = []));
    arr.push(p);
  }
  return grouped;
}

function buildKindInstancedMeshes(kind, prims, placements, spec, floorY, group, dummy) {
  const kindMeshes = [];
  for (let pi = 0; pi < prims.length; pi++) {
    const { geometry, material } = prims[pi];
    const inst = new THREE.InstancedMesh(geometry, material, placements.length);
    inst.name = `${kind}_inst_${pi}`;
    inst.castShadow = true;
    inst.receiveShadow = true;
    for (let i = 0; i < placements.length; i++) {
      const pl = placements[i];
      const sc = Number.isFinite(pl.scale) ? pl.scale : (spec.defaultScale ?? 1.0);
      dummy.position.set(pl.x || 0, (pl.y || 0) + floorY, pl.z || 0);
      dummy.rotation.set(0, pl.rotY || 0, 0);
      dummy.scale.setScalar(sc);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere?.();
    group?.add?.(inst);
    kindMeshes.push(inst);
  }
  return kindMeshes;
}

async function loadPropGlbScene(glbPath, loadGlbScene, gltfLoader) {
  try {
    return loadGlbScene ? await loadGlbScene(glbPath) : (await gltfLoader.loadAsync(glbPath)).scene;
  } catch {
    return null;
  }
}

/**
 * Spawns one batched `THREE.InstancedMesh` per primitive for each `custom:<id>` prop group in `levelDef`.
 * @param {THREE.Group} group Parent sector scenery group.
 * @param {any[]} sceneryList Sector scenery list (mutated to record spawned entries).
 * @param {Record<string, any>} levelDef Compiled level definition.
 * @param {{
 *   registry?: Array<Record<string, any>> | null,
 *   fetchImpl?: typeof fetch,
 *   loadGlbScene?: ((url: string) => Promise<THREE.Object3D>) | null,
 *   floorY?: number,
 * }} [opts]
 * @returns {Promise<{ spawnedKinds: string[], totalInstances: number, instancedMeshes: THREE.InstancedMesh[] }>}
 */
export async function spawnCustomPropsForLevel(
  group,
  sceneryList,
  levelDef,
  { registry = null, fetchImpl = globalThis.fetch, loadGlbScene = null, floorY = 0 } = {}
) {
  const grouped = groupCustomProps(Array.isArray(levelDef?.scenery?.props) ? levelDef.scenery.props : []);
  if (grouped.size === 0) return { spawnedKinds: [], totalInstances: 0, instancedMeshes: [] };

  const regList = Array.isArray(registry) ? registry : await loadCustomPropsRegistry(undefined, fetchImpl);
  const regById = new Map(regList.filter((e) => typeof e?.id === 'string').map((e) => [e.id, e]));
  const gltfLoader = loadGlbScene ? null : await ensureGltfLoader();

  const spawnedKinds = [];
  let totalInstances = 0;
  /** @type {THREE.InstancedMesh[]} */
  const instancedMeshes = [];
  const dummy = new THREE.Object3D();

  for (const [kind, placements] of grouped.entries()) {
    const spec = regById.get(kind);
    if (!spec || typeof spec.glb !== 'string' || !GLB_REL_RE.test(spec.glb)) continue;
    const gltfScene = await loadPropGlbScene(spec.glb, loadGlbScene, gltfLoader);
    if (!gltfScene) continue;
    const prims = extractGltfPrimitives(gltfScene);
    if (prims.length === 0) continue;

    const kindMeshes = buildKindInstancedMeshes(kind, prims, placements, spec, floorY, group, dummy);
    instancedMeshes.push(...kindMeshes);
    if (Array.isArray(sceneryList)) {
      sceneryList.push({
        kind,
        isCustomProp: true,
        mesh: kindMeshes[0],
        customInstancedMeshes: kindMeshes,
        count: placements.length,
      });
    }
    spawnedKinds.push(kind);
    totalInstances += placements.length;
  }

  return { spawnedKinds, totalInstances, instancedMeshes };
}
