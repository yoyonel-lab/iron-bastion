/**
 * Single Source of Truth (SSOT) camera specifications, boss reveal framing profiles,
 * C² envelope curves, and anti-clipping invariants.
 * Pure foundational module (zero Three.js, zero DOM, zero per-tick allocations).
 */
import { clamp, lerp } from './math.js';
import { GAME_STATE, FSM_DURATIONS, getStateCaps } from './gameFsm.js';

export const CAMERA_MODE = Object.freeze({
  CHASE: 'CHASE',
  ORBIT_BOSS: 'ORBIT_BOSS',
  DEATH_CAM: 'DEATH_CAM',
  ENDED_AMBIENT: 'ENDED_AMBIENT',
  PHOTO_ORBIT: 'PHOTO_ORBIT',
});

export const CAMERA_LIMITS = Object.freeze({
  bootFovDeg: 61.9,
  near: 0.3,
  far: 620,
  minFocal: 14,
  maxFocal: 48,
  minFloorClearance: 2.2,
  minShipClearance: 7.5,
  minShipBackZ: 6.8,
  maxLateralAbs: 38.0,
  maxRollRad: 0.14,
  focalUpdateEps: 1e-4,
});

export const CHASE_CAMERA_SPEC = Object.freeze({
  followX: 0.56,
  followY: 0.68,
  baseY: 8.8,
  neutralY: 6.5,
  baseZ: 13.5,
  diveSlopeCamY: 1.4,
  lookX: 0.42,
  lookY: 0.55,
  lookBaseY: 7.4,
  lookZ: -52.0,
  bossCombatLookZ: -58.0,
  diveSlopeLookY: -3.2,
  omegaPos: 7.0,
  omegaLook: 8.5,
  omegaFocal: 5.5,
  omegaRoll: 6.0,
  focalCruise: 20,
  focalBoost: 16,
  focalBrake: 25,
  sympRollGain: 0.055,
  sympRollMax: 0.078,
  traumaMaxRad: 0.031416,
  traumaDecay: 1.35,
  traumaFreq: 26.0,
  traumaGain: 1.45,
});

export const BOSS_APPROACH_CAMERA_SPEC = Object.freeze({
  latRampStart: 0.35,
  latRampEnd: 0.85,
  fwdRampStart: 0.62,
  fwdRampEnd: 1.0,
  lookBlend: 0.72,
  omegaPos: 6.0,
  omegaLook: 6.8,
});

export const BOSS_REVEAL_PROFILES = Object.freeze({
  1: Object.freeze({
    id: 'iron_bastion',
    offsetX: 16.5,
    offsetY: 6.2,
    camZ: -14.5,
    driftX: 4.5,
    lookY: 12.2,
    lookZMin: -125,
    lookZMax: -66,
    focalPeak: 35.0,
    approachY: 7.4,
    approachZ: 1.5,
    approachFocal: 25.5,
    rollMul: 0.12,
    omegaPos: 6.0,
    omegaPosReturn: 6.8,
    omegaLook: 7.2,
  }),
  2: Object.freeze({
    id: 'canyon_goliath',
    offsetX: -16.0,
    offsetY: 5.0,
    camZ: -15.5,
    driftX: -4.5,
    lookY: 14.5,
    lookZMin: -125,
    lookZMax: -68,
    focalPeak: 37.0,
    approachY: 6.4,
    approachZ: 1.5,
    approachFocal: 26.0,
    rollMul: 0.12,
    omegaPos: 6.0,
    omegaPosReturn: 6.8,
    omegaLook: 7.2,
  }),
  3: Object.freeze({
    id: 'mecha_boa',
    offsetX: 15.5,
    offsetY: 4.6,
    camZ: -13.5,
    driftX: 4.0,
    lookY: 9.8,
    lookZMin: -115,
    lookZMax: -64,
    focalPeak: 34.0,
    approachY: 6.0,
    approachZ: 2.0,
    approachFocal: 25.0,
    rollMul: 0.12,
    omegaPos: 6.0,
    omegaPosReturn: 6.8,
    omegaLook: 7.2,
  }),
});

export const DEATH_CAMERA_SPEC = Object.freeze({
  followX: 0.35,
  minFloorY: 7.5,
  shipOffsetY: 3.2,
  camZ: 18.5,
  omegaPosXY: 3.6,
  omegaPosZ: 3.2,
  omegaLook: 6.5,
  focal: 24,
});

export const GAME_OVER_CAMERA_SPEC = Object.freeze({
  followX: 0.35,
  swayAmp: 0.45,
  swayFreq: 0.22,
  minFloorY: 8.5,
  shipOffsetY: 4.5,
  camZ: 19.0,
  lookXMul: 0.6,
  lookFloorY: 2.8,
  lookZOffset: -8.0,
  omegaPos: 2.0,
  omegaLook: 2.4,
  focal: 23,
});

export const VICTORY_CAMERA_SPEC = Object.freeze({
  swayAmp: 3.5,
  swayFreq: 0.25,
  camFloorY: 11.2,
  camZ: 19.0,
  lookXMul: 0.3,
  lookFloorY: 6.0,
  lookZ: -52.0,
  omegaPos: 1.8,
  omegaLook: 2.2,
  focal: 22,
});

/** C² quintic smootherstep (zero 1st and 2nd derivatives at endpoints 0 and 1). */
export function smootherstep(edge0, edge1, x) {
  const t = clamp((x - edge0) / Math.max(edge1 - edge0, 1e-6), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Evaluates the C² horseshoe hero-reveal envelope over normalized reveal progress `u ∈ [0, 1]`:
 * - `[0.00, 0.28]`: smooth C² surge forward into dramatic low-angle telephoto boss close-up
 * - `[0.28, 0.56]`: monumental hero framing hold with lateral orbital parallax drift
 * - `[0.56, 0.96]`: Z pulls back first while lateral (`weightLat`) stays wide until `0.70`,
 *   wrapping smoothly around the Arwing wingtip with zero clipping before `BOSS_COMBAT`.
 */
export function evalBossRevealEnvelope(u) {
  const clamped = clamp(u, 0, 1);
  const zIn = smootherstep(0.0, 0.28, clamped);
  const zOut = 1.0 - smootherstep(0.56, 0.9, clamped);
  const weight = zIn * zOut;
  const weightLat = 1.0 - smootherstep(0.7, 0.96, clamped);
  const weightEntry = 1.0 - zIn;
  const driftPhase = clamp((clamped - 0.08) / 0.72, 0, 1);
  const drift = Math.sin(driftPhase * Math.PI) * weight;
  return { weight, weightLat, weightEntry, drift };
}

/** Returns the frozen boss reveal framing profile for a given sector level (`1 | 2 | 3`). */
export function getBossRevealProfile(level) {
  return BOSS_REVEAL_PROFILES[level] || BOSS_REVEAL_PROFILES[1];
}

function resolveHeroFlankX(profile, shipPos) {
  const sign = profile.offsetX >= 0 ? 1 : -1;
  const clearMargin = CAMERA_LIMITS.minShipClearance + 3.0;
  const sx = shipPos ? shipPos.x : 0;
  const raw = sign > 0 ? Math.max(profile.offsetX, sx + clearMargin) : Math.min(profile.offsetX, sx - clearMargin);
  return clamp(raw, -CAMERA_LIMITS.maxLateralAbs, CAMERA_LIMITS.maxLateralAbs);
}

/**
 * Enforces floor clearance and 3D spherical Arwing clearance on a desired camera target in-place,
 * pushing laterally around the wingtip so dramatic forward close-ups (`camZ < 0`) never clip the ship.
 */
export function applyCameraSafetyBounds(out, shipPos, baseFloor, preferSign = 1) {
  const minY = baseFloor + CAMERA_LIMITS.minFloorClearance;
  if (out.camY < minY) out.camY = minY;
  if (!shipPos) return out;

  const minDist = CAMERA_LIMITS.minShipClearance;
  const dx = out.camX - shipPos.x;
  const dy = out.camY - shipPos.y;
  const dz = out.camZ - shipPos.z;
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq < minDist * minDist) {
    const latSign = Math.abs(dx) > 0.5 ? (dx >= 0 ? 1 : -1) : preferSign >= 0 ? 1 : -1;
    const reqX = Math.sqrt(Math.max(0, minDist * minDist - dy * dy - dz * dz));
    const pushedX = clamp(
      shipPos.x + latSign * Math.max(Math.abs(dx), reqX),
      -CAMERA_LIMITS.maxLateralAbs,
      CAMERA_LIMITS.maxLateralAbs
    );
    out.camX = pushedX;
    const ndx = out.camX - shipPos.x;
    if (ndx * ndx + dy * dy + dz * dz < minDist * minDist) {
      const pushZ = Math.sqrt(Math.max(0, minDist * minDist - ndx * ndx - dy * dy));
      out.camZ = Math.max(out.camZ, shipPos.z + pushZ);
    }
  }
  return out;
}

/** Creates a reusable mutable camera target descriptor (zero per-tick allocations). */
export function createCameraTargetOut() {
  return {
    camX: 0,
    camY: CHASE_CAMERA_SPEC.baseY,
    camZ: CHASE_CAMERA_SPEC.baseZ,
    lookX: 0,
    lookY: CHASE_CAMERA_SPEC.lookBaseY,
    lookZ: CHASE_CAMERA_SPEC.lookZ,
    omegaPosXY: CHASE_CAMERA_SPEC.omegaPos,
    omegaPosZ: CHASE_CAMERA_SPEC.omegaPos,
    omegaLook: CHASE_CAMERA_SPEC.omegaLook,
    focal: CHASE_CAMERA_SPEC.focalCruise,
    rollMul: 1.0,
    enforceShipClearance: true,
  };
}

function writeChaseBasePose(out, baseFloor, shipPos, boostOffsetZ, targetFocal, isBossCombat) {
  const localY = shipPos.y - baseFloor;
  const diveSlope = baseFloor > 0.2 && baseFloor < 13.8 ? Math.sin((baseFloor / 14.0) * Math.PI) : 0;
  out.camX = shipPos.x * CHASE_CAMERA_SPEC.followX;
  out.camY =
    baseFloor +
    CHASE_CAMERA_SPEC.baseY +
    (localY - CHASE_CAMERA_SPEC.neutralY) * CHASE_CAMERA_SPEC.followY +
    diveSlope * CHASE_CAMERA_SPEC.diveSlopeCamY;
  out.camZ = CHASE_CAMERA_SPEC.baseZ + boostOffsetZ;
  out.lookX = shipPos.x * CHASE_CAMERA_SPEC.lookX;
  out.lookY =
    baseFloor +
    CHASE_CAMERA_SPEC.lookBaseY +
    (localY - CHASE_CAMERA_SPEC.neutralY) * CHASE_CAMERA_SPEC.lookY +
    diveSlope * CHASE_CAMERA_SPEC.diveSlopeLookY;
  out.lookZ = isBossCombat ? CHASE_CAMERA_SPEC.bossCombatLookZ : CHASE_CAMERA_SPEC.lookZ;
  out.omegaPosXY = CHASE_CAMERA_SPEC.omegaPos;
  out.omegaPosZ = CHASE_CAMERA_SPEC.omegaPos;
  out.omegaLook = CHASE_CAMERA_SPEC.omegaLook;
  out.focal = targetFocal;
  out.rollMul = 1.0;
  out.enforceShipClearance = true;
}

function applyBossApproachBlend(out, state, baseFloor, shipPos, activeBoss) {
  const dur = FSM_DURATIONS[GAME_STATE.BOSS_APPROACH] || 3.0;
  const u = clamp((state.fsm?.stateTime || 0) / dur, 0, 1);
  const wLat = smootherstep(BOSS_APPROACH_CAMERA_SPEC.latRampStart, BOSS_APPROACH_CAMERA_SPEC.latRampEnd, u);
  if (wLat <= 0) return;
  const wFwd = smootherstep(BOSS_APPROACH_CAMERA_SPEC.fwdRampStart, BOSS_APPROACH_CAMERA_SPEC.fwdRampEnd, u);

  const profile = getBossRevealProfile(state.level);
  const flankX = resolveHeroFlankX(profile, shipPos);
  const bossZ = activeBoss
    ? clamp(
        activeBoss.currRootZ ?? activeBoss.root?.position?.z ?? profile.lookZMax,
        profile.lookZMin,
        profile.lookZMax
      )
    : profile.lookZMax;

  out.camX = lerp(out.camX, flankX, wLat);
  out.camY = lerp(out.camY, baseFloor + profile.approachY, wLat);
  out.camZ = lerp(out.camZ, profile.approachZ, wFwd);
  const lookW = BOSS_APPROACH_CAMERA_SPEC.lookBlend * wLat;
  out.lookX = lerp(out.lookX, 0.0, lookW);
  out.lookY = lerp(out.lookY, baseFloor + profile.lookY, lookW);
  out.lookZ = lerp(out.lookZ, bossZ, lookW);
  out.focal = lerp(out.focal, profile.approachFocal, wLat);
  out.omegaPosXY = lerp(out.omegaPosXY, BOSS_APPROACH_CAMERA_SPEC.omegaPos, wLat);
  out.omegaPosZ = out.omegaPosXY;
  out.omegaLook = lerp(out.omegaLook, BOSS_APPROACH_CAMERA_SPEC.omegaLook, wLat);
}

function applyBossRevealBlend(out, state, baseFloor, shipPos, activeBoss) {
  const dur = FSM_DURATIONS[GAME_STATE.BOSS_REVEAL] || 2.3;
  const u = clamp((state.fsm?.stateTime || 0) / dur, 0, 1);
  const { weight, weightLat, weightEntry, drift } = evalBossRevealEnvelope(u);
  const profile = getBossRevealProfile(state.level);
  const flankX = resolveHeroFlankX(profile, shipPos);
  const bossZ = activeBoss
    ? clamp(
        activeBoss.currRootZ ?? activeBoss.root?.position?.z ?? profile.lookZMax,
        profile.lookZMin,
        profile.lookZMax
      )
    : profile.lookZMax;

  const baseY = lerp(out.camY, baseFloor + profile.approachY, weightEntry);
  const baseZ = lerp(out.camZ, profile.approachZ, weightEntry);
  const baseFocal = lerp(CHASE_CAMERA_SPEC.focalCruise, profile.approachFocal, weightEntry);

  const heroCamX = clamp(
    flankX + profile.driftX * drift,
    -CAMERA_LIMITS.maxLateralAbs,
    CAMERA_LIMITS.maxLateralAbs
  );
  out.camX = lerp(out.camX, heroCamX, weightLat);
  out.camY = lerp(baseY, baseFloor + profile.offsetY, weight);
  out.camZ = lerp(baseZ, profile.camZ, weight);
  const lookW = Math.max(weight, weightLat * 0.75);
  out.lookX = lerp(out.lookX, 0.0, lookW);
  out.lookY = lerp(out.lookY, baseFloor + profile.lookY, lookW);
  out.lookZ = lerp(out.lookZ, bossZ, Math.max(lookW, 0.45));
  out.focal = lerp(baseFocal, profile.focalPeak, weight);
  out.rollMul = lerp(1.0, profile.rollMul, lookW);
  const omega = u > 0.56 ? profile.omegaPosReturn : profile.omegaPos;
  out.omegaPosXY = lerp(CHASE_CAMERA_SPEC.omegaPos, omega, Math.max(weight, weightLat));
  out.omegaPosZ = out.omegaPosXY;
  out.omegaLook = lerp(CHASE_CAMERA_SPEC.omegaLook, profile.omegaLook, lookW);
}

function writeDeathPose(out, baseFloor, shipPos) {
  out.camX = shipPos.x * DEATH_CAMERA_SPEC.followX;
  out.camY = Math.max(baseFloor + DEATH_CAMERA_SPEC.minFloorY, shipPos.y + DEATH_CAMERA_SPEC.shipOffsetY);
  out.camZ = DEATH_CAMERA_SPEC.camZ;
  out.lookX = shipPos.x;
  out.lookY = shipPos.y;
  out.lookZ = shipPos.z;
  out.omegaPosXY = DEATH_CAMERA_SPEC.omegaPosXY;
  out.omegaPosZ = DEATH_CAMERA_SPEC.omegaPosZ;
  out.omegaLook = DEATH_CAMERA_SPEC.omegaLook;
  out.focal = DEATH_CAMERA_SPEC.focal;
  out.rollMul = 1.0;
  out.enforceShipClearance = false;
}

function writeEndedPose(out, state, baseFloor, shipPos) {
  if (state.fsm?.current === GAME_STATE.GAME_OVER) {
    out.camX =
      shipPos.x * GAME_OVER_CAMERA_SPEC.followX +
      Math.sin((state.simTime || 0) * GAME_OVER_CAMERA_SPEC.swayFreq) * GAME_OVER_CAMERA_SPEC.swayAmp;
    out.camY = Math.max(
      baseFloor + GAME_OVER_CAMERA_SPEC.minFloorY,
      shipPos.y + GAME_OVER_CAMERA_SPEC.shipOffsetY
    );
    out.camZ = GAME_OVER_CAMERA_SPEC.camZ;
    out.lookX = shipPos.x * GAME_OVER_CAMERA_SPEC.lookXMul;
    out.lookY = baseFloor + GAME_OVER_CAMERA_SPEC.lookFloorY;
    out.lookZ = shipPos.z + GAME_OVER_CAMERA_SPEC.lookZOffset;
    out.omegaPosXY = GAME_OVER_CAMERA_SPEC.omegaPos;
    out.omegaPosZ = GAME_OVER_CAMERA_SPEC.omegaPos;
    out.omegaLook = GAME_OVER_CAMERA_SPEC.omegaLook;
    out.focal = GAME_OVER_CAMERA_SPEC.focal;
    out.rollMul = 0.0;
    out.enforceShipClearance = false;
    return;
  }
  const sway = Math.sin((state.simTime || 0) * VICTORY_CAMERA_SPEC.swayFreq) * VICTORY_CAMERA_SPEC.swayAmp;
  out.camX = sway;
  out.camY = baseFloor + VICTORY_CAMERA_SPEC.camFloorY;
  out.camZ = VICTORY_CAMERA_SPEC.camZ;
  out.lookX = sway * VICTORY_CAMERA_SPEC.lookXMul;
  out.lookY = baseFloor + VICTORY_CAMERA_SPEC.lookFloorY;
  out.lookZ = VICTORY_CAMERA_SPEC.lookZ;
  out.omegaPosXY = VICTORY_CAMERA_SPEC.omegaPos;
  out.omegaPosZ = VICTORY_CAMERA_SPEC.omegaPos;
  out.omegaLook = VICTORY_CAMERA_SPEC.omegaLook;
  out.focal = VICTORY_CAMERA_SPEC.focal;
  out.rollMul = 0.0;
  out.enforceShipClearance = false;
}

/**
 * Pure SSOT camera target solver driven by `state.fsm.current` and sector boss profiles.
 * Writes directly into pre-allocated `out` (zero allocations).
 */
export function computeDesiredCameraPose({
  state,
  shipPos,
  activeBoss = null,
  boostOffsetZ = 0,
  targetFocal = CHASE_CAMERA_SPEC.focalCruise,
  modeOverride = null,
  out = createCameraTargetOut(),
}) {
  const fsmCur = state?.fsm?.current || GAME_STATE.CORRIDOR_PLAY;
  const camMode = modeOverride || getStateCaps(fsmCur).cameraMode;
  const baseFloor = state?.plateauY || 0;

  if (camMode === CAMERA_MODE.DEATH_CAM) {
    writeDeathPose(out, baseFloor, shipPos);
    return out;
  }
  if (camMode === CAMERA_MODE.ENDED_AMBIENT) {
    writeEndedPose(out, state, baseFloor, shipPos);
    return out;
  }

  writeChaseBasePose(out, baseFloor, shipPos, boostOffsetZ, targetFocal, fsmCur === GAME_STATE.BOSS_COMBAT);
  const preferSign = getBossRevealProfile(state?.level).offsetX >= 0 ? 1 : -1;
  if (fsmCur === GAME_STATE.BOSS_APPROACH) {
    applyBossApproachBlend(out, state, baseFloor, shipPos, activeBoss);
  } else if (camMode === CAMERA_MODE.ORBIT_BOSS) {
    applyBossRevealBlend(out, state, baseFloor, shipPos, activeBoss);
  }

  if (out.enforceShipClearance) {
    applyCameraSafetyBounds(out, shipPos, baseFloor, preferSign);
  }
  out.focal = clamp(out.focal, CAMERA_LIMITS.minFocal, CAMERA_LIMITS.maxFocal);
  return out;
}
