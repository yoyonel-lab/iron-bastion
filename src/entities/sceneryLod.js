import * as THREE from 'three';

export const EXTENDED_SCENERY_MIN_Z = -314;
export const LEGACY_SCENERY_MIN_Z = -210;
export const EXTENDED_SCENERY_MAX_Z = 30;
export const DEBUG_THIRD_CAM_MAX_Z = 46;

const _slotMat4 = new THREE.Matrix4();
const _worldMat4 = new THREE.Matrix4();

function flushInstancedMesh(inst) {
  inst.visible = inst.count > 0;
  if (inst.count <= 0) return 0;
  inst.instanceMatrix.clearUpdateRanges?.();
  inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
  inst.instanceMatrix.needsUpdate = true;
  return 1;
}

function isInstancedSlotActive(slot, phase, scrolling = false, thirdCam = false, minZ = EXTENDED_SCENERY_MIN_Z) {
  if (slot.approachCleared) return false;
  if (phase === 1 || scrolling) {
    const z = slot.currPos.z;
    const maxZ = thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z;
    return z > minZ && z < maxZ;
  }
  return Boolean(slot.mesh.visible);
}

function syncInstancedBatch(batch, phase, scrolling, thirdCam, minZ, stats) {
  for (let p = 0; p < batch.parts.length; p++) batch.parts[p].inst.count = 0;

  for (let i = 0; i < batch.slots.length; i++) {
    const slot = batch.slots[i];
    if (!isInstancedSlotActive(slot, phase, scrolling, thirdCam, minZ)) {
      stats.hidden++;
      continue;
    }
    slot.mesh.updateMatrix();
    _slotMat4.copy(slot.mesh.matrix);
    stats.active++;
    for (let p = 0; p < batch.parts.length; p++) {
      const part = batch.parts[p];
      _worldMat4.multiplyMatrices(_slotMat4, part.localMat);
      part.inst.setMatrixAt(part.inst.count++, _worldMat4);
    }
  }

  for (let p = 0; p < batch.parts.length; p++) {
    stats.drawCalls += flushInstancedMesh(batch.parts[p].inst);
  }
}

function syncHeroHorizonBatch(batch, phase, scrolling, thirdCam, minZ, stats) {
  for (let p = 0; p < batch.parts.length; p++) batch.parts[p].inst.count = 0;

  for (let i = 0; i < batch.slots.length; i++) {
    const slot = batch.slots[i];
    if (slot.approachCleared) {
      stats.hidden++;
      continue;
    }
    if (slot.mesh.visible) {
      stats.active++;
      continue;
    }
    const z = slot.currPos.z;
    const inHorizonLead =
      (phase === 1 || scrolling) && z > minZ && (z <= -250 || (thirdCam && z < DEBUG_THIRD_CAM_MAX_Z));
    if (!inHorizonLead) {
      stats.hidden++;
      continue;
    }
    slot.mesh.updateMatrix();
    _slotMat4.copy(slot.mesh.matrix);
    stats.horizonLead++;
    for (let p = 0; p < batch.parts.length; p++) {
      const part = batch.parts[p];
      _worldMat4.multiplyMatrices(_slotMat4, part.localMat);
      part.inst.setMatrixAt(part.inst.count++, _worldMat4);
    }
  }

  for (let p = 0; p < batch.parts.length; p++) {
    stats.drawCalls += flushInstancedMesh(batch.parts[p].inst);
  }
}

/**
 * Instanced full-quality textured scenery batcher for a single biome:
 * - Renders 100% textured LOD0 meshes via InstancedMesh across the extended Phase 1 horizon
 *   (-314m..+30m, emerging from behind fog.far = 300m with zero popping)
 * - Uses textured horizon-lead clones for hero groups only while z <= -250m (!mesh.visible)
 * - Respects strict Phase 2 boss-arena culling and inactive-biome isolation
 */
export function createSceneryLodSystem(worldPropsGroup) {
  const batches = [];
  const instancedMeshes = [];
  const stats = { active: 0, horizonLead: 0, hidden: 0, drawCalls: 0 };

  function buildParts(templateGroup, capacity) {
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
    return parts;
  }

  function registerInstancedGroup(templateGroup, capacity) {
    const batch = {
      mode: 'instanced',
      templateGroup,
      capacity,
      parts: buildParts(templateGroup, capacity),
      slots: [],
    };
    batches.push(batch);
    return batch;
  }

  function registerHeroHorizonGroup(templateGroup, capacity) {
    const batch = {
      mode: 'heroHorizon',
      templateGroup,
      capacity,
      parts: buildParts(templateGroup, capacity),
      slots: [],
    };
    batches.push(batch);
    return batch;
  }

  function sync(ctx = null) {
    const phase = ctx?.phase || 0;
    const scrolling = Boolean(ctx?.scrolling);
    const thirdCam = Boolean(ctx?.thirdCam);
    const minZ = Number.isFinite(ctx?.minZ) ? ctx.minZ : EXTENDED_SCENERY_MIN_Z;
    stats.active = 0;
    stats.horizonLead = 0;
    stats.hidden = 0;
    stats.drawCalls = 0;

    for (let i = 0; i < batches.length; i++) {
      const b = batches[i];
      if (b.mode === 'heroHorizon') syncHeroHorizonBatch(b, phase, scrolling, thirdCam, minZ, stats);
      else syncInstancedBatch(b, phase, scrolling, thirdCam, minZ, stats);
    }
  }

  function getLodStats() {
    return { ...stats };
  }

  return {
    registerInstancedGroup,
    registerHeroHorizonGroup,
    instancedMeshes,
    batches,
    sync,
    getLodStats,
  };
}
