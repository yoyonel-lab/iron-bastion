import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { GAME_STATE, GAME_EVENT, createGameFsm } from '../core/gameFsm.js';
import { SESSION_EVENT } from '../core/sessionFsm.js';

const _orbitOff = new THREE.Vector3();
const _orbitSph = new THREE.Spherical();
const _snapOff = new THREE.Vector3();
const LANDMARKS = new Set(['oilrig', 'bastion', 'bridge', 'butte', 'junglearch', 'islet', 'snag', 'waterfall']);
const LM_LABELS = {
  1: '3. NEAREST OFFSHORE OIL RIG / LANDMARK',
  2: '3. NEAREST CANYON LANDMARK',
  3: '3. NEAREST AMAZON LANDMARK',
};
const BOSS_LABELS = { 1: '4. IRON BASTION BOSS', 2: '4. CANYON GOLIATH BOSS', 3: '4. MECHA-BOA BOSS' };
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
  let bestD = 260;
  for (const s of list) {
    if (!LANDMARKS.has(s.kind)) continue;
    const d = Math.abs(s.mesh.position.z - shipZ);
    if (d < bestD) ((bestD = d), (best = s));
  }
  return best;
}
export function createPhotoController(cfg) {
  const { state, kin, fsm = null, sessionFsm = null, arwing, boss, canyonBoss = null, boaBoss = null } = cfg;
  const { enemies, sceneryList, canyonSceneryList = [], jungleSceneryList = [], camera, orbitControls } = cfg;
  const { onResumeFlush = null, onBeforePhotoEnter = null, onAfterPhotoExit = null } = cfg;
  const { onPhotoEnter = null, onPhotoExit = null, onSubjectChange = null, onChromeToggle = null } = cfg;
  const activeFsm = fsm || createGameFsm({ state });
  let currentLabel = '1. ARWING MK-IV';
  const _axes = { yaw: 0, pitch: 0, zoom: 0 };
  const activeScenery = () =>
    state.level === 3 && jungleSceneryList.length > 0
      ? jungleSceneryList
      : state.level === 2 && canyonSceneryList.length > 0
        ? canyonSceneryList
        : sceneryList;
  const activeBoss = () =>
    state.level === 3 && boaBoss ? boaBoss : state.level === 2 && canyonBoss ? canyonBoss : boss;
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
    if (rig)
      list.push({ label: LM_LABELS[state.level] || LM_LABELS[1], pos: rig.mesh.position, yOff: 9.5, dist: 28 });
    const b = activeBoss();
    if (b?.root?.visible)
      list.push({ label: BOSS_LABELS[state.level] || BOSS_LABELS[1], pos: b.root.position, yOff: 9, dist: 42 });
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
    return subj.label;
  }
  function exitPhotoMode({ restoreCamera = true, flushResume = true, syncSession = true } = {}) {
    const wasInPhoto = state.fsm.current === GAME_STATE.PAUSED_PHOTO || Boolean(orbitControls.enabled);
    if (state.fsm.current === GAME_STATE.PAUSED_PHOTO) activeFsm.dispatch(GAME_EVENT.RESUME_PHOTO);
    if (syncSession && sessionFsm?.canDispatch?.(SESSION_EVENT.EXIT_PHOTO))
      sessionFsm.dispatch(SESSION_EVENT.EXIT_PHOTO);
    orbitControls.enabled = state.photoUiHidden = false;
    state.padOrbitX = state.padOrbitY = state.padOrbitZoom = 0;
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
    camera.setFocalLength(40);
    if (camera.userData) camera.userData._appliedFocal = 40;
    camera.rotation.z = state.photoTargetIndex = 0;
    orbitControls.enabled = true;
    focusPhotoSubject(false);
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
    _orbitSph.theta += yaw * 1.85 * dt;
    _orbitSph.phi = clamp(_orbitSph.phi + pitch * 1.45 * dt, 0.08, Math.PI - 0.08);
    _orbitSph.radius = clamp(
      _orbitSph.radius * Math.exp(zoom * 1.4 * dt),
      orbitControls.minDistance ?? 3.5,
      orbitControls.maxDistance ?? 95
    );
    camera.position.copy(orbitControls.target).add(_orbitOff.setFromSpherical(_orbitSph));
    camera.lookAt(orbitControls.target);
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
  };
}
