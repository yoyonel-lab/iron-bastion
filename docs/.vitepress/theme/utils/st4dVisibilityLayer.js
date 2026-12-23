import * as THREE from 'three';
import { ST4D_VIEW, projectPoint } from './st4dModel.js';
import { createMaterialLibrary, createNullTextures } from '../../../../src/graphics/materials.js';
import { CORRIDOR_SPAN, spawnCorridorScenery } from '../../../../src/entities/scenery.js';
import { spawnCanyonScenery } from '../../../../src/entities/canyonScenery.js';
import { spawnJungleScenery } from '../../../../src/entities/jungleScenery.js';
import { createSectorController } from '../../../../src/gameplay/sector.js';
import { GAME_STATE } from '../../../../src/core/gameFsm.js';
import { extractVisibilityScene } from '../../../../src/graphics/visibilitySceneExtractor.js';
import {
  VIS_CLASS,
  buildCameraVolumePoses,
  buildPhotoOrbitPoses,
  evaluateScenePvs,
} from '../../../../src/core/visibilityPvs.js';

const { timeUnitsPerSecond: TS, hw: HW, hh: HH } = ST4D_VIEW;

const PVS_COLORS = Object.freeze({
  useful: 0x22c55e,
  secondary: 0xf59e0b,
  dead: 0xef4444,
});

let _sharedMats = null;
const _sectorPvsCache = new Map();

function wrapS(s) {
  return ((s % CORRIDOR_SPAN) + CORRIDOR_SPAN) % CORRIDOR_SPAN;
}

function scrollToTimeAndFrame(p1Frames, targetS) {
  let lo = 0;
  let hi = p1Frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((p1Frames[mid].scrollZ ?? 0) < targetS) lo = mid + 1;
    else hi = mid;
  }
  const i1 = Math.min(p1Frames.length - 1, Math.max(1, lo));
  const f0 = p1Frames[i1 - 1];
  const f1 = p1Frames[i1];
  const s0 = f0.scrollZ ?? 0;
  const s1 = f1.scrollZ ?? s0;
  const u = s1 > s0 ? Math.min(1, Math.max(0, (targetS - s0) / (s1 - s0))) : 0;
  return {
    t: f0.t + (f1.t - f0.t) * u,
    floorY: (f0.floorY || 0) + ((f1.floorY || 0) - (f0.floorY || 0)) * u,
    fr: u < 0.5 ? f0 : f1,
  };
}

function estimateCruiseSpeed(p1Frames) {
  const n = Math.min(p1Frames.length - 1, 20);
  if (n < 1) return 72.0;
  const ds = (p1Frames[n].scrollZ ?? 0) - (p1Frames[0].scrollZ ?? 0);
  const dt = p1Frames[n].t - p1Frames[0].t;
  return dt > 0.01 && ds > 0.1 ? ds / dt : 72.0;
}

function scrollToTimeExtrap(p1Frames, targetS, cruiseSpeed) {
  const fFirst = p1Frames[0];
  const fLast = p1Frames[p1Frames.length - 1];
  const sFirst = fFirst.scrollZ ?? 0;
  const sLast = fLast.scrollZ ?? sFirst;
  if (targetS <= sFirst) return fFirst.t + (targetS - sFirst) / cruiseSpeed;
  if (targetS >= sLast) return fLast.t + (targetS - sLast) / cruiseSpeed;
  return scrollToTimeAndFrame(p1Frames, targetS).t;
}

function buildSectorRigForLevel(lvl) {
  if (!_sharedMats) _sharedMats = createMaterialLibrary(createNullTextures(), { value: 0 });
  const root = new THREE.Group();
  const list =
    lvl === 1
      ? spawnCorridorScenery(root, _sharedMats)
      : lvl === 2
        ? spawnCanyonScenery(root, _sharedMats)
        : spawnJungleScenery(root, _sharedMats, null, null);
  const state = {
    level: lvl,
    plateauY: lvl === 3 ? 14.0 : 0,
    targetBiomeMix: lvl === 2 ? 1 : 0,
    targetJungleMix: lvl === 3 ? 1 : 0,
    biomeMix: lvl === 2 ? 1 : 0,
    jungleMix: lvl === 3 ? 1 : 0,
    bossApproachActive: false,
    worldSpeed: 40,
    worldScrollZ: 0,
    fsm: { activePhase: 1, current: GAME_STATE.CORRIDOR_PLAY },
  };
  const kin = {
    shipPos: new THREE.Vector3(0, state.plateauY + 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, state.plateauY + 6.5, 0),
    shipVel: new THREE.Vector3(),
  };
  const sector = createSectorController({
    state,
    kin,
    fsm: { dispatch() {} },
    sceneryList: lvl === 1 ? list : [],
    canyonSceneryList: lvl === 2 ? list : [],
    jungleSceneryList: lvl === 3 ? list : [],
    outbox: { emit() {} },
    physicsEngine: { resolveObstacleCollision() {} },
    spawnEnemy() {},
    spawnRing() {},
    damagePlayer: Object.assign(() => {}, { setNextMeta() {} }),
  });
  return { list, state, sector };
}

function getSectorPvsData(level) {
  const lvl = level || 1;
  if (_sectorPvsCache.has(lvl)) return _sectorPvsCache.get(lvl);

  const { list, state, sector } = buildSectorRigForLevel(lvl);
  const floorYCorridor = lvl === 3 ? 14.0 : 0;

  sector.resetAllCorridorScenery();
  sector.applyBiomeTargets(lvl, true);
  if (lvl === 3) sector.resetJungleCorridor(14.0);
  else state.plateauY = 0;
  state.fsm.activePhase = 1;
  state.fsm.current = GAME_STATE.CORRIDOR_PLAY;
  sector.syncSceneryVisibility();

  const corridorScene = extractVisibilityScene(list, {
    level: lvl,
    regime: 'corridor',
    floorY: floorYCorridor,
    visibleOnly: false,
    includeBackdrop: false,
    includeBoss: null,
    includeGhostWraps: true,
  });
  const corridorPvs = evaluateScenePvs(corridorScene, {
    level: lvl,
    regime: 'corridor',
    floorY: floorYCorridor,
    sampleCount: 36,
    camPoses: buildCameraVolumePoses({ level: lvl, regime: 'corridor', floorY: floorYCorridor, count: 16 }),
    photoPoses: buildPhotoOrbitPoses({ floorY: floorYCorridor, count: 12 }),
  });

  sector.resetAllCorridorScenery();
  state.plateauY = 0;
  state.fsm.activePhase = 2;
  state.fsm.current = GAME_STATE.BOSS_COMBAT;
  sector.syncSceneryVisibility();
  sector.cullBossArenaScenery();
  if (lvl === 3 && list.bossBackdrop) list.bossBackdrop.visible = true;

  const bossScene = extractVisibilityScene(list, {
    level: lvl,
    regime: 'boss',
    floorY: 0,
    visibleOnly: true,
    includeBackdrop: lvl === 3,
    includeBoss: null,
    includeGhostWraps: false,
  });
  const bossPvs = evaluateScenePvs(bossScene, {
    level: lvl,
    regime: 'boss',
    floorY: 0,
    sampleCount: 36,
    camPoses: buildCameraVolumePoses({ level: lvl, regime: 'boss', floorY: 0, count: 16 }),
    photoPoses: buildPhotoOrbitPoses({ floorY: 0, count: 12 }),
  });

  const entry = { corridorPvs, bossPvs, floorYCorridor };
  _sectorPvsCache.set(lvl, entry);
  return entry;
}

function classifyColorBucket(classification) {
  if (classification === VIS_CLASS.DEAD) return 'dead';
  if (classification === VIS_CLASS.SECONDARY || classification === VIS_CLASS.PHOTO_ONLY) return 'secondary';
  return 'useful';
}

function makeBucketMaterials(clipPlanes, abUniforms, applyAbDimming) {
  const mats = {};
  for (const [key, hex] of Object.entries(PVS_COLORS)) {
    mats[key] = {
      fill: applyAbDimming(
        new THREE.MeshBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.24,
          depthWrite: false,
          side: THREE.FrontSide,
          clippingPlanes: clipPlanes,
        }),
        abUniforms
      ),
      edge: applyAbDimming(
        new THREE.LineBasicMaterial({
          color: hex,
          transparent: true,
          opacity: 0.72,
          depthWrite: false,
          clippingPlanes: clipPlanes,
        }),
        abUniforms
      ),
    };
  }
  return mats;
}

function projectEntityCrossSection(ent, baseFloorY, fr, repere, bindings) {
  const b = ent.bounds;
  if (!b || !Number.isFinite(b[0]) || !Number.isFinite(b[3])) return null;
  const frFloor = fr.floorY || 0;
  const y0 = frFloor + (b[1] - baseFloorY);
  const y1 = frFloor + (b[4] - baseFloorY);
  const zProj = repere === 'ndc' ? Math.min(-1.2, ent.centroid[2]) : 0;
  const pMin = projectPoint(b[0], y0, zProj, fr, repere, bindings);
  const pMax = projectPoint(b[3], y1, zProj, fr, repere, bindings);
  if (!pMin || !pMax) return null;
  const clampN = (v) => Math.max(-2.2, Math.min(2.2, v));
  const nx0 = clampN(Math.min(pMin.nx, pMax.nx));
  const nx1 = clampN(Math.max(pMin.nx, pMax.nx));
  const ny0 = clampN(Math.min(pMin.ny, pMax.ny));
  const ny1 = clampN(Math.max(pMin.ny, pMax.ny));
  const sx = Math.max(0.65, (nx1 - nx0) * HW);
  const sy = Math.max(0.55, (ny1 - ny0) * HH);
  const cx = (nx0 + nx1) * 0.5 * HW;
  const cy = (ny0 + ny1) * 0.5 * HH;
  return { cx, cy, sx, sy };
}

function addPvsBox(group, boxGeo, edgeGeo, mats, ent, cross, zA, zB) {
  const minZ = Math.min(zA, zB);
  const maxZ = Math.max(zA, zB);
  const sz = Math.max(0.65, maxZ - minZ);
  const cz = (minZ + maxZ) * 0.5;
  const bucket = classifyColorBucket(ent.classification);
  const matPair = mats[bucket];

  const mesh = new THREE.Mesh(boxGeo, matPair.fill);
  mesh.position.set(cross.cx, cross.cy, cz);
  mesh.scale.set(cross.sx, cross.sy, sz);
  mesh.renderOrder = bucket === 'dead' ? 5 : 4;
  mesh.userData.pvsMetrics = {
    entityId: ent.entityId,
    kind: ent.kind,
    regime: ent.regime,
    classification: ent.classification,
    pvsPrimary: ent.pvsPrimary,
    pvsShadow: ent.pvsShadow,
    pvsRefl: ent.pvsRefl,
    pvsPhoto: ent.pvsPhoto,
    tris: ent.tris,
    wasteScore: ent.wasteScore,
    isOccluder: ent.isOccluder,
  };

  const wire = new THREE.LineSegments(edgeGeo, matPair.edge);
  wire.position.copy(mesh.position);
  wire.scale.copy(mesh.scale);
  group.add(mesh, wire);
}

/**
 * Builds the ST4D PVS Visibility Layer mapping Sector S1/S2/S3 corridor + boss entities
 * color-coded by geometric utility (`HERO/LOW_ROI`, `SECONDARY/PHOTO_ONLY`, `DEAD`).
 */
export function buildPvsVisibilityLayer({
  level = 1,
  frames,
  repere,
  bindings,
  clipPlanes,
  abUniforms = null,
  applyAbDimming,
}) {
  const group = new THREE.Group();
  group.name = 'pvsVisibility';
  const counts = {
    useful: 0,
    secondary: 0,
    dead: 0,
    totalEntities: 0,
    wastedTris: 0,
    totalTris: 0,
  };
  if (!frames?.length) return { group, counts };

  const { corridorPvs, bossPvs, floorYCorridor } = getSectorPvsData(level);
  const tally = (ent) => {
    counts.totalEntities++;
    counts.totalTris += ent.tris;
    counts.wastedTris += Math.round(ent.wasteScore);
    counts[classifyColorBucket(ent.classification)]++;
  };
  for (const ent of corridorPvs.entities) tally(ent);
  for (const ent of bossPvs.entities) tally(ent);

  const mats = makeBucketMaterials(clipPlanes, abUniforms, applyAbDimming);
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const edgeGeo = new THREE.EdgesGeometry(boxGeo);

  const p1Frames = frames.filter((f) => f.phase === 1);
  if (p1Frames.length >= 2) {
    const sMin = p1Frames[0].scrollZ ?? 0;
    const sMax = p1Frames[p1Frames.length - 1].scrollZ ?? sMin;
    const tMinZ = p1Frames[0].t * TS;
    const tMaxZ = p1Frames[p1Frames.length - 1].t * TS;
    const cruiseSpeed = estimateCruiseSpeed(p1Frames);
    const minCycle = Math.floor(sMin / CORRIDOR_SPAN);
    const maxCycle = Math.floor(sMax / CORRIDOR_SPAN);

    for (const ent of corridorPvs.entities) {
      const halfZ = 0.5 * Math.max(0.5, ent.bounds[5] - ent.bounds[2]);
      if (ent.kind === 'waterfall') {
        const absS = -ent.centroid[2];
        if (absS < sMin - 5 || absS > sMax + 5) continue;
        const sample = scrollToTimeAndFrame(p1Frames, absS);
        const cross = projectEntityCrossSection(ent, floorYCorridor, sample.fr, repere, bindings);
        if (!cross) continue;
        const zA = Math.max(tMinZ, scrollToTimeExtrap(p1Frames, absS - halfZ, cruiseSpeed) * TS);
        const zB = Math.min(tMaxZ, scrollToTimeExtrap(p1Frames, absS + halfZ, cruiseSpeed) * TS);
        addPvsBox(group, boxGeo, edgeGeo, mats, ent, cross, zA, zB);
        continue;
      }
      const wrappedS = wrapS(-ent.centroid[2]);
      for (let cyc = minCycle; cyc <= maxCycle; cyc++) {
        const absS = cyc * CORRIDOR_SPAN + wrappedS;
        if (absS < sMin - 5 || absS > sMax + 5) continue;
        const sample = scrollToTimeAndFrame(p1Frames, absS);
        const cross = projectEntityCrossSection(ent, floorYCorridor, sample.fr, repere, bindings);
        if (!cross) continue;
        const zA = Math.max(tMinZ, scrollToTimeExtrap(p1Frames, absS - halfZ, cruiseSpeed) * TS);
        const zB = Math.min(tMaxZ, scrollToTimeExtrap(p1Frames, absS + halfZ, cruiseSpeed) * TS);
        addPvsBox(group, boxGeo, edgeGeo, mats, ent, cross, zA, zB);
      }
    }
  }

  const p2Frames = frames.filter((f) => f.phase === 2);
  if (p2Frames.length > 0) {
    const p2StartT = p2Frames[0].t;
    const runT = frames[frames.length - 1].t;
    const midP2 = p2Frames[Math.floor(p2Frames.length * 0.5)];
    const zA = p2StartT * TS;
    const zB = runT * TS;
    for (const ent of bossPvs.entities) {
      const cross = projectEntityCrossSection(ent, 0, midP2, repere, bindings);
      if (!cross) continue;
      addPvsBox(group, boxGeo, edgeGeo, mats, ent, cross, zA, zB);
    }
  }

  return { group, counts };
}
