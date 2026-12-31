// @ts-check
import * as THREE from 'three';
import { FIXED_DT, clamp, lerp } from '../core/math.js';
import { resolveWaterFloorY } from '../core/altitudeContract.js';
import { sampleWaterSwell } from '../core/waterSurface.js';
import { computeEnemyWingFlap } from '../physics/enemyHitboxes.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { SESSION_STATE } from '../core/sessionFsm.js';
import { CAMERA_LIMITS } from '../core/cameraSpecs.js';
import {
  EXTENDED_SCENERY_MIN_Z,
  EXTENDED_SCENERY_MAX_Z,
  DEBUG_THIRD_CAM_MAX_Z,
  computeRingProximity,
} from '../core/worldSpecs.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import { computeBossIngress, computeEnemyIngress, computeRingIngress } from './spawnIngress.js';
import { applyRingInfusionToShip, updateArwingVisuals, updateSpeedLines } from './arwingVisuals.js';

const [_wfPos, _wfScale, _pyroPos] = Array.from({ length: 3 }, () => new THREE.Vector3());
const _xAxis = new THREE.Vector3(1, 0, 0);
const _photoRollAxis = new THREE.Vector3(0, 0, 1);
const _swellEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const [_ingressQuat, _swellQuat, _wfQuat, _photoRollQuat] = [0, 0, 0, 0].map(() => new THREE.Quaternion());
const PHOTO_DEG_TO_RAD = Math.PI / 180;
const _wfMat4 = new THREE.Matrix4();
const _ingress = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
const _swell = { dx: 0, dy: 0, dz: 0, slopeX: 0, slopeZ: 0, crest: 0 };
const _waterCtx = { scrollZ: 0, biomeMix: 0, jungleMix: 0, swellTime: 0, swellHeight: 1.0 };
const SURFACE_CRAFT_KINDS = new Set(['skimmer', 'crawler', 'piranha']);

/**
 * Computes world matrices once for a static subtree and disables per-frame `matrixWorldAutoUpdate` traversal.
 * @param {THREE.Object3D | null | undefined} root Subtree root object.
 * @returns {void}
 */
export function freezeStaticSubtree(root) {
  if (!root) return;
  markStaticSubtreeDirty(root);
  root.matrixWorldAutoUpdate = false;
}

/**
 * Marks a frozen static subtree dirty and immediately recomputes its world matrices.
 * @param {THREE.Object3D | null | undefined} root Subtree root object.
 * @returns {void}
 */
export function markStaticSubtreeDirty(root) {
  if (!root) return;
  const prev = root.matrixWorldAutoUpdate;
  root.matrixWorldAutoUpdate = true;
  root.matrixWorldNeedsUpdate = true;
  try {
    root.updateMatrixWorld?.(true);
  } finally {
    root.matrixWorldAutoUpdate = prev;
  }
}

const addLerpOff = (p, a, b, t) => {
  if (a && b) p.set(p.x + lerp(a.x, b.x, t), p.y + lerp(a.y, b.y, t), p.z + lerp(a.z, b.z, t));
};
const sampleSwell = (x, z, t, c) =>
  sampleWaterSwell(
    x,
    z - (c?.scrollZ ?? 0),
    c?.swellTime ?? t,
    c?.biomeMix ?? 0,
    c?.jungleMix ?? 0,
    z,
    _swell,
    c?.swellHeight ?? 1.0
  );

/**
 * Advances waterfall shader `uTime` and instanced mist puff billboard transforms in place (0-GC).
 * @param {Record<string, any>} ud - Waterfall mesh/backdrop `userData`.
 * @param {number} t - Live visual clock in s.
 * @returns {void}
 */
export function updateWaterfallVisuals(ud, t) {
  if (ud.waterfallMat) ud.waterfallMat.uniforms.uTime.value = t;
  if (ud.mistMat?.uniforms?.uTime) {
    ud.mistMat.uniforms.uTime.value = t;
    return;
  }
  if (!ud.mistInst || !ud.mistSpecs) return;
  for (let i = 0; i < ud.mistSpecs.length; i++) {
    const sp = ud.mistSpecs[i];
    const s = (sp.scale || 1) * (0.88 + Math.sin(t * 2.1 + i * 1.15) * 0.22);
    _wfPos.set(sp.x + Math.cos(t * 0.9 + i * 1.3) * 0.55, sp.y + Math.sin(t * 1.7 + i * 0.95) * 0.65, sp.z);
    ud.mistInst.setMatrixAt(i, _wfMat4.compose(_wfPos, _wfQuat, _wfScale.set(s * 1.35, s * 0.72, s * 1.15)));
  }
  ud.mistInst.instanceMatrix.needsUpdate = true;
}

/**
 * Emits unified pyro flames, smoke trails, and sparks for an oil-rig flare stack when within visible corridor Z.
 * Hides legacy mesh flare/puff stand-ins while delegating to `arenas` continuous pyro pools.
 * @param {Record<string, any>} s - Scenery slot object (`mesh`, `kind`, etc.).
 * @param {number} t - Live visual clock in s.
 * @param {Record<string, any> | null | undefined} arenas - Arena pools providing `pushPyroFlame`/`emitPyroSmoke`/`emitPyroSparks`.
 * @param {number} dt - Render delta time in s.
 * @param {boolean} frozen - `true` when simulation is paused/frozen (suppresses new smoke/spark emissions).
 * @returns {void}
 */
function emitOilRigPyro(s, t, arenas, dt, frozen) {
  const ud = s.mesh.userData;
  const sc = s.mesh.scale.x || 1;
  if (ud.flareFlame) ud.flareFlame.visible = false;
  if (ud.puffs?.[0]?.parent) ud.puffs[0].parent.visible = false;
  if (!arenas?.pushPyroFlame || !ud.flareFlame || s.mesh.position.z < -260 || s.mesh.position.z > 34) return;
  s.mesh.updateMatrix();
  _pyroPos.copy(ud.flareFlame.position).applyMatrix4(s.mesh.matrix);
  _pyroPos.y -= 1.85 * sc;
  arenas.pushPyroFlame(_pyroPos, {
    width: 1.85 * sc,
    height: 4.8 * sc,
    phase: t + s.mesh.position.x * 0.13,
    intensity: 1.05,
    tiltX: 0.75 * sc,
    tiltZ: 0.3 * sc,
    heatTint: 0.92,
    alphaMul: 0.92,
  });
  if (frozen || dt <= 0 || (ud._pyroSmokeAcc = (ud._pyroSmokeAcc || 0) + dt) < 0.085) return;
  ud._pyroSmokeAcc = 0;
  _pyroPos.y += 2.15 * sc;
  arenas.emitPyroSmoke?.(_pyroPos, {
    size: 1.45 * sc,
    growRate: 1.85,
    life: 1.55,
    heat: 0.14,
    alphaMul: 0.62,
    vx: 2.2,
    vy: 5.4,
    spread: 0.85,
    jitter: 0.32 * sc,
    scrollMul: 0.94,
  });
  arenas.emitPyroSparks?.(_pyroPos, 1, {
    speed: 6.5,
    upward: 9.5,
    life: 0.45,
    length: 0.38,
    width: 0.075,
    jitter: 0.35 * sc,
    hot: true,
  });
}

/**
 * Updates oil-rig beacon strobe visibility and flare VFX (delegates to `emitOilRigPyro` when unified pyro is active).
 * @param {Record<string, any>} s - Scenery slot object.
 * @param {number} t - Live visual clock in s.
 * @param {Record<string, any> | null | undefined} arenas
 * @param {number} dt - Render delta time in s.
 * @param {boolean} frozen
 * @returns {void}
 */
function updateOilRigVisuals(s, t, arenas, dt, frozen) {
  const ud = s.mesh.userData;
  ud.strobe.visible = Math.sin(t * 4.5 + s.mesh.position.x) > 0.35;
  if (arenas?.pushPyroFlame) return emitOilRigPyro(s, t, arenas, dt, frozen);
  const fk = 0.82 + Math.sin(t * 27 + s.mesh.position.x) * 0.24 + Math.cos(t * 43) * 0.14;
  ud.flareFlame.scale.set(0.9 + fk * 0.2, fk * 1.18, 0.9 + fk * 0.2);
  for (let i = 0; i < ud.puffs.length; i++) {
    const cyc = (t * 0.45 + i * 0.25) % 1;
    [ud.puffs[i].position.y, ud.puffs[i].position.x] = [cyc * 9.0, cyc * 3.8];
    ud.puffs[i].scale.setScalar(0.8 + cyc * 1.4);
  }
}

/**
 * Applies ocean/river swell heave & slope tilt (or gentle jungle river bobbing when `jungleMix >= 0.999`) to a raft prop.
 * @param {Record<string, any>} s - Raft scenery slot object.
 * @param {number} t - Live visual clock in s.
 * @param {{ scrollZ: number, biomeMix: number, jungleMix: number, swellTime: number, swellHeight: number } | null | undefined} wCtx
 * @returns {void}
 */
function animateRaftBuoyancy(s, t, wCtx) {
  if ((wCtx?.jungleMix ?? 0) < 0.999) {
    sampleSwell(s.mesh.position.x, s.mesh.position.z, t, wCtx);
    s.mesh.position.y += _swell.dy * 0.9;
    s.mesh.rotation.x = clamp(-_swell.slopeZ * 0.55, -0.26, 0.26) + (s.physTiltX || 0);
    return void (s.mesh.rotation.z = clamp(_swell.slopeX * 0.55, -0.26, 0.26) + (s.physTiltZ || 0));
  }
  s.mesh.position.y += Math.sin(t * 2.5 + s.currPos.x) * 0.14;
  s.mesh.rotation.x = s.physTiltX || 0;
  s.mesh.rotation.z = Math.sin(t * 1.9 + s.currPos.z * 0.05) * 0.055 + (s.physTiltZ || 0);
}

/**
 * Dispatches per-frame visual animation for an individual scenery prop (`oilrig`, `bastion`, `waterfall`, `raft`, or tilted physics prop).
 * @param {Record<string, any>} s - Scenery slot object.
 * @param {number} t - Live visual clock in s.
 * @param {Record<string, any> | null | undefined} arenas
 * @param {number} dt - Render delta time in s.
 * @param {boolean} frozen
 * @param {{ scrollZ: number, biomeMix: number, jungleMix: number, swellTime: number, swellHeight: number } | null | undefined} wCtx
 * @returns {void}
 */
function animateSceneryProp(s, t, arenas, dt, frozen, wCtx) {
  const lod0Vis = s.mesh.userData?.lod0Root ? s.mesh.userData.lod0Root.visible : true;
  if (s.kind === 'oilrig' && lod0Vis) updateOilRigVisuals(s, t, arenas, dt, frozen);
  else if (s.kind === 'bastion' && lod0Vis) s.mesh.userData.radarDish.rotation.y = t * 1.3;
  else if (s.kind === 'waterfall') {
    if (!s.mesh.userData?._farCulled) updateWaterfallVisuals(s.mesh.userData, t);
  } else if (s.kind === 'raft') animateRaftBuoyancy(s, t, wCtx);
  else if (s.physActive) [s.mesh.rotation.x, s.mesh.rotation.z] = [s.physTiltX || 0, s.physTiltZ || 0];
  else if (s.mesh.rotation.x !== 0 || s.mesh.rotation.z !== 0) s.mesh.rotation.x = s.mesh.rotation.z = 0;
}

function updateGorgeBackdropVisuals(gorge, bd) {
  if (!gorge) return;
  gorge.visible = true;
  const p = bd?.visible ? clamp((bd.position.z + 436) / 288, 0, 1) : 0;
  const s = p * p * (3 - 2 * p);
  const gz = lerp(-252, -148, s);
  const gs = lerp(1.32, 1.0, s);
  if (gorge.position.z === gz && gorge.scale.x === gs) return;
  gorge.position.set(0, 0, gz);
  gorge.scale.set(gs, gs, 1);
  gorge.updateMatrix();
  markStaticSubtreeDirty(gorge);
}

function syncV2RailPropYaw(s, alpha) {
  const pYaw = s.prevRailYaw ?? s.currRailYaw ?? 0;
  const dYaw = (s.currRailYaw ?? 0) - pYaw;
  const nextRotY = (s.railBaseRotY || 0) + pYaw + Math.atan2(Math.sin(dYaw), Math.cos(dYaw)) * alpha;
  if (Math.abs(nextRotY - s.mesh.rotation.y) > 1e-4) s.mesh.rotation.y = nextRotY;
}

/**
 * Interpolates active scenery positions (`prevPos` -> `currPos`), animates visible props and boss backdrops,
 * and synchronizes instanced scenery matrices for the active camera and phase.
 * @param {any[] & { bossBackdrop?: any, gorgeBackdrop?: any, syncInstances?: (opts: any) => void }} list
 * @param {number} alpha - Sub-tick interpolation factor in `[0, 1]`.
 * @param {number} t - Live visual clock in s.
 * @param {THREE.Camera} cam
 * @param {(import('../core/types.js').SimState & Record<string, any>) | null | undefined} state
 * @param {Record<string, any> | null | undefined} arenas
 * @param {number} dt - Render delta time in s.
 * @param {boolean} frozen
 * @param {{ scrollZ: number, biomeMix: number, jungleMix: number, swellTime: number, swellHeight: number }} wCtx
 * @returns {void}
 */
export function updateSceneryVisuals(list, alpha, t, cam, state, arenas, dt, frozen, wCtx) {
  const [phase, scrolling, thirdCam] = [
    state?.fsm?.activePhase ?? 1,
    Boolean(state?.bossApproachActive),
    Boolean(state?.debugThirdCamActive),
  ];
  const maxZ = thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z;
  for (const s of list) {
    if (s.approachCleared || s.v2Culled) {
      s.mesh.matrixWorldAutoUpdate = false;
      continue;
    }
    const inExt =
      (phase === 1 || scrolling) &&
      s.kind !== 'waterfall' &&
      s.currPos.z > EXTENDED_SCENERY_MIN_Z &&
      s.currPos.z < maxZ;
    const active = Boolean(s.mesh.visible || inExt);
    s.mesh.matrixWorldAutoUpdate = active;
    if (!active) continue;
    s.mesh.position.lerpVectors(s.prevPos, s.currPos, alpha);
    if (s._v2RailInit) syncV2RailPropYaw(s, alpha);
    animateSceneryProp(s, t, arenas, dt, frozen, wCtx);
  }
  const bd = list.bossBackdrop;
  if (bd?.visible) {
    if (scrolling && bd.userData.currZ !== undefined)
      bd.position.z = lerp(bd.userData.prevZ ?? bd.userData.currZ, bd.userData.currZ, alpha);
    if (bd.userData._syncedZ !== bd.position.z || bd.userData._syncedY !== bd.position.y) {
      markStaticSubtreeDirty(bd);
      bd.userData._syncedZ = bd.position.z;
      bd.userData._syncedY = bd.position.y;
    }
    updateWaterfallVisuals(bd.userData, t);
  }
  updateGorgeBackdropVisuals(list.gorgeBackdrop, bd);
  list.syncInstances?.({ camera: cam, phase, scrolling, thirdCam });
}

function animateAmazonEnemy(e, t, alpha = 1) {
  const a = e.mesh.userData?.anim;
  if (!a) return;
  if (a.type === 'bird') {
    const f =
      e.wingFlap !== undefined
        ? lerp(e.prevWingFlap ?? e.wingFlap, e.wingFlap, alpha)
        : computeEnemyWingFlap(e, t);
    [e.renderWingFlap, a.wingL.rotation.z, a.wingR.rotation.z] = [f, -f, f];
  } else if (a.type === 'caiman') {
    a.jawPivot.rotation.x = -(e.caimanJaw ?? 0.14 + Math.max(0, Math.sin(t * 5.2 + e.patternOffset)) * 0.34);
  } else if (a.type === 'spider') {
    const l = e.spiderLift !== undefined ? lerp(e.prevSpiderLift ?? e.spiderLift, e.spiderLift, alpha) : 0;
    [a.coreSpinner.rotation.y, e.renderSpiderLift, a.legsPivot.position.y, a.legsPivot.rotation.x] = [
      t * 3.6 + e.patternOffset,
      l,
      l * -0.26,
      l * 0.24,
    ];
  } else if (a.type === 'gunship') [a.rotorL.rotation.z, a.rotorR.rotation.z] = [t * 18.0, -t * 18.0];
}

function applyEnemyRenderPose(e, alpha, t, wCtx, syncEnemyDamageVisuals) {
  if (syncEnemyDamageVisuals && (e.dmgVisualDirty || e.hitFlash > 0 || e._hadHitFlash)) syncEnemyDamageVisuals(e);
  e.mesh.position.lerpVectors(e.prevPos, e.currPos, alpha);
  e.mesh.quaternion.slerpQuaternions(e.prevQuat, e.currQuat, alpha);
  computeEnemyIngress(
    e,
    e.age !== undefined ? Math.max(0, e.age - (1 - alpha) * FIXED_DT) : 0,
    e.mesh.position.z,
    _ingress
  );
  if (_ingress.active) {
    e.mesh.position.set(
      e.mesh.position.x + _ingress.dx,
      e.mesh.position.y + _ingress.dy,
      e.mesh.position.z + _ingress.dz
    );
    if (_ingress.pitch !== 0) e.mesh.quaternion.multiply(_ingressQuat.setFromAxisAngle(_xAxis, _ingress.pitch));
  } else if (wCtx && wCtx.jungleMix < 0.999 && SURFACE_CRAFT_KINDS.has(e.kind)) {
    sampleSwell(e.mesh.position.x, e.mesh.position.z, t, wCtx);
    e.mesh.position.y += _swell.dy * 0.85;
    _swellEuler.set(clamp(-_swell.slopeZ * 0.42, -0.22, 0.22), 0, clamp(_swell.slopeX * 0.42, -0.22, 0.22));
    e.mesh.quaternion.multiply(_swellQuat.setFromEuler(_swellEuler));
  }
  e.mesh.scale.setScalar(
    (e.baseScale || 1) * _ingress.scaleMul * (e.hitFlash > 0 ? 1 + (e.hitFlash / 0.09) * 0.14 : 1)
  );
  animateAmazonEnemy(e, t, alpha);
}

function interpolateArenas(
  arenas,
  alpha,
  t,
  shipPos,
  cam,
  waterY,
  preset,
  smokeB,
  smokeO,
  wCtx,
  syncEnemyDamageVisuals,
  updateGRingAnimations
) {
  for (const pool of arenas.enemyPoolList)
    for (let i = 0; i < pool.activeCount; i++)
      applyEnemyRenderPose(pool.slots[pool.activeIndices[i]], alpha, t, wCtx, syncEnemyDamageVisuals);
  const pPool = arenas.projectilePool;
  for (let i = 0; i < pPool.activeCount; i++) {
    const p = pPool.slots[pPool.activeIndices[i]];
    p.mesh.position.lerpVectors(p.prevPos, p.currPos, alpha);
  }
  arenas.syncProjectileInstances?.();
  arenas.syncFireballInstances?.(cam, waterY, preset, smokeB, smokeO);
  updateGRingAnimations?.(t);
  for (const pool of arenas.ringPoolList) {
    for (let i = 0; i < pool.activeCount; i++) {
      const r = pool.slots[pool.activeIndices[i]];
      r.mesh.position.lerpVectors(r.prevPos, r.currPos, alpha);
      computeRingIngress(
        r,
        r.age !== undefined ? Math.max(0, r.age - (1 - alpha) * FIXED_DT) : 0,
        r.mesh.position.z,
        _ingress
      );
      if (_ingress.active) r.mesh.position.z += _ingress.dz;
      r.mesh.scale?.setScalar?.(_ingress.scaleMul);
      r.mesh.userData?.setProximity?.(computeRingProximity(r.mesh.position, shipPos));
    }
  }
  const dPool = arenas.debrisPool;
  for (let i = 0; dPool && i < dPool.activeCount; i++) {
    const d = dPool.slots[dPool.activeIndices[i]];
    d.mesh.position.lerpVectors(d.prevPos, d.currPos, alpha);
    d.mesh.quaternion.slerpQuaternions(d.prevQuat, d.currQuat, alpha);
    d.mesh.scale.setScalar(d.scale || 1);
  }
}

function syncSingleBossIngress(b, key, revealing, revealT) {
  if (!b?.root) return;
  const ud = b.root.userData;
  if (!ud.baseRootPos) ud.baseRootPos = { x: b.root.position.x, y: b.root.position.y, z: b.root.position.z };
  const base = ud.baseRootPos;
  if (revealing && b.root.visible) {
    computeBossIngress(key, revealT, _ingress);
    if (_ingress.active)
      return void (
        b.root.position.set(base.x + _ingress.dx, base.y + _ingress.dy, base.z + _ingress.dz),
        (ud._ingressApplied = true)
      );
  }
  if (ud._ingressApplied) {
    b.root.position.set(base.x, base.y, base.z);
    ud._ingressApplied = false;
  }
}

/**
 * Restores boss `root.position` offsets mutated during boss-reveal ingress or anchored approach interpolation.
 * Called on reset/seek or before clean state capture so simulation positions remain unpolluted.
 * @param {any} [boss=null]
 * @param {any} [canyonBoss=null]
 * @param {any} [boaBoss=null]
 * @returns {void}
 */
export function restoreBossIngressVisuals(boss = null, canyonBoss = null, boaBoss = null) {
  for (const b of [boss, canyonBoss, boaBoss]) {
    const ud = b?.root?.userData;
    if (!ud) continue;
    if (ud._ingressApplied && ud.baseRootPos) {
      b.root.position.set(ud.baseRootPos.x, ud.baseRootPos.y, ud.baseRootPos.z);
      ud._ingressApplied = false;
    }
    if (ud._anchoredInterpApplied && b.currRootZ !== undefined) {
      b.root.position.z = b.currRootZ;
      ud._anchoredInterpApplied = false;
    }
  }
}

function emitGeneratorPyro(gen, gi, t, dt, frozen, arenas) {
  if (gen.alive || !gen.group) return;
  gen.group.getWorldPosition(_pyroPos);
  arenas.pushPyroFlame(_pyroPos, {
    width: 1.65,
    height: 4.2,
    phase: t + gi * 1.7,
    intensity: 1.12,
    tiltX: 0.4,
    tiltZ: 0.8,
    heatTint: 1.0,
    alphaMul: 0.9,
  });
  if (frozen || dt <= 0 || (gen._pyroAcc = (gen._pyroAcc || 0) + dt) < 0.18) return;
  gen._pyroAcc = 0;
  _pyroPos.y += 2.2;
  arenas.emitPyroSmoke?.(_pyroPos, {
    size: 1.55,
    growRate: 2.0,
    life: 1.45,
    heat: 0.34,
    alphaMul: 0.72,
    vy: 4.2,
    spread: 2.0,
  });
  arenas.emitPyroSparks?.(_pyroPos, 3, { speed: 14, upward: 11, life: 0.55, length: 0.6, width: 0.1, hot: true });
}

function syncCameraFocal(cam, nextFocal) {
  const [prev, prevAsp] = [cam.userData?._appliedFocal, cam.userData?._appliedAspect];
  const sameAsp = prevAsp === undefined || Math.abs(cam.aspect - prevAsp) <= 1e-4;
  if (prev !== undefined && sameAsp && Math.abs(nextFocal - prev) <= CAMERA_LIMITS.focalUpdateEps) return;
  cam.setFocalLength(nextFocal);
  if (cam.userData) Object.assign(cam.userData, { _appliedFocal: nextFocal, _appliedAspect: cam.aspect });
}

function interpolateApproachBoss(b, on, alpha) {
  if (!b?.root || !on || !b.root.visible || b.currRootZ === undefined) return;
  b.root.position.z = lerp(b.prevRootZ ?? b.currRootZ, b.currRootZ, alpha);
  b.root.userData._anchoredInterpApplied = true;
}

function syncBossesAndPyro(state, renderFloorY, alpha, t, dt, frozen, arenas, boss, canyonBoss, boaBoss) {
  const anc = Boolean(state.bossApproachActive);
  const lvl = state.level;
  interpolateApproachBoss(boss, anc && (lvl === 1 || lvl >= 4), alpha);
  interpolateApproachBoss(canyonBoss, anc && (lvl === 2 || lvl >= 4), alpha);
  const rev =
    !state.debugBossIngressOff &&
    state.fsm?.current === GAME_STATE.BOSS_REVEAL &&
    (lvl === 3 || (lvl >= 4 && Boolean(boaBoss?.root?.visible)));
  syncSingleBossIngress(boaBoss, 'boa', rev, state.bossRevealT ?? 1);
  if (!frozen && dt > 0) arenas.stepPyroContinuous?.(dt, state.worldSpeed ?? 0, renderFloorY);
  if (!arenas?.pushPyroFlame) return;
  for (const b of [boss, canyonBoss, boaBoss]) {
    const gens = b?.shieldGens || b?.generators;
    if (!b?.root?.visible || !gens?.length) continue;
    for (let gi = 0; gi < gens.length; gi++) emitGeneratorPyro(gens[gi], gi, t, dt, frozen, arenas);
  }
}

/**
 * Hides the lower-basin `oceanMesh` and distant waterfall cliff/chute/mist children while the S3 upper plateau
 * `upperRiverMesh` covers the full view (`wfZ < -340 m`, `waterFloorY >= 13.99 m`, normal Phase 1 camera),
 * restoring visibility immediately on approach, lower basin, `thirdCam`, or frozen Photo Orbit.
 * @param {any} activeScenery - Active sector scenery list (optionally carrying `waterfallRig`).
 * @param {THREE.Object3D | null | undefined} oceanMesh - Lower-basin `oceanMesh` (`y = 0`).
 * @param {number} waterFloorY - Active interpolated water floor elevation (`m`).
 * @param {boolean} thirdCam - True when debug third-person camera is active.
 * @param {boolean} frozen - True when simulation is frozen (Photo Orbit / pause).
 * @param {Record<string, any> | null | undefined} state - Simulation state (`fsm.activePhase`).
 * @returns {void}
 */
function syncWaterfallPlateauOcclusion(activeScenery, oceanMesh, waterFloorY, thirdCam, frozen, state, alpha) {
  const wf = activeScenery?.waterfallRig;
  const wfMesh = wf?.mesh;
  const ud = wfMesh?.userData;
  const wfZ = wf?.prevPos && wf?.currPos ? lerp(wf.prevPos.z, wf.currPos.z, alpha) : (wfMesh?.position?.z ?? 0);
  const wfLimit = ud?._farCulled ? -334 : -340;
  const plateauCovered = Boolean(
    wfMesh?.visible &&
    ud?.upperRiverMesh &&
    wfZ < wfLimit &&
    waterFloorY >= 13.99 &&
    !thirdCam &&
    !frozen &&
    (state?.fsm?.activePhase ?? 1) === 1
  );
  if (wfMesh && ud?.upperRiverMesh && ud._farCulled !== plateauCovered) {
    ud._farCulled = plateauCovered;
    const ch = wfMesh.children;
    for (let i = 0; i < ch.length; i++) ch[i].visible = !plateauCovered || ch[i] === ud.upperRiverMesh;
  }
  if (oceanMesh) oceanMesh.visible = !plateauCovered;
}

/**
 * Applies the active photo-mode Dutch-angle camera roll (`state.photoRollDeg`) onto `camera.quaternion`.
 * Idempotent after `orbitControls.update()` (which resets orientation via `lookAt`).
 * @param {THREE.Camera | null | undefined} camera - Active Three.js camera.
 * @param {{ photoRollDeg?: number } | null | undefined} state - Simulation/photo state holding `photoRollDeg`.
 */
export function applyPhotoRoll(camera, state) {
  if (state?.photoRollDeg && camera?.quaternion)
    camera.quaternion.multiply(
      _photoRollQuat.setFromAxisAngle(_photoRollAxis, state.photoRollDeg * PHOTO_DEG_TO_RAD)
    );
}

function syncFrameCamera(a, alpha, frozen) {
  const { state, kin, camera, orbitControls } = a;
  const holdPhotoCam =
    frozen || Boolean(state.session?.current === SESSION_STATE.REPLAY_SEEKING && orbitControls?.enabled);
  if (!holdPhotoCam) {
    camera.position.lerpVectors(kin.camPrevPos, kin.camPos, alpha);
    addLerpOff(camera.position, kin.camPrevShake, kin.camShake, alpha);
    camera.quaternion.slerpQuaternions(kin.camPrevQuat, kin.camQuat, alpha);
    syncCameraFocal(camera, lerp(kin.prevFocal ?? kin.focal, kin.focal, alpha));
    return;
  }
  if (!a.skipOrbitUpdate) orbitControls?.update?.();
  applyPhotoRoll(camera, state);
}

/**
 * Applies interpolated render poses (`alpha` in `[0, 1]`) across Arwing, camera, speed lines, active sector
 * scenery, bosses, continuous pyro, projectiles, enemies, G-Rings, and debris (0-GC hot frame path).
 * @param {Record<string, any>} a - Frame render context bundle (`alpha`, `liveTime`, `renderDt`, `state`, `kin`, `arwing`, `camera`, `orbitControls`, `sceneryList`, `speedLines`, `arenas`, etc.).
 * @returns {any} Active sector scenery list updated this frame.
 */
export function applyInterpolatedTransforms(a) {
  const { alpha, liveTime, state, kin, arwing, camera, orbitControls, sceneryList, speedLines, arenas } = a;
  const [dt, rCam] = [a.renderDt || 0, a.renderCamera || camera];
  updateArwingVisuals(arwing, kin, state, clamp((state.worldSpeed - 30) / 72, 0.2, 1.5), alpha, liveTime, dt);
  if (a.ringCollectVfx)
    applyRingInfusionToShip(arwing, a.ringCollectVfx.update(dt, arwing.shipRoot.position), state, liveTime);
  else if (arwing?.energyShell?.mesh) arwing.energyShell.mesh.visible = false;
  const frozen = getStateCaps(state.fsm.current).simFrozen;
  syncFrameCamera(a, alpha, frozen);
  updateSpeedLines(speedLines, state, liveTime, alpha, Boolean(orbitControls?.enabled));
  const activeScenery = a.extraSceneryLists?.[state.level]?.length
    ? a.extraSceneryLists[state.level]
    : state.level === 3 && a.jungleSceneryList?.length
      ? a.jungleSceneryList
      : state.level === 2 && a.canyonSceneryList?.length
        ? a.canyonSceneryList
        : sceneryList;
  Object.assign(_waterCtx, {
    scrollZ: lerp(state.prevWorldScrollZ ?? state.worldScrollZ ?? 0, state.worldScrollZ ?? 0, alpha),
    biomeMix: state.biomeMix || 0,
  });
  Object.assign(_waterCtx, {
    jungleMix: state.jungleMix || 0,
    swellTime: SHARED_WATER_UNIFORMS.uSwellTime.value || liveTime,
    swellHeight: SHARED_WATER_UNIFORMS.uSwellHeight.value,
  });
  const waterFloorY = resolveWaterFloorY(a.altitudeFrame || state, alpha);
  syncWaterfallPlateauOcclusion(
    activeScenery,
    a.oceanMesh,
    waterFloorY,
    Boolean(state?.debugThirdCamActive),
    frozen,
    state,
    alpha
  );
  updateSceneryVisuals(activeScenery, alpha, liveTime, rCam, state, arenas, dt, frozen, _waterCtx);
  syncBossesAndPyro(state, waterFloorY, alpha, liveTime, dt, frozen, arenas, a.boss, a.canyonBoss, a.boaBoss);
  interpolateArenas(
    arenas,
    alpha,
    liveTime,
    arwing?.shipRoot?.position || null,
    rCam,
    waterFloorY,
    a.preset ?? null,
    a.smokeBrightness ?? null,
    a.smokeOpacity ?? null,
    _waterCtx,
    a.syncEnemyDamageVisuals ?? null,
    a.updateGRingAnimations ?? null
  );
  return activeScenery;
}
