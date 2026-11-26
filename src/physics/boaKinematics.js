import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';

const _boaTarget = new THREE.Vector3();
const _boaPrev = new THREE.Vector3();
const _boaDelta = new THREE.Vector3();
const _boaMat4 = new THREE.Matrix4();
const _boaScale = new THREE.Vector3();
const _boaUp = new THREE.Vector3(0, 1, 0);

/**
 * Syncs the 4 shared InstancedMeshes (armor, saddle, belly, conduit) to all 16 articulated
 * spine segment transforms in a single pass (64 meshes -> 4 draw calls, zero allocations).
 */
export function syncBoaSpineInstances(b) {
  const insts = b?.spineInsts;
  const segs = b?.spineSegments;
  if (!insts || !segs) return;
  for (let i = 0; i < segs.length; i++) {
    const { group, girth } = segs[i];
    _boaScale.set(girth, girth, 1);
    _boaMat4.compose(group.position, group.quaternion, _boaScale);
    for (let k = 0; k < insts.length; k++) {
      insts[k].setMatrixAt(i, _boaMat4);
    }
  }
  for (let k = 0; k < insts.length; k++) {
    insts[k].instanceMatrix.needsUpdate = true;
  }
}

function resolveStalkPose(b, t, enrage) {
  const hx = Math.sin(t * (enrage ? 1.05 : 0.78)) * (enrage ? 13.0 : 15.0);
  const hy = (enrage ? 10.8 : 9.4) + Math.sin(t * (enrage ? 1.75 : 1.44)) * 3.4;
  const hz = (enrage ? 18.0 : 12.0) + Math.cos(t * 0.95) * 6.5;
  let jaw = 0.2 + 0.08 * Math.sin(t * 3.1);
  if (enrage) jaw = 0.68;
  else if (b.beamState && b.beamState !== 'IDLE') jaw = 0.42;
  return { tx: hx, ty: hy, tz: hz, jaw, waveAmp: 6.2, pitchSpd: 2.2 };
}

function resolveSnakePoseTarget(b, t, enrage) {
  const st = b.atkState || 'STALK';
  const u = b.atkDur > 0 ? clamp(1 - b.atkTimer / b.atkDur, 0, 1) : 0;
  if (st === 'WINDUP') {
    const coilY = 12.2 + Math.sin(u * Math.PI) * 2.2;
    return { tx: b.strikeAimX * 0.35, ty: coilY, tz: 4.0, jaw: 0.85, waveAmp: 8.5, pitchSpd: 2.8 };
  }
  if (st === 'LUNGE') {
    const thrust = u < 0.45 ? Math.sin((u / 0.45) * Math.PI * 0.5) : 1 - (u - 0.45) / 0.55;
    const snap = u > 0.36 && u < 0.58 ? 0.1 : 0.78;
    return {
      tx: lerp(b.strikeAimX * 0.35, b.strikeAimX, thrust),
      ty: lerp(11.5, b.strikeAimY, thrust),
      tz: lerp(4.0, 56.8, thrust),
      jaw: snap,
      waveAmp: 3.5,
      pitchSpd: 3.6,
    };
  }
  if (st === 'CONSTRICT') {
    const sweep = Math.sin(t * 2.1) * 19.5;
    const altY = 8.2 + Math.cos(t * 2.7) * 5.2;
    const closeZ = 52.0 + Math.sin(t * 1.4) * 4.5;
    return { tx: sweep, ty: altY, tz: closeZ, jaw: 0.45, waveAmp: 12.5, pitchSpd: 3.2 };
  }
  return resolveStalkPose(b, t, enrage);
}

function updateBoaHeadAndJaws(b, t, jawTarget, shipPos, dt) {
  if (shipPos && b.subPhase !== 'SINKING') {
    _boaTarget.set(clamp(shipPos.x, -22, 22), clamp(shipPos.y, 2.5, 20), 0);
    b.root.worldToLocal(_boaTarget);
    _boaTarget.y -= b.carrierHull.position.y;
    if (_boaTarget.z > b.headGroup.position.z - 2) {
      _boaMat4.lookAt(_boaTarget, b.headGroup.position, _boaUp);
      b.headGroup.quaternion.setFromRotationMatrix(_boaMat4);
    }
  } else {
    b.headGroup.rotation.set(0.08 * Math.sin(t * 2.0), 0, 0);
  }
  const jBlend = dt <= 0 ? 1 : 1 - Math.exp(-12 * dt);
  b.lowerJaw.rotation.x = lerp(b.lowerJaw.rotation.x, jawTarget, jBlend);
  b.upperJaw.rotation.x = -b.lowerJaw.rotation.x * 0.42;
}

function updateBoaSpine(b, t, hx, hy, hz, waveAmp, pitchSpd) {
  _boaPrev.copy(b.headGroup.position);
  for (let i = 0; i < b.spineSegments.length; i++) {
    const seg = b.spineSegments[i].group;
    const lag = (i + 1) * 0.34;
    const wave = t * pitchSpd - lag * 1.58;
    const sx = hx * Math.exp(-i * 0.085) + Math.sin(wave) * (waveAmp + i * 0.45);
    const sy = Math.max(1.8, hy * Math.exp(-i * 0.028) - i * 0.22 + Math.cos(wave * 1.2) * (1.8 + i * 0.12));
    const sz = hz - 2.6 - i * 2.75 + Math.cos(wave * 0.72) * 0.9;
    seg.position.set(sx, sy, sz);
    _boaMat4.lookAt(_boaPrev, seg.position, _boaUp);
    seg.quaternion.setFromRotationMatrix(_boaMat4);
    _boaPrev.copy(seg.position);
  }
}

/**
 * Updates the Mecha-Boa's 3D sinusoidal serpentine body, animalistic strike/constrict
 * positioning, head tracking, and hinged jaws.
 */
export function stepBoaKinematics(b, t, shipPos = null, dt = 1 / 60) {
  if (!b.isSerpentine) return;
  const enrage = b.subPhase === 'B';
  const pose = resolveSnakePoseTarget(b, t, enrage);
  const blend = dt <= 0 ? 1 : 1 - Math.exp(-(b.atkState === 'LUNGE' ? 18 : 6.5) * dt);
  const hx = lerp(b.headGroup.position.x, pose.tx, blend);
  const hy = lerp(b.headGroup.position.y, pose.ty, blend);
  const hz = lerp(b.headGroup.position.z, pose.tz, blend);

  b.headGroup.position.set(hx, hy, hz);
  updateBoaHeadAndJaws(b, t, pose.jaw, shipPos, dt);
  updateBoaSpine(b, t, hx, hy, hz, pose.waveAmp, pose.pitchSpd);
  syncBoaSpineInstances(b);
}

/** Resets cached articulated death-collapse state when restarting or spawning S3 Mecha-Boa. */
export function resetBoaDeathState(b) {
  if (!b) return;
  b._deathCollapse = null;
}

function initBoaDeathState(b) {
  const n = b.spineSegments ? b.spineSegments.length : 0;
  const segVy = new Float32Array(n);
  const segSprawlX = new Float32Array(n);
  const segDelay = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    segVy[i] = i < 4 ? 3.2 - i * 0.7 : 0;
    const sign = i % 2 === 0 ? 1 : -1;
    segSprawlX[i] = sign * (2.4 + (i % 3) * 1.1);
    segDelay[i] = 0.14 + i * 0.068;
  }
  b._deathCollapse = {
    headVy: 5.2,
    headVx: b.headGroup.position.x >= 0 ? 2.4 : -2.4,
    headVz: 3.4,
    segVy,
    segSprawlX,
    segDelay,
  };
  return b._deathCollapse;
}

function stepBoaDeathHead(b, st, dt) {
  const hp = b.headGroup.position;
  const inWater = hp.y <= 0.5;
  if (inWater) {
    st.headVy = lerp(st.headVy, -1.45, 1 - Math.exp(-5.0 * dt));
    st.headVx *= Math.exp(-3.0 * dt);
    st.headVz *= Math.exp(-3.0 * dt);
  } else {
    st.headVy -= 18.5 * dt;
  }
  hp.x += st.headVx * dt;
  hp.y = Math.max(-8.0, hp.y + st.headVy * dt);
  hp.z += st.headVz * dt;

  // Lifeless nose-down plunge + jaws dropping slackly open
  const pitchTarget = inWater ? 0.42 : clamp(-st.headVy * 0.048, -0.35, 1.0);
  const rollTarget = st.headVx >= 0 ? 0.36 : -0.36;
  const rotBlend = 1 - Math.exp(-5.0 * dt);
  b.headGroup.rotation.x = lerp(b.headGroup.rotation.x, pitchTarget, rotBlend);
  b.headGroup.rotation.z = lerp(b.headGroup.rotation.z, rollTarget, rotBlend);
  b.lowerJaw.rotation.x = lerp(b.lowerJaw.rotation.x, 0.96, 1 - Math.exp(-5.0 * dt));
  b.upperJaw.rotation.x = lerp(b.upperJaw.rotation.x, -0.22, 1 - Math.exp(-5.0 * dt));
}

function stepBoaDeathSegment(seg, idx, st, sinkTimer, dt) {
  const p = seg.position;
  if (sinkTimer >= st.segDelay[idx]) {
    const inWater = p.y <= 0.45;
    if (inWater) {
      st.segVy[idx] = lerp(st.segVy[idx], -1.25, 1 - Math.exp(-4.5 * dt));
      p.x += st.segSprawlX[idx] * 0.25 * dt;
    } else {
      st.segVy[idx] -= 15.5 * dt;
      p.x += st.segSprawlX[idx] * dt;
    }
    p.y = Math.max(-6.5, p.y + st.segVy[idx] * dt);
  }
  // Soft chain constraint keeps the 16 armored coils seamlessly linked while collapsing limp
  _boaDelta.subVectors(p, _boaPrev);
  const dist = _boaDelta.length();
  if (dist > 3.15 && dist > 1e-4) {
    _boaDelta.multiplyScalar(3.15 / dist);
    p.copy(_boaPrev).add(_boaDelta);
  }
  _boaMat4.lookAt(_boaPrev, p, _boaUp);
  seg.quaternion.setFromRotationMatrix(_boaMat4);
  _boaPrev.copy(p);
}

/**
 * Articulated ragdoll death collapse for S3 Mecha-Boa: loses power, jaw drops open,
 * head crashes nose-first into the lagoon, and all 16 spine coils cascade limp into the river
 * instead of tilting rigidly sideways like a ship hull.
 */
export function stepBoaDeathCollapse(b, dt) {
  if (!b?.isSerpentine || dt <= 0) return;
  const st = b._deathCollapse || initBoaDeathState(b);
  b.carrierHull.position.y = 0;
  b.carrierHull.rotation.set(0, 0, 0);
  stepBoaDeathHead(b, st, dt);
  _boaPrev.copy(b.headGroup.position);
  const segs = b.spineSegments || [];
  for (let i = 0; i < segs.length; i++) {
    stepBoaDeathSegment(segs[i].group, i, st, b.sinkTimer || 0, dt);
  }
  syncBoaSpineInstances(b);
}
