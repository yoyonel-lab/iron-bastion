import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { GAME_STATE, GAME_EVENT, createGameFsm } from '../core/gameFsm.js';
import { SESSION_EVENT } from '../core/sessionFsm.js';

const _orbitOffset = new THREE.Vector3();
const _orbitSpherical = new THREE.Spherical();
const _snapOffset = new THREE.Vector3();

function findNearestEnemy(enemies, shipPos) {
  let bestEnemy = null;
  let bestDist = Infinity;
  for (const e of enemies) {
    if (!e.alive) continue;
    const d = e.mesh.position.distanceTo(shipPos);
    if (d < bestDist) {
      bestDist = d;
      bestEnemy = e;
    }
  }
  return bestEnemy;
}

const LANDMARK_KINDS = new Set([
  'oilrig',
  'bastion',
  'bridge',
  'butte',
  'junglearch',
  'islet',
  'snag',
  'waterfall',
]);

const LEVEL_LANDMARK_LABELS = {
  1: '3. NEAREST OFFSHORE OIL RIG / LANDMARK',
  2: '3. NEAREST CANYON LANDMARK',
  3: '3. NEAREST AMAZON LANDMARK',
};

const LEVEL_BOSS_LABELS = {
  1: '4. IRON BASTION BOSS',
  2: '4. CANYON GOLIATH BOSS',
  3: '4. MECHA-BOA BOSS',
};

function findNearestLandmark(sceneryList, shipZ) {
  let bestRig = null;
  let rigDist = Infinity;
  for (const s of sceneryList) {
    if (!LANDMARK_KINDS.has(s.kind)) continue;
    const d = Math.abs(s.mesh.position.z - shipZ);
    if (d < 260 && d < rigDist) {
      rigDist = d;
      bestRig = s;
    }
  }
  return bestRig;
}

/**
 * Interactive Photo & 3D Mesh Inspection Mode (P key):
 * Freezes 60Hz gameplay while keeping uncapped render/shaders alive,
 * enables OrbitControls, and cycles Tab targets across Arwing, Enemies, Landmarks, and Boss.
 */
export function createPhotoController({
  state,
  kin,
  fsm = null,
  sessionFsm = null,
  arwing,
  boss,
  canyonBoss = null,
  boaBoss = null,
  enemies,
  sceneryList,
  canyonSceneryList = [],
  jungleSceneryList = [],
  camera,
  orbitControls,
  onResumeFlush = null,
  onBeforePhotoEnter = null,
  onAfterPhotoExit = null,
  onPhotoEnter = null,
  onPhotoExit = null,
  onSubjectChange = null,
  onChromeToggle = null,
}) {
  const activeFsm = fsm || createGameFsm({ state });
  let currentSubjectLabel = '1. ARWING MK-IV';

  function resolveActiveScenery() {
    if (state.level === 3 && jungleSceneryList.length > 0) return jungleSceneryList;
    if (state.level === 2 && canyonSceneryList.length > 0) return canyonSceneryList;
    return sceneryList;
  }

  function resolveActiveBoss() {
    if (state.level === 3 && boaBoss) return boaBoss;
    if (state.level === 2 && canyonBoss) return canyonBoss;
    return boss;
  }

  function getPhotoSubjects() {
    const shipPos = arwing.shipRoot.position;
    const list = [{ label: '1. ARWING MK-IV', pos: shipPos, yOff: 0, dist: 8.5 }];

    const bestEnemy = findNearestEnemy(enemies, shipPos);
    list.push({
      label: bestEnemy ? '2. NEAREST ENEMY CRAFT' : '2. NEAREST ENEMY CRAFT (NONE)',
      pos: bestEnemy ? bestEnemy.mesh.position : shipPos,
      yOff: 0,
      dist: 9.0,
    });

    const bestRig = findNearestLandmark(resolveActiveScenery(), shipPos.z);
    if (bestRig) {
      list.push({
        label: LEVEL_LANDMARK_LABELS[state.level] || LEVEL_LANDMARK_LABELS[1],
        pos: bestRig.mesh.position,
        yOff: 9.5,
        dist: 28.0,
      });
    }

    const activeBoss = resolveActiveBoss();
    if (activeBoss?.root?.visible) {
      list.push({
        label: LEVEL_BOSS_LABELS[state.level] || LEVEL_BOSS_LABELS[1],
        pos: activeBoss.root.position,
        yOff: 9.0,
        dist: 42.0,
      });
    }
    return list;
  }

  function focusPhotoSubject(snapCamera = false) {
    const subjects = getPhotoSubjects();
    state.photoTargetIndex = state.photoTargetIndex % subjects.length;
    const subj = subjects[state.photoTargetIndex];
    currentSubjectLabel = subj.label;
    onSubjectChange?.(subj.label, subj);
    orbitControls.target.copy(subj.pos);
    orbitControls.target.y += subj.yOff;
    if (snapCamera) {
      _snapOffset.set(subj.dist * 0.72, subj.dist * 0.34, subj.dist * 0.72);
      camera.position.copy(orbitControls.target).add(_snapOffset);
      camera.lookAt(orbitControls.target);
    }
    orbitControls.update();
    return subj.label;
  }

  function togglePhotoUi() {
    state.photoUiHidden = !state.photoUiHidden;
    onChromeToggle?.(state.photoUiHidden);
    return state.photoUiHidden;
  }

  function exitPhotoMode({ restoreCamera = true, flushResume = true, syncSession = true } = {}) {
    const wasInPhoto = state.fsm.current === GAME_STATE.PAUSED_PHOTO || Boolean(orbitControls.enabled);
    if (state.fsm.current === GAME_STATE.PAUSED_PHOTO) {
      activeFsm.dispatch(GAME_EVENT.RESUME_PHOTO);
    }
    if (syncSession && sessionFsm?.canDispatch?.(SESSION_EVENT.EXIT_PHOTO)) {
      sessionFsm.dispatch(SESSION_EVENT.EXIT_PHOTO);
    }
    orbitControls.enabled = false;
    state.photoUiHidden = false;
    state.padOrbitX = 0;
    state.padOrbitY = 0;
    state.padOrbitZoom = 0;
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
      exitPhotoMode({ restoreCamera: true, flushResume: true, syncSession: true });
      return false;
    }
    if (sessionFsm && !sessionFsm.canDispatch(SESSION_EVENT.ENTER_PHOTO)) return false;
    const transitioned = activeFsm.dispatch(GAME_EVENT.PAUSE_PHOTO);
    if (!transitioned) return false;
    sessionFsm?.dispatch?.(SESSION_EVENT.ENTER_PHOTO);

    onBeforePhotoEnter?.();
    state.savedCamPos.copy(camera.position);
    state.savedCamQuat.copy(camera.quaternion);
    state.savedFocal = kin.focal;

    camera.setFocalLength(40);
    if (camera.userData) camera.userData._appliedFocal = 40;
    camera.rotation.z = 0;
    orbitControls.enabled = true;
    state.photoTargetIndex = 0;
    focusPhotoSubject(false);
    onPhotoEnter?.(currentSubjectLabel);
    return true;
  }

  const _orbitAxes = { yaw: 0, pitch: 0, zoom: 0 };

  function resolvePhotoOrbitAxes(keys, state, out) {
    let yaw = 0;
    let pitch = 0;
    let zoom = 0;
    if (keys) {
      yaw =
        (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0);
      pitch =
        (keys.has('ArrowDown') || keys.has('KeyS') ? 1 : 0) - (keys.has('ArrowUp') || keys.has('KeyW') ? 1 : 0);
      const zOut = keys.has('Minus') || keys.has('NumpadSubtract') || keys.has('KeyQ') || keys.has('PageDown');
      const zIn = keys.has('Equal') || keys.has('NumpadAdd') || keys.has('KeyE') || keys.has('PageUp');
      zoom = (zOut ? 1 : 0) - (zIn ? 1 : 0);
    }
    out.yaw = yaw || state.padOrbitX || 0;
    out.pitch = pitch || -(state.padOrbitY || 0);
    out.zoom = zoom || state.padOrbitZoom || 0;
    return out;
  }

  function stepKeyboardOrbit(keys, dt) {
    if (state.fsm.current !== GAME_STATE.PAUSED_PHOTO || dt <= 0) return;
    const { yaw, pitch, zoom } = resolvePhotoOrbitAxes(keys, state, _orbitAxes);
    if (yaw === 0 && pitch === 0 && zoom === 0) return;

    _orbitOffset.copy(camera.position).sub(orbitControls.target);
    _orbitSpherical.setFromVector3(_orbitOffset);
    _orbitSpherical.theta += yaw * 1.85 * dt;
    _orbitSpherical.phi = clamp(_orbitSpherical.phi + pitch * 1.45 * dt, 0.08, Math.PI - 0.08);
    const minD = orbitControls.minDistance ?? 3.5;
    const maxD = orbitControls.maxDistance ?? 95;
    _orbitSpherical.radius = clamp(_orbitSpherical.radius * Math.exp(zoom * 1.4 * dt), minD, maxD);
    _orbitOffset.setFromSpherical(_orbitSpherical);
    camera.position.copy(orbitControls.target).add(_orbitOffset);
    camera.lookAt(orbitControls.target);
  }

  return {
    togglePhotoMode,
    exitPhotoMode,
    focusPhotoSubject,
    togglePhotoUi,
    stepKeyboardOrbit,
    isActive: () => state.fsm.current === GAME_STATE.PAUSED_PHOTO,
    getCurrentSubjectLabel: () => currentSubjectLabel,
  };
}
