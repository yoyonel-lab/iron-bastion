// @ts-check
import * as THREE from 'three';
import { FIXED_DT, clamp, lerp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { RCS_JET_SPECS } from '../core/worldSpecs.js';
import { SURFACE_HEX } from './palette.js';
import { SHARED_BLAST_WAVE_STATE } from './pyroVfx.js';

const [_aimDir, _warpProj, _rcsOrig, _rcsTip] = Array.from({ length: 4 }, () => new THREE.Vector3());
const _aimEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const [_retBaseCol, _retHitCol, _retArmorCol] = [
  SURFACE_HEX.reticleNear,
  SURFACE_HEX.reticleHit,
  SURFACE_HEX.reticleArmor,
].map((h) => new THREE.Color(h));
const _rcsDir = [0, 1, 0, -1];
const _rcsCtx = { pivot: null, camera: null, aspect: 16 / 9, halfFovTan: 0.577, shipScale: 0.68 };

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
const computeAcc = (v, dz, sp) =>
  Math.abs(v || 0) <= dz ? 0 : Math.sign(v) * clamp((Math.abs(v) - dz) / sp, 0, 1);

export function projectRcsJetToScreen(spec, pwr, out, off) {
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

export function updateRcsRefractionUniforms(pass, arwing, cam, state, fid = 0) {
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

export function updateBlastWaveUniform(pass, cam) {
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

export function updateRollVortexUniforms(rv, state, dying, t) {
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

export function applyRingInfusionToShip(arwing, inf, state, t) {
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

export function updatePhaseShieldVisual(arwing, state, dying, t) {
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

export function computeRcsRollTorque(kin, state) {
  if (state.rollTimer <= 0) return computeAcc(kin.bankAcc, 22, 135);
  const p = rollProg(state);
  const dir = state.rollDir >= 0 ? 1 : -1;
  if (p < 0.44) return dir * Math.pow(Math.sin((p / 0.44) * Math.PI), 0.62);
  return p > 0.56 && p < 0.98 ? -dir * Math.pow(Math.sin(((p - 0.56) / 0.42) * Math.PI), 0.68) * 0.82 : 0;
}

export function updateWingRcsVisuals(arwing, kin, state, dying, t) {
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

export function updateArwingPlume(arwing, state, thr, visible, t, dt) {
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

export function updateArwingReticles(arwing, kin, state, show) {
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

export function updateArwingContrails(arwing, dying, state, thr) {
  if (!arwing.contrailMat) return;
  const rolling = !dying && state.rollTimer > 0;
  arwing.contrailMat.opacity = dying ? 0 : rolling ? 0.48 : clamp(0.1 + thr * 0.24, 0.08, 0.44);
  for (const c of arwing.contrails)
    [c.scale.x, c.scale.z] = [rolling ? 1.65 : 1.0, rolling ? 1.25 : 0.75 + thr * 0.75];
}

export function updateArwingVisuals(arwing, kin, state, thr, alpha, t, dt = FIXED_DT) {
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

export function updateSpeedLines(sl, state, t, alpha = 1, hideInPhoto = false) {
  if (!sl) return;
  if (hideInPhoto) return void (sl.lines.visible = false);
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
