import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { FIXED_DT, clamp, lerp } from '../core/math.js';
import { sampleWaterSwell } from '../core/waterSurface.js';
import { computeEnemyWingFlap } from '../physics/geometry.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { CAMERA_LIMITS } from '../core/cameraSpecs.js';
import { shouldEnableShadows, resolveSunMode, resolveBloomMode } from '../core/settings.js';
import { isCoarsePointer } from '../core/device.js';
import { probeWebGLGpuProfile, resolveAnisotropyForProfile } from '../core/gpuProfile.js';
import { GPU_PASS_CONTRACTS, resolveProceduralTextureSize } from '../core/gpuBudgets.js';
import { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z } from '../entities/sceneryLod.js';
import { syncEnemyDamageVisuals } from '../entities/enemyDebris.js';
import { computeRingProximity, updateGRingAnimations } from '../entities/scenery.js';
import { RCS_JET_SPECS } from '../entities/ArwingRig.js';
import { createGpuResourceManager } from './gpuResourceManager.js';
import {
  buildTextures,
  applyTextureAnisotropy,
  hydrateDeferredTextures,
  hydrateDeferredTextureStep,
} from './textures.js';
import { SURFACE_HEX } from './palette.js';
import {
  SHARED_AO_UNIFORMS,
  createMaterialLibrary,
  rebindSector3MaterialTextures,
  syncAoUniforms,
  syncSpecularAaUniforms,
  setActiveGiShaderMode,
  syncGiMaterialDefines,
} from './materials.js';
import { getAoBakeStats } from './aoBaker.js';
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

const _aimDir = new THREE.Vector3();
const _aimEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const _retBaseCol = new THREE.Color(SURFACE_HEX.reticleNear);
const _retHitCol = new THREE.Color(SURFACE_HEX.reticleHit);
const _retArmorCol = new THREE.Color(SURFACE_HEX.reticleArmor);
const _ingress = { active: false, dx: 0, dy: 0, dz: 0, pitch: 0, scaleMul: 1 };
const _ingressQuat = new THREE.Quaternion();
const _swellSample = { dx: 0, dy: 0, dz: 0, slopeX: 0, slopeZ: 0, crest: 0 };
const _swellEuler = new THREE.Euler(0, 0, 0, 'XYZ');
const _swellQuat = new THREE.Quaternion();
const _waterBuoyancyCtx = { scrollZ: 0, biomeMix: 0, jungleMix: 0, swellTime: 0, swellHeight: 1.0 };
const SURFACE_CRAFT_KINDS = new Set(['skimmer', 'crawler', 'piranha']);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _warpProj = new THREE.Vector3();
const _rcsWorldOrig = new THREE.Vector3();
const _rcsWorldTip = new THREE.Vector3();

function projectRcsJetToScreen(
  spec,
  power,
  rollSpinPivot,
  camera,
  aspect,
  halfFovTan,
  shipScale,
  outJet,
  outDirArr,
  dirOff
) {
  if (!spec || power <= 0.01) {
    outJet.w = 0;
    return;
  }
  _rcsWorldOrig.set(spec.origin[0], spec.origin[1], spec.origin[2]).applyMatrix4(rollSpinPivot.matrixWorld);
  const jetLen = (0.72 + power * 1.9) * (spec.lenMul || 1);
  _rcsWorldTip
    .set(
      spec.origin[0] + spec.dir[0] * jetLen,
      spec.origin[1] + spec.dir[1] * jetLen,
      spec.origin[2] + spec.dir[2] * jetLen
    )
    .applyMatrix4(rollSpinPivot.matrixWorld);
  const camDist = camera.position.distanceTo(_rcsWorldOrig);
  _rcsWorldOrig.project(camera);
  _rcsWorldTip.project(camera);
  if (_rcsWorldOrig.z > 1 || _rcsWorldOrig.z < -1) {
    outJet.w = 0;
    return;
  }
  const ux = (_rcsWorldOrig.x + 1) * 0.5;
  const uy = (_rcsWorldOrig.y + 1) * 0.5;
  const dx = ((_rcsWorldTip.x + 1) * 0.5 - ux) * aspect;
  const dy = (_rcsWorldTip.y + 1) * 0.5 - uy;
  const dLen = Math.hypot(dx, dy);
  if (dLen > 1e-4) {
    outDirArr[dirOff] = dx / dLen;
    outDirArr[dirOff + 1] = dy / dLen;
  }
  const worldR = (0.75 + power * 1.55) * (spec.lenMul || 1) * shipScale;
  const screenR = clamp(worldR / (2 * Math.max(2.0, camDist) * Math.max(0.1, halfFovTan)), 0.025, 0.26);
  outJet.set(ux, uy, screenR, clamp(power, 0, 1));
}

const _rcsDirScratch = [0, 1, 0, -1];

function pickTopTwoRcsJets(powerArr) {
  let i0 = -1;
  let p0 = 0.01;
  let i1 = -1;
  let p1 = 0.01;
  for (let i = 0; i < powerArr.length; i++) {
    const p = powerArr[i];
    if (p > p0) {
      i1 = i0;
      p1 = p0;
      i0 = i;
      p0 = p;
    } else if (p > p1) {
      i1 = i;
      p1 = p;
    }
  }
  return { i0, p0, i1, p1 };
}

function updateRcsRefractionUniforms(cinematicPass, arwing, camera, state, matrixFrameId = 0) {
  const uJ0 = cinematicPass?.uniforms?.uRcsJet0?.value;
  const uJ1 = cinematicPass?.uniforms?.uRcsJet1?.value;
  const uDir = cinematicPass?.uniforms?.uRcsDir?.value;
  if (!uJ0 || !uJ1 || !uDir) return;
  const rcs = arwing?.rcsThrusters;
  const caps = getStateCaps(state.fsm.current);
  if (caps.dying || !caps.shipVisible || !rcs?.mesh?.visible || !arwing?.rollSpinPivot || !camera) {
    uJ0.w = 0;
    uJ1.w = 0;
    return;
  }
  const pArr = rcs.uniforms.uJetPower.value;
  const { i0, p0, i1, p1 } = pickTopTwoRcsJets(pArr);
  if (!(matrixFrameId > 0 && arwing.shipRoot?.userData?._matrixFrameId === matrixFrameId)) {
    arwing.shipRoot.updateMatrixWorld(true);
  }
  if (!(matrixFrameId > 0 && camera.userData?._matrixFrameId === matrixFrameId)) {
    camera.updateMatrixWorld?.();
  }
  const aspect = camera.aspect || 16 / 9;
  const halfFovTan = Math.tan((((camera.fov || 60) * Math.PI) / 180) * 0.5);
  const shipScale = arwing.shipRoot.scale?.x || 0.68;

  _rcsDirScratch[0] = 0;
  _rcsDirScratch[1] = 1;
  _rcsDirScratch[2] = 0;
  _rcsDirScratch[3] = -1;
  projectRcsJetToScreen(
    i0 >= 0 ? RCS_JET_SPECS[i0] : null,
    i0 >= 0 ? p0 : 0,
    arwing.rollSpinPivot,
    camera,
    aspect,
    halfFovTan,
    shipScale,
    uJ0,
    _rcsDirScratch,
    0
  );
  projectRcsJetToScreen(
    i1 >= 0 ? RCS_JET_SPECS[i1] : null,
    i1 >= 0 ? p1 : 0,
    arwing.rollSpinPivot,
    camera,
    aspect,
    halfFovTan,
    shipScale,
    uJ1,
    _rcsDirScratch,
    2
  );
  uDir.set(_rcsDirScratch[0], _rcsDirScratch[1], _rcsDirScratch[2], _rcsDirScratch[3]);
}

function updateBlastWaveUniform(cinematicPass, camera) {
  const uBw = cinematicPass?.uniforms?.uBlastWave?.value;
  if (!uBw) return;
  if (!SHARED_BLAST_WAVE_STATE.active || !camera) {
    uBw.w = 0;
    return;
  }
  _warpProj.set(SHARED_BLAST_WAVE_STATE.x, SHARED_BLAST_WAVE_STATE.y, SHARED_BLAST_WAVE_STATE.z);
  _warpProj.project(camera);
  if (_warpProj.z > 1 || _warpProj.z < -1) {
    uBw.w = 0;
    return;
  }
  const rad = 0.06 + Math.pow(SHARED_BLAST_WAVE_STATE.progress, 0.65) * 0.85;
  uBw.set((_warpProj.x + 1) * 0.5, (_warpProj.y + 1) * 0.5, rad, SHARED_BLAST_WAVE_STATE.strength);
}

/**
 * Projects the Arwing's barrel-roll energy field and wing RCS air-jets into normalized screen space
 * to drive `CinematicLensPass`'s zero-extra-draw-call refraction & chromatic diffraction uniforms.
 */
export function updateRollRefractionUniforms(cinematicPass, arwing, camera, state, matrixFrameId = 0) {
  const uWarp = cinematicPass?.uniforms?.uRollWarp?.value;
  const uMeta = cinematicPass?.uniforms?.uRollWarpMeta?.value;
  if (!uWarp || !uMeta) return;
  uMeta.z = camera?.aspect || 16 / 9;
  updateRcsRefractionUniforms(cinematicPass, arwing, camera, state, matrixFrameId);
  updateBlastWaveUniform(cinematicPass, camera);
  const caps = getStateCaps(state.fsm.current);
  if (caps.dying || !caps.shipVisible || state.rollTimer <= 0 || !arwing?.shipRoot || !camera) {
    uWarp.w = 0;
    return;
  }
  const rollDur = state.rollDuration || state.shipDamage?.perf?.rollDuration || 0.42;
  const progress = clamp(1 - state.rollTimer / rollDur, 0, 1);
  const env = Math.pow(Math.sin(progress * Math.PI), 0.55);
  if (!(matrixFrameId > 0 && camera.userData?._matrixFrameId === matrixFrameId)) {
    camera.updateMatrixWorld?.();
  }
  _warpProj.copy(arwing.shipRoot.position);
  const camDist = camera.position.distanceTo(_warpProj);
  _warpProj.project(camera);
  if (_warpProj.z > 1 || _warpProj.z < -1) {
    uWarp.w = 0;
    return;
  }
  const halfFovTan = Math.tan((((camera.fov || 60) * Math.PI) / 180) * 0.5);
  const worldR = 5.2 * (arwing.shipRoot.scale?.x || 0.68);
  const screenRadY = clamp(worldR / (2 * Math.max(2.0, camDist) * Math.max(0.1, halfFovTan)), 0.05, 0.58);
  uWarp.set((_warpProj.x + 1) * 0.5, (_warpProj.y + 1) * 0.5, screenRadY, env);
  uMeta.set(
    state.rollDir >= 0 ? 1 : -1,
    clamp((state.rollDeflectFlash || 0) / 0.18, 0, 1),
    camera.aspect || 16 / 9,
    progress
  );
}

function updateReticleFeedback(retNear, state) {
  const mat = retNear?.material;
  const t = state.reticleHitTimer || 0;
  if (t <= 0) {
    if (mat?.color) mat.color.copy(_retBaseCol);
    retNear.scale.setScalar(1);
    retNear.rotation.z = 0;
    return;
  }
  const u = clamp(t / 0.12, 0, 1);
  if (state.reticleHitKind === 'armor') {
    if (mat?.color) mat.color.copy(_retBaseCol).lerp(_retArmorCol, u);
    retNear.scale.setScalar(1 - 0.16 * u);
    retNear.rotation.z = 0.32 * u;
  } else {
    if (mat?.color) mat.color.copy(_retBaseCol).lerp(_retHitCol, u);
    retNear.scale.setScalar(1 + 0.14 * u);
    retNear.rotation.z = 0;
  }
}

function updateRollVortexUniforms(rv, state, dying, liveTime) {
  const u = rv.uniforms;
  u.uColorInner.value.setRGB(0.55, 0.88, 1.0);
  u.uColorOuter.value.setRGB(0.24, 0.74, 0.98);
  if (dying) {
    u.uOpacity.value = 0;
    rv.group.visible = false;
    return;
  }
  if (state.rollTimer > 0) {
    const rollDur = state.rollDuration || state.shipDamage?.perf?.rollDuration || 0.42;
    const progress = clamp(1 - state.rollTimer / rollDur, 0, 1);
    const flicker = (state.shipDamage?.perf?.lostGdiffs || 0) >= 2 ? 0.55 + 0.45 * Math.sin(liveTime * 55) : 1;
    const env = Math.pow(Math.sin(progress * Math.PI), 0.52) * flicker;
    const flash = clamp((state.rollDeflectFlash || 0) / 0.18, 0, 1);
    u.uTime.value = liveTime;
    u.uProgress.value = progress;
    u.uOpacity.value = env;
    u.uRollDir.value = state.rollDir >= 0 ? 1 : -1;
    u.uDeflectFlash.value = flash;
    u.uPhaseMode.value = 0;
    rv.group.visible = true;
    rv.disc.visible = true;
    rv.shroud.visible = true;
    rv.disc.scale.setScalar(0.92 + 0.12 * Math.sin(progress * Math.PI) + flash * 0.14);
    return;
  }
  if (state.phaseInvulnTimer > 0) {
    const endPulse = state.phaseInvulnTimer < 0.6 ? 0.5 + 0.5 * Math.sin(liveTime * 28) : 1;
    u.uTime.value = liveTime;
    u.uProgress.value = 0;
    u.uOpacity.value = (0.24 + 0.08 * Math.sin(liveTime * 8)) * endPulse;
    u.uDeflectFlash.value = 0;
    u.uPhaseMode.value = 1;
    rv.group.visible = true;
    rv.disc.visible = false;
    rv.shroud.visible = true;
    return;
  }
  u.uOpacity.value = 0;
  rv.group.visible = false;
}

function applyRingInfusionToShip(arwing, infusion, state, liveTime) {
  const dying = getStateCaps(state.fsm.current).dying;
  const active = Boolean(!dying && infusion && infusion.alpha > 0.005);
  const shell = arwing?.energyShell;
  if (shell?.uniforms) {
    shell.mesh.visible = active;
    if (active) {
      const su = shell.uniforms;
      su.uTime.value = liveTime;
      su.uProgress.value = infusion.progress ?? 0;
      su.uIntensity.value = infusion.alpha * 1.15;
      su.uColorInner.value.setRGB(infusion.innerR * 1.85, infusion.innerG * 1.85, infusion.innerB * 1.85);
      su.uColorOuter.value.setRGB(infusion.outerR * 1.45, infusion.outerG * 1.45, infusion.outerB * 1.45);
    } else {
      shell.uniforms.uIntensity.value = 0;
    }
  }
  const rv = arwing?.rollVortex;
  if (!active || !rv?.uniforms) return;
  const u = rv.uniforms;
  const a = infusion.alpha;
  u.uColorInner.value.setRGB(infusion.innerR, infusion.innerG, infusion.innerB);
  u.uColorOuter.value.setRGB(infusion.outerR, infusion.outerG, infusion.outerB);
  if (state.rollTimer > 0) {
    u.uDeflectFlash.value = Math.max(u.uDeflectFlash.value, a * 0.85);
    return;
  }
  u.uTime.value = liveTime * 2.4;
  u.uProgress.value = 0;
  u.uOpacity.value = Math.max(u.uOpacity.value, 0.56 * a);
  u.uDeflectFlash.value = a * 0.52;
  u.uPhaseMode.value = 1;
  rv.group.visible = true;
  rv.disc.visible = false;
  rv.shroud.visible = true;
}

function updatePhaseShieldVisual(arwing, state, dying, liveTime) {
  if (arwing.rollVortex?.uniforms) {
    updateRollVortexUniforms(arwing.rollVortex, state, dying, liveTime);
    return;
  }
  if (!arwing.rollRibbon || !arwing.hexMat) return;
  if (dying) {
    arwing.hexMat.opacity = 0;
    arwing.rollRibbon.visible = false;
    return;
  }
  if (state.rollTimer > 0) {
    arwing.rollRibbon.rotation.z = liveTime * 9.0;
    return;
  }
  if (state.phaseInvulnTimer > 0) {
    const endPulse = state.phaseInvulnTimer < 0.6 ? 0.5 + 0.5 * Math.sin(liveTime * 28) : 1;
    arwing.hexMat.opacity = (0.18 + 0.08 * Math.sin(liveTime * 8)) * endPulse;
    arwing.rollRibbon.visible = true;
    arwing.rollRibbon.rotation.z = liveTime * 1.8;
    return;
  }
  arwing.hexMat.opacity = 0;
  arwing.rollRibbon.visible = false;
}

function computeAccSignal(val, deadzone, span) {
  const v = val || 0;
  const mag = Math.abs(v);
  if (mag <= deadzone) return 0;
  return Math.sign(v) * clamp((mag - deadzone) / span, 0, 1);
}

function computeRcsRollTorque(kin, state) {
  if (state.rollTimer > 0) {
    const rollDur = state.rollDuration || state.shipDamage?.perf?.rollDuration || 0.42;
    const p = clamp(1 - state.rollTimer / rollDur, 0, 1);
    const dir = state.rollDir >= 0 ? 1 : -1;
    if (p < 0.44) return dir * Math.pow(Math.sin((p / 0.44) * Math.PI), 0.62);
    if (p > 0.56 && p < 0.98) return -dir * Math.pow(Math.sin(((p - 0.56) / 0.42) * Math.PI), 0.68) * 0.82;
    return 0;
  }
  return computeAccSignal(kin.bankAcc, 22, 135);
}

function updateWingRcsVisuals(arwing, kin, state, dying, liveTime) {
  const rcs = arwing.rcsThrusters;
  if (!rcs?.uniforms) return;
  const pArr = rcs.uniforms.uJetPower.value;
  if (dying) {
    pArr.fill(0);
    rcs.mesh.visible = false;
    return;
  }
  const roll = computeRcsRollTorque(kin, state);
  const latAcc = computeAccSignal(kin.shipAccX, 34, 155);
  // Sustained lateral drift justification: bank angle fires opposite flank air-thruster softly
  const latDrift = computeAccSignal(-(kin.bank || 0), 0.14, 0.42) * 0.58;
  const lat = clamp(latAcc + latDrift, -1, 1);
  const vert = computeAccSignal(kin.shipAccY, 32, 130);
  const speedAcc = kin.speedAcc || 0;
  const brakePwr = state.wasBraking ? clamp(0.54 + clamp(-speedAcc / 210, 0, 1) * 0.46, 0, 1) : 0;
  const boostPwr = state.wasBoosting ? clamp(0.62 + clamp(speedAcc / 260, 0, 1) * 0.38, 0, 1) : 0;

  // Newton's 3rd law 6-DOF superposition across the 10 thruster ports
  pArr[0] = clamp(Math.max(0, roll) + Math.max(0, -vert), 0, 1); // L_UP: roll left (+Z) or dive (-Y)
  pArr[1] = clamp(Math.max(0, -roll) + Math.max(0, vert), 0, 1); // L_DN: roll right (-Z) or climb (+Y)
  pArr[2] = clamp(Math.max(0, -roll) + Math.max(0, -vert), 0, 1); // R_UP: roll right (-Z) or dive (-Y)
  pArr[3] = clamp(Math.max(0, roll) + Math.max(0, vert), 0, 1); // R_DN: roll left (+Z) or climb (+Y)
  pArr[4] = Math.max(0, lat); // SIDE_L: rapid strafe right (+X)
  pArr[5] = Math.max(0, -lat); // SIDE_R: rapid strafe left (-X)
  pArr[6] = brakePwr; // BRAKE_L
  pArr[7] = brakePwr; // BRAKE_R
  pArr[8] = boostPwr; // BOOST_L
  pArr[9] = boostPwr; // BOOST_R

  const parts = state.shipDamage?.parts;
  let active = false;
  for (let i = 0; i < RCS_JET_SPECS.length; i++) {
    if (parts?.[RCS_JET_SPECS[i].wingPart]?.detached) pArr[i] = 0;
    if (pArr[i] > 0.01) active = true;
  }
  rcs.mesh.visible = active;
  if (active) rcs.uniforms.uTime.value = liveTime;
}

function updateArwingContrails(arwing, thrustNorm, dying, state) {
  if (!arwing.contrailMat) return;
  const rolling = !dying && state.rollTimer > 0;
  arwing.contrailMat.opacity = dying ? 0 : rolling ? 0.48 : clamp(0.1 + thrustNorm * 0.24, 0.08, 0.44);
  const trailScaleX = rolling ? 1.65 : 1.0;
  const trailScaleZ = rolling ? 1.25 : 0.75 + thrustNorm * 0.75;
  for (let i = 0; i < arwing.contrails.length; i++) {
    arwing.contrails[i].scale.x = trailScaleX;
    arwing.contrails[i].scale.z = trailScaleZ;
  }
}

function updateArwingReticles(arwing, kin, state, showReticles) {
  arwing.reticleNear.visible = showReticles;
  arwing.reticleFar.visible = showReticles;
  if (!showReticles) return;
  _aimEuler.set(kin.aimPitch, kin.aimYaw, 0, 'YXZ');
  _aimDir.set(0, 0, -1).applyEuler(_aimEuler);
  arwing.reticleNear.position.copy(_aimDir).multiplyScalar(30);
  arwing.reticleFar.position.copy(_aimDir).multiplyScalar(65);
  updateReticleFeedback(arwing.reticleNear, state);
}

function updateArwingPlume(arwing, state, thrustNorm, plumeVisible, liveTime, renderDt = FIXED_DT) {
  arwing.plumeGroup.visible = plumeVisible;
  if (!plumeVisible) return;
  const tu = arwing.triPlumeUniforms;
  if (tu) {
    tu.uTime.value = liveTime;
    tu.uThrust.value = clamp(thrustNorm, 0.15, 1.35);
    if (renderDt > 0) {
      const fastA = 1 - Math.exp(-15.0 * renderDt);
      const slowA = 1 - Math.exp(-7.6 * renderDt);
      tu.uBoostMix.value += ((state.wasBoosting ? 1 : 0) - tu.uBoostMix.value) * fastA;
      tu.uBrakeMix.value += ((state.wasBraking ? 1 : 0) - tu.uBrakeMix.value) * fastA;
      tu.uHoverMix.value += ((state.fsm?.activePhase === 2 ? 1 : 0) - tu.uHoverMix.value) * slowA;
    }
    return;
  }
  const pulse = 1.0 + Math.sin(liveTime * 42) * 0.09;
  arwing.plumeGroup.scale.set(
    0.85 + thrustNorm * 0.35,
    0.85 + thrustNorm * 0.35,
    (0.65 + thrustNorm * 0.88) * pulse
  );
  arwing.shockDiamond.position.z = 0.55 + Math.sin(liveTime * 55) * 0.08;
}

function updateArwingVisuals(arwing, kin, state, thrustNorm, alpha, liveTime, renderDt = FIXED_DT) {
  const caps = getStateCaps(state.fsm.current);
  const dying = caps.dying;
  arwing.shipRoot.visible = caps.shipVisible;
  if (!caps.shipVisible) return;
  arwing.syncDamageVisuals?.(state.shipDamage);

  arwing.shipRoot.position.lerpVectors(kin.shipPrevPos, kin.shipPos, alpha);
  if (kin.shipPrevJolt && kin.shipJolt) {
    arwing.shipRoot.position.x += lerp(kin.shipPrevJolt.x, kin.shipJolt.x, alpha);
    arwing.shipRoot.position.y += lerp(kin.shipPrevJolt.y, kin.shipJolt.y, alpha);
    arwing.shipRoot.position.z += lerp(kin.shipPrevJolt.z, kin.shipJolt.z, alpha);
  }
  arwing.attitudePivot.quaternion.slerpQuaternions(kin.prevAttitudeQuat, kin.currAttitudeQuat, alpha);
  arwing.attitudePivot.position.y = dying ? 0 : Math.sin(liveTime * Math.PI * 2 * 0.55) * 0.04;
  arwing.rollSpinPivot.quaternion.slerpQuaternions(kin.prevRollQuat, kin.currRollQuat, alpha);

  const rollRate = dying ? 0 : clamp(kin.bankVel * 0.14 + kin.bank * 0.65, -0.52, 0.52);
  arwing.ailerons[0].rotation.x = rollRate;
  arwing.ailerons[1].rotation.x = -rollRate;
  const yawRate = dying ? 0 : clamp(kin.yaw * 1.8, -0.45, 0.45);
  for (let i = 0; i < arwing.rudders.length; i++) {
    arwing.rudders[i].rotation.y = yawRate;
  }

  updateArwingPlume(arwing, state, thrustNorm, caps.plumeVisible, liveTime, renderDt);
  updatePhaseShieldVisual(arwing, state, dying, liveTime);
  updateWingRcsVisuals(arwing, kin, state, dying, liveTime);
  updateArwingContrails(arwing, thrustNorm, dying, state);
  updateArwingReticles(arwing, kin, state, caps.canFire);
}

function updateSpeedLines(speedLines, state, liveTime, alpha = 1) {
  if (!speedLines) return;
  const started = getStateCaps(state.fsm.current).started;
  const warp = state.warpLinesBoost || 0;
  const scrolling = state.fsm.activePhase === 1 || Boolean(state.bossApproachActive);
  const scrollSpeed = scrolling ? Math.max(0, state.worldSpeed || 0) : 0;
  const speedFactor = clamp((scrollSpeed - 14) / 58, 0, 1.5);
  const opacity = clamp(speedFactor * 0.23 + warp * 0.45, 0, 0.78);
  if (!started || opacity <= 0.005) {
    speedLines.lines.visible = false;
    return;
  }
  speedLines.lines.visible = true;
  const renderScrollZ = lerp(state.prevWorldScrollZ ?? state.worldScrollZ, state.worldScrollZ, alpha);
  const scrollPhase = renderScrollZ + warp * liveTime * 95;
  const streakLenScale = 0.75 + speedFactor * 1.11 + warp * 2.4;
  const yOff = state.plateauY || 0;
  speedLines.mat.opacity = opacity;
  const u = speedLines.uniforms || speedLines.mat?.uniforms;
  if (u) {
    u.uScrollPhase.value = scrollPhase;
    u.uStreakLenScale.value = streakLenScale;
    u.uYOff.value = yOff;
    u.uOpacity.value = opacity;
  }
}

const _wfMat4 = new THREE.Matrix4();
const _wfPos = new THREE.Vector3();
const _wfQuat = new THREE.Quaternion();
const _wfScale = new THREE.Vector3();

function updateWaterfallVisuals(ud, liveTime) {
  if (ud.waterfallMat) ud.waterfallMat.uniforms.uTime.value = liveTime;
  if (!ud.mistInst || !ud.mistSpecs) return;
  const specs = ud.mistSpecs;
  for (let i = 0; i < specs.length; i++) {
    const sp = specs[i];
    const s = (sp.scale || 1) * (0.88 + Math.sin(liveTime * 2.1 + i * 1.15) * 0.22);
    const bobY = sp.y + Math.sin(liveTime * 1.7 + i * 0.95) * 0.65;
    const driftX = sp.x + Math.cos(liveTime * 0.9 + i * 1.3) * 0.55;
    _wfPos.set(driftX, bobY, sp.z);
    _wfScale.set(s * 1.35, s * 0.72, s * 1.15);
    _wfMat4.compose(_wfPos, _wfQuat, _wfScale);
    ud.mistInst.setMatrixAt(i, _wfMat4);
  }
  ud.mistInst.instanceMatrix.needsUpdate = true;
}

const _pyroEmitPos = new THREE.Vector3();

function emitOilRigPyro(s, liveTime, arenas, renderDt, simFrozen) {
  const ud = s.mesh.userData;
  const sc = s.mesh.scale.x || 1;
  if (ud.flareFlame) ud.flareFlame.visible = false;
  if (ud.puffs?.[0]?.parent) ud.puffs[0].parent.visible = false;
  if (!arenas?.pushPyroFlame || !ud.flareFlame || s.mesh.position.z < -260 || s.mesh.position.z > 34) return;
  // O(1) world-space nozzle transform without recursive child matrix traversal every frame
  s.mesh.updateMatrix();
  _pyroEmitPos.copy(ud.flareFlame.position).applyMatrix4(s.mesh.matrix);
  _pyroEmitPos.y -= 1.85 * sc;
  arenas.pushPyroFlame(_pyroEmitPos, {
    width: 1.85 * sc,
    height: 4.8 * sc,
    phase: liveTime + s.mesh.position.x * 0.13,
    intensity: 1.05,
    tiltX: 0.75 * sc,
    tiltZ: 0.3 * sc,
    heatTint: 0.92,
    alphaMul: 0.92,
  });
  if (simFrozen || renderDt <= 0) return;
  ud._pyroSmokeAcc = (ud._pyroSmokeAcc || 0) + renderDt;
  if (ud._pyroSmokeAcc >= 0.085) {
    ud._pyroSmokeAcc = 0;
    _pyroEmitPos.y += 2.15 * sc;
    arenas.emitPyroSmoke?.(_pyroEmitPos, {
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
    arenas.emitPyroSparks?.(_pyroEmitPos, 1, {
      speed: 6.5,
      upward: 9.5,
      life: 0.45,
      length: 0.38,
      width: 0.075,
      jitter: 0.35 * sc,
      hot: true,
    });
  }
}

function updateOilRigVisuals(s, liveTime, arenas = null, renderDt = 0, simFrozen = false) {
  const ud = s.mesh.userData;
  ud.strobe.visible = Math.sin(liveTime * 4.5 + s.mesh.position.x) > 0.35;
  if (arenas?.pushPyroFlame) {
    emitOilRigPyro(s, liveTime, arenas, renderDt, simFrozen);
    return;
  }
  const flick = 0.82 + Math.sin(liveTime * 27 + s.mesh.position.x) * 0.24 + Math.cos(liveTime * 43) * 0.14;
  ud.flareFlame.scale.set(0.9 + flick * 0.2, flick * 1.18, 0.9 + flick * 0.2);
  for (let pi = 0; pi < ud.puffs.length; pi++) {
    const pf = ud.puffs[pi];
    const cyc = (liveTime * 0.45 + pi * 0.25) % 1;
    pf.position.y = cyc * 9.0;
    pf.position.x = cyc * 3.8;
    pf.scale.setScalar(0.8 + cyc * 1.4);
  }
}

function animateRaftBuoyancy(s, liveTime, waterCtx) {
  const jMix = waterCtx?.jungleMix ?? 0;
  if (jMix < 0.999) {
    const px = s.mesh.position.x;
    const pz = s.mesh.position.z;
    sampleWaterSwell(
      px,
      pz - (waterCtx?.scrollZ ?? 0),
      waterCtx?.swellTime ?? liveTime,
      waterCtx?.biomeMix ?? 0,
      jMix,
      pz,
      _swellSample,
      waterCtx?.swellHeight ?? 1.0
    );
    s.mesh.position.y += _swellSample.dy * 0.9;
    s.mesh.rotation.x = clamp(-_swellSample.slopeZ * 0.55, -0.26, 0.26) + (s.physTiltX || 0);
    s.mesh.rotation.z = clamp(_swellSample.slopeX * 0.55, -0.26, 0.26) + (s.physTiltZ || 0);
    return;
  }
  s.mesh.position.y += Math.sin(liveTime * 2.5 + s.currPos.x) * 0.14;
  s.mesh.rotation.x = s.physTiltX || 0;
  s.mesh.rotation.z = Math.sin(liveTime * 1.9 + s.currPos.z * 0.05) * 0.055 + (s.physTiltZ || 0);
}

function animateSceneryProp(s, liveTime, arenas = null, renderDt = 0, simFrozen = false, waterCtx = null) {
  const lod0Vis = s.mesh.userData?.lod0Root ? s.mesh.userData.lod0Root.visible : true;
  if (s.kind === 'oilrig' && lod0Vis) updateOilRigVisuals(s, liveTime, arenas, renderDt, simFrozen);
  else if (s.kind === 'bastion' && lod0Vis) s.mesh.userData.radarDish.rotation.y = liveTime * 1.3;
  else if (s.kind === 'waterfall') updateWaterfallVisuals(s.mesh.userData, liveTime);
  else if (s.kind === 'raft') animateRaftBuoyancy(s, liveTime, waterCtx);
  else if (s.physActive) {
    s.mesh.rotation.x = s.physTiltX || 0;
    s.mesh.rotation.z = s.physTiltZ || 0;
  } else if (s.mesh.rotation.x !== 0 || s.mesh.rotation.z !== 0) {
    s.mesh.rotation.x = 0;
    s.mesh.rotation.z = 0;
  }
}

function updateSceneryVisuals(
  sceneryList,
  alpha,
  liveTime,
  camera,
  state,
  arenas = null,
  renderDt = 0,
  simFrozen = false,
  waterCtx = null
) {
  const phase = state?.fsm?.activePhase ?? 1;
  const scrolling = Boolean(state?.bossApproachActive);
  const thirdCam = Boolean(state?.debugThirdCamActive);
  const maxZ = thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z;
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (s.approachCleared) continue;
    const inExtendedHorizon =
      (phase === 1 || scrolling) &&
      s.kind !== 'waterfall' &&
      s.currPos.z > EXTENDED_SCENERY_MIN_Z &&
      s.currPos.z < maxZ;
    if (!s.mesh.visible && !inExtendedHorizon) continue;
    s.mesh.position.lerpVectors(s.prevPos, s.currPos, alpha);
    animateSceneryProp(s, liveTime, arenas, renderDt, simFrozen, waterCtx);
  }
  if (sceneryList.bossBackdrop?.visible) {
    const bd = sceneryList.bossBackdrop;
    if (scrolling && bd.userData.currZ !== undefined) {
      bd.position.z = lerp(bd.userData.prevZ ?? bd.userData.currZ, bd.userData.currZ, alpha);
    }
    updateWaterfallVisuals(bd.userData, liveTime);
  }
  sceneryList.syncInstances?.({ camera, phase, scrolling, thirdCam });
}

function animateAmazonEnemy(e, liveTime, alpha = 1) {
  const anim = e.mesh.userData?.anim;
  if (!anim) return;
  if (anim.type === 'bird') {
    const flap =
      e.wingFlap !== undefined
        ? lerp(e.prevWingFlap ?? e.wingFlap, e.wingFlap, alpha)
        : computeEnemyWingFlap(e, liveTime);
    e.renderWingFlap = flap;
    anim.wingL.rotation.z = -flap;
    anim.wingR.rotation.z = flap;
  } else if (anim.type === 'caiman') {
    const jaw = e.caimanJaw ?? 0.14 + Math.max(0, Math.sin(liveTime * 5.2 + e.patternOffset)) * 0.34;
    anim.jawPivot.rotation.x = -jaw;
  } else if (anim.type === 'spider') {
    anim.coreSpinner.rotation.y = liveTime * 3.6 + e.patternOffset;
    const lift = e.spiderLift !== undefined ? lerp(e.prevSpiderLift ?? e.spiderLift, e.spiderLift, alpha) : 0;
    e.renderSpiderLift = lift;
    anim.legsPivot.position.y = lift * -0.26;
    anim.legsPivot.rotation.x = lift * 0.24;
  } else if (anim.type === 'gunship') {
    anim.rotorL.rotation.z = liveTime * 18.0;
    anim.rotorR.rotation.z = -liveTime * 18.0;
  }
}

function interpolateDebrisPool(dPool, alpha) {
  if (!dPool) return;
  for (let i = 0; i < dPool.activeCount; i++) {
    const d = dPool.slots[dPool.activeIndices[i]];
    d.mesh.position.lerpVectors(d.prevPos, d.currPos, alpha);
    d.mesh.quaternion.slerpQuaternions(d.prevQuat, d.currQuat, alpha);
    d.mesh.scale.setScalar(d.scale || 1);
  }
}

function applySurfaceCraftBuoyancy(e, liveTime, waterCtx) {
  if (!waterCtx || waterCtx.jungleMix >= 0.999 || !SURFACE_CRAFT_KINDS.has(e.kind)) return;
  if (_ingress.active) return;
  const px = e.mesh.position.x;
  const pz = e.mesh.position.z;
  sampleWaterSwell(
    px,
    pz - waterCtx.scrollZ,
    waterCtx.swellTime ?? liveTime,
    waterCtx.biomeMix,
    waterCtx.jungleMix,
    pz,
    _swellSample,
    waterCtx.swellHeight ?? 1.0
  );
  e.mesh.position.y += _swellSample.dy * 0.85;
  _swellEuler.set(
    clamp(-_swellSample.slopeZ * 0.42, -0.22, 0.22),
    0,
    clamp(_swellSample.slopeX * 0.42, -0.22, 0.22)
  );
  _swellQuat.setFromEuler(_swellEuler);
  e.mesh.quaternion.multiply(_swellQuat);
}

function applyEnemyRenderPose(e, alpha, liveTime, waterCtx = null) {
  if (e.dmgVisualDirty || e.hitFlash > 0 || e._hadHitFlash) syncEnemyDamageVisuals(e);
  e.mesh.position.lerpVectors(e.prevPos, e.currPos, alpha);
  e.mesh.quaternion.slerpQuaternions(e.prevQuat, e.currQuat, alpha);
  const renderAge = e.age !== undefined ? Math.max(0, e.age - (1 - alpha) * FIXED_DT) : 0;
  computeEnemyIngress(e, renderAge, e.mesh.position.z, _ingress);
  if (_ingress.active) {
    e.mesh.position.x += _ingress.dx;
    e.mesh.position.y += _ingress.dy;
    e.mesh.position.z += _ingress.dz;
    if (_ingress.pitch !== 0) {
      _ingressQuat.setFromAxisAngle(_xAxis, _ingress.pitch);
      e.mesh.quaternion.multiply(_ingressQuat);
    }
  }
  applySurfaceCraftBuoyancy(e, liveTime, waterCtx);
  const baseScale = e.baseScale || 1;
  const flashScale = e.hitFlash > 0 ? 1 + (e.hitFlash / 0.09) * 0.14 : 1;
  e.mesh.scale.setScalar(baseScale * _ingress.scaleMul * flashScale);
  animateAmazonEnemy(e, liveTime, alpha);
}

function applyRingRenderPose(r, alpha, shipPos) {
  r.mesh.position.lerpVectors(r.prevPos, r.currPos, alpha);
  const renderAge = r.age !== undefined ? Math.max(0, r.age - (1 - alpha) * FIXED_DT) : 0;
  computeRingIngress(r, renderAge, r.mesh.position.z, _ingress);
  if (_ingress.active) r.mesh.position.z += _ingress.dz;
  r.mesh.scale?.setScalar?.(_ingress.scaleMul);
  if (r.mesh.userData?.setProximity) {
    r.mesh.userData.setProximity(computeRingProximity(r.mesh.position, shipPos));
  }
}

function interpolateArenas(
  arenas,
  alpha,
  liveTime,
  shipPos = null,
  camera = null,
  waterY = 0,
  preset = null,
  smokeBrightness = null,
  smokeOpacity = null,
  waterCtx = null
) {
  const enemyPoolList = arenas.enemyPoolList;
  for (let pi = 0; pi < enemyPoolList.length; pi++) {
    const pool = enemyPoolList[pi];
    for (let i = 0; i < pool.activeCount; i++) {
      applyEnemyRenderPose(pool.slots[pool.activeIndices[i]], alpha, liveTime, waterCtx);
    }
  }

  const pPool = arenas.projectilePool;
  for (let i = 0; i < pPool.activeCount; i++) {
    const p = pPool.slots[pPool.activeIndices[i]];
    p.mesh.position.lerpVectors(p.prevPos, p.currPos, alpha);
  }
  if (arenas.syncProjectileInstances) arenas.syncProjectileInstances();
  if (arenas.syncFireballInstances) {
    arenas.syncFireballInstances(camera, waterY, preset, smokeBrightness, smokeOpacity);
  }

  updateGRingAnimations(liveTime);
  const rPools = arenas.ringPoolList;
  for (let pi = 0; pi < rPools.length; pi++) {
    const pool = rPools[pi];
    for (let i = 0; i < pool.activeCount; i++) {
      applyRingRenderPose(pool.slots[pool.activeIndices[i]], alpha, shipPos);
    }
  }

  interpolateDebrisPool(arenas.debrisPool, alpha);
}

function syncSingleBossIngress(b, bossKey, isRevealing, revealT) {
  if (!b?.root) return;
  const ud = b.root.userData;
  if (!ud.baseRootPos) {
    ud.baseRootPos = { x: b.root.position.x, y: b.root.position.y, z: b.root.position.z };
  }
  const base = ud.baseRootPos;
  if (isRevealing && b.root.visible) {
    computeBossIngress(bossKey, revealT, _ingress);
    if (_ingress.active) {
      b.root.position.set(base.x + _ingress.dx, base.y + _ingress.dy, base.z + _ingress.dz);
      ud._ingressApplied = true;
      return;
    }
  }
  if (ud._ingressApplied) {
    b.root.position.set(base.x, base.y, base.z);
    ud._ingressApplied = false;
  }
}

function syncAnchoredBossInterp(b, isAnchored, alpha) {
  if (!b?.root || !isAnchored || !b.root.visible || b.currRootZ === undefined) return;
  b.root.position.z = lerp(b.prevRootZ ?? b.currRootZ, b.currRootZ, alpha);
  b.root.userData._anchoredInterpApplied = true;
}

function restoreSingleBossIngress(b) {
  const ud = b?.root?.userData;
  if (!ud) return;
  if (ud._ingressApplied && ud.baseRootPos) {
    b.root.position.set(ud.baseRootPos.x, ud.baseRootPos.y, ud.baseRootPos.z);
    ud._ingressApplied = false;
  }
  if (ud._anchoredInterpApplied && b.currRootZ !== undefined) {
    b.root.position.z = b.currRootZ;
    ud._anchoredInterpApplied = false;
  }
}

/**
 * Restores all render-only boss transform offsets (S3 Boa visual emergence + S1/S2 fractional
 * `alpha < 1` anchored approach interpolation) before any 60Hz physics tick so boss world-space
 * hitboxes stay bit-for-bit invariant to render cadence (0 Hz, 1/180 Hz, 60 Hz, 120/144 Hz).
 */
export function restoreBossIngressVisuals(boss = null, canyonBoss = null, boaBoss = null) {
  restoreSingleBossIngress(boss);
  restoreSingleBossIngress(canyonBoss);
  restoreSingleBossIngress(boaBoss);
}

function emitBossDamagedPyro(bosses, liveTime, renderDt, simFrozen, arenas) {
  if (!arenas?.pushPyroFlame) return;
  for (let bi = 0; bi < bosses.length; bi++) {
    const b = bosses[bi];
    const gens = b?.shieldGens || b?.generators;
    if (!b?.root?.visible || !gens?.length) continue;
    for (let gi = 0; gi < gens.length; gi++) {
      const gen = gens[gi];
      if (gen.alive || !gen.group) continue;
      gen.group.getWorldPosition(_pyroEmitPos);
      arenas.pushPyroFlame(_pyroEmitPos, {
        width: 1.65,
        height: 4.2,
        phase: liveTime + gi * 1.7,
        intensity: 1.12,
        tiltX: 0.4,
        tiltZ: 0.8,
        heatTint: 1.0,
        alphaMul: 0.9,
      });
      if (simFrozen || renderDt <= 0) continue;
      gen._pyroAcc = (gen._pyroAcc || 0) + renderDt;
      if (gen._pyroAcc >= 0.18) {
        gen._pyroAcc = 0;
        _pyroEmitPos.y += 2.2;
        arenas.emitPyroSmoke?.(_pyroEmitPos, {
          size: 1.55,
          growRate: 2.0,
          life: 1.45,
          heat: 0.34,
          alphaMul: 0.72,
          vy: 4.2,
          spread: 2.0,
        });
        arenas.emitPyroSparks?.(_pyroEmitPos, 3, {
          speed: 14,
          upward: 11,
          life: 0.55,
          length: 0.6,
          width: 0.1,
          hot: true,
        });
      }
    }
  }
}

function updateBossIngressVisuals(state, alpha, boss, canyonBoss, boaBoss) {
  const anchored = Boolean(state.bossApproachActive);
  syncAnchoredBossInterp(boss, anchored && state.level === 1, alpha);
  syncAnchoredBossInterp(canyonBoss, anchored && state.level === 2, alpha);
  const inBoaReveal =
    !state.debugBossIngressOff && state.fsm?.current === GAME_STATE.BOSS_REVEAL && state.level === 3;
  syncSingleBossIngress(boaBoss, 'boa', inBoaReveal, state.bossRevealT ?? 1);
}

/**
 * Render-frame state interpolation (alpha = accumulator / FIXED_DT) plus live
 * shader/rig/speed-line updates at native monitor refresh rate with zero allocations.
 */
function syncCameraFocal(camera, nextFocal) {
  const prevApplied = camera.userData?._appliedFocal;
  const prevAspect = camera.userData?._appliedAspect;
  const aspectChanged = prevAspect !== undefined && Math.abs(camera.aspect - prevAspect) > 1e-4;
  if (
    prevApplied === undefined ||
    aspectChanged ||
    Math.abs(nextFocal - prevApplied) > CAMERA_LIMITS.focalUpdateEps
  ) {
    camera.setFocalLength(nextFocal);
    if (camera.userData) {
      camera.userData._appliedFocal = nextFocal;
      camera.userData._appliedAspect = camera.aspect;
    }
  }
}

export function applyInterpolatedTransforms({
  alpha,
  liveTime,
  state,
  kin,
  arwing,
  boss = null,
  canyonBoss = null,
  boaBoss = null,
  camera,
  renderCamera = camera,
  orbitControls,
  sceneryList,
  canyonSceneryList = [],
  jungleSceneryList = [],
  speedLines,
  arenas,
  ringCollectVfx = null,
  renderDt = 0,
  preset = null,
  smokeBrightness = null,
  smokeOpacity = null,
}) {
  const thrustNorm = clamp((state.worldSpeed - 30) / 72, 0.2, 1.5);
  updateArwingVisuals(arwing, kin, state, thrustNorm, alpha, liveTime, renderDt);
  if (ringCollectVfx) {
    const infusion = ringCollectVfx.update(renderDt, arwing.shipRoot.position);
    applyRingInfusionToShip(arwing, infusion, state, liveTime);
  } else if (arwing?.energyShell?.mesh) {
    arwing.energyShell.mesh.visible = false;
  }

  if (!getStateCaps(state.fsm.current).simFrozen) {
    camera.position.lerpVectors(kin.camPrevPos, kin.camPos, alpha);
    if (kin.camPrevShake && kin.camShake) {
      camera.position.x += lerp(kin.camPrevShake.x, kin.camShake.x, alpha);
      camera.position.y += lerp(kin.camPrevShake.y, kin.camShake.y, alpha);
      camera.position.z += lerp(kin.camPrevShake.z, kin.camShake.z, alpha);
    }
    camera.quaternion.slerpQuaternions(kin.camPrevQuat, kin.camQuat, alpha);
    syncCameraFocal(camera, lerp(kin.prevFocal ?? kin.focal, kin.focal, alpha));
  } else {
    orbitControls.update();
  }

  updateSpeedLines(speedLines, state, liveTime, alpha);
  const activeScenery =
    state.level === 3 && jungleSceneryList.length > 0
      ? jungleSceneryList
      : state.level === 2 && canyonSceneryList.length > 0
        ? canyonSceneryList
        : sceneryList;
  const simFrozen = getStateCaps(state.fsm.current).simFrozen;
  _waterBuoyancyCtx.scrollZ = lerp(
    state.prevWorldScrollZ ?? state.worldScrollZ ?? 0,
    state.worldScrollZ ?? 0,
    alpha
  );
  _waterBuoyancyCtx.biomeMix = state.biomeMix || 0;
  _waterBuoyancyCtx.jungleMix = state.jungleMix || 0;
  _waterBuoyancyCtx.swellTime = SHARED_WATER_UNIFORMS.uSwellTime.value || liveTime;
  _waterBuoyancyCtx.swellHeight = SHARED_WATER_UNIFORMS.uSwellHeight.value;
  updateSceneryVisuals(
    activeScenery,
    alpha,
    liveTime,
    renderCamera || camera,
    state,
    arenas,
    renderDt,
    simFrozen,
    _waterBuoyancyCtx
  );
  updateBossIngressVisuals(state, alpha, boss, canyonBoss, boaBoss);
  emitBossDamagedPyro([boss, canyonBoss, boaBoss], liveTime, renderDt, simFrozen, arenas);
  if (!simFrozen && renderDt > 0 && arenas.stepPyroContinuous) {
    arenas.stepPyroContinuous(renderDt, state.worldSpeed ?? 0, state.plateauY || 0);
  }
  interpolateArenas(
    arenas,
    alpha,
    liveTime,
    arwing?.shipRoot?.position || null,
    renderCamera || camera,
    state.plateauY || 0,
    preset,
    smokeBrightness,
    smokeOpacity,
    _waterBuoyancyCtx
  );
  return activeScenery;
}

/** Enables shadow casting/receiving across an entity Three.js hierarchy. */
export function enableMeshShadows(root) {
  root?.traverse?.((obj) => {
    if (obj.isMesh && !obj.userData?.isEnergyShell) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
}

function syncReliefDefines(scene, pomEnabled) {
  if (typeof scene?.traverse !== 'function') return;
  scene.traverse((obj) => {
    if (!obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      if (!m?.userData?.reliefScaleUniform) continue;
      m.defines = m.defines || {};
      const had = Boolean(m.defines.USE_RELIEF);
      if (pomEnabled) m.defines.USE_RELIEF = 1;
      else delete m.defines.USE_RELIEF;
      if (had !== pomEnabled) m.needsUpdate = true;
    }
  });
}

const AA_DEBUG_FXAA_MAP = [null, 2.0, 3.0, 0.0];

function syncPostfxAa(postfx, settings) {
  const dbg = postfx?.getAaDebugMode?.() ?? 0;
  const width = postfx?.getInternalSize?.()?.width;
  syncSpecularAaUniforms(settings, dbg, width ? width * 0.5 : null);
}

function syncFallbackBloom(postfx, cfg) {
  const mode = resolveBloomMode(cfg);
  const bloomPass = postfx?.getBloomPass?.();
  if (bloomPass) {
    bloomPass.strength = cfg.bloomStr;
    bloomPass.enabled = mode === 'unreal' || mode === 'kawase';
  }
  const u = postfx?.getCinematicPass?.()?.uniforms;
  if (u?.uFastBloom) u.uFastBloom.value = mode === 'fast' ? cfg.bloomStr * 1.8 : 0;
}

function syncPostfxUniforms(postfx, cfg) {
  if (typeof postfx?.syncBloomMode === 'function') postfx.syncBloomMode(cfg);
  else syncFallbackBloom(postfx, cfg);
  const u = postfx?.getCinematicPass?.()?.uniforms;
  if (!u) return;
  if (u.uExposure) u.uExposure.value = cfg.exposure;
  if (u.uGrainIntensity) u.uGrainIntensity.value = cfg.grain;
  if (u.uChromaticAberration) u.uChromaticAberration.value = cfg.ca;
  if (u.uFxaaMode) {
    const dbg = postfx?.getAaDebugMode?.() || 0;
    u.uFxaaMode.value = AA_DEBUG_FXAA_MAP[dbg] ?? (cfg.fxaa ? 1.0 : 0.0);
  }
}

/**
 * Pure graphics-layer settings applicator (exposure, IBL, POM relief defines, AO, GI,
 * static shadows, planar water reflections, sky/ocean uniforms, PostFX, render targets).
 */
export function applyGraphicSettings({
  settings,
  renderer,
  scene,
  reliefSharedScale,
  skyUniforms = null,
  oceanUniforms = null,
  postfx,
  sunLight = null,
  syncAo = null,
  syncPrecomputedGi = null,
  syncStaticShadows = null,
  syncWaterReflections = null,
  syncShipReflections = null,
  syncVolumetricClouds = null,
  syncOceanDetail = null,
  rebuildTarget = false,
}) {
  if (renderer) renderer.toneMappingExposure = settings.exposure;
  if (scene) scene.environmentIntensity = settings.ibl;
  const pomEnabled = Number.parseInt(settings.pomMode, 10) !== 0;
  if (reliefSharedScale) reliefSharedScale.value = pomEnabled ? 0.016 : 0.0;
  syncReliefDefines(scene, pomEnabled);
  syncAo?.(settings);
  syncPrecomputedGi?.(settings);
  syncStaticShadows?.(settings);
  syncWaterReflections?.(settings);
  syncShipReflections?.(settings);
  syncVolumetricClouds?.(settings);
  syncWaterSwellSettings(settings);
  syncOceanDetail?.(settings);
  if (skyUniforms?.uSunDiscScale) {
    skyUniforms.uSunDiscScale.value = resolveSunMode(settings) >= 1 ? 1.0 : 0.0;
  }
  if (oceanUniforms?.uWaterQuality) {
    oceanUniforms.uWaterQuality.value =
      settings.preset === 'MOBILE' || settings.preset === 'PERFORMANCE' ? 0.0 : 1.0;
  }
  syncPostfxUniforms(postfx, settings);
  const shadowsOn = shouldEnableShadows(settings);
  if (sunLight) sunLight.castShadow = shadowsOn;
  if (renderer?.shadowMap) renderer.shadowMap.enabled = shadowsOn;
  if (rebuildTarget) postfx?.buildComposer?.();
  else postfx?.resizeRenderer?.();
  syncPostfxAa(postfx, settings);
}

/**
 * Centralized Graphic Engine:
 * - Owns WebGLRenderer, Scene, PerspectiveCamera, OrbitControls, Textures, Materials, Environment, and PostFX
 * - Centralizes shader uniform syncing, interpolated transform updates, and GPU rendering
 */
export function createGraphicEngine({
  settings,
  fitCanvas = () => {},
  isProfilerOpen = () => false,
  checkShaderErrors = false,
  deferSecondaryBootAssets = false,
  createRenderer = (opts) => new THREE.WebGLRenderer(opts),
  createControls = (cam, dom) => new OrbitControls(cam, dom),
}) {
  const renderer = createRenderer({
    antialias: false,
    powerPreference: 'high-performance',
  });
  if (renderer.debug) renderer.debug.checkShaderErrors = Boolean(checkShaderErrors);
  renderer.info.autoReset = false;
  renderer.setPixelRatio(1);
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  fitCanvas(renderer.domElement);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = settings.exposure;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  document.body?.prepend?.(renderer.domElement);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 315);

  const camera = new THREE.PerspectiveCamera(61.9, window.innerWidth / window.innerHeight, 0.3, 620);
  camera.setFocalLength(20);
  camera.userData._appliedFocal = 20;
  camera.userData._appliedAspect = camera.aspect;
  camera.position.set(0, 8.8, 13.5);

  const orbitControls = createControls(camera, renderer.domElement);
  orbitControls.enableDamping = true;
  orbitControls.dampingFactor = 0.07;
  orbitControls.minDistance = 3.5;
  orbitControls.maxDistance = 95;
  orbitControls.enabled = false;

  const gpuProfile = probeWebGLGpuProfile(renderer.getContext());
  const texSize = resolveProceduralTextureSize(settings, gpuProfile, isCoarsePointer());
  const textures = buildTextures({ size: texSize, deferSector3: deferSecondaryBootAssets });
  const maxAniso = renderer.capabilities?.getMaxAnisotropy?.() || 8;
  applyTextureAnisotropy(textures, resolveAnisotropyForProfile(gpuProfile, maxAniso));

  const shadowsOn = shouldEnableShadows(settings);
  renderer.shadowMap.enabled = shadowsOn;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const reliefSharedScale = { value: settings.pomMode === 0 ? 0.0 : 0.016 };
  syncAoUniforms(settings, false);
  syncSpecularAaUniforms(settings);
  setActiveGiShaderMode(resolveGiShaderMode(settings.giMode ?? 2, settings.giQuality ?? 2, 0));
  const materials = createMaterialLibrary(textures, reliefSharedScale);
  const {
    skyUniforms,
    oceanUniforms,
    oceanMat,
    skyMat,
    sunLight,
    hemiLight,
    skyDome,
    oceanMesh,
    vistaRings,
    updateBiome,
    hydrateHorizonStrips,
  } = createEnvironment(scene, renderer, textures, settings, gpuProfile, {
    deferBiomeStrips: deferSecondaryBootAssets,
  });
  const volumetricClouds = createVolumetricCloudSystem({
    settings,
    gpuProfile,
    maxAnisotropy: renderer?.capabilities?.getMaxAnisotropy?.() || 1,
  });
  const waterVfx = createWaterVfx(scene, textures, settings);
  const ringCollectVfx = createRingCollectVfx(scene);
  const waterPenetration = createWaterPenetrationSystem(scene, textures, settings, oceanMat);
  const waterReflections = createWaterReflectionSystem({
    renderer,
    skyMat,
    settings,
    gpuProfile,
  });
  const shipReflections = createShipReflectionSystem({
    renderer,
    scene,
    waterReflections,
    settings,
  });
  const contactAo = createContactAoSystem(scene, textures.contactAoMap, settings);
  const staticShadows = createStaticShadowSystem(renderer, settings);

  sunLight.castShadow = shadowsOn;

  const postfx = createPostFX({
    renderer,
    scene,
    camera,
    settings,
    isProfilerOpen,
    gpuProfile,
  });

  const gpuManager = createGpuResourceManager();
  const precomputedGi = createPrecomputedGiSystem({
    settings,
    gpuManager,
    onShaderModeChange: (shaderMode) => syncGiMaterialDefines(scene, shaderMode),
  });
  gpuManager.tagResource(skyDome, { owner: 'environment', scope: 'global' });
  gpuManager.tagResource(oceanMesh, { owner: 'environment', scope: 'global' });
  gpuManager.tagResource(ringCollectVfx.rootGroup, { owner: 'vfx', scope: 'global' });
  if (scene.environment) gpuManager.tagResource(scene.environment, { owner: 'environment', scope: 'global' });
  for (let i = 0; i < (vistaRings || []).length; i++) {
    gpuManager.tagResource(vistaRings[i], { owner: 'environment', scope: 'global' });
  }
  gpuManager.registerRenderTargetProvider('postfx', () => postfx.getRenderTargets(), {
    owner: 'postfx',
    scope: 'postfx',
  });
  gpuManager.registerRenderTargetProvider('waterReflections', () => waterReflections.getRenderTargets(), {
    owner: 'waterReflections',
    scope: 'water-refl',
  });
  gpuManager.registerRenderTargetProvider('shipReflections', () => shipReflections.getRenderTargets(), {
    owner: 'shipReflections',
    scope: 'ship-refl',
  });
  gpuManager.registerRenderTargetProvider(
    'staticShadows',
    () => {
      const sDbg = staticShadows.getDebugState?.();
      const out = [];
      if (sDbg?.renderTarget) out.push({ name: 'shadow_static', rt: sDbg.renderTarget, role: 'depth_only' });
      if (sDbg?.boss?.renderTarget)
        out.push({ name: 'shadow_boss', rt: sDbg.boss.renderTarget, role: 'depth_only' });
      return out;
    },
    { owner: 'staticShadows', scope: 'shadows' }
  );
  gpuManager.registerPassScene('shadowStatic', () => staticShadows.getDebugState?.()?.shadowScene || null, {
    ...GPU_PASS_CONTRACTS.shadowStatic,
    scope: 'shadows',
  });
  gpuManager.registerPassScene('shadowBoss', () => staticShadows.getDebugState?.()?.boss?.bossScene || null, {
    ...GPU_PASS_CONTRACTS.shadowBoss,
    scope: 'shadows',
  });
  gpuManager.registerPassScene('waterRefl', () => waterReflections.getDebugState?.()?.reflectionScene || null, {
    ...GPU_PASS_CONTRACTS.waterRefl,
    scope: 'water-refl',
  });

  function setExposurePulse(delta) {
    const pass = postfx.getCinematicPass();
    if (pass?.uniforms?.uExposure) pass.uniforms.uExposure.value = settings.exposure + delta;
  }

  function setDesaturate(amount) {
    const pass = postfx.getCinematicPass();
    if (pass?.uniforms?.uDesaturate) pass.uniforms.uDesaturate.value = clamp(amount, 0, 1);
  }

  function setFogNear(near) {
    if (scene.fog) scene.fog.near = near;
  }

  function revealObjectsForCompile({
    bosses = [],
    sceneryLists = [],
    arenas,
    enemyPoolSlice = null,
    arwing,
    includeFractureStubs = true,
    includeVistaRings = true,
  }) {
    const savedVis = [];
    const savedCounts = [];
    const showTemp = (obj) => {
      if (!obj) return;
      savedVis.push([obj, obj.visible]);
      obj.visible = true;
    };
    const showInstTemp = (inst) => {
      if (!inst) return;
      showTemp(inst);
      savedCounts.push([inst, inst.count]);
      if (inst.count === 0) inst.count = 1;
    };
    const showTargets = (list) => {
      for (const obj of list || []) {
        if (obj?.isInstancedMesh) showInstTemp(obj);
        else showTemp(obj);
      }
    };
    for (const b of bosses) showTemp(b?.root);
    if (includeVistaRings === true) {
      for (const r of vistaRings || []) showTemp(r);
    } else if (typeof includeVistaRings === 'number') {
      showTemp(vistaRings?.[includeVistaRings]);
    }
    showTemp(arwing?.rollRibbon);
    showTemp(arwing?.rollVortex?.disc);
    showTemp(arwing?.rollVortex?.shroud);
    showTemp(arwing?.energyShell?.mesh);
    showTemp(arwing?.rcsThrusters?.mesh);
    if (includeFractureStubs && arwing?.fractureStubs) Object.values(arwing.fractureStubs).forEach(showTemp);
    showTargets(waterVfx.compileTargets);
    showTemp(ringCollectVfx.slots[0]?.group);
    showTargets(waterReflections.compileTargets);
    showTargets(contactAo.compileTargets);
    for (const list of sceneryLists) {
      showTemp(list?.bossBackdrop);
      list?.forEach?.((s) => {
        showTemp(s?.mesh);
        showTemp(s?.mesh?.userData?.lod0Root);
      });
      list?.instancedMeshes?.forEach(showInstTemp);
    }
    if (arenas) {
      const pools = enemyPoolSlice
        ? arenas.enemyPoolList.slice(enemyPoolSlice[0], enemyPoolSlice[1])
        : arenas.enemyPoolList;
      pools.forEach((p) => showTemp(p.slots[0]?.mesh));
      arenas.ringPoolList.forEach((p) => showTemp(p.slots[0]?.mesh));
      showTemp(arenas.debrisPool?.slots[0]?.mesh);
      Object.values(arenas.boltVariants).forEach((b) => showInstTemp(b.inst));
      arenas.fbInsts?.forEach(showInstTemp);
      arenas.pyroExtraInsts?.forEach(showInstTemp);
    }
    return () => {
      for (const [inst, count] of savedCounts) inst.count = count;
      for (let i = savedVis.length - 1; i >= 0; i--) savedVis[i][0].visible = savedVis[i][1];
    };
  }

  function collectArenaCompileTargets(arenas, enemyPoolSlice, add) {
    if (!arenas) return;
    Object.values(arenas.boltVariants).forEach((b) => add(b.inst));
    arenas.fbInsts?.forEach(add);
    arenas.pyroExtraInsts?.forEach(add);
    arenas.ringPoolList.forEach((p) => add(p.slots[0]?.mesh));
    arenas.debrisPool?.slots?.forEach((s) => add(s?.mesh));
    const pools = enemyPoolSlice
      ? arenas.enemyPoolList.slice(enemyPoolSlice[0], enemyPoolSlice[1])
      : arenas.enemyPoolList;
    pools.forEach((p) => add(p.slots[0]?.mesh));
  }

  function collectCompileTargets({
    bosses = [],
    sceneryLists = [],
    arenas = null,
    enemyPoolSlice = null,
    arwing = null,
    speedLines = null,
    includeEnv = false,
    includeVistaRings = false,
  }) {
    const targets = [];
    const add = (obj) => {
      if (obj) targets.push(obj);
    };
    const addAll = (list) => {
      for (const obj of list || []) add(obj);
    };
    if (includeEnv) {
      add(skyDome);
      add(oceanMesh);
      addAll(waterVfx.compileTargets);
      add(ringCollectVfx.slots[0]?.group);
      addAll(waterPenetration.compileTargets);
      addAll(waterReflections.compileTargets);
      addAll(contactAo.compileTargets);
    }
    if (arwing) add(arwing.shipRoot);
    if (speedLines?.lines) add(speedLines.lines);
    collectArenaCompileTargets(arenas, enemyPoolSlice, add);
    for (const list of sceneryLists) {
      add(list?.bossBackdrop);
      list?.forEach?.((s) => add(s?.mesh));
      list?.instancedMeshes?.forEach(add);
    }
    for (const b of bosses) add(b?.root);
    if (includeVistaRings === true) {
      for (const r of vistaRings || []) add(r);
    } else if (typeof includeVistaRings === 'number') {
      add(vistaRings?.[includeVistaRings]);
    }
    return targets;
  }

  function makeRenderableShaderKey(obj) {
    const mat = obj.material;
    const matKey = Array.isArray(mat) ? mat.map((m) => m?.id ?? 'x').join(',') : (mat?.id ?? 'none');
    const hasVc = Boolean(obj.geometry?.attributes?.color);
    return `${matKey}|${obj.isInstancedMesh ? 1 : 0}|${obj.receiveShadow ? 1 : 0}|${hasVc ? 1 : 0}`;
  }

  function expandUniqueMaterialTargets(roots) {
    const out = [];
    const seenKeys = new Set();
    for (const root of roots) {
      if (!root) continue;
      let foundRenderable = false;
      root.traverse?.((obj) => {
        if (!(obj.isMesh || obj.isPoints || obj.isLine || obj.isSprite) || !obj.material) return;
        foundRenderable = true;
        const key = makeRenderableShaderKey(obj);
        if (seenKeys.has(key)) return;
        seenKeys.add(key);
        out.push(obj);
      });
      if (!foundRenderable) out.push(root);
    }
    return out;
  }

  function withHdrCompileTarget(fn) {
    const hdrRt = postfx?.getHdrRenderTarget?.();
    if (!hdrRt || typeof renderer.setRenderTarget !== 'function') return fn();
    const prevRt = renderer.getRenderTarget?.() ?? null;
    renderer.setRenderTarget(hdrRt);
    try {
      return fn();
    } finally {
      renderer.setRenderTarget(prevRt);
    }
  }

  function precompileSceneShaders(spec) {
    const restore = revealObjectsForCompile(spec);
    try {
      withHdrCompileTarget(() => renderer.compile(scene, camera));
    } finally {
      restore();
    }
  }

  const yieldStep = (ms) => {
    if (ms > 1 && typeof requestAnimationFrame === 'function') {
      const frames = ms >= 30 ? 2 : 1;
      return new Promise((resolve) => {
        let left = frames;
        const step = () => {
          if (--left <= 0) resolve();
          else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
    }
    return new Promise((r) => setTimeout(r, ms));
  };

  async function precompileTargetsSyncBudget(targets, syncBudgetMs, yieldMs, nowFn, maxItemsPerSlice = Infinity) {
    let i = 0;
    while (i < targets.length) {
      const sliceStart = nowFn();
      let compiledInSlice = 0;
      do {
        const progsBefore = renderer.info?.programs?.length ?? -1;
        const itemStart = nowFn();
        const target = targets[i++];
        withHdrCompileTarget(() => renderer.compile?.(target, camera, scene));
        const progsAfter = renderer.info?.programs?.length ?? -1;
        // Only count real shader compilations toward maxItemsPerSlice so already-compiled cache hits pack without idle sleeps.
        if (progsAfter > progsBefore || nowFn() - itemStart >= 0.5) compiledInSlice++;
      } while (i < targets.length && compiledInSlice < maxItemsPerSlice && nowFn() - sliceStart < syncBudgetMs);
      if (yieldMs > 0 && i < targets.length) await yieldStep(yieldMs);
    }
  }

  async function precompileSceneShadersAsync(
    spec,
    {
      batchSize = 12,
      yieldMs = 16,
      syncBudgetMs = 6,
      maxItemsPerSlice = Infinity,
      expandLeaves = true,
      nowFn = () => performance.now(),
    } = {}
  ) {
    const rawTargets = collectCompileTargets(spec);
    const targets = expandLeaves ? expandUniqueMaterialTargets(rawTargets) : rawTargets;
    const hasParallel = Boolean(
      typeof renderer.compileAsync === 'function' &&
      renderer.getContext?.()?.getExtension?.('KHR_parallel_shader_compile')
    );
    if (!hasParallel) {
      await precompileTargetsSyncBudget(targets, syncBudgetMs, yieldMs, nowFn, maxItemsPerSlice);
      return;
    }
    for (let i = 0; i < targets.length; i += batchSize) {
      const slice = targets.slice(i, i + batchSize);
      // compileAsync invokes renderer.compile() synchronously before returning a Promise; bind hdrRt only around setup.
      const pending = withHdrCompileTarget(() => slice.map((obj) => renderer.compileAsync(obj, camera, scene)));
      await Promise.all(pending);
      if (yieldMs > 0 && i + batchSize < targets.length) await yieldStep(yieldMs);
    }
  }

  const syncPrecomputedGi = (cfg) => {
    precomputedGi.syncSettings(cfg);
    syncGiMaterialDefines(scene, precomputedGi.getShaderMode());
  };

  const setWaterDebugMode = (mode) => {
    waterReflections.setDebug(mode === 1);
    waterPenetration.setDebug(mode === 2);
  };

  const setAaDebugMode = (mode) => {
    const m = Math.max(0, Math.min(3, Number.parseInt(mode, 10) || 0));
    postfx.setAaDebugMode(m);
    const sz = postfx.getInternalSize();
    syncSpecularAaUniforms(settings, m, sz.width * 0.5);
    volumetricClouds.setDebugSplitPx(sz.width * 0.5);
  };

  const setCloudDebug = (mode) => {
    const m = Math.max(0, Math.min(3, Number.parseInt(mode, 10) || 0));
    volumetricClouds.setDebugMode(m);
    const sz = postfx.getInternalSize();
    volumetricClouds.setDebugSplitPx(sz.width * 0.5);
  };

  const getCloudDebug = () => volumetricClouds.getDebugMode();

  const getAaDebugMode = () => postfx.getAaDebugMode();

  const getWaterDebugMode = () => {
    if (waterReflections.getStats().debug) return 1;
    if (waterPenetration.getStats().debug) return 2;
    return 0;
  };

  const applySettings = (cfg = settings, { rebuildTarget = false } = {}) =>
    applyGraphicSettings({
      settings: cfg,
      renderer,
      scene,
      reliefSharedScale,
      skyUniforms,
      oceanUniforms,
      postfx,
      sunLight,
      syncAo: syncAoUniforms,
      syncPrecomputedGi,
      syncStaticShadows: (c) => staticShadows.syncSettings(c),
      syncWaterReflections: (c) => waterReflections.syncSettings(c),
      syncShipReflections: (c) => shipReflections.syncSettings(c),
      syncVolumetricClouds: (c) => volumetricClouds.syncSettings(c),
      syncOceanDetail: (c) => {
        if (syncOceanMeshDetail(oceanMesh, c?.preset, gpuProfile)) {
          gpuManager.tagResource(oceanMesh, { owner: 'environment', scope: 'global' });
        }
      },
      rebuildTarget,
    });

  const applyDynamicResScale = (nextScale) => {
    settings.resScale = nextScale;
    postfx.setDynamicScale?.(nextScale);
    syncPostfxAa(postfx, settings);
  };

  return {
    renderer,
    scene,
    camera,
    orbitControls,
    textures,
    materials,
    reliefSharedScale,
    skyUniforms,
    oceanUniforms,
    oceanMat,
    waterVfx,
    ringCollectVfx,
    triggerRingCollect: (x, y, z, isUpgrade = false, repairedCount = 0) =>
      ringCollectVfx.trigger(x, y, z, isUpgrade, repairedCount),
    waterPenetration,
    waterReflections,
    shipReflections,
    volumetricClouds,
    getCloudStats: () => volumetricClouds.getStats(),
    contactAo,
    staticShadows,
    precomputedGi,
    sunLight,
    hemiLight,
    updateBiome,
    postfx,
    gpuManager,
    enableMeshShadows,
    applyInterpolatedTransforms: (args) =>
      applyInterpolatedTransforms({
        preset: settings?.preset || 'HIGH',
        smokeBrightness: settings?.smokeBrightness ?? 0.4,
        smokeOpacity: settings?.smokeOpacity ?? 1.0,
        ...args,
      }),
    applySettings,
    applyDynamicResScale,
    setExposurePulse,
    setDesaturate,
    setFogNear,
    syncAoUniforms: (cfg) => syncAoUniforms(cfg),
    setAoDebug: (enabled) => syncAoUniforms(settings, Boolean(enabled)),
    getAoDebug: () => SHARED_AO_UNIFORMS.uAoDebug.value > 0.5,
    syncStaticShadows: (cfg) => staticShadows.syncSettings(cfg),
    setShadowDebug: (enabled) => staticShadows.setDebug(enabled),
    syncPrecomputedGi,
    setGiDebug: (mode) => {
      precomputedGi.setDebugMode(mode);
      syncGiMaterialDefines(scene, precomputedGi.getShaderMode());
    },
    getGiStats: () => precomputedGi.getStats(),
    syncWaterReflections: (cfg) => waterReflections.syncSettings(cfg),
    setWaterReflDebug: (enabled) => waterReflections.setDebug(enabled),
    getWaterReflectionStats: () => waterReflections.getStats(),
    syncShipReflections: (cfg) => shipReflections.syncSettings(cfg),
    setShipReflDebug: (mode) => shipReflections.setDebug(mode),
    getShipReflDebug: () => shipReflections.getDebugMode(),
    getShipReflectionStats: () => shipReflections.getStats(),
    setCloudDebug,
    getCloudDebug,
    setWaterPenDebug: (enabled) => waterPenetration.setDebug(enabled),
    getWaterPenetrationStats: () => waterPenetration.getStats(),
    setWaterDebugMode,
    getWaterDebugMode,
    setAaDebugMode,
    getAaDebugMode,
    gpuProfile,
    getGpuProfile: () => gpuProfile,
    getStaticShadowStats: () => ({
      ...staticShadows.getStats(),
      debug: SHARED_STATIC_SHADOW_UNIFORMS.uStaticShadowParams.value.w > 0.5,
    }),
    getAoStats: () => ({
      bake: getAoBakeStats(),
      contact: contactAo.getStats(),
      uniforms: {
        vert: SHARED_AO_UNIFORMS.uVertAoIntensity.value,
        map: SHARED_AO_UNIFORMS.uAoMapStrength.value,
        debug: SHARED_AO_UNIFORMS.uAoDebug.value,
      },
    }),
    hydrateDeferredTextures: () => {
      if (!hydrateDeferredTextures(textures)) return false;
      rebindSector3MaterialTextures(materials, textures);
      return true;
    },
    hydrateDeferredTextureStep: () => {
      const res = hydrateDeferredTextureStep(textures);
      if (res.hydrated && res.done) rebindSector3MaterialTextures(materials, textures);
      return res;
    },
    hydrateDeferredEnv: (strip, part) => Boolean(hydrateHorizonStrips?.(strip, part)),
    precompileSceneShaders,
    precompileSceneShadersAsync,
  };
}
