// @ts-check
import { clamp, lerp } from './math.js';
import { GAME_STATE, FSM_DURATIONS, getStateCaps } from './gameFsm.js';

const mk = (keys, vals, base = {}) =>
  Object.freeze(Object.assign({}, base, Object.fromEntries(keys.split(' ').map((k, i) => [k, vals[i]]))));

export const CAMERA_MODE = Object.freeze({
  CHASE: 'CHASE',
  ORBIT_BOSS: 'ORBIT_BOSS',
  DEATH_CAM: 'DEATH_CAM',
  ENDED_AMBIENT: 'ENDED_AMBIENT',
  PHOTO_ORBIT: 'PHOTO_ORBIT',
});
export const CAMERA_LIMITS = mk(
  'bootFovDeg near far minFocal maxFocal minFloorClearance minShipClearance minShipBackZ maxLateralAbs maxRollRad focalUpdateEps',
  [61.9, 0.3, 620, 14, 48, 2.2, 7.5, 6.8, 38.0, 0.14, 1e-4]
);
export const CHASE_CAMERA_SPEC = mk(
  'followX followY baseY neutralY baseZ diveSlopeCamY lookX lookY lookBaseY lookZ bossCombatLookZ diveSlopeLookY omegaPos omegaLook omegaFocal omegaRoll focalCruise focalBoost focalBrake sympRollGain sympRollMax traumaMaxRad traumaDecay traumaFreq traumaGain',
  [
    0.56, 0.68, 8.8, 6.5, 13.5, 1.4, 0.42, 0.55, 7.4, -52.0, -58.0, -3.2, 7.0, 8.5, 5.5, 6.0, 20, 16, 25, 0.055,
    0.078, 0.031416, 1.35, 26.0, 1.45,
  ]
);
export const BOSS_APPROACH_CAMERA_SPEC = mk(
  'latRampStart latRampEnd fwdRampStart fwdRampEnd lookBlend omegaPos omegaLook',
  [0.35, 0.85, 0.62, 1.0, 0.72, 6.0, 6.8]
);

const REV_COLS =
  'id offsetX offsetY camZ driftX lookY lookZMin lookZMax focalPeak approachY approachZ approachFocal';
const REV_BASE = { rollMul: 0.12, omegaPos: 6.0, omegaPosReturn: 6.8, omegaLook: 7.2 };
export const BOSS_REVEAL_PROFILES = Object.freeze({
  1: mk(REV_COLS, ['iron_bastion', 16.5, 6.2, -14.5, 4.5, 12.2, -125, -66, 35.0, 7.4, 1.5, 25.5], REV_BASE),
  2: mk(REV_COLS, ['canyon_goliath', -16.0, 5.0, -15.5, -4.5, 14.5, -125, -68, 37.0, 6.4, 1.5, 26.0], REV_BASE),
  3: mk(REV_COLS, ['mecha_boa', 15.5, 4.6, -13.5, 4.0, 9.8, -115, -64, 34.0, 6.0, 2.0, 25.0], REV_BASE),
});

export const DEATH_CAMERA_SPEC = mk(
  'followX minFloorY shipOffsetY camZ omegaPosXY omegaPosZ omegaLook focal',
  [0.35, 7.5, 3.2, 18.5, 3.6, 3.2, 6.5, 24]
);
export const GAME_OVER_CAMERA_SPEC = mk(
  'followX swayAmp swayFreq minFloorY shipOffsetY camZ lookXMul lookFloorY lookZOffset omegaPos omegaLook focal',
  [0.35, 0.45, 0.22, 8.5, 4.5, 19.0, 0.6, 2.8, -8.0, 2.0, 2.4, 23]
);
export const VICTORY_CAMERA_SPEC = mk(
  'swayAmp swayFreq camFloorY camZ lookXMul lookFloorY lookZ omegaPos omegaLook focal',
  [3.5, 0.25, 11.2, 19.0, 0.3, 6.0, -52.0, 1.8, 2.2, 22]
);

export function smootherstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(e1 - e0, 1e-6), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

export function evalBossRevealEnvelope(u) {
  const c = clamp(u, 0, 1);
  const zIn = smootherstep(0.0, 0.28, c);
  const weight = zIn * (1.0 - smootherstep(0.56, 0.9, c));
  return {
    weight,
    weightLat: 1.0 - smootherstep(0.7, 0.96, c),
    weightEntry: 1.0 - zIn,
    drift: Math.sin(clamp((c - 0.08) / 0.72, 0, 1) * Math.PI) * weight,
  };
}

export const getBossRevealProfile = (lvl) => BOSS_REVEAL_PROFILES[lvl] || BOSS_REVEAL_PROFILES[1];

function resolveHeroFlankX(p, shipPos) {
  const m = CAMERA_LIMITS.minShipClearance + 3.0;
  const sx = shipPos ? shipPos.x : 0;
  return clamp(
    p.offsetX >= 0 ? Math.max(p.offsetX, sx + m) : Math.min(p.offsetX, sx - m),
    -CAMERA_LIMITS.maxLateralAbs,
    CAMERA_LIMITS.maxLateralAbs
  );
}
const resolveBossZ = (b, p) =>
  b ? clamp(b.currRootZ ?? b.root?.position?.z ?? p.lookZMax, p.lookZMin, p.lookZMax) : p.lookZMax;

export function applyCameraSafetyBounds(out, shipPos, baseFloor, preferSign = 1) {
  out.camY = Math.max(out.camY, baseFloor + CAMERA_LIMITS.minFloorClearance);
  if (!shipPos) return out;
  const minD = CAMERA_LIMITS.minShipClearance;
  const [dx, dy, dz] = [out.camX - shipPos.x, out.camY - shipPos.y, out.camZ - shipPos.z];
  if (dx * dx + dy * dy + dz * dz < minD * minD) {
    const sign = Math.abs(dx) > 0.5 ? (dx >= 0 ? 1 : -1) : preferSign >= 0 ? 1 : -1;
    out.camX = clamp(
      shipPos.x + sign * Math.max(Math.abs(dx), Math.sqrt(Math.max(0, minD * minD - dy * dy - dz * dz))),
      -CAMERA_LIMITS.maxLateralAbs,
      CAMERA_LIMITS.maxLateralAbs
    );
    const ndx = out.camX - shipPos.x;
    if (ndx * ndx + dy * dy + dz * dz < minD * minD)
      out.camZ = Math.max(out.camZ, shipPos.z + Math.sqrt(Math.max(0, minD * minD - ndx * ndx - dy * dy)));
  }
  return out;
}

export const createCameraTargetOut = () => ({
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
});

function writeChaseBasePose(out, baseFloor, shipPos, boostOffsetZ, targetFocal, isBossCombat) {
  const C = CHASE_CAMERA_SPEC;
  const localY = shipPos.y - baseFloor;
  const dive = baseFloor > 0.2 && baseFloor < 13.8 ? Math.sin((baseFloor / 14.0) * Math.PI) : 0;
  out.camX = shipPos.x * C.followX;
  out.camY = baseFloor + C.baseY + (localY - C.neutralY) * C.followY + dive * C.diveSlopeCamY;
  out.camZ = C.baseZ + boostOffsetZ;
  out.lookX = shipPos.x * C.lookX;
  out.lookY = baseFloor + C.lookBaseY + (localY - C.neutralY) * C.lookY + dive * C.diveSlopeLookY;
  out.lookZ = isBossCombat ? C.bossCombatLookZ : C.lookZ;
  out.omegaPosXY = out.omegaPosZ = C.omegaPos;
  out.omegaLook = C.omegaLook;
  out.focal = targetFocal;
  out.rollMul = 1.0;
  out.enforceShipClearance = true;
}

function applyBossApproachBlend(out, state, baseFloor, shipPos, activeBoss) {
  const A = BOSS_APPROACH_CAMERA_SPEC;
  const u = clamp((state.fsm?.stateTime || 0) / (FSM_DURATIONS[GAME_STATE.BOSS_APPROACH] || 3.0), 0, 1);
  const wLat = smootherstep(A.latRampStart, A.latRampEnd, u);
  if (wLat <= 0) return;
  const p = getBossRevealProfile(state.level);
  const lookW = A.lookBlend * wLat;
  out.camX = lerp(out.camX, resolveHeroFlankX(p, shipPos), wLat);
  out.camY = lerp(out.camY, baseFloor + p.approachY, wLat);
  out.camZ = lerp(out.camZ, p.approachZ, smootherstep(A.fwdRampStart, A.fwdRampEnd, u));
  out.lookX = lerp(out.lookX, 0.0, lookW);
  out.lookY = lerp(out.lookY, baseFloor + p.lookY, lookW);
  out.lookZ = lerp(out.lookZ, resolveBossZ(activeBoss, p), lookW);
  out.focal = lerp(out.focal, p.approachFocal, wLat);
  out.omegaPosXY = out.omegaPosZ = lerp(out.omegaPosXY, A.omegaPos, wLat);
  out.omegaLook = lerp(out.omegaLook, A.omegaLook, wLat);
}

function applyBossRevealBlend(out, state, baseFloor, shipPos, activeBoss) {
  const u = clamp((state.fsm?.stateTime || 0) / (FSM_DURATIONS[GAME_STATE.BOSS_REVEAL] || 2.3), 0, 1);
  const { weight, weightLat, weightEntry, drift } = evalBossRevealEnvelope(u);
  const p = getBossRevealProfile(state.level);
  const lookW = Math.max(weight, weightLat * 0.75);
  out.camX = lerp(
    out.camX,
    clamp(
      resolveHeroFlankX(p, shipPos) + p.driftX * drift,
      -CAMERA_LIMITS.maxLateralAbs,
      CAMERA_LIMITS.maxLateralAbs
    ),
    weightLat
  );
  out.camY = lerp(lerp(out.camY, baseFloor + p.approachY, weightEntry), baseFloor + p.offsetY, weight);
  out.camZ = lerp(lerp(out.camZ, p.approachZ, weightEntry), p.camZ, weight);
  out.lookX = lerp(out.lookX, 0.0, lookW);
  out.lookY = lerp(out.lookY, baseFloor + p.lookY, lookW);
  out.lookZ = lerp(out.lookZ, resolveBossZ(activeBoss, p), Math.max(lookW, 0.45));
  out.focal = lerp(lerp(CHASE_CAMERA_SPEC.focalCruise, p.approachFocal, weightEntry), p.focalPeak, weight);
  out.rollMul = lerp(1.0, p.rollMul, lookW);
  out.omegaPosXY = out.omegaPosZ = lerp(
    CHASE_CAMERA_SPEC.omegaPos,
    u > 0.56 ? p.omegaPosReturn : p.omegaPos,
    Math.max(weight, weightLat)
  );
  out.omegaLook = lerp(CHASE_CAMERA_SPEC.omegaLook, p.omegaLook, lookW);
}

function writeEndedPose(out, state, baseFloor, shipPos) {
  const isGo = state.fsm?.current === GAME_STATE.GAME_OVER;
  const S = isGo ? GAME_OVER_CAMERA_SPEC : VICTORY_CAMERA_SPEC;
  const sway = Math.sin((state.simTime || 0) * S.swayFreq) * S.swayAmp;
  out.camX = isGo ? shipPos.x * S.followX + sway : sway;
  out.camY = isGo ? Math.max(baseFloor + S.minFloorY, shipPos.y + S.shipOffsetY) : baseFloor + S.camFloorY;
  out.camZ = S.camZ;
  out.lookX = (isGo ? shipPos.x : sway) * S.lookXMul;
  out.lookY = baseFloor + S.lookFloorY;
  out.lookZ = isGo ? shipPos.z + S.lookZOffset : S.lookZ;
  out.omegaPosXY = out.omegaPosZ = S.omegaPos;
  out.omegaLook = S.omegaLook;
  out.focal = S.focal;
  out.rollMul = 0.0;
  out.enforceShipClearance = false;
}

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
    const D = DEATH_CAMERA_SPEC;
    out.camX = shipPos.x * D.followX;
    out.camY = Math.max(baseFloor + D.minFloorY, shipPos.y + D.shipOffsetY);
    out.camZ = D.camZ;
    out.lookX = shipPos.x;
    out.lookY = shipPos.y;
    out.lookZ = shipPos.z;
    out.omegaPosXY = D.omegaPosXY;
    out.omegaPosZ = D.omegaPosZ;
    out.omegaLook = D.omegaLook;
    out.focal = D.focal;
    out.rollMul = 1.0;
    out.enforceShipClearance = false;
    return out;
  }
  if (camMode === CAMERA_MODE.ENDED_AMBIENT) return (writeEndedPose(out, state, baseFloor, shipPos), out);
  writeChaseBasePose(out, baseFloor, shipPos, boostOffsetZ, targetFocal, fsmCur === GAME_STATE.BOSS_COMBAT);
  if (fsmCur === GAME_STATE.BOSS_APPROACH) applyBossApproachBlend(out, state, baseFloor, shipPos, activeBoss);
  else if (camMode === CAMERA_MODE.ORBIT_BOSS) applyBossRevealBlend(out, state, baseFloor, shipPos, activeBoss);
  if (out.enforceShipClearance)
    applyCameraSafetyBounds(out, shipPos, baseFloor, getBossRevealProfile(state?.level).offsetX >= 0 ? 1 : -1);
  out.focal = clamp(out.focal, CAMERA_LIMITS.minFocal, CAMERA_LIMITS.maxFocal);
  return out;
}
