import * as THREE from 'three';
import { clamp } from '../core/math.js';

const _orbitOffset = new THREE.Vector3();
const _orbitSpherical = new THREE.Spherical();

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

function findNearestLandmark(sceneryList, shipZ) {
  let bestRig = null;
  let rigDist = Infinity;
  for (const s of sceneryList) {
    if (s.kind !== 'oilrig' && s.kind !== 'bastion') continue;
    const d = Math.abs(s.mesh.position.z - shipZ);
    if (d < rigDist) {
      rigDist = d;
      bestRig = s;
    }
  }
  return bestRig;
}

/**
 * Interactive Photo & 3D Mesh Inspection Mode (P key):
 * Freezes 60Hz gameplay while keeping uncapped render/shaders alive,
 * enables OrbitControls, and cycles Tab targets across Arwing, Enemies, Oil Rigs, and Boss.
 */
export function createPhotoController({
  state,
  kin,
  arwing,
  boss,
  enemies,
  sceneryList,
  camera,
  orbitControls,
  onResumeFlush,
}) {
  function getPhotoSubjects() {
    const shipPos = arwing.shipRoot.position;
    const list = [{ label: '1. ARWING MK-IV', pos: shipPos.clone(), dist: 8.5 }];

    const bestEnemy = findNearestEnemy(enemies, shipPos);
    list.push({
      label: bestEnemy ? '2. NEAREST ENEMY CRAFT' : '2. NEAREST ENEMY CRAFT (NONE)',
      pos: (bestEnemy ? bestEnemy.mesh.position : shipPos).clone(),
      dist: 9.0,
    });

    const bestRig = findNearestLandmark(sceneryList, shipPos.z);
    if (bestRig) {
      const p = bestRig.mesh.position.clone();
      p.y += 9.5;
      list.push({ label: '3. NEAREST OFFSHORE OIL RIG / LANDMARK', pos: p, dist: 28.0 });
    }

    if (state.phase === 2 && boss.root.visible) {
      const bp = boss.root.position.clone();
      bp.y += 9.0;
      list.push({ label: '4. IRON BASTION BOSS', pos: bp, dist: 42.0 });
    }
    return list;
  }

  function focusPhotoSubject(snapCamera = false) {
    const subjects = getPhotoSubjects();
    state.photoTargetIndex = state.photoTargetIndex % subjects.length;
    const subj = subjects[state.photoTargetIndex];
    document.getElementById('photo-subject').textContent = subj.label;
    orbitControls.target.copy(subj.pos);
    if (snapCamera) {
      camera.position.copy(subj.pos).add(new THREE.Vector3(subj.dist * 0.72, subj.dist * 0.34, subj.dist * 0.72));
      camera.lookAt(subj.pos);
    }
    orbitControls.update();
  }

  function togglePhotoMode() {
    if (!state.started || state.ended) return;
    state.simPaused = !state.simPaused;
    document.body.classList.toggle('photo-mode', state.simPaused);
    const banner = document.getElementById('photo-banner');
    const hud = document.getElementById('hud');
    const telBadge = document.getElementById('telemetry-badge');

    if (state.simPaused) {
      state.savedCamPos.copy(camera.position);
      state.savedCamQuat.copy(camera.quaternion);
      state.savedFocal = kin.focal;

      camera.setFocalLength(40);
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
      onResumeFlush();
    }
  }

  function stepKeyboardOrbit(keys, dt) {
    if (!state.simPaused || !keys || dt <= 0) return;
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
