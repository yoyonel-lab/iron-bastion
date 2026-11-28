import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { GAME_STATE, GAME_EVENT, createGameFsm } from '../core/gameFsm.js';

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
  sound = null,
  onResumeFlush,
  onBeforePhotoEnter = null,
  onAfterPhotoExit = null,
}) {
  const activeFsm = fsm || createGameFsm({ state });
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
    document.getElementById('photo-subject').textContent = subj.label;
    orbitControls.target.copy(subj.pos);
    orbitControls.target.y += subj.yOff;
    if (snapCamera) {
      _snapOffset.set(subj.dist * 0.72, subj.dist * 0.34, subj.dist * 0.72);
      camera.position.copy(orbitControls.target).add(_snapOffset);
      camera.lookAt(orbitControls.target);
    }
    orbitControls.update();
  }

  function togglePhotoMode() {
    const isPaused = state.fsm.current === GAME_STATE.PAUSED_PHOTO;
    const transitioned = activeFsm.dispatch(isPaused ? GAME_EVENT.RESUME_PHOTO : GAME_EVENT.PAUSE_PHOTO);
    if (!transitioned) return;
    const nowPaused = state.fsm.current === GAME_STATE.PAUSED_PHOTO;
    document.body.classList.toggle('photo-mode', nowPaused);
    const banner = document.getElementById('photo-banner');
    const hud = document.getElementById('hud');
    const telBadge = document.getElementById('telemetry-badge');

    if (nowPaused) {
      onBeforePhotoEnter?.();
      sound?.silenceEngine?.();
      state.savedCamPos.copy(camera.position);
      state.savedCamQuat.copy(camera.quaternion);
      state.savedFocal = kin.focal;

      camera.setFocalLength(40);
      if (camera.userData) camera.userData._appliedFocal = 40;
      camera.rotation.z = 0;
      orbitControls.enabled = true;
      state.photoTargetIndex = 0;
      focusPhotoSubject(false);

      banner.classList.add('active');
      telBadge.classList.add('paused');
      document.getElementById('tel-sim').textContent = 'PAUSED // PHOTO';
    } else {
      orbitControls.enabled = false;
      state.photoUiHidden = false;
      hud.classList.remove('chrome-hidden');
      banner.classList.remove('active');
      telBadge.classList.remove('paused');
      document.getElementById('tel-sim').textContent = 'SIM 60Hz';

      camera.position.copy(state.savedCamPos);
      camera.quaternion.copy(state.savedCamQuat);
      camera.setFocalLength(state.savedFocal);
      if (camera.userData) camera.userData._appliedFocal = state.savedFocal;
      onAfterPhotoExit?.();
      onResumeFlush?.();
    }
  }

  function stepKeyboardOrbit(keys, dt) {
    if (state.fsm.current !== GAME_STATE.PAUSED_PHOTO || !keys || dt <= 0) return;
    const yaw =
      (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0);
    const pitch =
      (keys.has('ArrowDown') || keys.has('KeyS') ? 1 : 0) -
      (keys.has('ArrowUp') || keys.has('KeyW') || keys.has('KeyZ') ? 1 : 0);
    const zoom =
      (keys.has('Minus') || keys.has('NumpadSubtract') || keys.has('KeyQ') || keys.has('PageDown') ? 1 : 0) -
      (keys.has('Equal') || keys.has('NumpadAdd') || keys.has('KeyE') || keys.has('PageUp') ? 1 : 0);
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

  return { togglePhotoMode, focusPhotoSubject, stepKeyboardOrbit };
}
