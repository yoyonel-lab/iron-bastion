import * as THREE from 'three';
import { LIFE_STATE } from '../core/arena.js';
import { clamp } from '../core/math.js';
import { BOSS_BEAM_SPEC, CORRIDOR_BOUNDS, GRING_SPEC } from '../core/worldSpecs.js';
import {
  COMBAT_HITBOX,
  HIT_ZONE_ROLE,
  OBSTACLE_CLASS,
  createShipCompoundObb,
  forEachBossHitbox,
  forEachEnemyHitbox,
  forEachObstacleHitbox,
  getEnemyBroadphaseRadius,
  getEnemyHitboxProfile,
  getObstacleClassSpec,
  obbIntersectsObb,
  obbIntersectsSegment,
  obbIntersectsSegmentT,
  obbIntersectsSphere,
  obbIntersectsYawBox,
  resetShipCompoundParts,
  segmentIntersectsSphere,
  setShipCompoundPartActive,
  setShipCompoundSpecs,
  updateShipCompoundFromQuats,
} from './geometry.js';

const SWEEP_STEPS = [0.25, 0.5, 0.75, 1.0];
const MAX_MTV_PASSES = 3;
const MTV_SKIN = 0.05;
const MAX_HEADON_STEP = 2.6;
const REBOUND_SPEED_X = 26.0;
const REBOUND_SPEED_Y = 18.0;
const BEAM_RAY_LENGTH = BOSS_BEAM_SPEC.length;
const PLAYER_BOLT_ENEMY_PAD = 0.28;
const BOSS_BOLT_VULN_PAD = 0.42;
const BOSS_BOLT_ARMOR_PAD = 0.14;

/**
 * Centralized Physics Engine:
 * - Owns the geometric representations of the player airframe (OOBBox) and world entities
 * - Executes swept sub-step & normalized 15-axis SAT MTV obstacle collision resolution
 * - Unifies combat, beam, ramming, and pickup intersection queries across the simulation
 */
export function createPhysicsEngine({ state, kin, shipHitboxParts = null }) {
  const shipCompound = createShipCompoundObb(shipHitboxParts);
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

  // P5 cache invariant: shipCompound.parts[*] MUST only be mutated via setShipPartActive,
  // resetShipParts, or setShipHitboxParts (each invalidates _shipSyncValid = false).
  // Direct external mutation of part flags/specs would desync the 11-scalar IEEE-754 pose cache.
  let _shipSyncValid = false;
  let _lastPx = NaN;
  let _lastPy = NaN;
  let _lastPz = NaN;
  let _lastAx = NaN;
  let _lastAy = NaN;
  let _lastAz = NaN;
  let _lastAw = NaN;
  let _lastRx = NaN;
  let _lastRy = NaN;
  let _lastRz = NaN;
  let _lastRw = NaN;

  function isShipPoseCached(pos, attQuat, rollQuat) {
    return (
      _shipSyncValid &&
      pos.x === _lastPx &&
      pos.y === _lastPy &&
      pos.z === _lastPz &&
      attQuat.x === _lastAx &&
      attQuat.y === _lastAy &&
      attQuat.z === _lastAz &&
      attQuat.w === _lastAw &&
      rollQuat.x === _lastRx &&
      rollQuat.y === _lastRy &&
      rollQuat.z === _lastRz &&
      rollQuat.w === _lastRw
    );
  }

  function syncShipObb(
    pos = kin.shipPos,
    attQuat = kin.currAttitudeQuat,
    rollQuat = kin.currRollQuat,
    out = shipCompound
  ) {
    if (out === shipCompound && isShipPoseCached(pos, attQuat, rollQuat)) {
      return shipCompound;
    }
    const res = updateShipCompoundFromQuats(out, pos, attQuat, rollQuat);
    if (out === shipCompound) {
      _shipSyncValid = true;
      _lastPx = pos.x;
      _lastPy = pos.y;
      _lastPz = pos.z;
      _lastAx = attQuat.x;
      _lastAy = attQuat.y;
      _lastAz = attQuat.z;
      _lastAw = attQuat.w;
      _lastRx = rollQuat.x;
      _lastRy = rollQuat.y;
      _lastRz = rollQuat.z;
      _lastRw = rollQuat.w;
    }
    return res;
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

  const _obsCtx = { hit: false, compound: null, outHit: null };

  function onObstacleHitbox(cx, cy, cz, hx, hy, hz, dmg, rotY = 0, obsClass = OBSTACLE_CLASS.HEAVY_STRUCTURE) {
    const compound = _obsCtx.compound;
    const outHit = _obsCtx.outHit;
    if (!obbIntersectsYawBox(compound.broad, cx, cy, cz, hx, hy, hz, rotY)) return;
    const parts = compound.parts;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part.active) continue;
      if (!obbIntersectsYawBox(part.obb, cx, cy, cz, hx, hy, hz, rotY, _mtv)) continue;
      if (!_obsCtx.hit || dmg > outHit.dmg || (dmg === outHit.dmg && _mtv.pen > outHit.pen)) {
        _obsCtx.hit = true;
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
  }

  function findDeepestObstacleHit(s, obsPos, compound, outHit) {
    _obsCtx.hit = false;
    _obsCtx.compound = compound;
    _obsCtx.outHit = outHit;
    forEachObstacleHitbox(s, onObstacleHitbox, obsPos);
    return _obsCtx.hit;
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
    kin.shipPos.x = clamp(kin.shipPos.x + sepX, -CORRIDOR_BOUNDS.boundX, CORRIDOR_BOUNDS.boundX);
    kin.shipPos.y = clamp(
      kin.shipPos.y + sepY,
      baseFloor + CORRIDOR_BOUNDS.minY,
      baseFloor + CORRIDOR_BOUNDS.maxY
    );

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

  function testCompoundObb(targetObb) {
    if (!obbIntersectsObb(shipObb, targetObb)) return false;
    for (let i = 0; i < shipCompound.parts.length; i++) {
      const part = shipCompound.parts[i];
      if (!part.active) continue;
      if (obbIntersectsObb(part.obb, targetObb)) {
        recordHitPart(part);
        return true;
      }
    }
    return false;
  }

  function testCompoundEnemyAt(e, pos, quat) {
    return forEachEnemyHitbox(e, testCompoundObb, pos, quat);
  }

  /**
   * Multi-zone compound Arwing OBBs vs multi-zone Enemy OBBs ramming test.
   * Broadphase sphere rejects in O(1); narrowphase tests exact oriented sub-OBBs (including spider legs/gaps).
   */
  function intersectsEnemyPlayer(e) {
    if (e?.dying || e?.lifeState === LIFE_STATE.DYING) return false;
    syncShipObb();
    const hasPrev = Boolean(e.prevPos);
    const moveSq = hasPrev ? e.prevPos.distanceToSquared(e.currPos) : 0;
    const isContinuous = hasPrev && moveSq < 100;
    if (!getEnemyHitboxProfile(e)) {
      if (isContinuous) {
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

    const broadR = getEnemyBroadphaseRadius(e);
    const broadHit = isContinuous
      ? obbIntersectsSegment(
          shipObb,
          e.prevPos.x,
          e.prevPos.y,
          e.prevPos.z,
          e.currPos.x,
          e.currPos.y,
          e.currPos.z,
          broadR
        )
      : obbIntersectsSphere(shipObb, e.currPos.x, e.currPos.y, e.currPos.z, broadR);
    if (!broadHit) return false;

    if (testCompoundEnemyAt(e, e.currPos, e.currQuat)) return true;
    if (isContinuous && moveSq > 0.25) {
      _sweepObsPos.addVectors(e.prevPos, e.currPos).multiplyScalar(0.5);
      return testCompoundEnemyAt(e, _sweepObsPos, e.currQuat);
    }
    return false;
  }

  function populateBoltHit(outHit, p, t, partId, role, damageMul) {
    if (!outHit) return;
    outHit.hit = true;
    outHit.t = t;
    outHit.partId = partId;
    outHit.role = role;
    outHit.damageMul = damageMul;
    outHit.hitX = p.prevPos.x + (p.currPos.x - p.prevPos.x) * t;
    outHit.hitY = p.prevPos.y + (p.currPos.y - p.prevPos.y) * t;
    outHit.hitZ = p.prevPos.z + (p.currPos.z - p.prevPos.z) * t;
  }

  const _eRayCtx = {
    p0x: 0,
    p0y: 0,
    p0z: 0,
    p1x: 0,
    p1y: 0,
    p1z: 0,
    bestT: Infinity,
    bestPart: null,
  };

  function onEnemyRayHitbox(eObb, part) {
    const t = obbIntersectsSegmentT(
      eObb,
      _eRayCtx.p0x,
      _eRayCtx.p0y,
      _eRayCtx.p0z,
      _eRayCtx.p1x,
      _eRayCtx.p1y,
      _eRayCtx.p1z,
      PLAYER_BOLT_ENEMY_PAD
    );
    if (t < 0) return false;
    const isCloser = t < _eRayCtx.bestT - 0.04;
    const isBetterTie =
      Math.abs(t - _eRayCtx.bestT) <= 0.04 && (!_eRayCtx.bestPart || part.damageMul > _eRayCtx.bestPart.damageMul);
    if (isCloser || isBetterTie) {
      _eRayCtx.bestT = t;
      _eRayCtx.bestPart = part;
    }
    return false;
  }

  /**
   * Swept player bolt raycast against multi-zone enemy OBBs.
   * Picks the closest parametric hit `t` (with weakpoint priority on near-ties <= 0.04) and writes `outHit`.
   */
  function raycastPlayerBoltEnemy(p, e, outHit = null) {
    if (outHit) outHit.hit = false;
    if (e?.dying || e?.lifeState === LIFE_STATE.DYING) return false;
    const p0x = p.prevPos.x;
    const p0y = p.prevPos.y;
    const p0z = p.prevPos.z;
    const p1x = p.currPos.x;
    const p1y = p.currPos.y;
    const p1z = p.currPos.z;
    const broadR = getEnemyBroadphaseRadius(e) + COMBAT_HITBOX.playerBoltEnemyMargin;
    if (!segmentIntersectsSphere(p0x, p0y, p0z, p1x, p1y, p1z, e.currPos.x, e.currPos.y, e.currPos.z, broadR)) {
      return false;
    }
    if (!getEnemyHitboxProfile(e)) {
      const hitR = e.radius + COMBAT_HITBOX.playerBoltEnemyMargin;
      if (!segmentIntersectsSphere(p0x, p0y, p0z, p1x, p1y, p1z, e.currPos.x, e.currPos.y, e.currPos.z, hitR)) {
        return false;
      }
      populateBoltHit(outHit, p, 1, 'body', HIT_ZONE_ROLE.BODY, 1.0);
      return true;
    }

    _eRayCtx.p0x = p0x;
    _eRayCtx.p0y = p0y;
    _eRayCtx.p0z = p0z;
    _eRayCtx.p1x = p1x;
    _eRayCtx.p1y = p1y;
    _eRayCtx.p1z = p1z;
    _eRayCtx.bestT = Infinity;
    _eRayCtx.bestPart = null;
    forEachEnemyHitbox(e, onEnemyRayHitbox);

    if (!_eRayCtx.bestPart) return false;
    populateBoltHit(
      outHit,
      p,
      _eRayCtx.bestT,
      _eRayCtx.bestPart.id,
      _eRayCtx.bestPart.role,
      _eRayCtx.bestPart.damageMul
    );
    return true;
  }

  /** G-Ring collection test against player airframe broadphase OOBBox aligned to torus bounds. */
  function intersectsRingPlayer(r) {
    syncShipObb();
    if (Math.abs(r.currPos.z - shipObb.center.z) > shipObb.half[2] + GRING_SPEC.halfZ) return false;
    return obbIntersectsSphere(shipObb, r.currPos.x, r.currPos.y, r.currPos.z, COMBAT_HITBOX.ringCollectRadius);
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

  const _bRayCtx = {
    b: null,
    p0x: 0,
    p0y: 0,
    p0z: 0,
    p1x: 0,
    p1y: 0,
    p1z: 0,
    bestT: Infinity,
    bestId: null,
    bestKind: null,
    bestRole: HIT_ZONE_ROLE.ARMOR,
    bestRef: null,
    bestVuln: false,
  };

  function onBossRayHitbox(bObb, meta) {
    if (meta.kind === 'core' && _bRayCtx.b.subPhase !== 'B') return false;
    const isVuln = meta.role !== HIT_ZONE_ROLE.ARMOR;
    const pad = isVuln ? BOSS_BOLT_VULN_PAD : BOSS_BOLT_ARMOR_PAD;
    const t = obbIntersectsSegmentT(
      bObb,
      _bRayCtx.p0x,
      _bRayCtx.p0y,
      _bRayCtx.p0z,
      _bRayCtx.p1x,
      _bRayCtx.p1y,
      _bRayCtx.p1z,
      pad
    );
    if (t < 0) return false;
    const isCloser = t < _bRayCtx.bestT - 0.008;
    const isVulnTie = Math.abs(t - _bRayCtx.bestT) <= 0.008 && isVuln && !_bRayCtx.bestVuln;
    if (isCloser || isVulnTie) {
      _bRayCtx.bestT = t;
      _bRayCtx.bestId = meta.id;
      _bRayCtx.bestKind = meta.kind;
      _bRayCtx.bestRole = meta.role;
      _bRayCtx.bestRef = meta.targetRef;
      _bRayCtx.bestVuln = isVuln;
    }
    return false;
  }

  /**
   * Swept player bolt raycast against unified SSOT boss hitboxes (`forEachBossHitbox`).
   * Picks closest parametric `t` across weakpoints, barbettes, and solid armor (vulnerable wins ties <= 0.05).
   */
  function raycastPlayerBoltBoss(p, b, outHit = null) {
    if (outHit) outHit.hit = false;
    if (!b?.root) return false;
    const p0x = p.prevPos.x;
    const p0y = p.prevPos.y;
    const p0z = p.prevPos.z;
    const p1x = p.currPos.x;
    const p1y = p.currPos.y;
    const p1z = p.currPos.z;

    _bRayCtx.b = b;
    _bRayCtx.p0x = p0x;
    _bRayCtx.p0y = p0y;
    _bRayCtx.p0z = p0z;
    _bRayCtx.p1x = p1x;
    _bRayCtx.p1y = p1y;
    _bRayCtx.p1z = p1z;
    _bRayCtx.bestT = Infinity;
    _bRayCtx.bestId = null;
    _bRayCtx.bestKind = null;
    _bRayCtx.bestRole = HIT_ZONE_ROLE.ARMOR;
    _bRayCtx.bestRef = null;
    _bRayCtx.bestVuln = false;

    forEachBossHitbox(b, onBossRayHitbox);
    _bRayCtx.b = null;

    if (!_bRayCtx.bestKind) return false;
    if (outHit) {
      outHit.hit = true;
      outHit.t = _bRayCtx.bestT;
      outHit.id = _bRayCtx.bestId;
      outHit.kind = _bRayCtx.bestKind;
      outHit.role = _bRayCtx.bestRole;
      outHit.targetRef = _bRayCtx.bestRef;
      outHit.hitX = p0x + (p1x - p0x) * _bRayCtx.bestT;
      outHit.hitY = p0y + (p1y - p0y) * _bRayCtx.bestT;
      outHit.hitZ = p0z + (p1z - p0z) * _bRayCtx.bestT;
    }
    return true;
  }

  const _boaCtx = { matched: false, outHit: null };

  function onBoaPhysicalHitbox(bObb, meta) {
    if (_boaCtx.matched || !meta.physical || bObb.center.z < -16) return;
    if (!testCompoundObb(bObb)) return;
    _boaCtx.matched = true;
    const outHit = _boaCtx.outHit;
    if (outHit) {
      outHit.hit = true;
      outHit.id = meta.id;
      outHit.kind = meta.kind;
      outHit.cx = bObb.center.x;
      outHit.cy = bObb.center.y;
      outHit.cz = bObb.center.z;
    }
  }

  /**
   * Compound Arwing 8-OBB vs Mecha-Boa oriented head & 16 spine OBBs (`meta.physical`).
   */
  function intersectsBoaPhysicalPlayer(b, outHit = null) {
    if (outHit) outHit.hit = false;
    if (!b?.isSerpentine) return false;
    syncShipObb();
    _boaCtx.matched = false;
    _boaCtx.outHit = outHit;
    forEachBossHitbox(b, onBoaPhysicalHitbox);
    _boaCtx.outHit = null;
    return _boaCtx.matched;
  }

  /** Sphere vs compound Arwing OBBs test (e.g. Mecha-Boa head/coils). */
  function intersectsSpherePlayer(pos, radius) {
    syncShipObb();
    return testCompoundSphere(pos.x, pos.y, pos.z, radius);
  }

  function setShipPartActive(idOrGroup, active) {
    _shipSyncValid = false;
    return setShipCompoundPartActive(shipCompound, idOrGroup, active);
  }

  function resetShipParts() {
    _shipSyncValid = false;
    return resetShipCompoundParts(shipCompound);
  }

  function setShipHitboxParts(specs) {
    _shipSyncValid = false;
    return setShipCompoundSpecs(shipCompound, specs);
  }

  return {
    shipObb,
    shipCompound,
    shipParts: shipCompound.parts,
    syncShipObb,
    setShipPartActive,
    setShipHitboxParts,
    resetShipParts,
    getLastHitPart: () => lastHitPart,
    resolveObstacleCollision,
    intersectsEnemyBoltPlayer,
    intersectsEnemyPlayer,
    raycastPlayerBoltEnemy,
    intersectsRingPlayer,
    intersectsPlayerBoltSphere,
    raycastPlayerBoltBoss,
    intersectsBoaPhysicalPlayer,
    intersectsBossBeamPlayer,
    intersectsSpherePlayer,
  };
}
