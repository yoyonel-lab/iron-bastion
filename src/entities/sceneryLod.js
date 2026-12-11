import * as THREE from 'three';

export const EXTENDED_SCENERY_MIN_Z = -314;
export const EXTENDED_SCENERY_MAX_Z = 30;
export const DEBUG_THIRD_CAM_MAX_Z = 46;

const _slotMat4 = new THREE.Matrix4();
const _worldMat4 = new THREE.Matrix4();

function flushBatch(batch, stats) {
  for (const { inst } of batch.parts) {
    inst.visible = inst.count > 0;
    if (inst.count <= 0) continue;
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
    inst.instanceMatrix.needsUpdate = true;
    stats.drawCalls++;
  }
}

function pushSlotMatrices(batch, slot) {
  slot.mesh.updateMatrix();
  _slotMat4.copy(slot.mesh.matrix);
  const ov = slot.partMats;
  if (ov && ov.length !== batch.parts.length) {
    console.warn(`[sceneryLod] partMats length mismatch (${ov.length} !== ${batch.parts.length}) on ${slot.kind}`);
  }
  for (let i = 0; i < batch.parts.length; i++) {
    const part = batch.parts[i];
    if (part.inst.count >= batch.capacity) continue;
    _worldMat4.multiplyMatrices(_slotMat4, ov?.[i] || part.localMat);
    part.inst.setMatrixAt(part.inst.count++, _worldMat4);
  }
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
  for (const part of batch.parts) part.inst.count = 0;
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
      inst.count = 0;
      inst.visible = false;
      inst.frustumCulled = false;
      worldPropsGroup.add(inst);
      instancedMeshes.push(inst);
      parts.push({ inst, localMat: child.matrixWorld.clone() });
    });
    const batch = { mode, templateGroup, capacity, parts, slots: [] };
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
