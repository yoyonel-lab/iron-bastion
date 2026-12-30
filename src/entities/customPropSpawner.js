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

/** @typedef {any[] & { instancedMeshes?: THREE.InstancedMesh[], syncInstances?: () => void }} SceneryListWithInstances */
/** @typedef {THREE.Object3D & { isMesh?: boolean, geometry?: THREE.BufferGeometry, material?: THREE.Material | THREE.Material[] }} MeshLikeObject */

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
    const m = /** @type {MeshLikeObject} */ (obj);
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

function buildKindInstancedMeshes(kind, prims, placements, spec, floorY, group, dummy, gm, owner, scope) {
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
    if (gm?.tagResource) gm.tagResource(inst, { owner, scope });
    group?.add?.(inst);
    kindMeshes.push(inst);
  }
  return kindMeshes;
}

/**
 * @param {SceneryListWithInstances} sceneryList
 * @param {string} kind
 * @param {THREE.InstancedMesh[]} kindMeshes
 * @param {any[]} placements
 * @param {Record<string, any>} spec
 * @param {number} floorY
 * @param {THREE.Object3D} dummy
 */
function attachCustomEntriesAndSync(sceneryList, kind, kindMeshes, placements, spec, floorY, dummy) {
  const entries = [];
  for (let i = 0; i < placements.length; i++) {
    const pl = placements[i];
    const sc = Number.isFinite(pl.scale) ? pl.scale : (spec.defaultScale ?? 1.0);
    const pos = new THREE.Vector3(pl.x || 0, (pl.y || 0) + floorY, pl.z || 0);
    const entry = {
      kind,
      isCustomProp: true,
      currPos: pos,
      prevPos: pos.clone(),
      basePos: pos.clone(),
      mesh: { visible: false, position: pos.clone() },
      rotY: pl.rotY || 0,
      scale: sc,
      inScreen: false,
      physActive: false,
      flybyDone: false,
      approachCleared: false,
      wrappedThisTick: false,
      physTiltX: 0,
      physTiltZ: 0,
      customInstancedMeshes: kindMeshes,
    };
    entries.push(entry);
    sceneryList.push(entry);
  }
  const existing = sceneryList.instancedMeshes;
  sceneryList.instancedMeshes = Array.isArray(existing) ? [...existing, ...kindMeshes] : [...kindMeshes];
  const prevSync = sceneryList.syncInstances;
  sceneryList.syncInstances = () => {
    prevSync?.();
    let anyVis = false;
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      const vis = Boolean(e.mesh.visible);
      if (vis) anyVis = true;
      dummy.position.copy(e.currPos);
      dummy.rotation.set(e.physTiltX || 0, e.rotY || 0, e.physTiltZ || 0);
      dummy.scale.setScalar(vis ? e.scale : 0);
      dummy.updateMatrix();
      for (let m = 0; m < kindMeshes.length; m++) kindMeshes[m].setMatrixAt(i, dummy.matrix);
    }
    for (let m = 0; m < kindMeshes.length; m++) {
      kindMeshes[m].visible = anyVis;
      kindMeshes[m].instanceMatrix.needsUpdate = true;
    }
  };
  sceneryList.syncInstances();
}

async function loadPropGlbScene(glbPath, loadGlbScene, gltfLoader) {
  try {
    return loadGlbScene ? await loadGlbScene(glbPath) : (await gltfLoader.loadAsync(glbPath)).scene;
  } catch {
    return null;
  }
}

async function spawnSingleKind(kind, placements, ctx) {
  const spec = ctx.regById.get(kind);
  if (!spec || typeof spec.glb !== 'string' || !GLB_REL_RE.test(spec.glb)) return null;
  const gltfScene = await loadPropGlbScene(spec.glb, ctx.loadGlbScene, ctx.gltfLoader);
  if (!gltfScene || (ctx.isActive && !ctx.isActive())) return null;
  const prims = extractGltfPrimitives(gltfScene);
  if (prims.length === 0) return null;
  const kindMeshes = buildKindInstancedMeshes(
    kind,
    prims,
    placements,
    spec,
    ctx.floorY,
    ctx.group,
    ctx.dummy,
    ctx.gm,
    ctx.owner,
    ctx.scope
  );
  if (Array.isArray(ctx.sceneryList)) {
    attachCustomEntriesAndSync(ctx.sceneryList, kind, kindMeshes, placements, spec, ctx.floorY, ctx.dummy);
  }
  return kindMeshes;
}

/**
 * Spawns one batched `THREE.InstancedMesh` per primitive for each `custom:<id>` prop group in `levelDef`.
 * Integrates corridor scrolling (`currPos`/`prevPos`), visibility sync (`syncInstances`), and disposal (`instancedMeshes`).
 * @param {THREE.Group} group Parent sector scenery group.
 * @param {SceneryListWithInstances} sceneryList Live sector scenery list (mutated to record spawned entries + `instancedMeshes`).
 * @param {Record<string, any>} levelDef Compiled level definition.
 * @param {{
 *   registry?: Array<Record<string, any>> | null,
 *   fetchImpl?: typeof fetch,
 *   loadGlbScene?: ((url: string) => Promise<THREE.Object3D>) | null,
 *   floorY?: number,
 *   gm?: Record<string, any> | null,
 *   owner?: string,
 *   scope?: string,
 *   isActive?: (() => boolean) | null,
 * }} [opts]
 * @returns {Promise<{ spawnedKinds: string[], totalInstances: number, instancedMeshes: THREE.InstancedMesh[] }>}
 */
export async function spawnCustomPropsForLevel(
  group,
  sceneryList,
  levelDef,
  {
    registry = null,
    fetchImpl = globalThis.fetch,
    loadGlbScene = null,
    floorY = 0,
    gm = null,
    owner = 'customProps',
    scope = 'sector',
    isActive = null,
  } = {}
) {
  const grouped = groupCustomProps(Array.isArray(levelDef?.scenery?.props) ? levelDef.scenery.props : []);
  if (grouped.size === 0) return { spawnedKinds: [], totalInstances: 0, instancedMeshes: [] };

  const regList = Array.isArray(registry) ? registry : await loadCustomPropsRegistry(undefined, fetchImpl);
  const regById = new Map(regList.filter((e) => typeof e?.id === 'string').map((e) => [e.id, e]));
  const gltfLoader = loadGlbScene ? null : await ensureGltfLoader();
  if (isActive && !isActive()) return { spawnedKinds: [], totalInstances: 0, instancedMeshes: [] };

  const spawnedKinds = [];
  let totalInstances = 0;
  /** @type {THREE.InstancedMesh[]} */
  const instancedMeshes = [];
  const ctx = {
    group,
    sceneryList,
    regById,
    loadGlbScene,
    gltfLoader,
    floorY,
    gm,
    owner,
    scope,
    isActive,
    dummy: new THREE.Object3D(),
  };

  for (const [kind, placements] of grouped.entries()) {
    const kindMeshes = await spawnSingleKind(kind, placements, ctx);
    if (!kindMeshes) continue;
    instancedMeshes.push(...kindMeshes);
    spawnedKinds.push(kind);
    totalInstances += placements.length;
  }

  return { spawnedKinds, totalInstances, instancedMeshes };
}
