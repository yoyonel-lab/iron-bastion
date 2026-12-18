import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FIXED_DT, clamp, lerp } from '../core/math.js';
import { sampleWaterSwell } from '../core/waterSurface.js';
import { computeEnemyWingFlap } from '../physics/geometry.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { CAMERA_LIMITS } from '../core/cameraSpecs.js';
import { resolveSunMode, resolveBloomMode } from '../core/settings.js';
import { isCoarsePointer } from '../core/device.js';
import { probeWebGLGpuProfile, resolveAnisotropyForProfile } from '../core/gpuProfile.js';
import { GPU_PASS_CONTRACTS, resolveProceduralTextureSize, resolveRockTextureSize } from '../core/gpuBudgets.js';
import { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z } from '../entities/sceneryLod.js';
import { syncEnemyDamageVisuals } from '../entities/enemyDebris.js';
import { computeRingProximity, updateGRingAnimations } from '../entities/scenery.js';
import { RCS_JET_SPECS } from '../entities/ArwingRig.js';
import { createGpuResourceManager } from './gpuResourceManager.js';
import * as Tex from './textures.js';
import { loadPrebakedProceduralTextures } from './proceduralTexturePrebake.js';
import { SURFACE_HEX } from './palette.js';
import * as Mats from './materials.js';
import { getAoBakeStats } from './aoBaker.js';
import { createBakedAoSectorManager } from './bakedAoSectorManager.js';
import { createContactAoSystem } from './contactAo.js';
import { SHARED_STATIC_SHADOW_UNIFORMS, createStaticShadowSystem } from './staticShadows.js';
import { createPrecomputedGiSystem, resolveGiShaderMode } from './giSystem.js';
import { createEnvironment, syncOceanMeshDetail } from './environment.js';
import { SHARED_WATER_UNIFORMS, syncWaterSwellSettings } from './waterShaders.js';
import { createWaterVfx } from './waterVfx.js';
import { SHARED_BLAST_WAVE_STATE } from './pyroVfx.js';
import { createRingCollectVfx } from './ringCollectVfx.js';
import { createWaterReflectionSystem } from './waterReflections.js';
import { createShipReflectionSystem } from './shipReflections.js';
import { createVolumetricCloudSystem } from './cloudSky.js';
import { createWaterPenetrationSystem } from './waterPenetration.js';
import { createPostFX } from './postfx.js';
import { computeBossIngress, computeEnemyIngress, computeRingIngress } from './spawnIngress.js';

const [_aimDir, _warpProj, _rcsOrig, _rcsTip, _wfPos, _wfScale, _pyroPos] = Array.from(
  { length: 7 },
  () => new THREE.Vector3()
);
const _xAxis = new THREE.Vector3(1, 0, 0);
const [_aimEuler, _swellEuler] = [new THREE.Euler(0, 0, 0, 'YXZ'), new THREE.Euler(0, 0, 0, 'XYZ')];
const [_ingressQuat, _swellQuat, _wfQuat] = [0, 0, 0].map(() => new THREE.Quaternion());
const _wfMat4 = new THREE.Matrix4();
const [_retBaseCol, _retHitCol, _retArmorCol] = [
  SURFACE_HEX.reticleNear,
  SURFACE_HEX.reticleHit,
  SURFACE_HEX.reticleArmor,
].map((h) => new THREE.Color(h));
const _ingress = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
const _swell = { dx: 0, dy: 0, dz: 0, slopeX: 0, slopeZ: 0, crest: 0 };
const _waterCtx = { scrollZ: 0, biomeMix: 0, jungleMix: 0, swellTime: 0, swellHeight: 1.0 };
const SURFACE_CRAFT_KINDS = new Set(['skimmer', 'crawler', 'piranha']);
const _rcsDir = [0, 1, 0, -1];
const _rcsCtx = { pivot: null, camera: null, aspect: 16 / 9, halfFovTan: 0.577, shipScale: 0.68 };
const AA_DEBUG_FXAA_MAP = [null, 2.0, 3.0, 0.0];
const setU = (u, m) => {
  for (const k in m) u[k].value = m[k];
};
const syncWorld = (o, fid, force = false) => {
  if (!(fid > 0 && o?.userData?._matrixFrameId === fid)) o?.updateMatrixWorld?.(force);
};
const rollProg = (s) =>
  clamp(1 - s.rollTimer / (s.rollDuration || s.shipDamage?.perf?.rollDuration || 0.42), 0, 1);
const addLerpOff = (p, a, b, t) => {
  if (a && b) p.set(p.x + lerp(a.x, b.x, t), p.y + lerp(a.y, b.y, t), p.z + lerp(a.z, b.z, t));
};
const halfFovTan = (cam) => Math.tan((((cam.fov || 60) * Math.PI) / 180) * 0.5);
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
const computeAcc = (v, dz, sp) =>
  Math.abs(v || 0) <= dz ? 0 : Math.sign(v) * clamp((Math.abs(v) - dz) / sp, 0, 1);

function projectRcsJetToScreen(spec, pwr, out, off) {
  if (!spec || pwr <= 0.01) return void (out.w = 0);
  const { pivot, camera, aspect, halfFovTan: hft, shipScale } = _rcsCtx;
  const o = spec.origin;
  const d = spec.dir;
  const len = (0.72 + pwr * 1.9) * (spec.lenMul || 1);
  _rcsOrig.set(o[0], o[1], o[2]).applyMatrix4(pivot.matrixWorld);
  _rcsTip.set(o[0] + d[0] * len, o[1] + d[1] * len, o[2] + d[2] * len).applyMatrix4(pivot.matrixWorld);
  const dist = camera.position.distanceTo(_rcsOrig);
  _rcsOrig.project(camera);
  _rcsTip.project(camera);
  if (_rcsOrig.z > 1 || _rcsOrig.z < -1) return void (out.w = 0);
  const ux = (_rcsOrig.x + 1) * 0.5;
  const uy = (_rcsOrig.y + 1) * 0.5;
  const dx = ((_rcsTip.x + 1) * 0.5 - ux) * aspect;
  const dy = (_rcsTip.y + 1) * 0.5 - uy;
  const dLen = Math.hypot(dx, dy);
  if (dLen > 1e-4) [_rcsDir[off], _rcsDir[off + 1]] = [dx / dLen, dy / dLen];
  const wR = (0.75 + pwr * 1.55) * (spec.lenMul || 1) * shipScale;
  out.set(ux, uy, clamp(wR / (2 * Math.max(2.0, dist) * Math.max(0.1, hft)), 0.025, 0.26), clamp(pwr, 0, 1));
}

function updateRcsRefractionUniforms(pass, arwing, cam, state, fid = 0) {
  const u = pass?.uniforms;
  const [uJ0, uJ1, uDir] = [u?.uRcsJet0?.value, u?.uRcsJet1?.value, u?.uRcsDir?.value];
  if (!uJ0 || !uJ1 || !uDir) return;
  const rcs = arwing?.rcsThrusters;
  const caps = getStateCaps(state.fsm.current);
  if (caps.dying || !caps.shipVisible || !rcs?.mesh?.visible || !arwing?.rollSpinPivot || !cam)
    return void (uJ0.w = uJ1.w = 0);
  const pArr = rcs.uniforms.uJetPower.value;
  let [i0, p0, i1, p1] = [-1, 0.01, -1, 0.01];
  for (let i = 0; i < pArr.length; i++) {
    if (pArr[i] > p0) [i1, p1, i0, p0] = [i0, p0, i, pArr[i]];
    else if (pArr[i] > p1) [i1, p1] = [i, pArr[i]];
  }
  syncWorld(arwing.shipRoot, fid, true);
  syncWorld(cam, fid);
  Object.assign(_rcsCtx, { pivot: arwing.rollSpinPivot, camera: cam, aspect: cam.aspect || 16 / 9 });
  Object.assign(_rcsCtx, { halfFovTan: halfFovTan(cam), shipScale: arwing.shipRoot.scale?.x || 0.68 });
  [_rcsDir[0], _rcsDir[1], _rcsDir[2], _rcsDir[3]] = [0, 1, 0, -1];
  projectRcsJetToScreen(i0 >= 0 ? RCS_JET_SPECS[i0] : null, i0 >= 0 ? p0 : 0, uJ0, 0);
  projectRcsJetToScreen(i1 >= 0 ? RCS_JET_SPECS[i1] : null, i1 >= 0 ? p1 : 0, uJ1, 2);
  uDir.set(_rcsDir[0], _rcsDir[1], _rcsDir[2], _rcsDir[3]);
}

function updateBlastWaveUniform(pass, cam) {
  const uBw = pass?.uniforms?.uBlastWave?.value;
  const s = SHARED_BLAST_WAVE_STATE;
  if (!uBw) return;
  if (!s.active || !cam) return void (uBw.w = 0);
  _warpProj.set(s.x, s.y, s.z).project(cam);
  if (_warpProj.z > 1 || _warpProj.z < -1) return void (uBw.w = 0);
  uBw.set((_warpProj.x + 1) * 0.5, (_warpProj.y + 1) * 0.5, 0.06 + Math.pow(s.progress, 0.65) * 0.85, s.strength);
}

export function updateRollRefractionUniforms(pass, arwing, cam, state, fid = 0) {
  const [uWarp, uMeta] = [pass?.uniforms?.uRollWarp?.value, pass?.uniforms?.uRollWarpMeta?.value];
  if (!uWarp || !uMeta) return;
  uMeta.z = cam?.aspect || 16 / 9;
  updateRcsRefractionUniforms(pass, arwing, cam, state, fid);
  updateBlastWaveUniform(pass, cam);
  const caps = getStateCaps(state.fsm.current);
  if (caps.dying || !caps.shipVisible || state.rollTimer <= 0 || !arwing?.shipRoot || !cam)
    return void (uWarp.w = 0);
  const p = rollProg(state);
  syncWorld(cam, fid);
  const dist = cam.position.distanceTo(_warpProj.copy(arwing.shipRoot.position));
  _warpProj.project(cam);
  if (_warpProj.z > 1 || _warpProj.z < -1) return void (uWarp.w = 0);
  const radY = clamp(
    (5.2 * (arwing.shipRoot.scale?.x || 0.68)) / (2 * Math.max(2.0, dist) * Math.max(0.1, halfFovTan(cam))),
    0.05,
    0.58
  );
  uWarp.set((_warpProj.x + 1) * 0.5, (_warpProj.y + 1) * 0.5, radY, Math.pow(Math.sin(p * Math.PI), 0.55));
  uMeta.set(
    state.rollDir >= 0 ? 1 : -1,
    clamp((state.rollDeflectFlash || 0) / 0.18, 0, 1),
    cam.aspect || 16 / 9,
    p
  );
}

function updateRollVortexUniforms(rv, state, dying, t) {
  const u = rv.uniforms;
  u.uColorInner.value.setRGB(0.55, 0.88, 1.0);
  u.uColorOuter.value.setRGB(0.24, 0.74, 0.98);
  if (!dying && state.rollTimer > 0) {
    const p = rollProg(state);
    const fl = clamp((state.rollDeflectFlash || 0) / 0.18, 0, 1);
    const fk = (state.shipDamage?.perf?.lostGdiffs || 0) >= 2 ? 0.55 + 0.45 * Math.sin(t * 55) : 1;
    setU(u, { uTime: t, uProgress: p, uOpacity: Math.pow(Math.sin(p * Math.PI), 0.52) * fk, uPhaseMode: 0 });
    setU(u, { uRollDir: state.rollDir >= 0 ? 1 : -1, uDeflectFlash: fl });
    rv.group.visible = rv.disc.visible = rv.shroud.visible = true;
    return void rv.disc.scale.setScalar(0.92 + 0.12 * Math.sin(p * Math.PI) + fl * 0.14);
  }
  if (!dying && state.phaseInvulnTimer > 0) {
    const ep = state.phaseInvulnTimer < 0.6 ? 0.5 + 0.5 * Math.sin(t * 28) : 1;
    setU(u, {
      uTime: t,
      uProgress: 0,
      uDeflectFlash: 0,
      uOpacity: (0.24 + 0.08 * Math.sin(t * 8)) * ep,
      uPhaseMode: 1,
    });
    rv.group.visible = rv.shroud.visible = true;
    return void (rv.disc.visible = false);
  }
  u.uOpacity.value = 0;
  rv.group.visible = false;
}

function applyRingInfusionToShip(arwing, inf, state, t) {
  const active = Boolean(!getStateCaps(state.fsm.current).dying && inf && inf.alpha > 0.005);
  const sh = arwing?.energyShell;
  if (sh?.uniforms) {
    sh.mesh.visible = active;
    if (active) {
      setU(sh.uniforms, { uTime: t, uProgress: inf.progress ?? 0, uIntensity: inf.alpha * 1.15 });
      sh.uniforms.uColorInner.value.setRGB(inf.innerR * 1.85, inf.innerG * 1.85, inf.innerB * 1.85);
      sh.uniforms.uColorOuter.value.setRGB(inf.outerR * 1.45, inf.outerG * 1.45, inf.outerB * 1.45);
    } else sh.uniforms.uIntensity.value = 0;
  }
  const rv = arwing?.rollVortex;
  if (!active || !rv?.uniforms) return;
  const u = rv.uniforms;
  const a = inf.alpha;
  u.uColorInner.value.setRGB(inf.innerR, inf.innerG, inf.innerB);
  u.uColorOuter.value.setRGB(inf.outerR, inf.outerG, inf.outerB);
  if (state.rollTimer > 0) return void (u.uDeflectFlash.value = Math.max(u.uDeflectFlash.value, a * 0.85));
  setU(u, {
    uTime: t * 2.4,
    uProgress: 0,
    uOpacity: Math.max(u.uOpacity.value, 0.56 * a),
    uDeflectFlash: a * 0.52,
    uPhaseMode: 1,
  });
  rv.group.visible = rv.shroud.visible = true;
  rv.disc.visible = false;
}

function updatePhaseShieldVisual(arwing, state, dying, t) {
  if (arwing.rollVortex?.uniforms) return updateRollVortexUniforms(arwing.rollVortex, state, dying, t);
  if (!arwing.rollRibbon || !arwing.hexMat) return;
  if (!dying && state.rollTimer > 0) return void (arwing.rollRibbon.rotation.z = t * 9.0);
  if (!dying && state.phaseInvulnTimer > 0) {
    const ep = state.phaseInvulnTimer < 0.6 ? 0.5 + 0.5 * Math.sin(t * 28) : 1;
    arwing.hexMat.opacity = (0.18 + 0.08 * Math.sin(t * 8)) * ep;
    arwing.rollRibbon.visible = true;
    return void (arwing.rollRibbon.rotation.z = t * 1.8);
  }
  arwing.hexMat.opacity = 0;
  arwing.rollRibbon.visible = false;
}

function computeRcsRollTorque(kin, state) {
  if (state.rollTimer <= 0) return computeAcc(kin.bankAcc, 22, 135);
  const p = rollProg(state);
  const dir = state.rollDir >= 0 ? 1 : -1;
  if (p < 0.44) return dir * Math.pow(Math.sin((p / 0.44) * Math.PI), 0.62);
  return p > 0.56 && p < 0.98 ? -dir * Math.pow(Math.sin(((p - 0.56) / 0.42) * Math.PI), 0.68) * 0.82 : 0;
}

function updateWingRcsVisuals(arwing, kin, state, dying, t) {
  const rcs = arwing.rcsThrusters;
  if (!rcs?.uniforms) return;
  const pArr = rcs.uniforms.uJetPower.value;
  if (dying) return void (pArr.fill(0), (rcs.mesh.visible = false));
  const roll = computeRcsRollTorque(kin, state);
  const lat = clamp(computeAcc(kin.shipAccX, 34, 155) + computeAcc(-(kin.bank || 0), 0.14, 0.42) * 0.58, -1, 1);
  const vert = computeAcc(kin.shipAccY, 32, 130);
  const sAcc = kin.speedAcc || 0;
  const brk = state.wasBraking ? clamp(0.54 + clamp(-sAcc / 210, 0, 1) * 0.46, 0, 1) : 0;
  const bst = state.wasBoosting ? clamp(0.62 + clamp(sAcc / 260, 0, 1) * 0.38, 0, 1) : 0;
  pArr[0] = clamp(Math.max(0, roll) + Math.max(0, -vert), 0, 1);
  pArr[1] = clamp(Math.max(0, -roll) + Math.max(0, vert), 0, 1);
  pArr[2] = clamp(Math.max(0, -roll) + Math.max(0, -vert), 0, 1);
  pArr[3] = clamp(Math.max(0, roll) + Math.max(0, vert), 0, 1);
  [pArr[4], pArr[5], pArr[6], pArr[7], pArr[8], pArr[9]] = [
    Math.max(0, lat),
    Math.max(0, -lat),
    brk,
    brk,
    bst,
    bst,
  ];
  const parts = state.shipDamage?.parts;
  let active = false;
  for (let i = 0; i < RCS_JET_SPECS.length; i++) {
    if (parts?.[RCS_JET_SPECS[i].wingPart]?.detached) pArr[i] = 0;
    if (pArr[i] > 0.01) active = true;
  }
  rcs.mesh.visible = active;
  if (active) rcs.uniforms.uTime.value = t;
}

function updateArwingPlume(arwing, state, thr, visible, t, dt) {
  if (!(arwing.plumeGroup.visible = visible)) return;
  const tu = arwing.triPlumeUniforms;
  if (tu) {
    setU(tu, { uTime: t, uThrust: clamp(thr, 0.15, 1.35) });
    if (dt > 0) {
      const fA = 1 - Math.exp(-15.0 * dt);
      tu.uBoostMix.value += ((state.wasBoosting ? 1 : 0) - tu.uBoostMix.value) * fA;
      tu.uBrakeMix.value += ((state.wasBraking ? 1 : 0) - tu.uBrakeMix.value) * fA;
      tu.uHoverMix.value +=
        ((state.fsm?.activePhase === 2 ? 1 : 0) - tu.uHoverMix.value) * (1 - Math.exp(-7.6 * dt));
    }
    return;
  }
  const s = 0.85 + thr * 0.35;
  arwing.plumeGroup.scale.set(s, s, (0.65 + thr * 0.88) * (1.0 + Math.sin(t * 42) * 0.09));
  arwing.shockDiamond.position.z = 0.55 + Math.sin(t * 55) * 0.08;
}

function updateArwingReticles(arwing, kin, state, show) {
  if (!(arwing.reticleNear.visible = arwing.reticleFar.visible = show)) return;
  _aimDir.set(0, 0, -1).applyEuler(_aimEuler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ'));
  arwing.reticleNear.position.copy(_aimDir).multiplyScalar(30);
  arwing.reticleFar.position.copy(_aimDir).multiplyScalar(65);
  const r = arwing.reticleNear;
  const t = state.reticleHitTimer || 0;
  if (t <= 0) return void (r.material?.color?.copy(_retBaseCol), r.scale.setScalar(1), (r.rotation.z = 0));
  const u = clamp(t / 0.12, 0, 1);
  const arm = state.reticleHitKind === 'armor';
  r.material?.color?.copy(_retBaseCol).lerp(arm ? _retArmorCol : _retHitCol, u);
  r.scale.setScalar(arm ? 1 - 0.16 * u : 1 + 0.14 * u);
  r.rotation.z = arm ? 0.32 * u : 0;
}

function updateArwingContrails(arwing, dying, state, thr) {
  if (!arwing.contrailMat) return;
  const rolling = !dying && state.rollTimer > 0;
  arwing.contrailMat.opacity = dying ? 0 : rolling ? 0.48 : clamp(0.1 + thr * 0.24, 0.08, 0.44);
  for (const c of arwing.contrails)
    [c.scale.x, c.scale.z] = [rolling ? 1.65 : 1.0, rolling ? 1.25 : 0.75 + thr * 0.75];
}

function updateArwingVisuals(arwing, kin, state, thr, alpha, t, dt = FIXED_DT) {
  const caps = getStateCaps(state.fsm.current);
  const dying = caps.dying;
  if (!(arwing.shipRoot.visible = caps.shipVisible)) return;
  arwing.syncDamageVisuals?.(state.shipDamage);
  arwing.shipRoot.position.lerpVectors(kin.shipPrevPos, kin.shipPos, alpha);
  addLerpOff(arwing.shipRoot.position, kin.shipPrevJolt, kin.shipJolt, alpha);
  arwing.attitudePivot.quaternion.slerpQuaternions(kin.prevAttitudeQuat, kin.currAttitudeQuat, alpha);
  arwing.attitudePivot.position.y = dying ? 0 : Math.sin(t * Math.PI * 2 * 0.55) * 0.04;
  arwing.rollSpinPivot.quaternion.slerpQuaternions(kin.prevRollQuat, kin.currRollQuat, alpha);
  const rr = dying ? 0 : clamp(kin.bankVel * 0.14 + kin.bank * 0.65, -0.52, 0.52);
  [arwing.ailerons[0].rotation.x, arwing.ailerons[1].rotation.x] = [rr, -rr];
  const yr = dying ? 0 : clamp(kin.yaw * 1.8, -0.45, 0.45);
  for (const r of arwing.rudders) r.rotation.y = yr;
  updateArwingPlume(arwing, state, thr, caps.plumeVisible, t, dt);
  updatePhaseShieldVisual(arwing, state, dying, t);
  updateWingRcsVisuals(arwing, kin, state, dying, t);
  updateArwingContrails(arwing, dying, state, thr);
  updateArwingReticles(arwing, kin, state, caps.canFire);
}

function updateSpeedLines(sl, state, t, alpha = 1) {
  if (!sl) return;
  const warp = state.warpLinesBoost || 0;
  const scr = state.fsm.activePhase === 1 || Boolean(state.bossApproachActive);
  const sf = clamp(((scr ? Math.max(0, state.worldSpeed || 0) : 0) - 14) / 58, 0, 1.5);
  const op = clamp(sf * 0.23 + warp * 0.45, 0, 0.78);
  if (!getStateCaps(state.fsm.current).started || op <= 0.005) return void (sl.lines.visible = false);
  sl.lines.visible = true;
  sl.mat.opacity = op;
  const u = sl.uniforms || sl.mat?.uniforms;
  if (!u) return;
  const scroll = lerp(state.prevWorldScrollZ ?? state.worldScrollZ, state.worldScrollZ, alpha) + warp * t * 95;
  setU(u, {
    uScrollPhase: scroll,
    uStreakLenScale: 0.75 + sf * 1.11 + warp * 2.4,
    uYOff: state.plateauY || 0,
    uOpacity: op,
  });
}

function updateWaterfallVisuals(ud, t) {
  if (ud.waterfallMat) ud.waterfallMat.uniforms.uTime.value = t;
  if (!ud.mistInst || !ud.mistSpecs) return;
  for (let i = 0; i < ud.mistSpecs.length; i++) {
    const sp = ud.mistSpecs[i];
    const s = (sp.scale || 1) * (0.88 + Math.sin(t * 2.1 + i * 1.15) * 0.22);
    _wfPos.set(sp.x + Math.cos(t * 0.9 + i * 1.3) * 0.55, sp.y + Math.sin(t * 1.7 + i * 0.95) * 0.65, sp.z);
    ud.mistInst.setMatrixAt(i, _wfMat4.compose(_wfPos, _wfQuat, _wfScale.set(s * 1.35, s * 0.72, s * 1.15)));
  }
  ud.mistInst.instanceMatrix.needsUpdate = true;
}

function emitOilRigPyro(s, t, arenas, dt, frozen) {
  const ud = s.mesh.userData;
  const sc = s.mesh.scale.x || 1;
  if (ud.flareFlame) ud.flareFlame.visible = false;
  if (ud.puffs?.[0]?.parent) ud.puffs[0].parent.visible = false;
  if (!arenas?.pushPyroFlame || !ud.flareFlame || s.mesh.position.z < -260 || s.mesh.position.z > 34) return;
  s.mesh.updateMatrix();
  _pyroPos.copy(ud.flareFlame.position).applyMatrix4(s.mesh.matrix);
  _pyroPos.y -= 1.85 * sc;
  const f = { width: 1.85 * sc, height: 4.8 * sc, phase: t + s.mesh.position.x * 0.13, intensity: 1.05 };
  arenas.pushPyroFlame(
    _pyroPos,
    Object.assign(f, { tiltX: 0.75 * sc, tiltZ: 0.3 * sc, heatTint: 0.92, alphaMul: 0.92 })
  );
  if (frozen || dt <= 0 || (ud._pyroSmokeAcc = (ud._pyroSmokeAcc || 0) + dt) < 0.085) return;
  ud._pyroSmokeAcc = 0;
  _pyroPos.y += 2.15 * sc;
  const sm = { size: 1.45 * sc, growRate: 1.85, life: 1.55, heat: 0.14, alphaMul: 0.62, vx: 2.2, vy: 5.4 };
  arenas.emitPyroSmoke?.(_pyroPos, Object.assign(sm, { spread: 0.85, jitter: 0.32 * sc, scrollMul: 0.94 }));
  const sp = { speed: 6.5, upward: 9.5, life: 0.45, length: 0.38, width: 0.075, jitter: 0.35 * sc, hot: true };
  arenas.emitPyroSparks?.(_pyroPos, 1, sp);
}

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

function animateSceneryProp(s, t, arenas, dt, frozen, wCtx) {
  const lod0Vis = s.mesh.userData?.lod0Root ? s.mesh.userData.lod0Root.visible : true;
  if (s.kind === 'oilrig' && lod0Vis) updateOilRigVisuals(s, t, arenas, dt, frozen);
  else if (s.kind === 'bastion' && lod0Vis) s.mesh.userData.radarDish.rotation.y = t * 1.3;
  else if (s.kind === 'waterfall') updateWaterfallVisuals(s.mesh.userData, t);
  else if (s.kind === 'raft') animateRaftBuoyancy(s, t, wCtx);
  else if (s.physActive) [s.mesh.rotation.x, s.mesh.rotation.z] = [s.physTiltX || 0, s.physTiltZ || 0];
  else if (s.mesh.rotation.x !== 0 || s.mesh.rotation.z !== 0) s.mesh.rotation.x = s.mesh.rotation.z = 0;
}

function updateSceneryVisuals(list, alpha, t, cam, state, arenas, dt, frozen, wCtx) {
  const [phase, scrolling, thirdCam] = [
    state?.fsm?.activePhase ?? 1,
    Boolean(state?.bossApproachActive),
    Boolean(state?.debugThirdCamActive),
  ];
  const maxZ = thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z;
  for (const s of list) {
    if (s.approachCleared) continue;
    const inExt =
      (phase === 1 || scrolling) &&
      s.kind !== 'waterfall' &&
      s.currPos.z > EXTENDED_SCENERY_MIN_Z &&
      s.currPos.z < maxZ;
    if (!s.mesh.visible && !inExt) continue;
    s.mesh.position.lerpVectors(s.prevPos, s.currPos, alpha);
    animateSceneryProp(s, t, arenas, dt, frozen, wCtx);
  }
  const bd = list.bossBackdrop;
  if (bd?.visible) {
    if (scrolling && bd.userData.currZ !== undefined)
      bd.position.z = lerp(bd.userData.prevZ ?? bd.userData.currZ, bd.userData.currZ, alpha);
    updateWaterfallVisuals(bd.userData, t);
  }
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

function applyEnemyRenderPose(e, alpha, t, wCtx) {
  if (e.dmgVisualDirty || e.hitFlash > 0 || e._hadHitFlash) syncEnemyDamageVisuals(e);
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

function interpolateArenas(arenas, alpha, t, shipPos, cam, waterY, preset, smokeB, smokeO, wCtx) {
  for (const pool of arenas.enemyPoolList)
    for (let i = 0; i < pool.activeCount; i++)
      applyEnemyRenderPose(pool.slots[pool.activeIndices[i]], alpha, t, wCtx);
  const pPool = arenas.projectilePool;
  for (let i = 0; i < pPool.activeCount; i++) {
    const p = pPool.slots[pPool.activeIndices[i]];
    p.mesh.position.lerpVectors(p.prevPos, p.currPos, alpha);
  }
  arenas.syncProjectileInstances?.();
  arenas.syncFireballInstances?.(cam, waterY, preset, smokeB, smokeO);
  updateGRingAnimations(t);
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
  const f = { width: 1.65, height: 4.2, phase: t + gi * 1.7, intensity: 1.12, tiltX: 0.4, tiltZ: 0.8 };
  arenas.pushPyroFlame(_pyroPos, Object.assign(f, { heatTint: 1.0, alphaMul: 0.9 }));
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

function syncBossesAndPyro(state, alpha, t, dt, frozen, arenas, boss, canyonBoss, boaBoss) {
  const anc = Boolean(state.bossApproachActive);
  for (const [b, on] of [
    [boss, anc && state.level === 1],
    [canyonBoss, anc && state.level === 2],
  ]) {
    if (b?.root && on && b.root.visible && b.currRootZ !== undefined) {
      b.root.position.z = lerp(b.prevRootZ ?? b.currRootZ, b.currRootZ, alpha);
      b.root.userData._anchoredInterpApplied = true;
    }
  }
  const rev = !state.debugBossIngressOff && state.fsm?.current === GAME_STATE.BOSS_REVEAL && state.level === 3;
  syncSingleBossIngress(boaBoss, 'boa', rev, state.bossRevealT ?? 1);
  if (!frozen && dt > 0) arenas.stepPyroContinuous?.(dt, state.worldSpeed ?? 0, state.plateauY || 0);
  if (!arenas?.pushPyroFlame) return;
  for (const b of [boss, canyonBoss, boaBoss]) {
    const gens = b?.shieldGens || b?.generators;
    if (!b?.root?.visible || !gens?.length) continue;
    for (let gi = 0; gi < gens.length; gi++) emitGeneratorPyro(gens[gi], gi, t, dt, frozen, arenas);
  }
}

export function applyInterpolatedTransforms(a) {
  const { alpha, liveTime, state, kin, arwing, camera, orbitControls, sceneryList, speedLines, arenas } = a;
  const [dt, rCam] = [a.renderDt || 0, a.renderCamera || camera];
  updateArwingVisuals(arwing, kin, state, clamp((state.worldSpeed - 30) / 72, 0.2, 1.5), alpha, liveTime, dt);
  if (a.ringCollectVfx)
    applyRingInfusionToShip(arwing, a.ringCollectVfx.update(dt, arwing.shipRoot.position), state, liveTime);
  else if (arwing?.energyShell?.mesh) arwing.energyShell.mesh.visible = false;
  const frozen = getStateCaps(state.fsm.current).simFrozen;
  if (!frozen) {
    camera.position.lerpVectors(kin.camPrevPos, kin.camPos, alpha);
    addLerpOff(camera.position, kin.camPrevShake, kin.camShake, alpha);
    camera.quaternion.slerpQuaternions(kin.camPrevQuat, kin.camQuat, alpha);
    syncCameraFocal(camera, lerp(kin.prevFocal ?? kin.focal, kin.focal, alpha));
  } else orbitControls.update();
  updateSpeedLines(speedLines, state, liveTime, alpha);
  const activeScenery =
    state.level === 3 && a.jungleSceneryList?.length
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
  updateSceneryVisuals(activeScenery, alpha, liveTime, rCam, state, arenas, dt, frozen, _waterCtx);
  syncBossesAndPyro(state, alpha, liveTime, dt, frozen, arenas, a.boss, a.canyonBoss, a.boaBoss);
  interpolateArenas(
    arenas,
    alpha,
    liveTime,
    arwing?.shipRoot?.position || null,
    rCam,
    state.plateauY || 0,
    a.preset ?? null,
    a.smokeBrightness ?? null,
    a.smokeOpacity ?? null,
    _waterCtx
  );
  return activeScenery;
}

function syncReliefDefines(scene, pomOn) {
  scene?.traverse?.((obj) => {
    if (!obj.material) return;
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!m?.userData?.reliefScaleUniform) continue;
      m.defines = m.defines || {};
      const had = Boolean(m.defines.USE_RELIEF);
      if (pomOn) m.defines.USE_RELIEF = 1;
      else delete m.defines.USE_RELIEF;
      if (had !== pomOn) m.needsUpdate = true;
    }
  });
}

const syncPostfxAa = (postfx, s) => {
  const w = postfx?.getInternalSize?.()?.width;
  Mats.syncSpecularAaUniforms(s, postfx?.getAaDebugMode?.() ?? 0, w ? w * 0.5 : null);
};

function syncFallbackBloom(postfx, cfg, u) {
  const mode = resolveBloomMode(cfg);
  const bp = postfx?.getBloomPass?.();
  if (bp) Object.assign(bp, { strength: cfg.bloomStr, enabled: mode === 'unreal' || mode === 'kawase' });
  if (u?.uFastBloom) u.uFastBloom.value = mode === 'fast' ? cfg.bloomStr * 1.8 : 0;
}

function syncPostfxUniforms(postfx, cfg) {
  const u = postfx?.getCinematicPass?.()?.uniforms;
  if (typeof postfx?.syncBloomMode === 'function') postfx.syncBloomMode(cfg);
  else syncFallbackBloom(postfx, cfg, u);
  if (!u) return;
  for (const [k, v] of [
    ['uExposure', cfg.exposure],
    ['uGrainIntensity', cfg.grain],
    ['uChromaticAberration', cfg.ca],
  ])
    if (u[k]) u[k].value = v;
  if (u.uFxaaMode)
    u.uFxaaMode.value = AA_DEBUG_FXAA_MAP[postfx?.getAaDebugMode?.() || 0] ?? (cfg.fxaa ? 1.0 : 0.0);
}

function syncEnvUniforms(skyUniforms, oceanUniforms, s) {
  if (skyUniforms?.uSunDiscScale) skyUniforms.uSunDiscScale.value = resolveSunMode(s) >= 1 ? 1.0 : 0.0;
  if (oceanUniforms?.uWaterQuality)
    oceanUniforms.uWaterQuality.value = s.preset === 'MOBILE' || s.preset === 'PERFORMANCE' ? 0.0 : 1.0;
}

export function applyGraphicSettings(opts) {
  const {
    settings: s,
    renderer,
    scene,
    reliefSharedScale,
    skyUniforms,
    oceanUniforms,
    postfx,
    rebuildTarget,
  } = opts;
  if (renderer) renderer.toneMappingExposure = s.exposure;
  if (scene) scene.environmentIntensity = s.ibl;
  const pomOn = Number.parseInt(s.pomMode, 10) !== 0;
  if (reliefSharedScale) reliefSharedScale.value = pomOn ? Mats.DEFAULT_POM_SCALE : 0.0;
  syncReliefDefines(scene, pomOn);
  const hooks = [
    opts.syncAo,
    opts.syncPrecomputedGi,
    opts.syncStaticShadows,
    opts.syncWaterReflections,
    opts.syncShipReflections,
    opts.syncVolumetricClouds,
    opts.syncOceanDetail,
  ];
  for (const fn of hooks) fn?.(s);
  syncWaterSwellSettings(s);
  syncEnvUniforms(skyUniforms, oceanUniforms, s);
  syncPostfxUniforms(postfx, s);
  if (rebuildTarget) postfx?.buildComposer?.();
  else postfx?.resizeRenderer?.();
  syncPostfxAa(postfx, s);
}

const yieldStep = (ms) => {
  if (ms <= 1 || typeof requestAnimationFrame !== 'function') return new Promise((r) => setTimeout(r, ms));
  return new Promise((res) => {
    let n = ms >= 30 ? 2 : 1;
    const step = () => (--n <= 0 ? res() : requestAnimationFrame(step));
    requestAnimationFrame(step);
  });
};

function expandUniqueMaterialTargets(roots) {
  const out = [];
  const seen = new Set();
  for (const root of roots) {
    if (!root) continue;
    let found = false;
    root.traverse?.((obj) => {
      if (!(obj.isMesh || obj.isPoints || obj.isLine || obj.isSprite) || !obj.material) return;
      found = true;
      const m = obj.material;
      const mK = Array.isArray(m) ? m.map((x) => x?.id ?? 'x').join(',') : (m?.id ?? 'none');
      const key = `${mK}|${obj.isInstancedMesh ? 1 : 0}|${obj.geometry?.attributes?.color ? 1 : 0}`;
      if (!seen.has(key)) {
        seen.add(key);
        out.push(obj);
      }
    });
    if (!found) out.push(root);
  }
  return out;
}

function registerEngineGpuResources(gm, c) {
  for (const r of [c.env.skyDome, c.env.oceanMesh, c.scene.environment, ...(c.env.vistaRings || [])])
    if (r) gm.tagResource(r, { owner: 'environment', scope: 'global' });
  gm.tagResource(c.ringCollectVfx.rootGroup, { owner: 'vfx', scope: 'global' });
  const rtProvs = [
    ['postfx', c.postfx.getRenderTargets, 'postfx'],
    ['waterReflections', c.waterReflections.getRenderTargets, 'water-refl'],
    ['shipReflections', c.shipReflections.getRenderTargets, 'ship-refl'],
    [
      'staticShadows',
      () => {
        const d = c.staticShadows.getDebugState?.();
        return [
          ...(d?.renderTarget ? [{ name: 'shadow_static', rt: d.renderTarget, role: 'depth_only' }] : []),
          ...(d?.boss?.renderTarget ? [{ name: 'shadow_boss', rt: d.boss.renderTarget, role: 'depth_only' }] : []),
        ];
      },
      'shadows',
    ],
  ];
  for (const [k, fn, scope] of rtProvs) gm.registerRenderTargetProvider(k, fn, { owner: k, scope });
  const passes = [
    ['shadowStatic', () => c.staticShadows.getDebugState?.()?.shadowScene || null, 'shadows'],
    ['shadowBoss', () => c.staticShadows.getDebugState?.()?.boss?.bossScene || null, 'shadows'],
    ['waterRefl', () => c.waterReflections.getDebugState?.()?.reflectionScene || null, 'water-refl'],
  ];
  for (const [k, fn, scope] of passes) gm.registerPassScene(k, fn, { ...GPU_PASS_CONTRACTS[k], scope });
}

function visitCompileArenas(arenas, slice, revealMode, onObj, onInst) {
  if (!arenas) return;
  (slice ? arenas.enemyPoolList.slice(slice[0], slice[1]) : arenas.enemyPoolList).forEach((p) =>
    onObj(p.slots[0]?.mesh)
  );
  arenas.ringPoolList.forEach((p) => onObj(p.slots[0]?.mesh));
  if (revealMode) onObj(arenas.debrisPool?.slots[0]?.mesh);
  else arenas.debrisPool?.slots?.forEach((s) => onObj(s?.mesh));
  Object.values(arenas.boltVariants).forEach((b) => onInst(b.inst));
  arenas.fbInsts?.forEach(onInst);
  arenas.pyroExtraInsts?.forEach(onInst);
}

function visitCompileGraph(spec, envParts, onObj, onInst, { revealMode = false } = {}) {
  const { bosses = [], sceneryLists = [], arenas, enemyPoolSlice, arwing, speedLines, includeEnv } = spec;
  const [incStubs, incVista] = [spec.includeFractureStubs ?? true, spec.includeVistaRings ?? revealMode];
  const onAny = (list) => (list || []).forEach((o) => (o?.isInstancedMesh ? onInst : onObj)(o));
  if (revealMode || includeEnv) {
    if (!revealMode) {
      onObj(envParts.skyDome);
      onObj(envParts.oceanMesh);
      onAny(envParts.waterPenetration.compileTargets);
    }
    onAny(envParts.waterVfx.compileTargets);
    onObj(envParts.ringCollectVfx.slots[0]?.group);
    onAny(envParts.waterReflections.compileTargets);
    onAny(envParts.contactAo.compileTargets);
  }
  if (revealMode) {
    [
      arwing?.rollRibbon,
      arwing?.rollVortex?.disc,
      arwing?.rollVortex?.shroud,
      arwing?.energyShell?.mesh,
      arwing?.rcsThrusters?.mesh,
    ].forEach(onObj);
    if (incStubs && arwing?.fractureStubs) Object.values(arwing.fractureStubs).forEach(onObj);
  } else {
    onObj(arwing?.shipRoot);
    onObj(speedLines?.lines);
  }
  visitCompileArenas(arenas, enemyPoolSlice, revealMode, onObj, onInst);
  for (const list of sceneryLists) {
    onObj(list?.bossBackdrop);
    list?.forEach?.((s) => {
      onObj(s?.mesh);
      if (revealMode) onObj(s?.mesh?.userData?.lod0Root);
    });
    list?.instancedMeshes?.forEach(onInst);
  }
  bosses.forEach((b) => onObj(b?.root));
  if (incVista === true) (envParts.vistaRings || []).forEach(onObj);
  else if (typeof incVista === 'number') onObj(envParts.vistaRings?.[incVista]);
}

export function createGraphicEngine(cfg) {
  const { settings, fitCanvas = () => {}, isProfilerOpen = () => false, checkShaderErrors = false } = cfg;
  const deferSecondaryBootAssets = cfg.deferSecondaryBootAssets ?? false;
  const createRenderer = cfg.createRenderer || ((opts) => new THREE.WebGLRenderer(opts));
  const createControls = cfg.createControls || ((cam, dom) => new OrbitControls(cam, dom));
  const renderer = createRenderer({ antialias: false, powerPreference: 'high-performance' });
  if (renderer.debug) renderer.debug.checkShaderErrors = Boolean(checkShaderErrors);
  renderer.info.autoReset = false;
  renderer.setPixelRatio(1);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  fitCanvas(renderer.domElement);
  Object.assign(renderer, { toneMapping: THREE.AgXToneMapping, toneMappingExposure: settings.exposure });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  document.body?.prepend?.(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 315);
  const camera = new THREE.PerspectiveCamera(61.9, window.innerWidth / window.innerHeight, 0.3, 620);
  camera.setFocalLength(20);
  Object.assign(camera.userData, { _appliedFocal: 20, _appliedAspect: camera.aspect });
  camera.position.set(0, 8.8, 13.5);
  const orbitControls = createControls(camera, renderer.domElement);
  Object.assign(orbitControls, {
    enableDamping: true,
    dampingFactor: 0.07,
    minDistance: 3.5,
    maxDistance: 95,
    enabled: false,
  });

  const gpuProfile = probeWebGLGpuProfile(renderer.getContext());
  const isCoarse = isCoarsePointer();
  const texSize = resolveProceduralTextureSize(settings, gpuProfile, isCoarse);
  const rockSize = resolveRockTextureSize(settings, gpuProfile, isCoarse);
  const textures = Tex.buildTextures({
    size: texSize,
    deferSector3: deferSecondaryBootAssets,
    prebaked: cfg.prebakedTextures || null,
  });
  if (textures._meta?.prebakedSizeMismatch) {
    console.warn(
      `[textures] Prebaked IBTX size mismatch (prefetched=${cfg.prebakedTextures?._prebakedSize}, engine=${texSize}); using procedural fallback`
    );
  }
  if (deferSecondaryBootAssets) {
    loadPrebakedProceduralTextures({ size: texSize, wave: 2, timeoutMs: 4000 })
      .then((s3) => s3 && Tex.attachPrebakedSector3Textures(textures, s3))
      .catch((err) => console.debug?.('[textures] Wave 2 IBTX prefetch skipped:', err?.message || err));
  }
  const maxAniso = renderer.capabilities?.getMaxAnisotropy?.() || 8;
  Tex.applyTextureAnisotropy(textures, resolveAnisotropyForProfile(gpuProfile, maxAniso));

  const reliefSharedScale = { value: settings.pomMode === 0 ? 0.0 : Mats.DEFAULT_POM_SCALE };
  Mats.syncAoUniforms(settings, false);
  Mats.syncSpecularAaUniforms(settings);
  Mats.setActiveGiShaderMode(resolveGiShaderMode(settings.giMode ?? 2, settings.giQuality ?? 2, 0));
  const materials = Mats.createMaterialLibrary(textures, reliefSharedScale);
  const aniso = resolveAnisotropyForProfile(gpuProfile, maxAniso);
  Tex.hydratePhotogrammetryRockTextures(textures, materials, {
    useLite: rockSize <= 256,
    anisotropy: aniso,
  });
  Tex.hydratePhotogrammetryOilRigTextures(textures, materials, {
    useLite: rockSize <= 256,
    anisotropy: aniso,
  });
  let canyonPhotoStarted = false;
  const hydrateCanyonPhotogrammetry = () => {
    if (canyonPhotoStarted) return false;
    canyonPhotoStarted = true;
    Tex.hydratePhotogrammetryCanyonTextures(textures, materials, {
      useLite: rockSize <= 256,
      anisotropy: aniso,
    });
    Tex.hydratePhotogrammetryBridgeStoneTextures(textures, materials, {
      useLite: rockSize <= 256,
      anisotropy: aniso,
    });
    return true;
  };
  let junglePhotoStarted = false;
  const hydrateJunglePhotogrammetry = () => {
    if (junglePhotoStarted) return false;
    junglePhotoStarted = true;
    Tex.hydratePhotogrammetryBarkTextures(textures, materials, {
      useLite: rockSize <= 256,
      anisotropy: aniso,
    });
    Tex.hydratePhotogrammetryMossRockTextures(textures, materials, {
      useLite: rockSize <= 256,
      anisotropy: aniso,
    });
    return true;
  };
  if (!deferSecondaryBootAssets) {
    hydrateCanyonPhotogrammetry();
    hydrateJunglePhotogrammetry();
  }
  if (cfg.gringMats) {
    Tex.hydrateGRingPbrTextures(textures, cfg.gringMats, {
      useLite: rockSize <= 256,
      anisotropy: aniso,
    });
  }
  const env = createEnvironment(scene, renderer, textures, settings, gpuProfile, {
    deferBiomeStrips: deferSecondaryBootAssets,
    onPmremBake: (tex) => tex && gpuManager.tagResource(tex, { owner: 'environment', scope: 'global' }),
  });

  const maxCloudAniso = renderer?.capabilities?.getMaxAnisotropy?.() || 1;
  const volumetricClouds = createVolumetricCloudSystem({ settings, gpuProfile, maxAnisotropy: maxCloudAniso });
  const waterVfx = createWaterVfx(scene, textures, settings);
  const ringCollectVfx = createRingCollectVfx(scene);
  const waterPenetration = createWaterPenetrationSystem(scene, textures, settings, env.oceanMat);
  const waterReflections = createWaterReflectionSystem({ renderer, skyMat: env.skyMat, settings, gpuProfile });
  const shipReflections = createShipReflectionSystem({ renderer, scene, waterReflections, settings });
  const contactAo = createContactAoSystem(scene, textures.contactAoMap, settings);
  const gpuManager = createGpuResourceManager();
  const staticShadows = createStaticShadowSystem(renderer, settings, { gpuManager });
  const resolveAoUploadBudget = (preset) => (preset === 'MOBILE' ? 1 : 2);
  const bakedAoManager = createBakedAoSectorManager({
    textures,
    materials,
    gpuManager,
    maxUploadsPerFrame: resolveAoUploadBudget(settings?.preset),
  });
  bakedAoManager.setActiveSector(1);
  const postfx = createPostFX({ renderer, scene, camera, settings, isProfilerOpen, gpuProfile });
  const precomputedGi = createPrecomputedGiSystem({
    settings,
    gpuManager,
    onShaderModeChange: (m) => Mats.syncGiMaterialDefines(scene, m),
  });
  registerEngineGpuResources(gpuManager, {
    env,
    scene,
    ringCollectVfx,
    postfx,
    waterReflections,
    shipReflections,
    staticShadows,
  });
  const envParts = { skyDome: env.skyDome, oceanMesh: env.oceanMesh, vistaRings: env.vistaRings, waterVfx };
  Object.assign(envParts, { ringCollectVfx, waterPenetration, waterReflections, contactAo });

  const withHdrCompileTarget = (fn) => {
    const hdrRt = postfx?.getHdrRenderTarget?.();
    if (!hdrRt || typeof renderer.setRenderTarget !== 'function') return fn();
    const prev = renderer.getRenderTarget?.() ?? null;
    renderer.setRenderTarget(hdrRt);
    try {
      return fn();
    } finally {
      renderer.setRenderTarget(prev);
    }
  };

  function precompileSceneShaders(spec) {
    const savedVis = [];
    const savedCounts = [];
    const show = (o) => {
      if (o) {
        savedVis.push([o, o.visible]);
        o.visible = true;
      }
    };
    const showInst = (inst) => {
      if (!inst) return;
      show(inst);
      savedCounts.push([inst, inst.count]);
      if (inst.count === 0) inst.count = 1;
    };
    visitCompileGraph(spec, envParts, show, showInst, { revealMode: true });
    try {
      withHdrCompileTarget(() => renderer.compile(scene, camera));
    } finally {
      for (const [inst, c] of savedCounts) inst.count = c;
      for (let i = savedVis.length - 1; i >= 0; i--) savedVis[i][0].visible = savedVis[i][1];
    }
  }

  async function precompileTargetsSyncBudget(targets, budgetMs, yieldMs, nowFn, maxPerSlice = Infinity) {
    for (let i = 0; i < targets.length;) {
      const start = nowFn();
      let count = 0;
      do {
        const before = renderer.info?.programs?.length ?? -1;
        const t0 = nowFn();
        withHdrCompileTarget(() => renderer.compile?.(targets[i++], camera, scene));
        if ((renderer.info?.programs?.length ?? -1) > before || nowFn() - t0 >= 0.5) count++;
      } while (i < targets.length && count < maxPerSlice && nowFn() - start < budgetMs);
      if (yieldMs > 0 && i < targets.length) await yieldStep(yieldMs);
    }
  }

  async function precompileSceneShadersAsync(spec, opts = {}) {
    const {
      batchSize = 12,
      yieldMs = 16,
      syncBudgetMs = 6,
      maxItemsPerSlice = Infinity,
      expandLeaves = true,
    } = opts;
    const nowFn = opts.nowFn || (() => performance.now());
    const raw = [];
    const add = (o) => o && raw.push(o);
    visitCompileGraph(spec, envParts, add, add);
    const targets = expandLeaves ? expandUniqueMaterialTargets(raw) : raw;
    const hasPar =
      typeof renderer.compileAsync === 'function' &&
      renderer.getContext?.()?.getExtension?.('KHR_parallel_shader_compile');
    if (!hasPar) return precompileTargetsSyncBudget(targets, syncBudgetMs, yieldMs, nowFn, maxItemsPerSlice);
    for (let i = 0; i < targets.length; i += batchSize) {
      const slice = targets.slice(i, i + batchSize);
      await Promise.all(withHdrCompileTarget(() => slice.map((obj) => renderer.compileAsync(obj, camera, scene))));
      if (yieldMs > 0 && i + batchSize < targets.length) await yieldStep(yieldMs);
    }
  }

  const syncPrecomputedGi = (c) => {
    precomputedGi.syncSettings(c);
    Mats.syncGiMaterialDefines(scene, precomputedGi.getShaderMode());
  };
  const setPassU = (k, v) => {
    const u = postfx.getCinematicPass()?.uniforms?.[k];
    if (u) u.value = v;
  };
  const clampMode3 = (m) => Math.max(0, Math.min(3, Number.parseInt(m, 10) || 0));
  const baseSettingsOpts = {
    renderer,
    scene,
    reliefSharedScale,
    skyUniforms: env.skyUniforms,
    oceanUniforms: env.oceanUniforms,
  };
  Object.assign(baseSettingsOpts, {
    postfx,
    sunLight: env.sunLight,
    syncAo: Mats.syncAoUniforms,
    syncPrecomputedGi,
  });
  Object.assign(baseSettingsOpts, {
    syncStaticShadows: staticShadows.syncSettings,
    syncWaterReflections: waterReflections.syncSettings,
  });
  Object.assign(baseSettingsOpts, {
    syncShipReflections: shipReflections.syncSettings,
    syncVolumetricClouds: volumetricClouds.syncSettings,
  });
  baseSettingsOpts.syncOceanDetail = (c) => {
    if (syncOceanMeshDetail(env.oceanMesh, c?.preset, gpuProfile))
      gpuManager.tagResource(env.oceanMesh, { owner: 'environment', scope: 'global' });
  };

  const api = {
    renderer,
    scene,
    camera,
    orbitControls,
    textures,
    materials,
    reliefSharedScale,
    gpuProfile,
    gpuManager,
  };
  Object.assign(api, {
    skyUniforms: env.skyUniforms,
    oceanUniforms: env.oceanUniforms,
    oceanMat: env.oceanMat,
    sunLight: env.sunLight,
  });
  Object.assign(api, {
    hemiLight: env.hemiLight,
    updateBiome: env.updateBiome,
    waterVfx,
    ringCollectVfx,
    waterPenetration,
  });
  Object.assign(api, {
    waterReflections,
    shipReflections,
    volumetricClouds,
    contactAo,
    staticShadows,
    precomputedGi,
    postfx,
  });
  Object.assign(api, {
    precompileSceneShaders,
    precompileSceneShadersAsync,
    syncPrecomputedGi,
    hydrateCanyonPhotogrammetry,
    hydrateJunglePhotogrammetry,
  });
  Object.assign(api, {
    triggerRingCollect: ringCollectVfx.trigger,
    getCloudStats: volumetricClouds.getStats,
    getGiStats: precomputedGi.getStats,
  });
  Object.assign(api, { syncStaticShadows: staticShadows.syncSettings, setShadowDebug: staticShadows.setDebug });
  Object.assign(api, {
    syncWaterReflections: waterReflections.syncSettings,
    setWaterReflDebug: waterReflections.setDebug,
  });
  Object.assign(api, {
    getWaterReflectionStats: waterReflections.getStats,
    syncShipReflections: shipReflections.syncSettings,
  });
  Object.assign(api, {
    setShipReflDebug: shipReflections.setDebug,
    getShipReflDebug: shipReflections.getDebugMode,
  });
  Object.assign(api, {
    getShipReflectionStats: shipReflections.getStats,
    getCloudDebug: volumetricClouds.getDebugMode,
  });
  Object.assign(api, {
    setWaterPenDebug: waterPenetration.setDebug,
    getWaterPenetrationStats: waterPenetration.getStats,
  });
  Object.assign(api, {
    getAaDebugMode: postfx.getAaDebugMode,
    getGpuProfile: () => gpuProfile,
    syncAoUniforms: (c) => Mats.syncAoUniforms(c),
  });
  Object.assign(api, {
    setAoDebug: (en) => Mats.syncAoUniforms(settings, Boolean(en)),
    getAoDebug: () => Mats.SHARED_AO_UNIFORMS.uAoDebug.value > 0.5,
  });
  Object.assign(api, {
    setExposurePulse: (d) => setPassU('uExposure', settings.exposure + d),
    setDesaturate: (a) => setPassU('uDesaturate', clamp(a, 0, 1)),
  });
  Object.assign(api, { hydrateDeferredEnv: (strip, part) => Boolean(env.hydrateHorizonStrips?.(strip, part)) });
  api.setGiDebug = (m) => {
    precomputedGi.setDebugMode(m);
    Mats.syncGiMaterialDefines(scene, precomputedGi.getShaderMode());
  };
  api.applyInterpolatedTransforms = (args) => {
    const def = {
      preset: settings?.preset || 'HIGH',
      smokeBrightness: settings?.smokeBrightness ?? 0.4,
      smokeOpacity: settings?.smokeOpacity ?? 1.0,
    };
    return applyInterpolatedTransforms({ ...def, ...args });
  };
  let boundArwing = null;
  api.applySettings = (c = settings, { rebuildTarget = false } = {}) => {
    if (c?.preset) {
      bakedAoManager?.setMaxUploadsPerFrame?.(resolveAoUploadBudget(c.preset));
      boundArwing?.setQualityPreset?.(c.preset);
    }
    return applyGraphicSettings({ ...baseSettingsOpts, settings: c, rebuildTarget });
  };
  api.applyDynamicResScale = (s) => {
    settings.resScale = s;
    postfx.setDynamicScale?.(s);
    syncPostfxAa(postfx, settings);
  };
  api.setFogNear = (n) => {
    if (scene.fog) scene.fog.near = n;
  };
  api.setCloudDebug = (m) => {
    volumetricClouds.setDebugMode(clampMode3(m));
    volumetricClouds.setDebugSplitPx(postfx.getInternalSize().width * 0.5);
  };
  api.setWaterDebugMode = (m) => {
    waterReflections.setDebug(m === 1);
    waterPenetration.setDebug(m === 2);
  };
  api.getWaterDebugMode = () =>
    waterReflections.getStats().debug ? 1 : waterPenetration.getStats().debug ? 2 : 0;
  api.setAaDebugMode = (m) => {
    const [v, hw] = [clampMode3(m), postfx.getInternalSize().width * 0.5];
    postfx.setAaDebugMode(v);
    Mats.syncSpecularAaUniforms(settings, v, hw);
    volumetricClouds.setDebugSplitPx(hw);
  };
  api.getStaticShadowStats = () => ({
    ...staticShadows.getStats(),
    debug: SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.w > 0.5,
  });
  api.getAoStats = () => {
    const u = Mats.SHARED_AO_UNIFORMS;
    return {
      bake: getAoBakeStats(),
      contact: contactAo.getStats(),
      uniforms: { vert: u.uVertAoIntensity.value, map: u.uAoMapStrength.value, debug: u.uAoDebug.value },
      sectorSwap: bakedAoManager.getStats(),
    };
  };
  api.bindArwingBakedAo = (arwing) => {
    boundArwing = arwing || boundArwing;
    const useLite = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    const onLoad = (tex) => gpuManager?.tagResource?.(tex, { owner: 'arwing', scope: 'global' });
    Tex.hydrateArwingMechanicalPbr(textures, arwing, { useLite, anisotropy: aniso, onLoad });
    return Tex.hydrateArwingBakedAoAtlas(textures, arwing, { onLoad });
  };
  api.bindS1EnemiesBakedAo = (enemyMats) => bakedAoManager.registerEnemyMaterials(1, enemyMats);
  api.bindS2EnemiesBakedAo = (enemyMats) => bakedAoManager.registerEnemyMaterials(2, enemyMats);
  api.bindS3EnemiesBakedAo = (enemyMats) => bakedAoManager.registerEnemyMaterials(3, enemyMats);
  api.syncBakedAoSector = (level, forceSync = false, renderDtSec = 0) => {
    bakedAoManager.setActiveSector(level);
    const committed = bakedAoManager.stepUploads(forceSync ? Infinity : undefined, { instant: forceSync });
    if (forceSync) bakedAoManager.completeBlends();
    else if (renderDtSec > 0) bakedAoManager.stepBlend(renderDtSec);
    return committed;
  };
  api.whenBakedAoReady = (opts) => bakedAoManager.whenReady(opts);
  api.getBakedAoSectorStats = () => bakedAoManager.getStats();
  api.setBakedAoUploadBudget = (n) => bakedAoManager.setMaxUploadsPerFrame(n);
  api.hydrateDeferredTextures = () =>
    Tex.hydrateDeferredTextures(textures)
      ? (Mats.rebindSector3MaterialTextures(materials, textures), true)
      : false;
  api.hydrateDeferredTextureStep = () => {
    const r = Tex.hydrateDeferredTextureStep(textures);
    if (r.hydrated && r.done) Mats.rebindSector3MaterialTextures(materials, textures);
    return r;
  };
  return api;
}
