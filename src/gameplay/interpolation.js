import * as THREE from 'three';
import { clamp } from '../core/math.js';

/**
 * Render-frame state interpolation (alpha = accumulator / FIXED_DT) plus live
 * visual shader/animation updates at native monitor refresh rate (120Hz/144Hz/240Hz+).
 */
export function applyInterpolatedTransforms({
  alpha,
  liveTime,
  state,
  kin,
  arwing,
  camera,
  orbitControls,
  sceneryList,
  enemies,
  projectiles,
  rings,
}) {
  arwing.shipRoot.position.lerpVectors(kin.shipPrevPos, kin.shipPos, alpha);
  arwing.attitudePivot.quaternion.slerpQuaternions(kin.prevAttitudeQuat, kin.currAttitudeQuat, alpha);
  arwing.attitudePivot.position.y = Math.sin(liveTime * Math.PI * 2 * 0.55) * 0.04;
  arwing.rollSpinPivot.quaternion.slerpQuaternions(kin.prevRollQuat, kin.currRollQuat, alpha);

  const rollRate = clamp(kin.bankVel * 0.14 + kin.bank * 0.65, -0.52, 0.52);
  arwing.ailerons[0].rotation.x = rollRate;
  arwing.ailerons[1].rotation.x = -rollRate;
  const yawRate = clamp(kin.yaw * 1.8, -0.45, 0.45);
  arwing.rudders.forEach((r) => (r.rotation.y = yawRate));

  const thrustNorm = clamp((state.worldSpeed - 24) / 44, 0.15, 1.3);
  const pulse = 1.0 + Math.sin(liveTime * 42) * 0.09;
  arwing.plumeGroup.scale.set(0.85 + thrustNorm * 0.35, 0.85 + thrustNorm * 0.35, (0.65 + thrustNorm * 0.85) * pulse);
  arwing.shockDiamond.position.z = 0.55 + Math.sin(liveTime * 55) * 0.08;
  arwing.rollRibbon.rotation.z = liveTime * 9.0;

  const aimDir = new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(kin.aimPitch, kin.aimYaw, 0, 'YXZ'));
  arwing.reticleNear.position.copy(aimDir).multiplyScalar(30);
  arwing.reticleFar.position.copy(aimDir).multiplyScalar(65);

  if (!state.simPaused) {
    camera.position.lerpVectors(kin.camPrevPos, kin.camPos, alpha);
    camera.quaternion.slerpQuaternions(kin.camPrevQuat, kin.camQuat, alpha);
    camera.setFocalLength(kin.focal);
  } else {
    orbitControls.update();
  }

  for (const s of sceneryList) {
    s.mesh.position.lerpVectors(s.prevPos, s.currPos, alpha);
    if (s.kind === 'oilrig') {
      const ud = s.mesh.userData;
      const flick = 0.82 + Math.sin(liveTime * 27 + s.mesh.position.x) * 0.24 + Math.cos(liveTime * 43) * 0.14;
      ud.flareFlame.scale.set(0.9 + flick * 0.2, flick * 1.18, 0.9 + flick * 0.2);
      ud.strobe.visible = Math.sin(liveTime * 4.5 + s.mesh.position.x) > 0.35;
      ud.puffs.forEach((pf, idx) => {
        const cyc = (liveTime * 0.45 + idx * 0.25) % 1;
        pf.position.y = cyc * 9.0;
        pf.position.x = cyc * 3.8;
        pf.scale.setScalar(0.8 + cyc * 1.4);
      });
    } else if (s.kind === 'bastion') {
      s.mesh.userData.radarDish.rotation.y = liveTime * 1.3;
    }
  }

  for (const e of enemies) {
    e.mesh.position.lerpVectors(e.prevPos, e.currPos, alpha);
    e.mesh.quaternion.slerpQuaternions(e.prevQuat, e.currQuat, alpha);
  }
  for (const p of projectiles) {
    p.mesh.position.lerpVectors(p.prevPos, p.currPos, alpha);
  }
  for (const r of rings) {
    r.mesh.position.lerpVectors(r.prevPos, r.currPos, alpha);
  }
}
