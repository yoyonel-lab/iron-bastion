// @ts-check
import * as THREE from 'three';
import { LIFE_STATE } from '../core/arena.js';
import { clamp } from '../core/math.js';
import { BOSS_BEAM_SPEC, CORRIDOR_BOUNDS, GRING_SPEC } from '../core/worldSpecs.js';
import * as G from './geometry.js';
import { forEachBossHitbox } from './entityHitboxes.js';
import {
  HIT_ZONE_ROLE,
  forEachEnemyHitbox,
  getEnemyBroadphaseRadius,
  getEnemyHitboxProfile,
} from './enemyHitboxes.js';
import { OBSTACLE_CLASS, getObstacleClassSpec } from './sceneryHitboxSpecs.js';

/**
 * @typedef {Object} ShipHitPart
 * @property {string | null} id Last struck airframe part id.
 * @property {string | null} group Last struck structural group name.
 * @property {boolean} critical Whether the struck part belongs to the critical core.
 * @property {number} damageScale Structural damage multiplier.
 *
 * @typedef {Object} ObstacleHit
 * @property {import('./sceneryHitboxSpecs.js').ObstacleClass} obsClass
 * @property {Readonly<import('./sceneryHitboxSpecs.js').ObstacleClassSpec>} spec
 * @property {string | null} shipPartId
 * @property {string | null} shipPartGroup
 * @property {number} shipPartDamageScale
 * @property {number} dmg
 * @property {number} cx
 * @property {number} cy
 * @property {number} cz
 * @property {number} hx
 * @property {number} hy
 * @property {number} hz
 * @property {number} nx
 * @property {number} ny
 * @property {number} nz
 * @property {number} pen
 *
 * @typedef {Object} RayHit
 * @property {boolean} hit
 * @property {number} t
 * @property {number} hitX
 * @property {number} hitY
 * @property {number} hitZ
 * @property {string} [partId]
 * @property {import('./enemyHitboxes.js').HitZoneRole} [role]
 * @property {number} [damageMul]
 *
 * @typedef {Object} BossRayHit
 * @property {boolean} hit
 * @property {number} t
 * @property {number} hitX
 * @property {number} hitY
 * @property {number} hitZ
 * @property {string | null} [id]
 * @property {string | null} [kind]
 * @property {import('./enemyHitboxes.js').HitZoneRole} [role]
 * @property {object | null} [targetRef]
 *
 * @typedef {Object} BoaPhysicalHit
 * @property {boolean} hit
 * @property {string} [id]
 * @property {string} [kind]
 * @property {number} [cx]
 * @property {number} [cy]
 * @property {number} [cz]
 *
 * @typedef {Object} PhysicsKinematics
 * @property {THREE.Vector3} shipPos
 * @property {THREE.Vector3} shipPrevPos
 * @property {THREE.Vector3} shipVel
 * @property {{ s: number, u: number, v: number }} [shipLocal]
 * @property {THREE.Quaternion} currAttitudeQuat
 * @property {THREE.Quaternion} prevAttitudeQuat
 * @property {THREE.Quaternion} currRollQuat
 * @property {THREE.Quaternion} prevRollQuat
 *
 * @typedef {Object} PhysicsEngine
 * @property {import('./geometry.js').OOBBox} shipObb
 * @property {import('./geometry.js').ShipCompoundObb} shipCompound
 * @property {import('./geometry.js').ShipCompoundPart[]} shipParts
 * @property {(pos?: THREE.Vector3, att?: THREE.Quaternion, roll?: THREE.Quaternion, out?: import('./geometry.js').ShipCompoundObb) => import('./geometry.js').ShipCompoundObb} syncShipObb
 * @property {() => ShipHitPart} getLastHitPart
 * @property {(s: any, onImpact: (dmg: number, hit: ObstacleHit) => void) => boolean} resolveObstacleCollision
 * @property {(e: any) => boolean} intersectsEnemyPlayer
 * @property {(p: { prevPos: THREE.Vector3, currPos: THREE.Vector3 }, e: any, out?: RayHit | null) => boolean} raycastPlayerBoltEnemy
 * @property {(p: { prevPos: THREE.Vector3, currPos: THREE.Vector3 }, b: import('./entityHitboxes.js').BossEntity, out?: BossRayHit | null) => boolean} raycastPlayerBoltBoss
 * @property {(b: import('./entityHitboxes.js').BossEntity, out?: BoaPhysicalHit | null) => boolean} intersectsBoaPhysicalPlayer
 * @property {(orig: THREE.Vector3, target: THREE.Vector3, isSerp: boolean) => boolean} intersectsBossBeamPlayer
 * @property {(id: string, active: boolean) => boolean} setShipPartActive
 * @property {(sp: readonly import('./entityHitboxes.js').ShipHitboxPartSpec[]) => import('./geometry.js').ShipCompoundObb} setShipHitboxParts
 * @property {() => import('./geometry.js').ShipCompoundObb} resetShipParts
 * @property {(bolt: { prevPos: THREE.Vector3, currPos: THREE.Vector3 }) => boolean} intersectsEnemyBoltPlayer
 * @property {(ring: { currPos: THREE.Vector3 }) => boolean} intersectsRingPlayer
 * @property {(bolt: { prevPos: THREE.Vector3, currPos: THREE.Vector3 }, cx: number, cy: number, cz: number, r: number) => boolean} intersectsPlayerBoltSphere
 * @property {(pos: THREE.Vector3, r: number) => boolean} intersectsSpherePlayer
 */

const SWEEP_STEPS = [0.25, 0.5, 0.75, 1.0];
const MTV_SKIN = 0.05;
const BEAM_LEN = BOSS_BEAM_SPEC.length;
/** Squared displacement threshold (units^2, 5u^2) above which swept obstacle interpolation is skipped (wrap/teleport guard). */
const SWEPT_SKIP_DIST_SQ = 25;
/** Maximum per-pass MTV separation magnitude (units) along XY normal. */
const RAIL_MTV_MAX_SEP = 4.5;
/** Maximum per-pass fallback axis separation magnitude (units). */
const RAIL_AXIS_MAX_SEP = 2.6;
/** Maximum iterative separation passes per obstacle impact. */
const MAX_SEPARATION_PASSES = 3;
/** Squared enemy displacement threshold (units^2) below which continuous segment broadphase is used. */
const ENEMY_CONT_MAX_DIST_SQ = 100;
/** Squared enemy displacement threshold (units^2) above which midpoint OBB sub-step is tested. */
const ENEMY_MIDPOINT_MIN_DIST_SQ = 0.25;
/** Player bolt vs enemy OBB inflation radius (units). */
const ENEMY_RAY_RADIUS = 0.28;
/** Normalized ray-t tie-break window favoring higher-multiplier enemy hit zones. */
const ENEMY_RAY_TIE_EPS = 0.04;
/** Player bolt inflation radius against vulnerable boss weakpoints (units). */
const BOSS_WEAKPOINT_RAY_RADIUS = 0.42;
/** Player bolt inflation radius against boss armor volumes (units). */
const BOSS_ARMOR_RAY_RADIUS = 0.14;
/** Normalized ray-t tie-break window favoring vulnerable boss parts over adjacent armor. */
const BOSS_RAY_TIE_EPS = 0.008;
/** Minimum world Z coordinate (units) for physical Mecha-Boa body collision checks. */
const BOA_PHYS_MIN_Z = -16;

const segHit = (obb, a, b, r) => G.obbIntersectsSegment(obb, a.x, a.y, a.z, b.x, b.y, b.z, r);
const segT = (obb, a, b, r) => G.obbIntersectsSegmentT(obb, a.x, a.y, a.z, b.x, b.y, b.z, r);
const sphHit = (obb, p, r) => G.obbIntersectsSphere(obb, p.x, p.y, p.z, r);
const sphSeg = (a, b, p, r) => G.segmentIntersectsSphere(a.x, a.y, a.z, b.x, b.y, b.z, p.x, p.y, p.z, r);
const eq3 = (a, i, v) => v.x === a[i] && v.y === a[i + 1] && v.z === a[i + 2];
const eq4 = (a, i, q) => q.x === a[i] && q.y === a[i + 1] && q.z === a[i + 2] && q.w === a[i + 3];
const set3 = (a, i, v) => ((a[i] = v.x), (a[i + 1] = v.y), (a[i + 2] = v.z));
const set4 = (a, i, q) => ((a[i] = q.x), (a[i + 1] = q.y), (a[i + 2] = q.z), (a[i + 3] = q.w));
const makeObsHit = () => {
  const c = OBSTACLE_CLASS.HEAVY_STRUCTURE;
  /** @type {Record<string, any>} */
  const o = {
    obsClass: c,
    spec: getObstacleClassSpec(c),
    shipPartId: null,
    shipPartGroup: null,
    shipPartDamageScale: 1,
  };
  for (const k of 'dmg cx cy cz hx hy hz nx ny nz pen'.split(' ')) o[k] = 0;
  return /** @type {ObstacleHit} */ (o);
};

/**
 * Creates the zero-GC collision & raycast engine for the player Arwing compound OBB,
 * scenery obstacles, multi-zone enemies, and bosses. Scratch buffers (`_sweptHit`, `_liveHit`,
 * `_ray`, `_boa`, `lastHitPart`) make query methods non-reentrant; callers must consume outputs immediately.
 * @param {{ state: { plateauY?: number, v2Rail?: any }, kin: PhysicsKinematics, shipHitboxParts?: readonly import('./entityHitboxes.js').ShipHitboxPartSpec[] | null }} deps
 * @returns {PhysicsEngine}
 */
export function createPhysicsEngine({ state, kin, shipHitboxParts = null }) {
  const shipCompound = G.createShipCompoundObb(shipHitboxParts);
  const shipObb = shipCompound.broad;
  const _swShip = new THREE.Vector3();
  const _swObs = new THREE.Vector3();
  const _rayEnd = new THREE.Vector3();
  const _swAtt = new THREE.Quaternion();
  const _swRoll = new THREE.Quaternion();
  const _mtv = { bestScore: Infinity, minPen: 0, pen: 0, nx: 0, ny: 0, nz: 0, isEdge: false };
  const lastHitPart = { id: null, group: null, critical: false, damageScale: 1.0 };
  const _sep = { sepX: 0, sepY: 0 };
  const _sweptHit = makeObsHit();
  const _liveHit = makeObsHit();
  const _lp = new Float64Array(11);
  let _shipSyncValid = false;

  const recordHit = ({ id, group, critical, damageScale }) =>
    Object.assign(lastHitPart, { id, group, critical, damageScale });
  function syncShipObb(
    pos = kin.shipPos,
    att = kin.currAttitudeQuat,
    roll = kin.currRollQuat,
    out = shipCompound
  ) {
    if (out === shipCompound && _shipSyncValid && eq3(_lp, 0, pos) && eq4(_lp, 3, att) && eq4(_lp, 7, roll))
      return shipCompound;
    const res = G.updateShipCompoundFromQuats(out, pos, att, roll);
    if (out === shipCompound) ((_shipSyncValid = true), set3(_lp, 0, pos), set4(_lp, 3, att), set4(_lp, 7, roll));
    return res;
  }
  function testSeg(a, b, r) {
    if (!segHit(shipObb, a, b, r)) return false;
    for (const p of shipCompound.parts) if (p.active && segHit(p.obb, a, b, r)) return (recordHit(p), true);
    return false;
  }
  function testSph(pos, r) {
    if (!sphHit(shipObb, pos, r)) return false;
    for (const p of shipCompound.parts) if (p.active && sphHit(p.obb, pos, r)) return (recordHit(p), true);
    return false;
  }
  function testObb(targetObb) {
    if (!G.obbIntersectsObb(shipObb, targetObb)) return false;
    for (const p of shipCompound.parts)
      if (p.active && G.obbIntersectsObb(p.obb, targetObb)) return (recordHit(p), true);
    return false;
  }

  const _obsCtx = { hit: false, compound: null, outHit: null };
  function onObstacleHitbox(cx, cy, cz, hx, hy, hz, dmg, rotY = 0, obsClass = OBSTACLE_CLASS.HEAVY_STRUCTURE) {
    const { compound, outHit: o } = _obsCtx;
    if (!G.obbIntersectsYawBox(compound.broad, cx, cy, cz, hx, hy, hz, rotY)) return;
    for (const part of compound.parts) {
      if (!part.active || !G.obbIntersectsYawBox(part.obb, cx, cy, cz, hx, hy, hz, rotY, _mtv)) continue;
      if (_obsCtx.hit && dmg <= o.dmg && (dmg !== o.dmg || _mtv.pen <= o.pen)) continue;
      _obsCtx.hit = true;
      Object.assign(o, { dmg, obsClass, spec: getObstacleClassSpec(obsClass), cx, cy, cz, hx, hy, hz });
      Object.assign(o, { shipPartId: part.id, shipPartGroup: part.group, shipPartDamageScale: part.damageScale });
      Object.assign(o, { nx: _mtv.nx, ny: _mtv.ny, nz: _mtv.nz, pen: _mtv.pen });
      recordHit(part);
    }
  }
  function findDeepestObstacleHit(s, obsPos, compound, outHit) {
    Object.assign(_obsCtx, { hit: false, compound, outHit });
    G.forEachObstacleHitbox(s, onObstacleHitbox, obsPos);
    return _obsCtx.hit;
  }
  function computeRailSeparation(hit, obb) {
    const xyLen = Math.hypot(hit.nx, hit.ny);
    if (Math.abs(hit.nz) < 0.75 && xyLen > 0.25) {
      const s = (hit.pen + MTV_SKIN) / xyLen;
      _sep.sepX = clamp((hit.nx / xyLen) * s, -RAIL_MTV_MAX_SEP, RAIL_MTV_MAX_SEP);
      _sep.sepY = clamp((hit.ny / xyLen) * s, -RAIL_MTV_MAX_SEP, RAIL_MTV_MAX_SEP);
      return _sep;
    }
    const penX = Math.max(0, obb.half[0] + hit.hx - Math.abs(obb.center.x - hit.cx)) + MTV_SKIN;
    const penY = Math.max(0, obb.half[1] + hit.hy - Math.abs(obb.center.y - hit.cy)) + MTV_SKIN;
    if (hit.hx > hit.hy * 2 || penY <= penX)
      ((_sep.sepX = 0), (_sep.sepY = (obb.center.y >= hit.cy ? 1 : -1) * Math.min(penY, RAIL_AXIS_MAX_SEP)));
    else ((_sep.sepX = (obb.center.x >= hit.cx ? 1 : -1) * Math.min(penX, RAIL_AXIS_MAX_SEP)), (_sep.sepY = 0));
    return _sep;
  }
  function applySeparationAndRebound(sepX, sepY, reb = 1.0) {
    const rf = state.v2Rail?.frame;
    const floor = rf ? rf.floorY : state.plateauY || 0;
    const boundX = rf ? rf.halfWidth : CORRIDOR_BOUNDS.boundX;
    const minY = rf ? rf.minY : CORRIDOR_BOUNDS.minY;
    const maxY = rf ? rf.maxY : CORRIDOR_BOUNDS.maxY;
    kin.shipPos.x = clamp(kin.shipPos.x + sepX, -boundX, boundX);
    kin.shipPos.y = clamp(kin.shipPos.y + sepY, floor + minY, floor + maxY);
    if (kin.shipLocal && rf) {
      kin.shipLocal.u = kin.shipPos.x;
      kin.shipLocal.v = kin.shipPos.y - floor;
    }
    const keep = 0.45 + 0.2 * reb;
    if (Math.abs(sepX) >= Math.abs(sepY))
      kin.shipVel.x = (sepX >= 0 ? 1 : -1) * Math.max(Math.abs(kin.shipVel.x) * keep, 26 * reb);
    else kin.shipVel.y = (sepY >= 0 ? 1 : -1) * Math.max(Math.abs(kin.shipVel.y) * keep, 18 * reb);
  }
  function applyObstacleDynamicReaction(s, hit) {
    const mode = hit.spec?.dynamicReaction;
    if (!mode || mode === 'static') return;
    const pushX = s.currPos.x >= kin.shipPos.x ? 1 : -1;
    if (s.baseX === undefined) s.baseX = s.currPos.x;
    s.physActive = true;
    if (mode === 'buoyant_push') {
      s.physVelX = clamp((s.physVelX || 0) + pushX * 11.5, -16, 16);
      s.physTiltZ = clamp((s.physTiltZ || 0) - pushX * 0.26, -0.42, 0.42);
      s.physTiltX = clamp((s.physTiltX || 0) - 0.14, -0.3, 0.3);
      return;
    }
    const amp = hit.obsClass === OBSTACLE_CLASS.FOLIAGE_CANOPY ? 0.14 : 0.1;
    s.physTiltZ = clamp((s.physTiltZ || 0) - pushX * amp, -0.24, 0.24);
    s.physTiltX = clamp((s.physTiltX || 0) - amp * 0.75, -0.2, 0.2);
  }
  function detectSweptObstacleHit(s, sweptHit) {
    if (
      s.prevPos.distanceToSquared(s.currPos) >= SWEPT_SKIP_DIST_SQ ||
      kin.shipPrevPos.distanceToSquared(kin.shipPos) >= SWEPT_SKIP_DIST_SQ
    )
      return (syncShipObb(), findDeepestObstacleHit(s, s.currPos, shipCompound, sweptHit));
    for (const t of SWEEP_STEPS) {
      _swShip.lerpVectors(kin.shipPrevPos, kin.shipPos, t);
      _swObs.lerpVectors(s.prevPos, s.currPos, t);
      _swAtt.slerpQuaternions(kin.prevAttitudeQuat, kin.currAttitudeQuat, t);
      _swRoll.slerpQuaternions(kin.prevRollQuat, kin.currRollQuat, t);
      syncShipObb(_swShip, _swAtt, _swRoll, shipCompound);
      if (findDeepestObstacleHit(s, _swObs, shipCompound, sweptHit)) return true;
    }
    return false;
  }
  function resolveObstacleCollision(s, onImpact) {
    if (!detectSweptObstacleHit(s, _sweptHit)) return false;
    onImpact(_sweptHit.dmg, _sweptHit);
    applyObstacleDynamicReaction(s, _sweptHit);
    let resolved = false;
    for (let pass = 0; pass < MAX_SEPARATION_PASSES; pass++) {
      syncShipObb();
      if (!findDeepestObstacleHit(s, s.currPos, shipCompound, _liveHit)) break;
      resolved = true;
      const { sepX, sepY } = computeRailSeparation(_liveHit, shipObb);
      applySeparationAndRebound(sepX, sepY, _liveHit.spec.reboundScale);
    }
    if (!resolved) {
      const { sepX, sepY } = computeRailSeparation(_sweptHit, shipObb);
      applySeparationAndRebound(sepX, sepY, _sweptHit.spec.reboundScale);
    }
    return (syncShipObb(), true);
  }
  function intersectsEnemyPlayer(e) {
    if (e?.dying || e?.lifeState === LIFE_STATE.DYING) return false;
    syncShipObb();
    const { prevPos: a, currPos: b } = e;
    const moveSq = a ? a.distanceToSquared(b) : 0;
    const cont = Boolean(a) && moveSq < ENEMY_CONT_MAX_DIST_SQ;
    if (!getEnemyHitboxProfile(e)) return cont ? testSeg(a, b, e.radius) : testSph(b, e.radius);
    const r = getEnemyBroadphaseRadius(e);
    if (!(cont ? segHit(shipObb, a, b, r) : sphHit(shipObb, b, r))) return false;
    if (forEachEnemyHitbox(e, testObb, b, e.currQuat)) return true;
    return (
      cont &&
      moveSq > ENEMY_MIDPOINT_MIN_DIST_SQ &&
      forEachEnemyHitbox(e, testObb, _swObs.addVectors(a, b).multiplyScalar(0.5), e.currQuat)
    );
  }
  const writeHit = (o, { prevPos: a, currPos: b }, t, extra) => {
    Object.assign(o, {
      hit: true,
      t,
      hitX: a.x + (b.x - a.x) * t,
      hitY: a.y + (b.y - a.y) * t,
      hitZ: a.z + (b.z - a.z) * t,
    });
    Object.assign(o, extra);
  };
  const _ray = { p0: null, p1: null, b: null, bestT: Infinity, best: null, bestVuln: false };
  const _bossBest = { id: null, kind: null, role: HIT_ZONE_ROLE.ARMOR, targetRef: null };
  const resetRay = (p, b = null) =>
    Object.assign(_ray, { p0: p.prevPos, p1: p.currPos, b, bestT: Infinity, best: null, bestVuln: false });
  function onEnemyRay(obb, part) {
    const t = segT(obb, _ray.p0, _ray.p1, ENEMY_RAY_RADIUS);
    if (
      t >= 0 &&
      (t < _ray.bestT - ENEMY_RAY_TIE_EPS ||
        (Math.abs(t - _ray.bestT) <= ENEMY_RAY_TIE_EPS && (!_ray.best || part.damageMul > _ray.best.damageMul)))
    )
      ((_ray.bestT = t), (_ray.best = part));
    return false;
  }
  function raycastPlayerBoltEnemy(p, e, out = null) {
    if (out) out.hit = false;
    if (e?.dying || e?.lifeState === LIFE_STATE.DYING) return false;
    const m = G.COMBAT_HITBOX.playerBoltEnemyMargin;
    if (!sphSeg(p.prevPos, p.currPos, e.currPos, getEnemyBroadphaseRadius(e) + m)) return false;
    if (!getEnemyHitboxProfile(e)) {
      if (!sphSeg(p.prevPos, p.currPos, e.currPos, e.radius + m)) return false;
      if (out) writeHit(out, p, 1, { partId: 'body', role: HIT_ZONE_ROLE.BODY, damageMul: 1.0 });
      return true;
    }
    resetRay(p);
    forEachEnemyHitbox(e, onEnemyRay);
    if (!_ray.best) return false;
    if (out)
      writeHit(out, p, _ray.bestT, { partId: _ray.best.id, role: _ray.best.role, damageMul: _ray.best.damageMul });
    return true;
  }
  function intersectsBossBeamPlayer(orig, target, isSerp) {
    syncShipObb();
    if (_rayEnd.copy(target).sub(orig).lengthSq() < 1e-8) return false;
    _rayEnd.normalize().multiplyScalar(BEAM_LEN).add(orig);
    return testSeg(
      orig,
      _rayEnd,
      isSerp ? G.COMBAT_HITBOX.beamRadiusSerpentine : G.COMBAT_HITBOX.beamRadiusStandard
    );
  }
  function onBossRay(obb, meta) {
    if (meta.kind === 'core' && _ray.b.subPhase !== 'B') return false;
    const vuln = meta.role !== HIT_ZONE_ROLE.ARMOR;
    const t = segT(obb, _ray.p0, _ray.p1, vuln ? BOSS_WEAKPOINT_RAY_RADIUS : BOSS_ARMOR_RAY_RADIUS);
    if (
      t >= 0 &&
      (t < _ray.bestT - BOSS_RAY_TIE_EPS ||
        (Math.abs(t - _ray.bestT) <= BOSS_RAY_TIE_EPS && vuln && !_ray.bestVuln))
    ) {
      ((_ray.bestT = t), (_ray.best = _bossBest), (_ray.bestVuln = vuln));
      Object.assign(_bossBest, { id: meta.id, kind: meta.kind, role: meta.role, targetRef: meta.targetRef });
    }
    return false;
  }
  function raycastPlayerBoltBoss(p, b, out = null) {
    if (out) out.hit = false;
    if (!b?.root) return false;
    resetRay(p, b);
    forEachBossHitbox(b, onBossRay);
    _ray.b = null;
    if (!_ray.best) return false;
    if (out) writeHit(out, p, _ray.bestT, _bossBest);
    return true;
  }
  const _boa = { matched: false, out: null };
  function onBoaPhys(obb, meta) {
    if (_boa.matched || !meta.physical || obb.center.z < BOA_PHYS_MIN_Z || !testObb(obb)) return;
    _boa.matched = true;
    const { x: cx, y: cy, z: cz } = obb.center;
    if (_boa.out) Object.assign(_boa.out, { hit: true, id: meta.id, kind: meta.kind, cx, cy, cz });
  }
  function intersectsBoaPhysicalPlayer(b, out = null) {
    if (out) out.hit = false;
    if (!b?.isSerpentine) return false;
    syncShipObb();
    Object.assign(_boa, { matched: false, out });
    forEachBossHitbox(b, onBoaPhys);
    return ((_boa.out = null), _boa.matched);
  }
  return Object.assign(
    { shipObb, shipCompound, shipParts: shipCompound.parts, syncShipObb, getLastHitPart: () => lastHitPart },
    { resolveObstacleCollision, intersectsEnemyPlayer, raycastPlayerBoltEnemy, raycastPlayerBoltBoss },
    { intersectsBoaPhysicalPlayer, intersectsBossBeamPlayer },
    {
      setShipPartActive: (id, a) => ((_shipSyncValid = false), G.setShipCompoundPartActive(shipCompound, id, a)),
      setShipHitboxParts: (sp) => ((_shipSyncValid = false), G.setShipCompoundSpecs(shipCompound, sp)),
      resetShipParts: () => ((_shipSyncValid = false), G.resetShipCompoundParts(shipCompound)),
      intersectsEnemyBoltPlayer: ({ prevPos: a, currPos: b }) => (
        syncShipObb(),
        testSeg(a, b, G.COMBAT_HITBOX.enemyBoltRadius)
      ),
      intersectsRingPlayer: ({ currPos: p }) => (
        syncShipObb(),
        Math.abs(p.z - shipObb.center.z) <= shipObb.half[2] + GRING_SPEC.halfZ &&
          sphHit(shipObb, p, G.COMBAT_HITBOX.ringCollectRadius)
      ),
      intersectsPlayerBoltSphere: ({ prevPos: a, currPos: b }, cx, cy, cz, r) =>
        G.segmentIntersectsSphere(a.x, a.y, a.z, b.x, b.y, b.z, cx, cy, cz, r),
      intersectsSpherePlayer: (pos, r) => (syncShipObb(), testSph(pos, r)),
    }
  );
}
