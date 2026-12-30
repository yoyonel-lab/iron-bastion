// @ts-check
/**
 * Photo mode pause/orbit controller, subject cycling, and keyboard/gamepad spherical camera rig.
 * @module gameplay/photoMode
 */
import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { GAME_STATE, GAME_EVENT, createGameFsm } from '../core/gameFsm.js';
import { SESSION_EVENT } from '../core/sessionFsm.js';

/** Photo mode focal length defaults, limits, and step in millimeters. */
export const PHOTO_FOCAL_DEFAULT_MM = 40;
export const PHOTO_FOCAL_MIN_MM = 18;
export const PHOTO_FOCAL_MAX_MM = 120;
export const PHOTO_FOCAL_STEP_MM = 2;
/** Photo mode camera roll defaults, limits, and step in degrees. */
export const PHOTO_ROLL_DEFAULT_DEG = 0;
export const PHOTO_ROLL_MIN_DEG = -45;
export const PHOTO_ROLL_MAX_DEG = 45;
export const PHOTO_ROLL_STEP_DEG = 5;
const DEG_TO_RAD = Math.PI / 180;
/** Maximum Z search radius in world units for nearest landmark targeting. */
const LANDMARK_MAX_DIST_Z = 260;
/** Keyboard/gamepad spherical orbit angular speeds (rad/s) and exponential zoom rate (1/s). */
const ORBIT_YAW_SPEED_RAD = 1.85;
const ORBIT_PITCH_SPEED_RAD = 1.45;
const ORBIT_ZOOM_RATE = 1.4;
const ORBIT_MIN_PHI_RAD = 0.08;
const ORBIT_MIN_DIST_FALLBACK = 3.5;
const ORBIT_MAX_DIST_FALLBACK = 95;

const _orbitOff = new THREE.Vector3();
const _orbitSph = new THREE.Spherical();
const _snapOff = new THREE.Vector3();
const _rollAxis = new THREE.Vector3(0, 0, 1);
const _rollQuat = new THREE.Quaternion();
const LANDMARKS = new Set(['oilrig', 'bastion', 'bridge', 'butte', 'junglearch', 'islet', 'snag', 'waterfall']);
/** @type {Record<number, string>} */
const LM_LABELS = {
  1: '3. NEAREST OFFSHORE OIL RIG / LANDMARK',
  2: '3. NEAREST CANYON LANDMARK',
  3: '3. NEAREST AMAZON LANDMARK',
};
/** @type {Record<number, string>} */
const BOSS_LABELS = { 1: '4. IRON BASTION BOSS', 2: '4. CANYON GOLIATH BOSS', 3: '4. MECHA-BOA BOSS' };

function resolveLandmarkLabel(state) {
  if (LM_LABELS[state.level]) return LM_LABELS[state.level];
  if (state.jungleMix >= 0.5) return LM_LABELS[3];
  return state.biomeMix >= 0.5 ? LM_LABELS[2] : LM_LABELS[1];
}

function resolvePhotoBoss(level, boss, canyonBoss, boaBoss) {
  if (level === 1) return boss;
  if (level === 2) return canyonBoss;
  if (level === 3) return boaBoss;
  return [boss, canyonBoss, boaBoss].find((b) => b?.root?.visible) || null;
}

function resolvePhotoScenery(state, extra, jungle, canyon, ocean) {
  if (extra?.[state.level]?.length > 0) return extra[state.level];
  if (state.level === 3 && jungle.length > 0) return jungle;
  if (state.level === 2 && canyon.length > 0) return canyon;
  return ocean;
}

/**
 * Photo mode controller public API.
 * @typedef {Object} PhotoController
 * @property {() => boolean} togglePhotoMode
 * @property {(opts?: { restoreCamera?: boolean, flushResume?: boolean, syncSession?: boolean }) => boolean} exitPhotoMode
 * @property {(snapCamera?: boolean) => string} focusPhotoSubject
 * @property {() => boolean} togglePhotoUi
 * @property {(keys: Set<string> | null | undefined, dt: number) => void} stepKeyboardOrbit
 * @property {() => boolean} isActive
 * @property {() => string} getCurrentSubjectLabel
 * @property {(mm: number) => number} setFocalLength
 * @property {(deltaMm: number) => number} adjustFocalLength
 * @property {(deg: number) => number} setRoll
 * @property {(deltaDeg: number) => number} adjustRoll
 * @property {() => void} resetOptics
 * @property {() => { focalMm: number, rollDeg: number }} getOptics
 * @property {() => Record<string, any>} captureCameraRig
 * @property {(rig: Record<string, any> | null | undefined) => boolean} restoreCameraRig
 */

function findNearestEnemy(enemies, shipPos) {
  let best = null;
  let bestD = Infinity;
  for (const e of enemies) {
    if (!e.alive) continue;
    const d = e.mesh.position.distanceTo(shipPos);
    if (d < bestD) ((bestD = d), (best = e));
  }
  return best;
}

function findNearestLandmark(list, shipZ) {
  let best = null;
  let bestD = LANDMARK_MAX_DIST_Z;
  for (const s of list) {
    if (!LANDMARKS.has(s.kind) || s.v2Culled) continue;
    const d = Math.abs(s.mesh.position.z - shipZ);
    if (d < bestD) ((bestD = d), (best = s));
  }
  return best;
}

/**
 * Creates the photo mode pause/orbit controller bound to scene camera and OrbitControls.
 * @param {Record<string, any>} cfg Controller dependencies (`state`, `kin`, `fsm`, `sessionFsm`, `arwing`, bosses, `enemies`, scenery lists, `camera`, `orbitControls`, callbacks).
 * @returns {PhotoController}
 */
export function createPhotoController(cfg) {
  const { state, kin, fsm = null, sessionFsm = null, arwing, boss, canyonBoss = null, boaBoss = null } = cfg;
  const {
    enemies,
    sceneryList,
    canyonSceneryList = [],
    jungleSceneryList = [],
    extraSceneryLists = null,
    camera,
    orbitControls,
  } = cfg;
  const { onResumeFlush = null, onBeforePhotoEnter = null, onAfterPhotoExit = null } = cfg;
  const { onPhotoEnter = null, onPhotoExit = null, onSubjectChange = null, onChromeToggle = null } = cfg;
  const { onOpticsChange = null } = cfg;
  const activeFsm = fsm || createGameFsm({ state });
  let currentLabel = '1. ARWING MK-IV';
  const _axes = { yaw: 0, pitch: 0, zoom: 0 };
  const emitOptics = () =>
    onOpticsChange?.({
      focalMm: state.photoFocalMm ?? PHOTO_FOCAL_DEFAULT_MM,
      rollDeg: state.photoRollDeg ?? PHOTO_ROLL_DEFAULT_DEG,
    });
  const applyFocal = (v) => {
    state.photoFocalMm = v;
    camera.setFocalLength?.(v);
    if (camera.userData) camera.userData._appliedFocal = v;
  };
  const clampOptic = (val, def, lo, hi) =>
    Math.round(clamp(Number.isFinite(Number(val)) ? Number(val) : def, lo, hi) * 10) / 10;
  function applyCameraRoll() {
    const roll = state.photoRollDeg || 0;
    if (roll) camera.quaternion.multiply(_rollQuat.setFromAxisAngle(_rollAxis, roll * DEG_TO_RAD));
  }
  function setFocalLength(mm) {
    const v = clampOptic(mm, PHOTO_FOCAL_DEFAULT_MM, PHOTO_FOCAL_MIN_MM, PHOTO_FOCAL_MAX_MM);
    applyFocal(v);
    emitOptics();
    return v;
  }
  const adjustFocalLength = (d) =>
    setFocalLength((state.photoFocalMm ?? PHOTO_FOCAL_DEFAULT_MM) + (Number(d) || 0));
  function setRoll(deg) {
    state.photoRollDeg = clampOptic(deg, PHOTO_ROLL_DEFAULT_DEG, PHOTO_ROLL_MIN_DEG, PHOTO_ROLL_MAX_DEG);
    orbitControls.update?.();
    applyCameraRoll();
    emitOptics();
    return state.photoRollDeg;
  }
  const adjustRoll = (d) => setRoll((state.photoRollDeg ?? PHOTO_ROLL_DEFAULT_DEG) + (Number(d) || 0));
  function resetOptics() {
    applyFocal(PHOTO_FOCAL_DEFAULT_MM);
    state.photoRollDeg = PHOTO_ROLL_DEFAULT_DEG;
    orbitControls.update?.();
    emitOptics();
  }
  const getOptics = () => ({
    focalMm: state.photoFocalMm ?? PHOTO_FOCAL_DEFAULT_MM,
    rollDeg: state.photoRollDeg ?? PHOTO_ROLL_DEFAULT_DEG,
  });
  const captureCameraRig = () => ({
    pos: camera.position.clone(),
    target: orbitControls.target.clone(),
    ...getOptics(),
    targetIndex: state.photoTargetIndex || 0,
    uiHidden: Boolean(state.photoUiHidden),
    savedCamPos: state.savedCamPos.clone(),
    savedCamQuat: state.savedCamQuat.clone(),
    savedFocal: state.savedFocal,
  });
  function restoreCameraRig(rig) {
    if (!rig) return false;
    state.savedCamPos.copy(rig.savedCamPos);
    state.savedCamQuat.copy(rig.savedCamQuat);
    state.savedFocal = rig.savedFocal;
    camera.position.copy(rig.pos);
    orbitControls.target.copy(rig.target);
    state.photoTargetIndex = rig.targetIndex || 0;
    state.photoUiHidden = Boolean(rig.uiHidden);
    orbitControls.enabled = true;
    orbitControls.update?.();
    setFocalLength(rig.focalMm ?? PHOTO_FOCAL_DEFAULT_MM);
    setRoll(rig.rollDeg ?? PHOTO_ROLL_DEFAULT_DEG);
    return true;
  }
  const activeScenery = () =>
    resolvePhotoScenery(state, extraSceneryLists, jungleSceneryList, canyonSceneryList, sceneryList);
  const activeBoss = () => resolvePhotoBoss(state.level, boss, canyonBoss, boaBoss);
  function getPhotoSubjects() {
    const shipPos = arwing.shipRoot.position;
    const e = findNearestEnemy(enemies, shipPos);
    const list = [
      { label: '1. ARWING MK-IV', pos: shipPos, yOff: 0, dist: 8.5 },
      {
        label: e ? '2. NEAREST ENEMY CRAFT' : '2. NEAREST ENEMY CRAFT (NONE)',
        pos: e ? e.mesh.position : shipPos,
        yOff: 0,
        dist: 9,
      },
    ];
    const rig = findNearestLandmark(activeScenery(), shipPos.z);
    if (rig) list.push({ label: resolveLandmarkLabel(state), pos: rig.mesh.position, yOff: 9.5, dist: 28 });
    const b = activeBoss();
    if (b?.root?.visible) {
      const bLbl = b === boaBoss ? BOSS_LABELS[3] : b === canyonBoss ? BOSS_LABELS[2] : BOSS_LABELS[1];
      list.push({ label: bLbl, pos: b.root.position, yOff: 9, dist: 42 });
    }
    return list;
  }
  function focusPhotoSubject(snapCamera = false) {
    const subjects = getPhotoSubjects();
    const subj = subjects[(state.photoTargetIndex %= subjects.length)];
    currentLabel = subj.label;
    onSubjectChange?.(subj.label, subj);
    orbitControls.target.copy(subj.pos);
    orbitControls.target.y += subj.yOff;
    if (snapCamera) {
      camera.position
        .copy(orbitControls.target)
        .add(_snapOff.set(subj.dist * 0.72, subj.dist * 0.34, subj.dist * 0.72));
      camera.lookAt(orbitControls.target);
    }
    orbitControls.update();
    applyCameraRoll();
    return subj.label;
  }
  function exitPhotoMode({ restoreCamera = true, flushResume = true, syncSession = true } = {}) {
    const wasInPhoto = state.fsm.current === GAME_STATE.PAUSED_PHOTO || Boolean(orbitControls.enabled);
    if (state.fsm.current === GAME_STATE.PAUSED_PHOTO) activeFsm.dispatch(GAME_EVENT.RESUME_PHOTO);
    if (syncSession && sessionFsm?.canDispatch?.(SESSION_EVENT.EXIT_PHOTO))
      sessionFsm.dispatch(SESSION_EVENT.EXIT_PHOTO);
    orbitControls.enabled = state.photoUiHidden = false;
    state.padOrbitX = state.padOrbitY = state.padOrbitZoom = 0;
    state.photoRollDeg = PHOTO_ROLL_DEFAULT_DEG;
    state.photoFocalMm = PHOTO_FOCAL_DEFAULT_MM;
    if (!wasInPhoto) return false;
    if (restoreCamera) {
      camera.position.copy(state.savedCamPos);
      camera.quaternion.copy(state.savedCamQuat);
      camera.setFocalLength(state.savedFocal);
      if (camera.userData) camera.userData._appliedFocal = state.savedFocal;
    }
    onPhotoExit?.();
    onAfterPhotoExit?.();
    if (flushResume) onResumeFlush?.();
    return true;
  }
  function togglePhotoMode() {
    if (state.fsm.current === GAME_STATE.PAUSED_PHOTO) {
      return (exitPhotoMode({ restoreCamera: true, flushResume: true, syncSession: true }), false);
    }
    if (
      (sessionFsm && !sessionFsm.canDispatch(SESSION_EVENT.ENTER_PHOTO)) ||
      !activeFsm.dispatch(GAME_EVENT.PAUSE_PHOTO)
    )
      return false;
    sessionFsm?.dispatch?.(SESSION_EVENT.ENTER_PHOTO);
    onBeforePhotoEnter?.();
    state.savedCamPos.copy(camera.position);
    state.savedCamQuat.copy(camera.quaternion);
    state.savedFocal = kin.focal;
    state.photoFocalMm = PHOTO_FOCAL_DEFAULT_MM;
    state.photoRollDeg = PHOTO_ROLL_DEFAULT_DEG;
    camera.setFocalLength(PHOTO_FOCAL_DEFAULT_MM);
    if (camera.userData) camera.userData._appliedFocal = PHOTO_FOCAL_DEFAULT_MM;
    camera.rotation.z = state.photoTargetIndex = 0;
    orbitControls.enabled = true;
    focusPhotoSubject(false);
    emitOptics();
    onPhotoEnter?.(currentLabel);
    return true;
  }
  function resolveAxes(keys, out) {
    let yaw = 0;
    let pitch = 0;
    let zoom = 0;
    if (keys) {
      yaw = +(keys.has('ArrowRight') || keys.has('KeyD')) - +(keys.has('ArrowLeft') || keys.has('KeyA'));
      pitch = +(keys.has('ArrowDown') || keys.has('KeyS')) - +(keys.has('ArrowUp') || keys.has('KeyW'));
      zoom =
        +(keys.has('Minus') || keys.has('NumpadSubtract') || keys.has('KeyQ') || keys.has('PageDown')) -
        +(keys.has('Equal') || keys.has('NumpadAdd') || keys.has('KeyE') || keys.has('PageUp'));
    }
    out.yaw = yaw || state.padOrbitX || 0;
    out.pitch = pitch || -(state.padOrbitY || 0);
    out.zoom = zoom || state.padOrbitZoom || 0;
    return out;
  }
  function stepKeyboardOrbit(keys, dt) {
    if (state.fsm.current !== GAME_STATE.PAUSED_PHOTO || dt <= 0) return;
    const { yaw, pitch, zoom } = resolveAxes(keys, _axes);
    if (!yaw && !pitch && !zoom) return;
    _orbitSph.setFromVector3(_orbitOff.copy(camera.position).sub(orbitControls.target));
    _orbitSph.theta += yaw * ORBIT_YAW_SPEED_RAD * dt;
    _orbitSph.phi = clamp(
      _orbitSph.phi + pitch * ORBIT_PITCH_SPEED_RAD * dt,
      ORBIT_MIN_PHI_RAD,
      Math.PI - ORBIT_MIN_PHI_RAD
    );
    _orbitSph.radius = clamp(
      _orbitSph.radius * Math.exp(zoom * ORBIT_ZOOM_RATE * dt),
      orbitControls.minDistance ?? ORBIT_MIN_DIST_FALLBACK,
      orbitControls.maxDistance ?? ORBIT_MAX_DIST_FALLBACK
    );
    camera.position.copy(orbitControls.target).add(_orbitOff.setFromSpherical(_orbitSph));
    camera.lookAt(orbitControls.target);
    applyCameraRoll();
  }
  return {
    togglePhotoMode,
    exitPhotoMode,
    focusPhotoSubject,
    togglePhotoUi: () => (
      (state.photoUiHidden = !state.photoUiHidden),
      onChromeToggle?.(state.photoUiHidden),
      state.photoUiHidden
    ),
    stepKeyboardOrbit,
    isActive: () => state.fsm.current === GAME_STATE.PAUSED_PHOTO,
    getCurrentSubjectLabel: () => currentLabel,
    setFocalLength,
    adjustFocalLength,
    setRoll,
    adjustRoll,
    resetOptics,
    getOptics,
    captureCameraRig,
    restoreCameraRig,
  };
}
