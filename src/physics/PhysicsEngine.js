import * as THREE from 'three';
import { clamp } from '../core/math.js';
import {
  COMBAT_HITBOX,
  OBSTACLE_CLASS,
  createShipCompoundObb,
  forEachObstacleHitbox,
  getObstacleClassSpec,
  obbIntersectsSegment,
  obbIntersectsSphere,
  obbIntersectsYawBox,
  resetShipCompoundParts,
  segmentIntersectsSphere,
  setShipCompoundPartActive,
  updateShipCompoundFromQuats,
} from './geometry.js';

const SWEEP_STEPS = [0.25, 0.5, 0.75, 1.0];
const MAX_MTV_PASSES = 3;
const MTV_SKIN = 0.05;
const MAX_HEADON_STEP = 2.6;
const REBOUND_SPEED_X = 26.0;
const REBOUND_SPEED_Y = 18.0;
const BEAM_RAY_LENGTH = 160;

/**
 * Centralized Physics Engine:
 * - Owns the geometric representations of the player airframe (OOBBox) and world entities
 * - Executes swept sub-step & normalized 15-axis SAT MTV obstacle collision resolution
 * - Unifies combat, beam, ramming, and pickup intersection queries across the simulation
 */
export function createPhysicsEngine({ state, kin }) {
  const shipCompound = createShipCompoundObb();
  const shipObb = shipCompound.broad;
  const _sweepShipPos = new THREE.Vector3();
  const _sweepObsPos = new THREE.Vector3();
  const _sweepAttQuat = new THREE.Quaternion();
  const _sweepRollQuat = new THREE.Quaternion();
  const _mtv = { bestScore: Infinity, minPen: 0, pen: 0, nx: 0, ny: 0, nz: 0, isEdge: false };
  const _rayDir = new THREE.Vector3();
  const lastHitPart = { id: null, group: null, critical: false, damageScale: 1.0 };

  function recordHitPart(part) {
    lastHitPart.id = part.id;
    lastHitPart.group = part.group;
    lastHitPart.critical = part.critical;
    lastHitPart.damageScale = part.damageScale;
  }

  function syncShipObb(
    pos = kin.shipPos,
    attQuat = kin.currAttitudeQuat,
    rollQuat = kin.currRollQuat,
    out = shipCompound
  ) {
    return updateShipCompoundFromQuats(out, pos, attQuat, rollQuat);
  }

  function testCompoundSegment(p0x, p0y, p0z, p1x, p1y, p1z, radius) {
    if (!obbIntersectsSegment(shipCompound.broad, p0x, p0y, p0z, p1x, p1y, p1z, radius)) return false;
    const parts = shipCompound.parts;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part.active) continue;
      if (obbIntersectsSegment(part.obb, p0x, p0y, p0z, p1x, p1y, p1z, radius)) {
        recordHitPart(part);
        return true;
      }
    }
    return false;
  }

  function testCompoundSphere(sx, sy, sz, radius) {
    if (!obbIntersectsSphere(shipCompound.broad, sx, sy, sz, radius)) return false;
    const parts = shipCompound.parts;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part.active) continue;
      if (obbIntersectsSphere(part.obb, sx, sy, sz, radius)) {
        recordHitPart(part);
        return true;
      }
    }
    return false;
  }

  function findDeepestObstacleHit(s, obsPos, compound, outHit) {
    let hit = false;
    const parts = compound.parts;
    forEachObstacleHitbox(
      s,
      (cx, cy, cz, hx, hy, hz, dmg, rotY = 0, obsClass = OBSTACLE_CLASS.HEAVY_STRUCTURE) => {
        if (!obbIntersectsYawBox(compound.broad, cx, cy, cz, hx, hy, hz, rotY)) return;
        for (let i = 0; i < parts.length; i++) {
          const part = parts[i];
          if (!part.active) continue;
          if (!obbIntersectsYawBox(part.obb, cx, cy, cz, hx, hy, hz, rotY, _mtv)) continue;
          if (!hit || dmg > outHit.dmg || (dmg === outHit.dmg && _mtv.pen > outHit.pen)) {
            hit = true;
            outHit.dmg = dmg;
            outHit.obsClass = obsClass;
            outHit.spec = getObstacleClassSpec(obsClass);
            outHit.shipPartId = part.id;
            outHit.shipPartGroup = part.group;
            outHit.shipPartDamageScale = part.damageScale;
            outHit.cx = cx;
            outHit.cy = cy;
            outHit.cz = cz;
            outHit.hx = hx;
            outHit.hy = hy;
            outHit.hz = hz;
            outHit.nx = _mtv.nx;
            outHit.ny = _mtv.ny;
            outHit.nz = _mtv.nz;
            outHit.pen = _mtv.pen;
            recordHitPart(part);
          }
        }
      },
      obsPos
    );
    return hit;
  }

  function computeRailSeparation(hit, obb) {
    const absZ = Math.abs(hit.nz);
    const xyLen = Math.hypot(hit.nx, hit.ny);
    if (absZ < 0.75 && xyLen > 0.25) {
      const sepScale = (hit.pen + MTV_SKIN) / xyLen;
      return {
        sepX: clamp((hit.nx / xyLen) * sepScale, -4.5, 4.5),
        sepY: clamp((hit.ny / xyLen) * sepScale, -4.5, 4.5),
      };
    }
    // Head-on Z face impact: push out along the smaller XY escape axis while preserving shipPos.z = 0
    const dx = Math.abs(obb.center.x - hit.cx);
    const dy = Math.abs(obb.center.y - hit.cy);
    const penX = Math.max(0, obb.half[0] + hit.hx - dx) + MTV_SKIN;
    const penY = Math.max(0, obb.half[1] + hit.hy - dy) + MTV_SKIN;
    if (hit.hx > hit.hy * 2 || penY <= penX) {
      const dirY = obb.center.y >= hit.cy ? 1 : -1;
      return { sepX: 0, sepY: dirY * Math.min(penY, MAX_HEADON_STEP) };
    }
    const dirX = obb.center.x >= hit.cx ? 1 : -1;
    return { sepX: dirX * Math.min(penX, MAX_HEADON_STEP), sepY: 0 };
  }

  function applySeparationAndRebound(sepX, sepY, reboundScale = 1.0) {
    const baseFloor = state.plateauY || 0;
    kin.shipPos.x = clamp(kin.shipPos.x + sepX, -26, 26);
    kin.shipPos.y = clamp(kin.shipPos.y + sepY, baseFloor + 2.2, baseFloor + 20.5);

    if (Math.abs(sepX) >= Math.abs(sepY)) {
      const dirX = sepX >= 0 ? 1 : -1;
      const minReb = REBOUND_SPEED_X * reboundScale;
      kin.shipVel.x = dirX * Math.max(Math.abs(kin.shipVel.x) * (0.45 + 0.2 * reboundScale), minReb);
    } else {
      const dirY = sepY >= 0 ? 1 : -1;
      const minReb = REBOUND_SPEED_Y * reboundScale;
      kin.shipVel.y = dirY * Math.max(Math.abs(kin.shipVel.y) * (0.45 + 0.2 * reboundScale), minReb);
    }
  }

  function applyObstacleDynamicReaction(s, hit) {
    const mode = hit.spec?.dynamicReaction;
    if (!mode || mode === 'static') return;
    const pushSignX = s.currPos.x >= kin.shipPos.x ? 1 : -1;
    if (s.baseX === undefined) s.baseX = s.currPos.x;
    s.physActive = true;
    if (mode === 'buoyant_push') {
      s.physVelX = clamp((s.physVelX || 0) + pushSignX * 11.5, -16, 16);
      s.physTiltZ = clamp((s.physTiltZ || 0) - pushSignX * 0.26, -0.42, 0.42);
      s.physTiltX = clamp((s.physTiltX || 0) - 0.14, -0.3, 0.3);
      return;
    }
    // Timber / foliage recoil sway without translating rooted structures
    const amp = hit.obsClass === OBSTACLE_CLASS.FOLIAGE_CANOPY ? 0.14 : 0.1;
    s.physTiltZ = clamp((s.physTiltZ || 0) - pushSignX * amp, -0.24, 0.24);
    s.physTiltX = clamp((s.physTiltX || 0) - amp * 0.75, -0.2, 0.2);
  }

  function detectSweptObstacleHit(s, sweptHit) {
    const continuous =
      s.prevPos.distanceToSquared(s.currPos) < 25 && kin.shipPrevPos.distanceToSquared(kin.shipPos) < 25;
    if (!continuous) {
      syncShipObb();
      return findDeepestObstacleHit(s, s.currPos, shipCompound, sweptHit);
    }
    for (let i = 0; i < SWEEP_STEPS.length; i++) {
      const t = SWEEP_STEPS[i];
      _sweepShipPos.lerpVectors(kin.shipPrevPos, kin.shipPos, t);
      _sweepObsPos.lerpVectors(s.prevPos, s.currPos, t);
      _sweepAttQuat.slerpQuaternions(kin.prevAttitudeQuat, kin.currAttitudeQuat, t);
      _sweepRollQuat.slerpQuaternions(kin.prevRollQuat, kin.currRollQuat, t);
      syncShipObb(_sweepShipPos, _sweepAttQuat, _sweepRollQuat, shipCompound);
      if (findDeepestObstacleHit(s, _sweepObsPos, shipCompound, sweptHit)) return true;
    }
    return false;
  }

  const _sweptHit = {
    dmg: 0,
    obsClass: OBSTACLE_CLASS.HEAVY_STRUCTURE,
    spec: getObstacleClassSpec(OBSTACLE_CLASS.HEAVY_STRUCTURE),
    shipPartId: null,
    shipPartGroup: null,
    shipPartDamageScale: 1.0,
    cx: 0,
    cy: 0,
    cz: 0,
    hx: 0,
    hy: 0,
    hz: 0,
    nx: 0,
    ny: 0,
    nz: 0,
    pen: 0,
  };
  const _liveHit = { ..._sweptHit };

  /**
   * Swept + iterative MTV collision detection & response for solid scenery obstacles.
   * Returns true if a collision occurred this tick.
   */
  function resolveObstacleCollision(s, onImpact) {
    if (!detectSweptObstacleHit(s, _sweptHit)) return false;

    onImpact(_sweptHit.dmg, _sweptHit);
    applyObstacleDynamicReaction(s, _sweptHit);
    let resolvedAtEnd = false;
    for (let pass = 0; pass < MAX_MTV_PASSES; pass++) {
      syncShipObb();
      if (!findDeepestObstacleHit(s, s.currPos, shipCompound, _liveHit)) break;
      resolvedAtEnd = true;
      const { sepX, sepY } = computeRailSeparation(_liveHit, shipObb);
      applySeparationAndRebound(sepX, sepY, _liveHit.spec.reboundScale);
    }
    if (!resolvedAtEnd) {
      const { sepX, sepY } = computeRailSeparation(_sweptHit, shipObb);
      applySeparationAndRebound(sepX, sepY, _sweptHit.spec.reboundScale);
    }
    syncShipObb();
    return true;
  }

  /** Swept segment vs compound Arwing OBBs test for enemy bolts hitting the player airframe. */
  function intersectsEnemyBoltPlayer(p) {
    syncShipObb();
    return testCompoundSegment(
      p.prevPos.x,
      p.prevPos.y,
      p.prevPos.z,
      p.currPos.x,
      p.currPos.y,
      p.currPos.z,
      COMBAT_HITBOX.enemyBoltRadius
    );
  }

  /** Swept compound Arwing OBBs vs Sphere test for enemy craft ramming the player airframe. */
  function intersectsEnemyPlayer(e) {
    syncShipObb();
    if (e.prevPos && e.prevPos.distanceToSquared(e.currPos) < 100) {
      return testCompoundSegment(
        e.prevPos.x,
        e.prevPos.y,
        e.prevPos.z,
        e.currPos.x,
        e.currPos.y,
        e.currPos.z,
        e.radius
      );
    }
    return testCompoundSphere(e.currPos.x, e.currPos.y, e.currPos.z, e.radius);
  }

  /** G-Ring collection test against player airframe broadphase OOBBox (generous pickup). */
  function intersectsRingPlayer(r) {
    syncShipObb();
    return obbIntersectsSphere(shipObb, r.currPos.x, r.currPos.y, r.currPos.z, 2.0);
  }

  /** Swept segment vs target sphere test for player lasers / homing bolts. */
  function intersectsPlayerBoltSphere(p, cx, cy, cz, hitRadius) {
    return segmentIntersectsSphere(
      p.prevPos.x,
      p.prevPos.y,
      p.prevPos.z,
      p.currPos.x,
      p.currPos.y,
      p.currPos.z,
      cx,
      cy,
      cz,
      hitRadius
    );
  }

  /** Boss beam ray/segment vs compound Arwing OBBs. */
  function intersectsBossBeamPlayer(orig, target, isSerpentine) {
    syncShipObb();
    _rayDir.copy(target).sub(orig);
    if (_rayDir.lengthSq() < 1e-8) return false;
    _rayDir.normalize();
    const hitR = isSerpentine ? COMBAT_HITBOX.beamRadiusSerpentine : COMBAT_HITBOX.beamRadiusStandard;
    return testCompoundSegment(
      orig.x,
      orig.y,
      orig.z,
      orig.x + _rayDir.x * BEAM_RAY_LENGTH,
      orig.y + _rayDir.y * BEAM_RAY_LENGTH,
      orig.z + _rayDir.z * BEAM_RAY_LENGTH,
      hitR
    );
  }

  /** Sphere vs compound Arwing OBBs test (e.g. Mecha-Boa head/coils). */
  function intersectsSpherePlayer(pos, radius) {
    syncShipObb();
    return testCompoundSphere(pos.x, pos.y, pos.z, radius);
  }

  function setShipPartActive(idOrGroup, active) {
    return setShipCompoundPartActive(shipCompound, idOrGroup, active);
  }

  function resetShipParts() {
    return resetShipCompoundParts(shipCompound);
  }

  return {
    shipObb,
    shipCompound,
    shipParts: shipCompound.parts,
    syncShipObb,
    setShipPartActive,
    resetShipParts,
    getLastHitPart: () => lastHitPart,
    resolveObstacleCollision,
    intersectsEnemyBoltPlayer,
    intersectsEnemyPlayer,
    intersectsRingPlayer,
    intersectsPlayerBoltSphere,
    intersectsBossBeamPlayer,
    intersectsSpherePlayer,
  };
}
