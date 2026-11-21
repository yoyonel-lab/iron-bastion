import * as THREE from 'three';
import { clamp } from '../core/math.js';
import {
  COMBAT_HITBOX,
  OBSTACLE_CLASS,
  createShipObb,
  forEachObstacleHitbox,
  getObstacleClassSpec,
  obbIntersectsSegment,
  obbIntersectsSphere,
  obbIntersectsYawBox,
  segmentIntersectsSphere,
  updateShipObbFromQuats,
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
  const shipObb = createShipObb();
  const _sweepShipPos = new THREE.Vector3();
  const _sweepObsPos = new THREE.Vector3();
  const _sweepAttQuat = new THREE.Quaternion();
  const _sweepRollQuat = new THREE.Quaternion();
  const _mtv = { bestScore: Infinity, minPen: 0, pen: 0, nx: 0, ny: 0, nz: 0, isEdge: false };
  const _rayDir = new THREE.Vector3();

  function syncShipObb(
    pos = kin.shipPos,
    attQuat = kin.currAttitudeQuat,
    rollQuat = kin.currRollQuat,
    out = shipObb
  ) {
    return updateShipObbFromQuats(out, pos, attQuat, rollQuat);
  }

  function findDeepestObstacleHit(s, obsPos, obb, outHit) {
    let hit = false;
    forEachObstacleHitbox(
      s,
      (cx, cy, cz, hx, hy, hz, dmg, rotY = 0, obsClass = OBSTACLE_CLASS.HEAVY_STRUCTURE) => {
        if (!obbIntersectsYawBox(obb, cx, cy, cz, hx, hy, hz, rotY, _mtv)) return;
        if (!hit || dmg > outHit.dmg || (dmg === outHit.dmg && _mtv.pen > outHit.pen)) {
          hit = true;
          outHit.dmg = dmg;
          outHit.obsClass = obsClass;
          outHit.spec = getObstacleClassSpec(obsClass);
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
      return findDeepestObstacleHit(s, s.currPos, shipObb, sweptHit);
    }
    for (let i = 0; i < SWEEP_STEPS.length; i++) {
      const t = SWEEP_STEPS[i];
      _sweepShipPos.lerpVectors(kin.shipPrevPos, kin.shipPos, t);
      _sweepObsPos.lerpVectors(s.prevPos, s.currPos, t);
      _sweepAttQuat.slerpQuaternions(kin.prevAttitudeQuat, kin.currAttitudeQuat, t);
      _sweepRollQuat.slerpQuaternions(kin.prevRollQuat, kin.currRollQuat, t);
      syncShipObb(_sweepShipPos, _sweepAttQuat, _sweepRollQuat, shipObb);
      if (findDeepestObstacleHit(s, _sweepObsPos, shipObb, sweptHit)) return true;
    }
    return false;
  }

  const _sweptHit = {
    dmg: 0,
    obsClass: OBSTACLE_CLASS.HEAVY_STRUCTURE,
    spec: getObstacleClassSpec(OBSTACLE_CLASS.HEAVY_STRUCTURE),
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
      if (!findDeepestObstacleHit(s, s.currPos, shipObb, _liveHit)) break;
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

  /** Swept segment vs OOBBox test for enemy bolts hitting the player airframe. */
  function intersectsEnemyBoltPlayer(p) {
    syncShipObb();
    return obbIntersectsSegment(
      shipObb,
      p.prevPos.x,
      p.prevPos.y,
      p.prevPos.z,
      p.currPos.x,
      p.currPos.y,
      p.currPos.z,
      COMBAT_HITBOX.enemyBoltRadius
    );
  }

  /** Swept OOBBox vs Sphere test for enemy craft ramming the player airframe. */
  function intersectsEnemyPlayer(e) {
    syncShipObb();
    if (e.prevPos && e.prevPos.distanceToSquared(e.currPos) < 100) {
      return obbIntersectsSegment(
        shipObb,
        e.prevPos.x,
        e.prevPos.y,
        e.prevPos.z,
        e.currPos.x,
        e.currPos.y,
        e.currPos.z,
        e.radius
      );
    }
    return obbIntersectsSphere(shipObb, e.currPos.x, e.currPos.y, e.currPos.z, e.radius);
  }

  /** G-Ring collection test against player airframe OOBBox. */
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

  /** Boss beam ray/segment vs player airframe OOBBox. */
  function intersectsBossBeamPlayer(orig, target, isSerpentine) {
    syncShipObb();
    _rayDir.copy(target).sub(orig);
    if (_rayDir.lengthSq() < 1e-8) return false;
    _rayDir.normalize();
    const hitR = isSerpentine ? COMBAT_HITBOX.beamRadiusSerpentine : COMBAT_HITBOX.beamRadiusStandard;
    return obbIntersectsSegment(
      shipObb,
      orig.x,
      orig.y,
      orig.z,
      orig.x + _rayDir.x * BEAM_RAY_LENGTH,
      orig.y + _rayDir.y * BEAM_RAY_LENGTH,
      orig.z + _rayDir.z * BEAM_RAY_LENGTH,
      hitR
    );
  }

  /** Sphere vs player airframe OOBBox test (e.g. Mecha-Boa head/coils). */
  function intersectsSpherePlayer(pos, radius) {
    syncShipObb();
    return obbIntersectsSphere(shipObb, pos.x, pos.y, pos.z, radius);
  }

  return {
    shipObb,
    syncShipObb,
    resolveObstacleCollision,
    intersectsEnemyBoltPlayer,
    intersectsEnemyPlayer,
    intersectsRingPlayer,
    intersectsPlayerBoltSphere,
    intersectsBossBeamPlayer,
    intersectsSpherePlayer,
  };
}
