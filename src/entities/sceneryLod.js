// @ts-check
import * as THREE from 'three';
import { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z } from '../core/worldSpecs.js';
import { copyAoUserData } from '../core/aoAtlasLayout.js';

/** Re-exported scenery Z-band and debug third-camera horizon constants from `worldSpecs.js`. */
export { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z };

/**
 * @typedef {Object} LodMatCache
 * @property {number} px
 * @property {number} py
 * @property {number} pz
 * @property {number} qx
 * @property {number} qy
 * @property {number} qz
 * @property {number} qw
 * @property {number} sx
 * @property {number} sy
 * @property {number} sz
 * @property {THREE.Matrix4[] | null} ovRef
 * @property {number} lastIdx
 * @property {number} partsLen
 * @property {Float64Array} baseMats
 *
 * @typedef {Object} ScenerySlot
 * @property {THREE.Object3D} mesh
 * @property {THREE.Vector3} prevPos
 * @property {THREE.Vector3} currPos
 * @property {string} kind
 * @property {boolean} flybyDone
 * @property {boolean} inScreen
 * @property {boolean} [approachCleared]
 * @property {boolean} [v2Culled]
 * @property {THREE.Matrix4[] | null} [partMats]
 * @property {LodMatCache} [_lodMatCache]
 *
 * @typedef {Object} LodBatchPart
 * @property {THREE.InstancedMesh} inst
 * @property {THREE.Matrix4} localMat
 * @property {number} prevCount
 *
 * @typedef {Object} LodBatch
 * @property {'instanced' | 'heroHorizon'} mode
 * @property {THREE.Object3D} templateGroup
 * @property {number} capacity
 * @property {LodBatchPart[]} parts
 * @property {ScenerySlot[]} slots
 * @property {(ScenerySlot | null)[]} prevSlots
 * @property {boolean} dirty
 *
 * @typedef {Object} SceneryLodStats
 * @property {number} active
 * @property {number} horizonLead
 * @property {number} hidden
 * @property {number} drawCalls
 *
 * @typedef {Object} SceneryLodSyncCtx
 * @property {number} [phase]
 * @property {boolean} [scrolling]
 * @property {boolean} [thirdCam]
 */

const MAT4_STRIDE = 16;
const HERO_HORIZON_LEAD_MAX_Z = -250;

const _slotMat4 = new THREE.Matrix4();
const _worldMat4 = new THREE.Matrix4();

/**
 * Uploads dirty `instanceMatrix` ranges for a batch and tallies active draw calls.
 * @param {LodBatch} batch
 * @param {SceneryLodStats} stats
 */
function flushBatch(batch, stats) {
  const dirty = batch.dirty;
  for (let i = 0; i < batch.parts.length; i++) {
    const part = batch.parts[i];
    const inst = part.inst;
    const count = inst.count;
    inst.visible = count > 0;
    const changed = dirty || part.prevCount !== count;
    part.prevCount = count;
    if (count <= 0) continue;
    if (changed) {
      inst.instanceMatrix.clearUpdateRanges?.();
      inst.instanceMatrix.addUpdateRange?.(0, count * MAT4_STRIDE);
      inst.instanceMatrix.needsUpdate = true;
    }
    stats.drawCalls++;
  }
  batch.dirty = false;
}

/**
 * Pre-multiplies rotation/scale of `mesh` with each part's local matrix into `baseMats` (zero translation).
 * @param {THREE.Object3D} mesh
 * @param {THREE.Matrix4[] | null} ov
 * @param {LodBatchPart[]} parts
 * @param {Float64Array} baseMats
 */
function bakeSlotBaseMats(mesh, ov, parts, baseMats) {
  mesh.updateMatrix();
  _slotMat4.copy(mesh.matrix);
  const se = _slotMat4.elements;
  se[12] = se[13] = se[14] = 0;
  for (let i = 0; i < parts.length; i++) {
    _worldMat4.multiplyMatrices(_slotMat4, ov?.[i] || parts[i].localMat);
    const we = _worldMat4.elements;
    const off = i * MAT4_STRIDE;
    for (let k = 0; k < MAT4_STRIDE; k++) baseMats[off + k] = we[k];
  }
}

/**
 * Writes a cached part matrix with translation `(px, py, pz)` into the flat `instanceMatrix` array.
 * @param {THREE.TypedArray} dst
 * @param {number} outOff
 * @param {Float64Array} base
 * @param {number} baseOff
 * @param {number} px
 * @param {number} py
 * @param {number} pz
 */
function writePartMatrix(dst, outOff, base, baseOff, px, py, pz) {
  for (let k = 0; k < 12; k++) dst[outOff + k] = base[baseOff + k];
  dst[outOff + 12] = base[baseOff + 12] + px;
  dst[outOff + 13] = base[baseOff + 13] + py;
  dst[outOff + 14] = base[baseOff + 14] + pz;
  dst[outOff + 15] = base[baseOff + 15];
}

/**
 * Evaluates Track G matrix cache for `slot` (translation-only fast path vs full R/S invalidation).
 * @param {LodBatch} batch
 * @param {ScenerySlot} slot
 * @returns {boolean} True when cached matrix values changed.
 */
const RS_EPS = 1e-5;

function updateSlotCache(batch, slot) {
  const m = slot.mesh;
  const p = m.position;
  const q = m.quaternion;
  const sc = m.scale;
  const ov = slot.partMats || null;
  const partsLen = batch.parts.length;
  let c = slot._lodMatCache;
  const rsDirty =
    !c ||
    Math.abs(c.qx - q.x) > RS_EPS ||
    Math.abs(c.qy - q.y) > RS_EPS ||
    Math.abs(c.qz - q.z) > RS_EPS ||
    Math.abs(c.qw - q.w) > RS_EPS ||
    Math.abs(c.sx - sc.x) > RS_EPS ||
    Math.abs(c.sy - sc.y) > RS_EPS ||
    Math.abs(c.sz - sc.z) > RS_EPS ||
    c.ovRef !== ov ||
    c.partsLen !== partsLen;
  if (rsDirty) {
    if (ov && ov.length !== partsLen) {
      console.warn(`[sceneryLod] partMats length mismatch (${ov.length} !== ${partsLen}) on ${slot.kind}`);
    }
    if (!c || c.partsLen !== partsLen) {
      c = slot._lodMatCache = {
        px: 0,
        py: 0,
        pz: 0,
        qx: 0,
        qy: 0,
        qz: 0,
        qw: 1,
        sx: 1,
        sy: 1,
        sz: 1,
        ovRef: null,
        lastIdx: -1,
        partsLen,
        baseMats: new Float64Array(partsLen * MAT4_STRIDE),
      };
    }
    bakeSlotBaseMats(m, ov, batch.parts, c.baseMats);
    c.qx = q.x;
    c.qy = q.y;
    c.qz = q.z;
    c.qw = q.w;
    c.sx = sc.x;
    c.sy = sc.y;
    c.sz = sc.z;
    c.px = p.x;
    c.py = p.y;
    c.pz = p.z;
    c.ovRef = ov;
    c.partsLen = partsLen;
    return true;
  }
  if (c.px !== p.x || c.py !== p.y || c.pz !== p.z) {
    const me = m.matrix.elements;
    me[12] = p.x;
    me[13] = p.y;
    me[14] = p.z;
    c.px = p.x;
    c.py = p.y;
    c.pz = p.z;
    return true;
  }
  return false;
}

/**
 * Appends `slot` instance matrices to `batch` if within capacity and changed since last flush.
 * @param {LodBatch} batch
 * @param {ScenerySlot} slot
 */
function pushSlotMatrices(batch, slot) {
  const parts = batch.parts;
  const partsLen = parts.length;
  if (partsLen === 0) return;
  const slotDirty = updateSlotCache(batch, slot);
  const c = /** @type {LodMatCache} */ (slot._lodMatCache);
  const p = slot.mesh.position;
  const idx = parts[0].inst.count;
  if (idx >= batch.capacity) return;
  if (slotDirty || c.lastIdx !== idx || batch.prevSlots[idx] !== slot) {
    const outOff = idx * MAT4_STRIDE;
    const base = c.baseMats;
    for (let i = 0; i < partsLen; i++) {
      writePartMatrix(parts[i].inst.instanceMatrix.array, outOff, base, i * MAT4_STRIDE, p.x, p.y, p.z);
    }
    batch.prevSlots[idx] = slot;
    batch.dirty = true;
  }
  for (let i = 0; i < partsLen; i++) parts[i].inst.count++;
  c.lastIdx = idx;
}

/**
 * Classifies a hero-horizon slot as `'active'` (mesh visible), `'lead'` (instanced horizon proxy), or `'hidden'`.
 * @param {ScenerySlot} slot
 * @param {number} phase
 * @param {boolean} scrolling
 * @param {boolean} thirdCam
 * @returns {'active' | 'lead' | 'hidden'}
 */
function classifyHeroSlot(slot, phase, scrolling, thirdCam) {
  if (slot.approachCleared || slot.v2Culled) return 'hidden';
  if (slot.mesh.visible) return 'active';
  const z = slot.currPos.z;
  const inLead =
    (phase === 1 || scrolling) &&
    z > EXTENDED_SCENERY_MIN_Z &&
    (z <= HERO_HORIZON_LEAD_MAX_Z || (thirdCam && z < DEBUG_THIRD_CAM_MAX_Z));
  return inLead ? 'lead' : 'hidden';
}

/**
 * Tests whether a regular instanced scenery slot should be rendered this frame.
 * @param {ScenerySlot} slot
 * @param {number} phase
 * @param {boolean} scrolling
 * @param {boolean} thirdCam
 * @returns {boolean}
 */
function isInstancedActive(slot, phase, scrolling, thirdCam) {
  if (slot.approachCleared || slot.v2Culled) return false;
  if (phase === 1 || scrolling) {
    const z = slot.currPos.z;
    return z > EXTENDED_SCENERY_MIN_Z && z < (thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z);
  }
  return Boolean(slot.mesh.visible);
}

/**
 * Rebuilds active instance slots for a single batch and flushes dirty buffers.
 * @param {LodBatch} batch
 * @param {number} phase
 * @param {boolean} scrolling
 * @param {boolean} thirdCam
 * @param {SceneryLodStats} stats
 */
function syncBatch(batch, phase, scrolling, thirdCam, stats) {
  batch.dirty = false;
  for (let i = 0; i < batch.parts.length; i++) batch.parts[i].inst.count = 0;
  const isHero = batch.mode === 'heroHorizon';
  for (const slot of batch.slots) {
    if (isHero) {
      const st = classifyHeroSlot(slot, phase, scrolling, thirdCam);
      if (st === 'lead') {
        stats.horizonLead++;
        pushSlotMatrices(batch, slot);
      } else stats[st]++;
    } else if (isInstancedActive(slot, phase, scrolling, thirdCam)) {
      stats.active++;
      pushSlotMatrices(batch, slot);
    } else stats.hidden++;
  }
  flushBatch(batch, stats);
}

/**
 * Creates an instanced full-quality textured scenery batcher for a single biome.
 * Zero-GC per frame via cached base matrices and translation-only fast path.
 * @param {THREE.Group} worldPropsGroup Parent group receiving generated `InstancedMesh` nodes.
 */
export function createSceneryLodSystem(worldPropsGroup) {
  /** @type {LodBatch[]} */
  const batches = [];
  /** @type {THREE.InstancedMesh[]} */
  const instancedMeshes = [];
  /** @type {SceneryLodStats} */
  const stats = { active: 0, horizonLead: 0, hidden: 0, drawCalls: 0 };

  /**
   * Registers a template hierarchy for instanced rendering.
   * @param {'instanced' | 'heroHorizon'} mode
   * @param {THREE.Object3D} templateGroup
   * @param {number} capacity
   * @returns {LodBatch}
   */
  function register(mode, templateGroup, capacity) {
    /** @type {LodBatchPart[]} */
    const parts = [];
    templateGroup.updateMatrixWorld(true);
    templateGroup.traverse((child) => {
      if (!(/** @type {THREE.Mesh} */ (child).isMesh)) return;
      const mesh = /** @type {THREE.Mesh} */ (child);
      const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, capacity);
      inst.name = mesh.name;
      if (mesh.userData?.ibTargetName) inst.userData.ibTargetName = mesh.userData.ibTargetName;
      copyAoUserData(inst, mesh);
      inst.count = 0;
      inst.visible = false;
      inst.frustumCulled = false;
      worldPropsGroup.add(inst);
      instancedMeshes.push(inst);
      parts.push({ inst, localMat: mesh.matrixWorld.clone(), prevCount: 0 });
    });
    /** @type {LodBatch} */
    const batch = {
      mode,
      templateGroup,
      capacity,
      parts,
      slots: [],
      prevSlots: new Array(capacity).fill(null),
      dirty: false,
    };
    batches.push(batch);
    return batch;
  }

  return {
    /**
     * Registers a standard instanced prop group.
     * @param {THREE.Object3D} tpl
     * @param {number} cap
     * @returns {LodBatch}
     */
    registerInstancedGroup: (tpl, cap) => register('instanced', tpl, cap),
    /**
     * Registers a hero-horizon prop group rendered instanced beyond `-250 m` before hero swap.
     * @param {THREE.Object3D} tpl
     * @param {number} cap
     * @returns {LodBatch}
     */
    registerHeroHorizonGroup: (tpl, cap) => register('heroHorizon', tpl, cap),
    instancedMeshes,
    batches,
    /**
     * Updates instanced visibility and instance matrices across all registered batches.
     * @param {SceneryLodSyncCtx | null} [ctx=null]
     * @returns {void}
     */
    sync(ctx = null) {
      const phase = ctx?.phase || 0;
      const scrolling = Boolean(ctx?.scrolling);
      const thirdCam = Boolean(ctx?.thirdCam);
      stats.active = stats.horizonLead = stats.hidden = stats.drawCalls = 0;
      for (const b of batches) syncBatch(b, phase, scrolling, thirdCam, stats);
    },
    /**
     * Returns a snapshot of current-frame LOD draw call and instance counts.
     * @returns {SceneryLodStats}
     */
    getLodStats: () => ({ ...stats }),
  };
}
