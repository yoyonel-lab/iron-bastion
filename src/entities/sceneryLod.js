import * as THREE from 'three';
import { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z } from '../core/worldSpecs.js';
import { copyAoUserData } from '../graphics/aoAtlasLayout.js';

export { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z };

const _slotMat4 = new THREE.Matrix4();
const _worldMat4 = new THREE.Matrix4();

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
      inst.instanceMatrix.addUpdateRange?.(0, count * 16);
      inst.instanceMatrix.needsUpdate = true;
    }
    stats.drawCalls++;
  }
  batch.dirty = false;
}

function bakeSlotBaseMats(mesh, ov, parts, baseMats) {
  mesh.updateMatrix();
  _slotMat4.copy(mesh.matrix);
  const se = _slotMat4.elements;
  se[12] = se[13] = se[14] = 0;
  for (let i = 0; i < parts.length; i++) {
    _worldMat4.multiplyMatrices(_slotMat4, ov?.[i] || parts[i].localMat);
    const we = _worldMat4.elements;
    const off = i * 16;
    for (let k = 0; k < 16; k++) baseMats[off + k] = we[k];
  }
}

function writePartMatrix(dst, outOff, base, baseOff, px, py, pz) {
  for (let k = 0; k < 12; k++) dst[outOff + k] = base[baseOff + k];
  dst[outOff + 12] = base[baseOff + 12] + px;
  dst[outOff + 13] = base[baseOff + 13] + py;
  dst[outOff + 14] = base[baseOff + 14] + pz;
  dst[outOff + 15] = base[baseOff + 15];
}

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
    c.qx !== q.x ||
    c.qy !== q.y ||
    c.qz !== q.z ||
    c.qw !== q.w ||
    c.sx !== sc.x ||
    c.sy !== sc.y ||
    c.sz !== sc.z ||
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
        baseMats: new Float64Array(partsLen * 16),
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

function pushSlotMatrices(batch, slot) {
  const parts = batch.parts;
  const partsLen = parts.length;
  if (partsLen === 0) return;
  const slotDirty = updateSlotCache(batch, slot);
  const c = slot._lodMatCache;
  const p = slot.mesh.position;
  const idx = parts[0].inst.count;
  if (idx >= batch.capacity) return;
  if (slotDirty || c.lastIdx !== idx || batch.prevSlots[idx] !== slot) {
    const outOff = idx * 16;
    const base = c.baseMats;
    for (let i = 0; i < partsLen; i++) {
      writePartMatrix(parts[i].inst.instanceMatrix.array, outOff, base, i * 16, p.x, p.y, p.z);
    }
    batch.prevSlots[idx] = slot;
    batch.dirty = true;
  }
  for (let i = 0; i < partsLen; i++) parts[i].inst.count++;
  c.lastIdx = idx;
}

function classifyHeroSlot(slot, phase, scrolling, thirdCam) {
  if (slot.approachCleared) return 'hidden';
  if (slot.mesh.visible) return 'active';
  const z = slot.currPos.z;
  const inLead =
    (phase === 1 || scrolling) &&
    z > EXTENDED_SCENERY_MIN_Z &&
    (z <= -250 || (thirdCam && z < DEBUG_THIRD_CAM_MAX_Z));
  return inLead ? 'lead' : 'hidden';
}

function isInstancedActive(slot, phase, scrolling, thirdCam) {
  if (slot.approachCleared) return false;
  if (phase === 1 || scrolling) {
    const z = slot.currPos.z;
    return z > EXTENDED_SCENERY_MIN_Z && z < (thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z);
  }
  return Boolean(slot.mesh.visible);
}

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

/** Instanced full-quality textured scenery batcher for a single biome. */
export function createSceneryLodSystem(worldPropsGroup) {
  const batches = [];
  const instancedMeshes = [];
  const stats = { active: 0, horizonLead: 0, hidden: 0, drawCalls: 0 };

  function register(mode, templateGroup, capacity) {
    const parts = [];
    templateGroup.updateMatrixWorld(true);
    templateGroup.traverse((child) => {
      if (!child.isMesh) return;
      const inst = new THREE.InstancedMesh(child.geometry, child.material, capacity);
      copyAoUserData(inst, child);
      inst.count = 0;
      inst.visible = false;
      inst.frustumCulled = false;
      worldPropsGroup.add(inst);
      instancedMeshes.push(inst);
      parts.push({ inst, localMat: child.matrixWorld.clone(), prevCount: 0 });
    });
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
    registerInstancedGroup: (tpl, cap) => register('instanced', tpl, cap),
    registerHeroHorizonGroup: (tpl, cap) => register('heroHorizon', tpl, cap),
    instancedMeshes,
    batches,
    sync(ctx = null) {
      const phase = ctx?.phase || 0;
      const scrolling = Boolean(ctx?.scrolling);
      const thirdCam = Boolean(ctx?.thirdCam);
      stats.active = stats.horizonLead = stats.hidden = stats.drawCalls = 0;
      for (const b of batches) syncBatch(b, phase, scrolling, thirdCam, stats);
    },
    getLodStats: () => ({ ...stats }),
  };
}
