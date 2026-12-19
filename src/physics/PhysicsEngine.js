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

const SWEEP_STEPS = [0.25, 0.5, 0.75, 1.0];
const MTV_SKIN = 0.05;
const BEAM_LEN = BOSS_BEAM_SPEC.length;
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
  const o = {
    obsClass: c,
    spec: getObstacleClassSpec(c),
    shipPartId: null,
    shipPartGroup: null,
    shipPartDamageScale: 1,
  };
  for (const k of 'dmg cx cy cz hx hy hz nx ny nz pen'.split(' ')) o[k] = 0;
  return o;
};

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
      _sep.sepX = clamp((hit.nx / xyLen) * s, -4.5, 4.5);
      _sep.sepY = clamp((hit.ny / xyLen) * s, -4.5, 4.5);
      return _sep;
    }
    const penX = Math.max(0, obb.half[0] + hit.hx - Math.abs(obb.center.x - hit.cx)) + MTV_SKIN;
    const penY = Math.max(0, obb.half[1] + hit.hy - Math.abs(obb.center.y - hit.cy)) + MTV_SKIN;
    if (hit.hx > hit.hy * 2 || penY <= penX)
      ((_sep.sepX = 0), (_sep.sepY = (obb.center.y >= hit.cy ? 1 : -1) * Math.min(penY, 2.6)));
    else ((_sep.sepX = (obb.center.x >= hit.cx ? 1 : -1) * Math.min(penX, 2.6)), (_sep.sepY = 0));
    return _sep;
  }
  function applySeparationAndRebound(sepX, sepY, reb = 1.0) {
    const floor = state.plateauY || 0;
    kin.shipPos.x = clamp(kin.shipPos.x + sepX, -CORRIDOR_BOUNDS.boundX, CORRIDOR_BOUNDS.boundX);
    kin.shipPos.y = clamp(kin.shipPos.y + sepY, floor + CORRIDOR_BOUNDS.minY, floor + CORRIDOR_BOUNDS.maxY);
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
    if (s.prevPos.distanceToSquared(s.currPos) >= 25 || kin.shipPrevPos.distanceToSquared(kin.shipPos) >= 25)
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
    for (let pass = 0; pass < 3; pass++) {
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
    const cont = Boolean(a) && moveSq < 100;
    if (!getEnemyHitboxProfile(e)) return cont ? testSeg(a, b, e.radius) : testSph(b, e.radius);
    const r = getEnemyBroadphaseRadius(e);
    if (!(cont ? segHit(shipObb, a, b, r) : sphHit(shipObb, b, r))) return false;
    if (forEachEnemyHitbox(e, testObb, b, e.currQuat)) return true;
    return (
      cont &&
      moveSq > 0.25 &&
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
    const t = segT(obb, _ray.p0, _ray.p1, 0.28);
    if (
      t >= 0 &&
      (t < _ray.bestT - 0.04 ||
        (Math.abs(t - _ray.bestT) <= 0.04 && (!_ray.best || part.damageMul > _ray.best.damageMul)))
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
    const t = segT(obb, _ray.p0, _ray.p1, vuln ? 0.42 : 0.14);
    if (t >= 0 && (t < _ray.bestT - 0.008 || (Math.abs(t - _ray.bestT) <= 0.008 && vuln && !_ray.bestVuln))) {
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
    if (_boa.matched || !meta.physical || obb.center.z < -16 || !testObb(obb)) return;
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
