import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';
import { FACTION_ENERGY, hdrColor } from '../graphics/palette.js';
import { buildLoftedHull, buildSweptAirfoil, mergeStaticParts, freezeStaticMatrices } from './loft.js';

const _boaTarget = new THREE.Vector3();
const _boaPrev = new THREE.Vector3();
const _boaMat4 = new THREE.Matrix4();
const _boaUp = new THREE.Vector3(0, 1, 0);

function createBoaSpineCoilPod(domeMat, shared, yOffset) {
  const g = new THREE.Group();
  g.position.set(0, yOffset, 0);

  const rotor = new THREE.Group();
  const core = new THREE.Mesh(shared.coreGeo, shared.coreMat);
  const ring = new THREE.Mesh(shared.ringGeo, shared.ringMat);
  ring.rotation.x = Math.PI / 2;
  const outerRing = new THREE.Mesh(shared.outerRingGeo, shared.outerRingMat);
  outerRing.rotation.x = Math.PI * 0.28;
  rotor.add(core, ring, outerRing);
  freezeStaticMatrices(rotor);
  g.add(rotor);

  const dome = new THREE.Mesh(shared.domeGeo, domeMat);
  g.add(dome);
  freezeStaticMatrices(g, [rotor, dome]);

  return { group: g, rotor, dome, alive: true, hp: 130, maxHp: 130 };
}

function createBoaBarbette(mats, shared, side, yOffset) {
  const { boaBellyMat, boaSaddleMat } = mats;
  const bGroup = new THREE.Group();
  bGroup.position.set(side, yOffset, 0);

  const base = new THREE.Mesh(shared.turretBaseGeo, boaBellyMat);
  base.matrixAutoUpdate = false;
  base.updateMatrix();
  bGroup.add(base);

  const barrelPivot = new THREE.Group();
  const barrel = new THREE.Mesh(shared.barrelGeo, boaSaddleMat);
  barrel.rotation.x = Math.PI / 2;
  barrel.position.set(0, 0.25, 1.0);
  const muzzle = new THREE.Mesh(shared.muzzleGeo, shared.muzzleMat);
  muzzle.position.set(0, 0.28, 1.7);
  muzzle.visible = false;
  barrelPivot.add(barrel, muzzle);
  freezeStaticMatrices(barrelPivot, [muzzle]);
  bGroup.add(barrelPivot);

  return {
    group: bGroup,
    barrelPivot,
    muzzle,
    alive: true,
    hp: 95,
    fireCooldown: 0.9 + Math.random() * 0.8,
    recoil: 0,
  };
}

function buildBoaSegment(mats, shared, idx, total) {
  const { boaArmorMat, boaSaddleMat, boaBellyMat } = mats;
  const u = idx / (total - 1);
  const girth = idx < 2 ? 0.72 + idx * 0.14 : Math.max(0.24, 1.05 * Math.sin((1 - u * 0.88) * Math.PI * 0.62));

  const seg = new THREE.Group();
  const armor = new THREE.Mesh(shared.segBodyGeo, boaArmorMat);
  const saddle = new THREE.Mesh(shared.segSaddleGeo, boaSaddleMat);
  const belly = new THREE.Mesh(shared.segBellyGeo, boaBellyMat);
  const conduit = new THREE.Mesh(shared.segConduitGeo, shared.conduitMat);
  armor.scale.set(girth, girth, 1);
  saddle.scale.set(girth, girth, 1);
  belly.scale.set(girth, girth, 1);
  conduit.scale.set(girth, girth, 1);
  seg.add(armor, saddle, belly, conduit);
  freezeStaticMatrices(seg);

  return { group: seg, girth };
}

function createEyeSocket(x, y, z, shared) {
  const socket = new THREE.Group();
  socket.position.set(x, y, z);
  const orb = new THREE.Mesh(shared.eyeChargeGeo, shared.eyeChargeMat);
  orb.visible = false;
  socket.add(orb);
  return { socket, orb };
}

function buildBoaHead(mats, shared) {
  const { boaArmorMat, boaSaddleMat, boaBellyMat } = mats;
  const headGroup = new THREE.Group();

  const skullRear = new THREE.Mesh(
    buildLoftedHull([
      { z: -2.4, hw: 2.1, topY: 1.85, chineY: 0.15, botY: -1.5, deckFrac: 0.68 },
      { z: 0.4, hw: 3.1, topY: 2.35, chineY: 0.25, botY: -1.8, deckFrac: 0.72 },
    ]),
    boaArmorMat
  );
  headGroup.add(skullRear);

  const upperJaw = new THREE.Group();
  upperJaw.position.set(0, 0.35, -0.2);
  const craniumGeo = buildLoftedHull([
    { z: 0.0, hw: 3.25, topY: 2.15, chineY: 0.2, botY: -0.25, deckFrac: 0.7 },
    { z: 3.6, hw: 2.75, topY: 1.65, chineY: 0.15, botY: -0.25, deckFrac: 0.64 },
    { z: 6.4, hw: 1.35, topY: 0.92, chineY: 0.1, botY: -0.18, deckFrac: 0.56 },
  ]);
  const crestHornL = buildSweptAirfoil([-1.4, 1.75, 0.6], 1.6, 0.26, [-3.8, 3.15, -2.4], 0.45, 0.1);
  const crestHornR = buildSweptAirfoil([1.4, 1.75, 0.6], 1.6, 0.26, [3.8, 3.15, -2.4], 0.45, 0.1);
  const fangGeo = new THREE.ConeGeometry(0.24, 1.65, 6);
  const eyeGeo = new THREE.OctahedronGeometry(0.52, 0);
  const pitGeo = new THREE.BoxGeometry(0.18, 0.24, 0.42);

  upperJaw.add(new THREE.Mesh(craniumGeo, boaArmorMat));
  upperJaw.add(
    mergeStaticParts(
      [[crestHornL], [crestHornR], [new THREE.BoxGeometry(1.5, 0.36, 4.6), [0, 1.85, 2.4]]],
      boaSaddleMat
    )
  );
  upperJaw.add(
    mergeStaticParts(
      [
        [eyeGeo, [-2.25, 1.05, 2.6], [0, 0, 0.25]],
        [eyeGeo, [2.25, 1.05, 2.6], [0, 0, -0.25]],
      ],
      shared.eyeMat
    )
  );
  const pitParts = [];
  for (let p = 0; p < 4; p++) {
    const pz = 3.2 + p * 0.72;
    const px = 2.45 - p * 0.34;
    pitParts.push([pitGeo, [-px, 0.12, pz]]);
    pitParts.push([pitGeo, [px, 0.12, pz]]);
  }
  upperJaw.add(mergeStaticParts(pitParts, shared.conduitMat));
  upperJaw.add(
    mergeStaticParts(
      [
        [fangGeo, [-0.88, -0.88, 5.25], [Math.PI + 0.14, 0, 0]],
        [fangGeo, [0.88, -0.88, 5.25], [Math.PI + 0.14, 0, 0]],
      ],
      shared.fangMat
    )
  );

  const eyeL = createEyeSocket(-2.25, 1.05, 2.9, shared);
  const eyeR = createEyeSocket(2.25, 1.05, 2.9, shared);
  upperJaw.add(eyeL.socket, eyeR.socket);
  freezeStaticMatrices(upperJaw, [eyeL.socket, eyeR.socket]);
  headGroup.add(upperJaw);

  const lowerJaw = new THREE.Group();
  lowerJaw.position.set(0, -0.55, 0.0);
  const jawHullGeo = buildLoftedHull([
    { z: 0.0, hw: 2.7, topY: 0.2, chineY: -0.35, botY: -1.15, keelFrac: 0.65 },
    { z: 3.4, hw: 2.2, topY: 0.15, chineY: -0.3, botY: -0.95, keelFrac: 0.62 },
    { z: 6.0, hw: 1.05, topY: 0.1, chineY: -0.2, botY: -0.55, keelFrac: 0.56 },
  ]);
  const lowFangGeo = new THREE.ConeGeometry(0.18, 1.05, 6);
  lowerJaw.add(new THREE.Mesh(jawHullGeo, boaBellyMat));
  lowerJaw.add(
    mergeStaticParts(
      [
        [lowFangGeo, [-0.72, 0.52, 5.1], [-0.14, 0, 0]],
        [lowFangGeo, [0.72, 0.52, 5.1], [-0.14, 0, 0]],
      ],
      shared.fangMat
    )
  );
  freezeStaticMatrices(lowerJaw);
  headGroup.add(lowerJaw);

  return {
    headGroup,
    upperJaw,
    lowerJaw,
    eyeSockets: [eyeL.socket, eyeR.socket],
    eyeChargeOrbs: [eyeL.orb, eyeR.orb],
  };
}

function buildBoaMawCore(mats, headGroup) {
  const { boaSaddleMat, boaArmorMat } = mats;
  const bridgeCoreGroup = new THREE.Group();
  bridgeCoreGroup.position.set(0, -0.1, 3.2);
  headGroup.add(bridgeCoreGroup);

  const shutterGeo = new THREE.BoxGeometry(1.75, 2.35, 1.15);
  const shutterL = new THREE.Mesh(shutterGeo, boaArmorMat);
  shutterL.position.set(-1.15, 0, 0);
  const shutterR = new THREE.Mesh(shutterGeo, boaArmorMat);
  shutterR.position.set(1.15, 0, 0);
  bridgeCoreGroup.add(shutterL, shutterR);

  const coreSphere = new THREE.Mesh(
    new THREE.OctahedronGeometry(1.55, 1),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(6.2, 1.4, 2.8) })
  );
  const coreAura = new THREE.Mesh(
    new THREE.SphereGeometry(2.35, 14, 12),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(4.0, 0.55, 2.2),
      transparent: true,
      opacity: 0.48,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  coreAura.matrixAutoUpdate = false;
  coreAura.updateMatrix();
  coreSphere.add(coreAura);
  coreSphere.visible = false;
  bridgeCoreGroup.add(coreSphere);

  const ringFrame = new THREE.Mesh(new THREE.TorusGeometry(2.2, 0.22, 8, 18), boaSaddleMat);
  ringFrame.position.z = 0.2;
  ringFrame.matrixAutoUpdate = false;
  ringFrame.updateMatrix();
  bridgeCoreGroup.add(ringFrame);

  return { bridgeCoreGroup, shutterL, shutterR, coreSphere };
}

function buildBoaBeamAndShared() {
  const segBodyGeo = buildLoftedHull([
    { z: -2.05, hw: 2.1, topY: 1.88, chineY: 0.05, botY: -1.68, deckFrac: 0.65, keelFrac: 0.72 },
    { z: 0.0, hw: 2.45, topY: 2.2, chineY: 0.1, botY: -1.88, deckFrac: 0.68, keelFrac: 0.76 },
    { z: 2.05, hw: 2.1, topY: 1.88, chineY: 0.05, botY: -1.68, deckFrac: 0.65, keelFrac: 0.72 },
  ]);
  const segSaddleGeo = buildLoftedHull([
    { z: -1.35, hw: 1.35, topY: 2.48, chineY: 1.92, botY: 1.5, deckFrac: 0.52 },
    { z: 0.0, hw: 1.88, topY: 2.65, chineY: 2.02, botY: 1.6, deckFrac: 0.56 },
    { z: 1.35, hw: 1.35, topY: 2.48, chineY: 1.92, botY: 1.5, deckFrac: 0.52 },
  ]);
  const segBellyGeo = buildLoftedHull([
    { z: -1.5, hw: 1.55, topY: -1.25, chineY: -1.55, botY: -1.98, keelFrac: 0.74 },
    { z: 1.5, hw: 1.55, topY: -1.25, chineY: -1.55, botY: -1.98, keelFrac: 0.74 },
  ]);

  return {
    segBodyGeo,
    segSaddleGeo,
    segBellyGeo,
    segConduitGeo: new THREE.TorusGeometry(1.95, 0.14, 6, 14),
    conduitMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 1.85, 0.35) }),
    eyeMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(5.2, 0.45, 0.25) }),
    eyeChargeGeo: new THREE.SphereGeometry(0.95, 12, 10),
    eyeChargeMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(5.8, 1.1, 0.35),
      transparent: true,
      opacity: 0.92,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    fangMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(2.4, 4.2, 1.2) }),
    coreGeo: new THREE.OctahedronGeometry(1.3, 1),
    coreMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 5.4, 2.2) }),
    ringGeo: new THREE.TorusGeometry(2.05, 0.22, 8, 20),
    ringMat: new THREE.MeshBasicMaterial({ color: new THREE.Color(0.5, 4.2, 1.6) }),
    outerRingGeo: new THREE.TorusGeometry(2.75, 0.13, 8, 22),
    outerRingMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(3.6, 2.4, 0.4),
      transparent: true,
      opacity: 0.8,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    domeGeo: new THREE.SphereGeometry(2.55, 16, 12),
    turretBaseGeo: new THREE.CylinderGeometry(0.85, 1.05, 1.0, 8),
    barrelGeo: new THREE.CylinderGeometry(0.2, 0.26, 2.4, 6),
    muzzleGeo: new THREE.SphereGeometry(0.55, 8, 8),
    muzzleMat: new THREE.MeshBasicMaterial({
      color: hdrColor(FACTION_ENERGY.bossMuzzle),
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
    finTipGeo: new THREE.ConeGeometry(0.58, 1.7, 5),
    finTipMat: new THREE.MeshBasicMaterial({
      color: new THREE.Color(4.8, 1.2, 0.3),
      transparent: true,
      opacity: 0.9,
    }),
  };
}

function makeSingleEyeBeam(root) {
  const beamTelegraph = new THREE.Mesh(
    new THREE.CylinderGeometry(0.12, 0.12, 120, 8, 1, true),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(4.6, 0.65, 0.28),
      transparent: true,
      opacity: 0.52,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
  );
  beamTelegraph.rotation.x = Math.PI / 2;
  beamTelegraph.position.z = 60;
  beamTelegraph.matrixAutoUpdate = false;
  beamTelegraph.updateMatrix();
  const pivot = new THREE.Group();
  pivot.add(beamTelegraph);
  pivot.visible = false;
  root.add(pivot);

  const beamGroup = new THREE.Group();
  const beamCore = new THREE.Mesh(
    new THREE.CylinderGeometry(0.46, 0.46, 130, 10, 1, false),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(5.5, 2.2, 0.9) })
  );
  beamCore.rotation.x = Math.PI / 2;
  beamCore.position.z = 65;
  const beamHalo = new THREE.Mesh(
    new THREE.CylinderGeometry(1.35, 1.35, 130, 12, 1, true),
    new THREE.MeshBasicMaterial({
      color: new THREE.Color(4.4, 0.55, 0.25),
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
  );
  beamHalo.rotation.x = Math.PI / 2;
  beamHalo.position.z = 65;
  beamGroup.add(beamCore, beamHalo);
  freezeStaticMatrices(beamGroup);
  beamGroup.visible = false;
  root.add(beamGroup);
  return { pivot, beamGroup };
}

function buildBoaBeamRig(root) {
  const left = makeSingleEyeBeam(root);
  const right = makeSingleEyeBeam(root);
  return {
    beamTelegraphPivot: left.pivot,
    beamGroup: left.beamGroup,
    eyeTelegraphs: [left.pivot, right.pivot],
    eyeBeams: [left.beamGroup, right.beamGroup],
  };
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
}

/**
 * Level 3 Boss: Giant Articulated Mechanical Amazonian Boa Constrictor ("MECHA-BOA").
 * 16-segment undulating robotic spine, twin eye laser beams, predatory snake bite lunges,
 * close-range constrictor coil sweeps, 4 dorsal reactor coils, and 4 venom barbettes.
 */
export function createAmazonBoaBoss(mats) {
  const root = new THREE.Group();
  root.position.set(0, 0, -60);
  root.visible = false;

  const carrierHull = new THREE.Group();
  carrierHull.position.y = 0;
  root.add(carrierHull);

  const shared = buildBoaBeamAndShared();
  const { headGroup, upperJaw, lowerJaw, eyeSockets, eyeChargeOrbs } = buildBoaHead(mats, shared);
  carrierHull.add(headGroup);

  const mawCore = buildBoaMawCore(mats, headGroup);

  const domeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.5, 3.8, 1.4),
    transparent: true,
    opacity: 0.42,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const SEG_COUNT = 16;
  const spineSegments = [];
  for (let i = 0; i < SEG_COUNT; i++) {
    const seg = buildBoaSegment(mats, shared, i, SEG_COUNT);
    carrierHull.add(seg.group);
    spineSegments.push(seg);
  }

  const podSegIndices = [2, 5, 8, 11];
  const shieldGens = podSegIndices.map((si) => {
    const seg = spineSegments[si];
    const pod = createBoaSpineCoilPod(domeMat, shared, 2.55 * seg.girth + 1.1);
    seg.group.add(pod.group);
    return pod;
  });

  const barbSegIndices = [1, 4, 7, 10];
  const barbettes = barbSegIndices.map((si, idx) => {
    const seg = spineSegments[si];
    const side = (idx % 2 === 0 ? -1 : 1) * 2.45 * seg.girth;
    const barb = createBoaBarbette(mats, shared, side, 0.45 * seg.girth);
    seg.group.add(barb.group);
    return barb;
  });

  const finTips = barbSegIndices.map((si) => {
    const seg = spineSegments[si];
    const tip = new THREE.Mesh(shared.finTipGeo, shared.finTipMat);
    tip.position.set(0, 3.1 * seg.girth, 0);
    tip.visible = false;
    seg.group.add(tip);
    return tip;
  });

  const beamRig = buildBoaBeamRig(root);

  const boa = {
    root,
    carrierHull,
    headGroup,
    upperJaw,
    lowerJaw,
    eyeSockets,
    eyeChargeOrbs,
    beamChargeOrb: eyeChargeOrbs[0],
    spineSegments,
    shieldGens,
    barbettes,
    finTips,
    ...mawCore,
    ...beamRig,
    subPhase: 'A',
    coreHp: 320,
    coreMaxHp: 320,
    sinkTimer: 0,
    coreFireTimer: 1.2,
    beamState: 'IDLE',
    beamTimer: 3.4,
    beamHitCooldown: 0,
    beamOrigin: new THREE.Vector3(),
    beamOrigins: [new THREE.Vector3(), new THREE.Vector3()],
    beamTarget: new THREE.Vector3(),
    atkState: 'STALK',
    atkTimer: 3.4,
    atkDur: 3.4,
    atkCycle: 0,
    strikeAimX: 0,
    strikeAimY: 7,
    bodyHitCooldown: 0,
    isAerial: true,
    isSerpentine: true,
  };

  stepBoaKinematics(boa, 0, null, 0);
  return boa;
}
