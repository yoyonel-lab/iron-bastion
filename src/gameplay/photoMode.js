import * as THREE from 'three';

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
    const list = [{ label: '1. ARWING MK-IV', pos: arwing.shipRoot.position.clone(), dist: 8.5 }];

    let bestEnemy = null;
    let bestDist = Infinity;
    for (const e of enemies) {
      if (!e.alive) continue;
      const d = e.mesh.position.distanceTo(arwing.shipRoot.position);
      if (d < bestDist) {
        bestDist = d;
        bestEnemy = e;
      }
    }
    if (bestEnemy) {
      list.push({ label: '2. NEAREST ENEMY CRAFT', pos: bestEnemy.mesh.position.clone(), dist: 9.0 });
    } else {
      list.push({ label: '2. NEAREST ENEMY CRAFT (NONE)', pos: arwing.shipRoot.position.clone(), dist: 9.0 });
    }

    let bestRig = null;
    let rigDist = Infinity;
    for (const s of sceneryList) {
      if (s.kind === 'oilrig' || s.kind === 'bastion') {
        const d = Math.abs(s.mesh.position.z - arwing.shipRoot.position.z);
        if (d < rigDist) {
          rigDist = d;
          bestRig = s;
        }
      }
    }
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

  return { togglePhotoMode, focusPhotoSubject };
}
