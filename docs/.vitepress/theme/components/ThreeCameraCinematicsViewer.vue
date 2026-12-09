<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';

const props = defineProps({
  height: { type: Number, default: 460 },
});

const SECTORS = [
  { id: 1, name: 'S1 · Iron Bastion', sub: 'Cuirassé marin (+X)', bossColor: 0x64748b, accent: 0x38bdf8, floorColor: 0x0c2d48 },
  { id: 2, name: 'S2 · Canyon Goliath', sub: 'Colosse canyon (-X)', bossColor: 0x9a3412, accent: 0xf97316, floorColor: 0x3b1d12 },
  { id: 3, name: 'S3 · Mecha-Boa', sub: 'Lagune cascade (+X)', bossColor: 0x0f766e, accent: 0x34d399, floorColor: 0x0b352c },
];

const sector = ref(1);
const viewMode = ref('compare'); // 'compare' | 'new' | 'legacy'
const observerPreset = ref('iso'); // 'iso' | 'top' | 'side' | 'player'
const showPip = ref(true);
const showSafety = ref(true);
const playing = ref(true);
const playSpeed = ref(1);
const shipX = ref(0);
const shipY = ref(6.5);
const timeSec = ref(3.95);

const containerRef = ref(null);
const totalDuration = 7.0; // 3.0s APPROACH + 2.3s REVEAL + 1.7s COMBAT
const DT = 1 / 60;
const STEPS = Math.round(totalDuration / DT);

const simData = reactive({
  newFrames: [],
  legacyFrames: [],
  peaks: {
    newMaxSpeed: 0,
    legacyMaxSpeed: 0,
    newMinDist: 0,
    legacyMinDist: 0,
    newCombatDist: 0,
    legacyCombatDist: 0,
  },
});

const activeFrameIdx = computed(() => {
  const maxIdx = Math.max(0, simData.newFrames.length - 1);
  return Math.max(0, Math.min(maxIdx, Math.round(timeSec.value / DT)));
});

const curNew = computed(() => simData.newFrames[activeFrameIdx.value] || null);
const curLegacy = computed(() => simData.legacyFrames[activeFrameIdx.value] || null);

const phaseMeta = computed(() => {
  const t = timeSec.value;
  if (t < 3.0) return { label: 'BOSS_APPROACH', tone: 'approach', sub: 'Acte 1 · Anticipation (0 → 3.0 s)' };
  if (t < 5.3) return { label: 'BOSS_REVEAL', tone: 'reveal', sub: 'Acte 2 · Enveloppe C² + Pré-armement (3.0 → 5.3 s)' };
  return { label: 'BOSS_COMBAT', tone: 'combat', sub: 'Acte 3 · Combat armé CHASE (5.3 → 7.0 s)' };
});

function buildSvgPolyline(frames, accessor, minV, maxV, w = 280, h = 68) {
  if (!frames.length) return '';
  const span = Math.max(1e-4, maxV - minV);
  const stride = Math.max(1, Math.floor(frames.length / 140));
  const pts = [];
  for (let i = 0; i < frames.length; i += stride) {
    const x = (i / (frames.length - 1)) * w;
    const v = accessor(frames[i]);
    const y = h - ((Math.max(minV, Math.min(maxV, v)) - minV) / span) * (h - 6) - 3;
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
  }
  return pts.join(' ');
}

const playheadPct = computed(() => (timeSec.value / totalDuration) * 100);

const speedSvg = computed(() => ({
  newPts: buildSvgPolyline(simData.newFrames, (f) => f.speed, 0, 82),
  legPts: buildSvgPolyline(simData.legacyFrames, (f) => f.speed, 0, 82),
}));

const distSvg = computed(() => ({
  newPts: buildSvgPolyline(simData.newFrames, (f) => f.shipDist, 0, 32),
  legPts: buildSvgPolyline(simData.legacyFrames, (f) => f.shipDist, 0, 32),
  safeY: 68 - (7.5 / 32) * 62 - 3,
}));

const focalSvg = computed(() => ({
  newPts: buildSvgPolyline(simData.newFrames, (f) => f.focal, 18, 40),
  legPts: buildSvgPolyline(simData.legacyFrames, (f) => f.focal, 18, 40),
  envPts: buildSvgPolyline(simData.newFrames, (f) => 18 + f.envWeight * 20, 18, 40),
}));

// Runtime Three.js & SSOT module refs (SSR-safe)
let THREE = null;
let ssot = null;
let renderer = null;
let scene = null;
let observerCam = null;
let playerCam = null;
let controls = null;
let textures = null;
let viewerLoop = null;
let resizeObs = null;

// Dynamic 3D scene handles
let arwingRoot = null;
let safetyGroup = null;
let floorMesh = null;
let bossGroups = {};
let newCamGroup = null;
let legacyCamGroup = null;
let newFrustumLines = null;
let legacyFrustumLines = null;
let newSightLine = null;
let legacySightLine = null;
let newTrailLine = null;
let legacyTrailLine = null;
let targetReticle = null;

function focalToFovDeg(focal) {
  return 2 * Math.atan(24 / (2 * Math.max(12, focal))) * (180 / Math.PI);
}

function buildFrustumGeometry(three, fovDeg, aspect, depth) {
  const halfH = Math.tan(three.MathUtils.degToRad(fovDeg * 0.5)) * depth;
  const halfW = halfH * aspect;
  const nearD = 0.8;
  const nh = Math.tan(three.MathUtils.degToRad(fovDeg * 0.5)) * nearD;
  const nw = nh * aspect;
  const pts = [
    // Origin rays to far corners
    0, 0, 0, -halfW, halfH, -depth,
    0, 0, 0, halfW, halfH, -depth,
    0, 0, 0, halfW, -halfH, -depth,
    0, 0, 0, -halfW, -halfH, -depth,
    // Far rect
    -halfW, halfH, -depth, halfW, halfH, -depth,
    halfW, halfH, -depth, halfW, -halfH, -depth,
    halfW, -halfH, -depth, -halfW, -halfH, -depth,
    -halfW, -halfH, -depth, -halfW, halfH, -depth,
    // Near rect
    -nw, nh, -nearD, nw, nh, -nearD,
    nw, nh, -nearD, nw, -nh, -nearD,
    nw, -nh, -nearD, -nw, -nh, -nearD,
    -nw, -nh, -nearD, -nw, nh, -nearD,
  ];
  const geo = new three.BufferGeometry();
  geo.setAttribute('position', new three.Float32BufferAttribute(pts, 3));
  return geo;
}

function updateFrustumVertices(lineSegments, fovDeg, aspect = 16 / 9, depth = 34) {
  if (!lineSegments || !THREE) return;
  const pos = lineSegments.geometry.attributes.position;
  const halfH = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5)) * depth;
  const halfW = halfH * aspect;
  const nearD = 0.8;
  const nh = Math.tan(THREE.MathUtils.degToRad(fovDeg * 0.5)) * nearD;
  const nw = nh * aspect;
  const coords = [
    0, 0, 0, -halfW, halfH, -depth,
    0, 0, 0, halfW, halfH, -depth,
    0, 0, 0, halfW, -halfH, -depth,
    0, 0, 0, -halfW, -halfH, -depth,
    -halfW, halfH, -depth, halfW, halfH, -depth,
    halfW, halfH, -depth, halfW, -halfH, -depth,
    halfW, -halfH, -depth, -halfW, -halfH, -depth,
    -halfW, -halfH, -depth, -halfW, halfH, -depth,
    -nw, nh, -nearD, nw, nh, -nearD,
    nw, nh, -nearD, nw, -nh, -nearD,
    nw, -nh, -nearD, -nw, -nh, -nearD,
    -nw, -nh, -nearD, -nw, nh, -nearD,
  ];
  pos.array.set(coords);
  pos.needsUpdate = true;
}

function makeKinContainer(three, sx, sy) {
  return {
    shipPos: new three.Vector3(sx, sy, 0),
    camPos: new three.Vector3(),
    camPrevPos: new three.Vector3(),
    camVel: new three.Vector3(),
    lookPos: new three.Vector3(),
    lookVel: new three.Vector3(),
    camQuat: new three.Quaternion(),
    camPrevQuat: new three.Quaternion(),
    camRoll: 0,
    camRollVel: 0,
    camShake: new three.Vector3(),
    camPrevShake: new three.Vector3(),
    focal: 20,
    prevFocal: 20,
    focalVel: 0,
    bank: 0,
  };
}

function evalBossPoseAt(t, lvl) {
  const { ANCHORED_BOSS_APPROACH_DIST, BOSS_REVEAL_BRAKE_DUR, BOA_REVEAL_OFFSET, computeAnchoredBrakeProgress } = ssot;
  const baseZ = lvl === 1 ? -76 : lvl === 2 ? -80 : -72;
  const baseY = lvl === 1 ? 8 : lvl === 2 ? 11 : 7;
  const approachTravel = 3.0 * 72; // 216m
  const brakeRem = Math.max(0, ANCHORED_BOSS_APPROACH_DIST - approachTravel); // 72m
  const brakeOut = { dist: 0, speed: 0 };

  if (lvl === 3) {
    if (t < 3.0) {
      return { y: baseY + BOA_REVEAL_OFFSET.y, z: baseZ + BOA_REVEAL_OFFSET.z };
    }
    const u = Math.min(1, (t - 3.0) / 2.3);
    const e = 1 - Math.pow(1 - u, 3);
    return {
      y: baseY + BOA_REVEAL_OFFSET.y * (1 - e),
      z: baseZ + BOA_REVEAL_OFFSET.z * (1 - e),
    };
  }

  if (t < 3.0) {
    const travelled = t * 72;
    const rem = ANCHORED_BOSS_APPROACH_DIST - travelled;
    return { y: baseY, z: baseZ - rem };
  }
  const uBrake = Math.min(1, (t - 3.0) / BOSS_REVEAL_BRAKE_DUR);
  computeAnchoredBrakeProgress(uBrake, brakeRem, 72, BOSS_REVEAL_BRAKE_DUR, brakeOut);
  return { y: baseY, z: baseZ - Math.max(0, brakeRem - brakeOut.dist) };
}

function recomputeTrajectories() {
  if (!THREE || !ssot) return;
  const {
    GAME_STATE,
    forceGameState,
    createCameraDirector,
    resetCameraKinematics,
    computeLookQuaternion,
    CHASE_CAMERA_SPEC,
    evalBossRevealEnvelope,
    stepCriticallyDampedSpring,
  } = ssot;

  const lvl = Number(sector.value);
  const sx = Number(shipX.value);
  const sy = Number(shipY.value);

  // 1. NEW C² CameraDirector (real SSOT production code)
  const stateNew = {
    level: lvl,
    plateauY: 0,
    simTime: 0,
    trauma: 0,
    traumaTime: 0,
    fsm: null,
    transition: { active: false, seqId: null, t: 0, dur: 0 },
  };
  forceGameState(stateNew, GAME_STATE.BOSS_APPROACH);
  const kinNew = makeKinContainer(THREE, sx, sy);
  resetCameraKinematics(kinNew, 0, CHASE_CAMERA_SPEC.focalCruise);
  // Pre-settle chase pose for chosen (shipX, shipY) before BOSS_APPROACH starts
  kinNew.camPos.set(
    sx * CHASE_CAMERA_SPEC.followX,
    CHASE_CAMERA_SPEC.baseY + (sy - CHASE_CAMERA_SPEC.neutralY) * CHASE_CAMERA_SPEC.followY,
    CHASE_CAMERA_SPEC.baseZ
  );
  kinNew.lookPos.set(
    sx * CHASE_CAMERA_SPEC.lookX,
    CHASE_CAMERA_SPEC.lookBaseY + (sy - CHASE_CAMERA_SPEC.neutralY) * CHASE_CAMERA_SPEC.lookY,
    CHASE_CAMERA_SPEC.lookZ
  );
  computeLookQuaternion(kinNew.camPos, kinNew.lookPos, kinNew.camQuat);

  const activeBossProxy = { currRootZ: -320, root: { position: new THREE.Vector3(0, 8, -320) } };
  const director = createCameraDirector({
    state: stateNew,
    kin: kinNew,
    getActiveBoss: () => activeBossProxy,
  });

  // 2. LEGACY ORBIT_BOSS model (exact pre-refactor spring jump to z = -12)
  const kinLeg = makeKinContainer(THREE, sx, sy);
  kinLeg.camPos.copy(kinNew.camPos);
  kinLeg.lookPos.copy(kinNew.lookPos);
  computeLookQuaternion(kinLeg.camPos, kinLeg.lookPos, kinLeg.camQuat);

  const newFrames = [];
  const legacyFrames = [];
  let prevNewPos = kinNew.camPos.clone();
  let prevLegPos = kinLeg.camPos.clone();
  let prevNewSpeed = 0;
  let prevLegSpeed = 0;

  let newMaxSpeed = 0;
  let legacyMaxSpeed = 0;
  let newMinDist = Infinity;
  let legacyMinDist = Infinity;
  let newCombatDist = 0;
  let legacyCombatDist = 0;

  const chaseRef = new THREE.Vector3(
    sx * CHASE_CAMERA_SPEC.followX,
    CHASE_CAMERA_SPEC.baseY + (sy - CHASE_CAMERA_SPEC.neutralY) * CHASE_CAMERA_SPEC.followY,
    CHASE_CAMERA_SPEC.baseZ
  );

  for (let i = 0; i <= STEPS; i++) {
    const t = i * DT;
    const bossPose = evalBossPoseAt(t, lvl);
    activeBossProxy.currRootZ = bossPose.z;
    activeBossProxy.root.position.set(0, bossPose.y, bossPose.z);

    let phase = GAME_STATE.BOSS_APPROACH;
    let stateTime = t;
    let envWeight = 0;
    if (t >= 3.0 && t < 5.3) {
      phase = GAME_STATE.BOSS_REVEAL;
      stateTime = t - 3.0;
      envWeight = evalBossRevealEnvelope(stateTime / 2.3).weight;
    } else if (t >= 5.3) {
      phase = GAME_STATE.BOSS_COMBAT;
      stateTime = t - 5.3;
    }

    if (stateNew.fsm.current !== phase) {
      forceGameState(stateNew, phase);
    }
    stateNew.fsm.stateTime = stateTime;
    stateNew.simTime = t;

    if (i > 0) {
      director.stepCorridorCamera(DT, 0, CHASE_CAMERA_SPEC.focalCruise);

      // Legacy target step
      const isLegOrbit = phase === GAME_STATE.BOSS_REVEAL;
      const ltx = isLegOrbit ? Math.sin(0.65) * 18.0 : sx * 0.56;
      const lty = isLegOrbit ? 14.0 : 8.8 + (sy - 6.5) * 0.68;
      const ltz = isLegOrbit ? -12.0 : 13.5;
      const llx = isLegOrbit ? 0 : sx * 0.42;
      const lly = isLegOrbit ? 8.0 : 7.4 + (sy - 6.5) * 0.55;
      const llz = isLegOrbit ? -48.0 : phase === GAME_STATE.BOSS_COMBAT ? -58.0 : -52.0;
      const lFocal = isLegOrbit ? 26.0 : 20.0;

      [kinLeg.camPos.x, kinLeg.camVel.x] = stepCriticallyDampedSpring(kinLeg.camPos.x, kinLeg.camVel.x, ltx, 7.0, DT);
      [kinLeg.camPos.y, kinLeg.camVel.y] = stepCriticallyDampedSpring(kinLeg.camPos.y, kinLeg.camVel.y, lty, 7.0, DT);
      [kinLeg.camPos.z, kinLeg.camVel.z] = stepCriticallyDampedSpring(kinLeg.camPos.z, kinLeg.camVel.z, ltz, 7.0, DT);
      [kinLeg.lookPos.x, kinLeg.lookVel.x] = stepCriticallyDampedSpring(kinLeg.lookPos.x, kinLeg.lookVel.x, llx, 8.5, DT);
      [kinLeg.lookPos.y, kinLeg.lookVel.y] = stepCriticallyDampedSpring(kinLeg.lookPos.y, kinLeg.lookVel.y, lly, 8.5, DT);
      [kinLeg.lookPos.z, kinLeg.lookVel.z] = stepCriticallyDampedSpring(kinLeg.lookPos.z, kinLeg.lookVel.z, llz, 8.5, DT);
      [kinLeg.focal, kinLeg.focalVel] = stepCriticallyDampedSpring(kinLeg.focal, kinLeg.focalVel, lFocal, 5.5, DT);
      computeLookQuaternion(kinLeg.camPos, kinLeg.lookPos, kinLeg.camQuat);
    }

    const newSpd = i === 0 ? 0 : kinNew.camPos.distanceTo(prevNewPos) / DT;
    const legSpd = i === 0 ? 0 : kinLeg.camPos.distanceTo(prevLegPos) / DT;
    const newAcc = i === 0 ? 0 : Math.abs(newSpd - prevNewSpeed) / DT;
    const legAcc = i === 0 ? 0 : Math.abs(legSpd - prevLegSpeed) / DT;
    const newShipDist = kinNew.camPos.distanceTo(kinNew.shipPos);
    const legShipDist = kinLeg.camPos.distanceTo(kinLeg.shipPos);

    if (phase === GAME_STATE.BOSS_REVEAL) {
      if (newSpd > newMaxSpeed) newMaxSpeed = newSpd;
      if (legSpd > legacyMaxSpeed) legacyMaxSpeed = legSpd;
      if (newShipDist < newMinDist) newMinDist = newShipDist;
      if (legShipDist < legacyMinDist) legacyMinDist = legShipDist;
    }
    if (i === Math.round(5.3 / DT)) {
      newCombatDist = kinNew.camPos.distanceTo(chaseRef);
      legacyCombatDist = kinLeg.camPos.distanceTo(chaseRef);
    }

    newFrames.push({
      t,
      phase,
      envWeight,
      pos: [kinNew.camPos.x, kinNew.camPos.y, kinNew.camPos.z],
      look: [kinNew.lookPos.x, kinNew.lookPos.y, kinNew.lookPos.z],
      quat: [kinNew.camQuat.x, kinNew.camQuat.y, kinNew.camQuat.z, kinNew.camQuat.w],
      focal: kinNew.focal,
      speed: newSpd,
      accel: newAcc,
      shipDist: newShipDist,
      bossY: bossPose.y,
      bossZ: bossPose.z,
    });

    legacyFrames.push({
      t,
      phase,
      envWeight: phase === GAME_STATE.BOSS_REVEAL ? 1 : 0,
      pos: [kinLeg.camPos.x, kinLeg.camPos.y, kinLeg.camPos.z],
      look: [kinLeg.lookPos.x, kinLeg.lookPos.y, kinLeg.lookPos.z],
      quat: [kinLeg.camQuat.x, kinLeg.camQuat.y, kinLeg.camQuat.z, kinLeg.camQuat.w],
      focal: kinLeg.focal,
      speed: legSpd,
      accel: legAcc,
      shipDist: legShipDist,
      bossY: bossPose.y,
      bossZ: bossPose.z,
    });

    prevNewPos.copy(kinNew.camPos);
    prevLegPos.copy(kinLeg.camPos);
    prevNewSpeed = newSpd;
    prevLegSpeed = legSpd;
  }

  simData.newFrames = newFrames;
  simData.legacyFrames = legacyFrames;
  simData.peaks = {
    newMaxSpeed,
    legacyMaxSpeed,
    newMinDist,
    legacyMinDist,
    newCombatDist,
    legacyCombatDist,
  };

  rebuildTrailGeometries();
  syncSceneToFrame();
}

function rebuildTrailGeometries() {
  if (!THREE || !newTrailLine || !legacyTrailLine) return;
  const fill = (line, frames) => {
    const arr = new Float32Array(frames.length * 3);
    for (let i = 0; i < frames.length; i++) {
      arr[i * 3] = frames[i].pos[0];
      arr[i * 3 + 1] = frames[i].pos[1];
      arr[i * 3 + 2] = frames[i].pos[2];
    }
    line.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
    line.geometry = g;
  };
  fill(newTrailLine, simData.newFrames);
  fill(legacyTrailLine, simData.legacyFrames);
}

function syncSceneToFrame() {
  if (!THREE || !simData.newFrames.length) return;
  const idx = activeFrameIdx.value;
  const nf = simData.newFrames[idx];
  const lf = simData.legacyFrames[idx];
  if (!nf || !lf) return;

  const sx = Number(shipX.value);
  const sy = Number(shipY.value);
  if (arwingRoot) arwingRoot.position.set(sx, sy, 0);
  if (safetyGroup) {
    safetyGroup.position.set(sx, sy, 0);
    safetyGroup.visible = showSafety.value;
  }

  // Sector boss + biome floor color
  const secCfg = SECTORS[Number(sector.value) - 1] || SECTORS[0];
  if (floorMesh) floorMesh.material.color.setHex(secCfg.floorColor);
  for (const s of SECTORS) {
    const grp = bossGroups[s.id];
    if (!grp) continue;
    grp.visible = s.id === secCfg.id;
    if (grp.visible) {
      grp.position.set(0, nf.bossY, nf.bossZ);
    }
  }

  const showNew = viewMode.value !== 'legacy';
  const showLeg = viewMode.value !== 'new';

  if (newCamGroup) {
    newCamGroup.visible = showNew;
    newCamGroup.position.set(nf.pos[0], nf.pos[1], nf.pos[2]);
    newCamGroup.quaternion.set(nf.quat[0], nf.quat[1], nf.quat[2], nf.quat[3]);
    updateFrustumVertices(newFrustumLines, focalToFovDeg(nf.focal));
  }
  if (legacyCamGroup) {
    legacyCamGroup.visible = showLeg;
    legacyCamGroup.position.set(lf.pos[0], lf.pos[1], lf.pos[2]);
    legacyCamGroup.quaternion.set(lf.quat[0], lf.quat[1], lf.quat[2], lf.quat[3]);
    updateFrustumVertices(legacyFrustumLines, focalToFovDeg(lf.focal));
  }
  if (newTrailLine) newTrailLine.visible = showNew;
  if (legacyTrailLine) legacyTrailLine.visible = showLeg;

  const updateSight = (line, f, vis) => {
    if (!line) return;
    line.visible = vis;
    const arr = line.geometry.attributes.position.array;
    arr[0] = f.pos[0];
    arr[1] = f.pos[1];
    arr[2] = f.pos[2];
    arr[3] = f.look[0];
    arr[4] = f.look[1];
    arr[5] = f.look[2];
    line.geometry.attributes.position.needsUpdate = true;
  };
  updateSight(newSightLine, nf, showNew);
  updateSight(legacySightLine, lf, showLeg);

  const primary = viewMode.value === 'legacy' ? lf : nf;
  if (targetReticle) {
    targetReticle.position.set(primary.look[0], primary.look[1], primary.look[2]);
  }
  if (playerCam) {
    playerCam.position.set(primary.pos[0], primary.pos[1], primary.pos[2]);
    playerCam.quaternion.set(primary.quat[0], primary.quat[1], primary.quat[2], primary.quat[3]);
    playerCam.fov = focalToFovDeg(primary.focal);
    playerCam.updateProjectionMatrix();
  }
}

function applyObserverPreset(preset) {
  observerPreset.value = preset;
  if (!observerCam || !controls) return;
  controls.enabled = preset !== 'player';
  if (preset === 'iso') {
    observerCam.position.set(36, 28, 36);
    controls.target.set(0, 7, -18);
  } else if (preset === 'top') {
    observerCam.position.set(0, 82, 8);
    controls.target.set(0, 0, -18);
  } else if (preset === 'side') {
    observerCam.position.set(58, 14, -8);
    controls.target.set(0, 8, -16);
  }
  controls.update();
}

function setShipPreset(mode) {
  if (mode === 'center') {
    shipX.value = 0;
    shipY.value = 6.5;
  } else {
    shipX.value = 12;
    shipY.value = 10;
    timeSec.value = 3.55;
    playing.value = false;
  }
}

function buildBossProxies(three) {
  const groups = {};

  // S1 — Iron Bastion armored naval dreadnought
  const s1 = new three.Group();
  const hullMat = new three.MeshStandardMaterial({ color: 0x475569, metalness: 0.65, roughness: 0.38 });
  const glowBlue = new three.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0284c7, emissiveIntensity: 1.5 });
  const hull = new three.Mesh(new three.BoxGeometry(24, 9, 44), hullMat);
  const bridge = new three.Mesh(new three.BoxGeometry(10, 9, 14), hullMat);
  bridge.position.set(0, 8.5, -4);
  const core1 = new three.Mesh(new three.OctahedronGeometry(3.2, 1), glowBlue);
  core1.position.set(0, 2.5, 22);
  s1.add(hull, bridge, core1);
  groups[1] = s1;

  // S2 — Canyon Goliath armored twin-jaw titan
  const s2 = new three.Group();
  const rustMat = new three.MeshStandardMaterial({ color: 0x9a3412, metalness: 0.55, roughness: 0.45 });
  const glowOrg = new three.MeshStandardMaterial({ color: 0xf97316, emissive: 0xea580c, emissiveIntensity: 1.8 });
  const torso = new three.Mesh(new three.BoxGeometry(22, 14, 24), rustMat);
  const jawL = new three.Mesh(new three.BoxGeometry(7, 8, 22), rustMat);
  jawL.position.set(-12, -2, 14);
  const jawR = jawL.clone();
  jawR.position.x = 12;
  const core2 = new three.Mesh(new three.IcosahedronGeometry(3.6, 1), glowOrg);
  core2.position.set(0, 1, 13);
  s2.add(torso, jawL, jawR, core2);
  groups[2] = s2;

  // S3 — Mecha-Boa articulated serpentine segments
  const s3 = new three.Group();
  const jadeMat = new three.MeshStandardMaterial({ color: 0x0f766e, metalness: 0.6, roughness: 0.32 });
  const glowGrn = new three.MeshStandardMaterial({ color: 0x34d399, emissive: 0x10b981, emissiveIntensity: 1.7 });
  for (let i = 0; i < 6; i++) {
    const seg = new three.Mesh(new three.CylinderGeometry(3.8 - i * 0.35, 4.2 - i * 0.35, 7, 10), jadeMat);
    seg.rotation.x = Math.PI * 0.5;
    seg.position.set(Math.sin(i * 0.9) * 5.5, Math.cos(i * 0.7) * 2.5, -i * 6.2);
    s3.add(seg);
  }
  const head = new three.Mesh(new three.ConeGeometry(4.6, 10, 6), glowGrn);
  head.rotation.x = Math.PI * 0.5;
  head.position.set(0, 2.5, 6);
  s3.add(head);
  groups[3] = s3;

  return groups;
}

watch([sector, shipX, shipY], recomputeTrajectories);
watch([timeSec, viewMode, showSafety], syncSceneToFrame);

onMounted(async () => {
  const el = containerRef.value;
  if (!el) return;

  const [
    threeMod,
    { OrbitControls },
    cameraSpecsMod,
    cameraDirectorMod,
    gameFsmMod,
    bossApproachMod,
    mathMod,
    { buildTextures },
    { createMaterialLibrary },
    { createArwingRig },
  ] = await Promise.all([
    import('../utils/viewerSharedDeps.js').then((m) => m.THREE),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../../src/core/cameraSpecs.js'),
    import('../../../../src/gameplay/cameraDirector.js'),
    import('../../../../src/core/gameFsm.js'),
    import('../../../../src/core/bossApproach.js'),
    import('../utils/viewerSharedDeps.js').then((m) => m.MATH),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/graphics/materials.js'),
    import('../../../../src/entities/ArwingRig.js'),
  ]);

  THREE = threeMod;
  ssot = { ...cameraSpecsMod, ...cameraDirectorMod, ...gameFsmMod, ...bossApproachMod, ...mathMod };

  const w = el.clientWidth || 720;
  const h = props.height;

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.autoClear = false;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  el.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070d19);
  scene.fog = new THREE.Fog(0x070d19, 140, 380);

  observerCam = new THREE.PerspectiveCamera(48, w / h, 0.3, 600);
  playerCam = new THREE.PerspectiveCamera(61.9, 16 / 9, 0.3, 600);

  // Lights
  scene.add(new THREE.HemisphereLight(0x93c5fd, 0x1e293b, 1.1));
  const dir = new THREE.DirectionalLight(0xffffff, 1.6);
  dir.position.set(35, 60, 40);
  scene.add(dir);

  // Arena floor + spatial grid + corridor |x| = 42 bounds
  floorMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(140, 420),
    new THREE.MeshStandardMaterial({ color: 0x0c2d48, roughness: 0.72, metalness: 0.25 })
  );
  floorMesh.rotation.x = -Math.PI * 0.5;
  floorMesh.position.set(0, 0, -140);
  scene.add(floorMesh);

  const grid = new THREE.GridHelper(220, 44, 0x38bdf8, 0x1e3a5f);
  grid.position.set(0, 0.05, -75);
  scene.add(grid);

  // Z = 0 Arwing plane reference line (camera arcs laterally around the 7.5m safety sphere)
  const z0Line = new THREE.Line(
    new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(-42, 0.12, 0),
      new THREE.Vector3(42, 0.12, 0),
    ]),
    new THREE.LineBasicMaterial({ color: 0xfacc15, transparent: true, opacity: 0.75 })
  );
  scene.add(z0Line);

  // Real procedural Arwing + 7.5m anti-clipping safety sphere
  textures = buildTextures();
  const mats = createMaterialLibrary(textures, { value: 0.0 });
  const arwing = createArwingRig(mats);
  arwingRoot = arwing.shipRoot;
  scene.add(arwingRoot);

  safetyGroup = new THREE.Group();
  const safeSphere = new THREE.Mesh(
    new THREE.SphereGeometry(ssot.CAMERA_LIMITS.minShipClearance, 24, 16),
    new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      wireframe: true,
      transparent: true,
      opacity: 0.22,
    })
  );
  const safeRing = new THREE.Mesh(
    new THREE.RingGeometry(ssot.CAMERA_LIMITS.minShipClearance - 0.15, ssot.CAMERA_LIMITS.minShipClearance, 40),
    new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide, transparent: true, opacity: 0.45 })
  );
  safeRing.rotation.x = -Math.PI * 0.5;
  safetyGroup.add(safeSphere, safeRing);
  scene.add(safetyGroup);

  // Bosses
  bossGroups = buildBossProxies(THREE);
  for (const grp of Object.values(bossGroups)) scene.add(grp);

  // Camera Frustum helpers (New C² = cyan/emerald, Legacy = red/orange)
  const makeCamVisual = (colorHex) => {
    const grp = new THREE.Group();
    const body = new THREE.Mesh(
      new THREE.BoxGeometry(1.5, 1.0, 2.0),
      new THREE.MeshStandardMaterial({ color: colorHex, emissive: colorHex, emissiveIntensity: 0.65 })
    );
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.42, 0.55, 0.9, 12),
      new THREE.MeshStandardMaterial({ color: 0xe2e8f0, metalness: 0.8, roughness: 0.2 })
    );
    lens.rotation.x = Math.PI * 0.5;
    lens.position.z = -1.2;
    const frustum = new THREE.LineSegments(
      buildFrustumGeometry(THREE, 61.9, 16 / 9, 34),
      new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.85 })
    );
    grp.add(body, lens, frustum);
    scene.add(grp);
    return { grp, frustum };
  };

  const nv = makeCamVisual(0x22d3ee);
  newCamGroup = nv.grp;
  newFrustumLines = nv.frustum;

  const lv = makeCamVisual(0xf43f5e);
  legacyCamGroup = lv.grp;
  legacyFrustumLines = lv.frustum;

  // Sightlines & 3D trajectories
  const makeSight = (colorHex) => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    const line = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: 0.45 }));
    scene.add(line);
    return line;
  };
  newSightLine = makeSight(0x34d399);
  legacySightLine = makeSight(0xfb7185);

  newTrailLine = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0x22d3ee, transparent: true, opacity: 0.95 })
  );
  legacyTrailLine = new THREE.Line(
    new THREE.BufferGeometry(),
    new THREE.LineBasicMaterial({ color: 0xf43f5e, transparent: true, opacity: 0.82 })
  );
  scene.add(newTrailLine, legacyTrailLine);

  targetReticle = new THREE.Mesh(
    new THREE.OctahedronGeometry(1.1, 0),
    new THREE.MeshBasicMaterial({ color: 0xfacc15, wireframe: true })
  );
  scene.add(targetReticle);

  controls = new OrbitControls(observerCam, renderer.domElement);
  controls.enableDamping = true;
  controls.minDistance = 12;
  controls.maxDistance = 180;
  applyObserverPreset('iso');

  resizeObs = new ResizeObserver(() => {
    if (!renderer || !observerCam || !el) return;
    const nw = el.clientWidth || 720;
    observerCam.aspect = nw / h;
    observerCam.updateProjectionMatrix();
    renderer.setSize(nw, h);
  });
  resizeObs.observe(el);

  recomputeTrajectories();

  const renderPlayerEyePass = (vpX, vpY, vpW, vpH, isPip) => {
    playerCam.aspect = vpW / vpH;
    playerCam.updateProjectionMatrix();

    // Always hide camera body/lens proxies, frustums, sightlines, trails & reticle so nothing occludes the lens
    const prevNewVis = newCamGroup.visible;
    const prevLegVis = legacyCamGroup.visible;
    const prevNewSight = newSightLine.visible;
    const prevLegSight = legacySightLine.visible;
    const prevNewTrail = newTrailLine.visible;
    const prevLegTrail = legacyTrailLine.visible;
    const prevRetVis = targetReticle.visible;
    newCamGroup.visible = false;
    legacyCamGroup.visible = false;
    newSightLine.visible = false;
    legacySightLine.visible = false;
    newTrailLine.visible = false;
    legacyTrailLine.visible = false;
    targetReticle.visible = false;

    if (isPip) {
      renderer.setScissorTest(true);
      renderer.setScissor(vpX, vpY, vpW, vpH);
      renderer.setViewport(vpX, vpY, vpW, vpH);
      renderer.clearDepth();
      renderer.render(scene, playerCam);
      renderer.setScissorTest(false);
    } else {
      renderer.setScissorTest(false);
      renderer.setViewport(vpX, vpY, vpW, vpH);
      renderer.render(scene, playerCam);
    }

    newCamGroup.visible = prevNewVis;
    legacyCamGroup.visible = prevLegVis;
    newSightLine.visible = prevNewSight;
    legacySightLine.visible = prevLegSight;
    newTrailLine.visible = prevNewTrail;
    legacyTrailLine.visible = prevLegTrail;
    targetReticle.visible = prevRetVis;
  };

  let lastNow = performance.now();
  viewerLoop = startViewportLoop(el, (now) => {
    const dt = Math.min(0.05, (now - lastNow) * 0.001);
    lastNow = now;
    if (playing.value) {
      let next = timeSec.value + dt * Number(playSpeed.value);
      if (next > totalDuration) next = 0;
      timeSec.value = next;
    }
    if (controls.enabled) controls.update();

    const cw = el.clientWidth || 720;
    const ch = h;
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, cw, ch);
    renderer.clear();

    if (observerPreset.value === 'player') {
      renderPlayerEyePass(0, 0, cw, ch, false);
      return;
    }

    renderer.render(scene, observerCam);

    // Optional Player Camera PiP (bottom-right)
    if (showPip.value) {
      const pipW = Math.round(Math.min(248, cw * 0.32));
      const pipH = Math.round(pipW * (9 / 16));
      const pad = 10;
      renderPlayerEyePass(cw - pipW - pad, pad, pipW, pipH, true);
    }
  });
});

onBeforeUnmount(() => {
  disposeThreeViewer({ loop: viewerLoop, resizeObserver: resizeObs, controls, scene, textures, renderer });
});
</script>

<template>
  <div class="cam-lab-card">
    <div class="cam-lab-bar">
      <div class="cam-group">
        <span class="cam-label">Secteur :</span>
        <button
          v-for="s in SECTORS"
          :key="s.id"
          type="button"
          :class="['cam-btn', { active: sector === s.id }]"
          @click="sector = s.id"
        >
          {{ s.name }}
        </button>
      </div>

      <div class="cam-group">
        <span class="cam-label">Trajectoire :</span>
        <button type="button" :class="['cam-btn', { active: viewMode === 'compare' }]" @click="viewMode = 'compare'">
          A/B Comparé
        </button>
        <button type="button" :class="['cam-btn', { active: viewMode === 'new' }]" @click="viewMode = 'new'">
          Nouveau C²
        </button>
        <button type="button" :class="['cam-btn', { active: viewMode === 'legacy' }]" @click="viewMode = 'legacy'">
          Legacy (z=-12)
        </button>
      </div>

      <div class="cam-group">
        <span class="cam-label">Observateur :</span>
        <button type="button" :class="['cam-btn', { active: observerPreset === 'iso' }]" @click="applyObserverPreset('iso')">
          3/4
        </button>
        <button type="button" :class="['cam-btn', { active: observerPreset === 'top' }]" @click="applyObserverPreset('top')">
          Dessus (XZ)
        </button>
        <button type="button" :class="['cam-btn', { active: observerPreset === 'side' }]" @click="applyObserverPreset('side')">
          Profil (YZ)
        </button>
        <button type="button" :class="['cam-btn', { active: observerPreset === 'player' }]" @click="applyObserverPreset('player')">
          Œil Joueur
        </button>
      </div>
    </div>

    <div class="cam-lab-bar cam-lab-bar-sub">
      <div class="cam-group">
        <button type="button" class="cam-btn cam-play" @click="playing = !playing">
          {{ playing ? '⏸ Pause' : '▶ Lecture' }}
        </button>
        <button type="button" :class="['cam-btn', { active: playSpeed === 0.5 }]" @click="playSpeed = 0.5">0.5×</button>
        <button type="button" :class="['cam-btn', { active: playSpeed === 1 }]" @click="playSpeed = 1">1×</button>
        <button type="button" class="cam-btn" @click="setShipPreset('center')">Arwing Centre</button>
        <button type="button" class="cam-btn cam-warn-btn" @click="setShipPreset('clip')">
          Test Clipping (x=+12)
        </button>
      </div>

      <label class="cam-slider">
        <span>Arwing X : <b>{{ Number(shipX).toFixed(1) }} m</b></span>
        <input v-model.number="shipX" type="range" min="-22" max="22" step="0.5" />
      </label>

      <label class="cam-slider">
        <span>Arwing Y : <b>{{ Number(shipY).toFixed(1) }} m</b></span>
        <input v-model.number="shipY" type="range" min="2.2" max="18" step="0.2" />
      </label>

      <label class="cam-check">
        <input v-model="showPip" type="checkbox" />
        <span>PiP Joueur</span>
      </label>
      <label class="cam-check">
        <input v-model="showSafety" type="checkbox" />
        <span>Sphère 7.5 m</span>
      </label>
    </div>

    <div class="cam-viewport-wrap">
      <div ref="containerRef" class="cam-viewport" :style="{ height: `${height}px` }"></div>
      <div class="cam-phase-badge" :class="`tone-${phaseMeta.tone}`">
        <strong>{{ phaseMeta.label }}</strong>
        <span>{{ phaseMeta.sub }} · t = {{ timeSec.toFixed(2) }} s</span>
      </div>
      <div v-if="showPip && observerPreset !== 'player'" class="cam-pip-label">
        Vue Joueur ({{ viewMode === 'legacy' ? 'Legacy z=-12' : 'Nouveau C²' }}) · {{ (viewMode === 'legacy' ? curLegacy?.focal : curNew?.focal)?.toFixed(1) ?? '20.0' }} mm
      </div>
    </div>

    <div class="cam-timeline">
      <div class="cam-timeline-bands">
        <span class="band-approach" style="width: 42.86%">Acte 1 · APPROACH (0–3.0 s)</span>
        <span class="band-reveal" style="width: 32.86%">Acte 2 · REVEAL C² (3.0–5.3 s)</span>
        <span class="band-combat" style="width: 24.28%">Acte 3 · COMBAT</span>
      </div>
      <input
        v-model.number="timeSec"
        class="cam-scrubber"
        type="range"
        min="0"
        :max="totalDuration"
        step="0.016"
        @input="playing = false"
      />
    </div>

    <div v-if="curNew && curLegacy" class="cam-metrics-grid">
      <div class="cam-metric-card metric-new">
        <div class="mc-head">
          <span class="dot dot-new"></span>
          <b>Nouveau C² Arc Gros Plan</b>
          <span class="badge-ok">GROS PLAN · 0 CLIP</span>
        </div>
        <div class="mc-row"><span>Vitesse / Pic :</span><b>{{ curNew.speed.toFixed(1) }} m/s <small>(pic {{ simData.peaks.newMaxSpeed.toFixed(1) }})</small></b></div>
        <div class="mc-row"><span>Dist. Arwing / Min :</span><b>{{ curNew.shipDist.toFixed(2) }} m <small>(min {{ simData.peaks.newMinDist.toFixed(2) }} m)</small></b></div>
        <div class="mc-row"><span>Cam Z / Focale :</span><b>{{ curNew.pos[2].toFixed(2) }} m · {{ curNew.focal.toFixed(1) }} mm</b></div>
        <div class="mc-row"><span>Écart CHASE à t=5.3s :</span><b>{{ simData.peaks.newCombatDist.toFixed(2) }} m</b></div>
      </div>

      <div class="cam-metric-card metric-legacy">
        <div class="mc-head">
          <span class="dot dot-leg"></span>
          <b>Legacy ORBIT_BOSS (z = -12)</b>
          <span :class="simData.peaks.legacyMinDist < 7.5 ? 'badge-bad' : 'badge-warn'">
            {{ simData.peaks.legacyMinDist < 4 ? 'CLIPPING AILE !' : simData.peaks.legacyMinDist < 7.5 ? 'TRAVERSÉE Z<0' : 'SAUT BRUTAL' }}
          </span>
        </div>
        <div class="mc-row"><span>Vitesse / Pic :</span><b>{{ curLegacy.speed.toFixed(1) }} m/s <small>(pic {{ simData.peaks.legacyMaxSpeed.toFixed(1) }})</small></b></div>
        <div class="mc-row"><span>Dist. Arwing / Min :</span><b>{{ curLegacy.shipDist.toFixed(2) }} m <small>(min {{ simData.peaks.legacyMinDist.toFixed(2) }} m)</small></b></div>
        <div class="mc-row"><span>Cam Z / Focale :</span><b>{{ curLegacy.pos[2].toFixed(2) }} m · {{ curLegacy.focal.toFixed(1) }} mm</b></div>
        <div class="mc-row"><span>Écart CHASE à t=5.3s :</span><b>{{ simData.peaks.legacyCombatDist.toFixed(2) }} m</b></div>
      </div>
    </div>

    <div class="cam-charts-grid">
      <div class="cam-chart">
        <div class="chart-title">Vitesse linéaire (m/s · 0–82)</div>
        <svg viewBox="0 0 280 68" preserveAspectRatio="none">
          <rect x="120" y="0" width="92" height="68" fill="rgba(56,189,248,0.08)" />
          <polyline :points="speedSvg.legPts" fill="none" stroke="#f43f5e" stroke-width="1.6" stroke-dasharray="3 2" />
          <polyline :points="speedSvg.newPts" fill="none" stroke="#22d3ee" stroke-width="2" />
          <line :x1="playheadPct * 2.8" y1="0" :x2="playheadPct * 2.8" y2="68" stroke="#facc15" stroke-width="1.2" />
        </svg>
      </div>

      <div class="cam-chart">
        <div class="chart-title">Distance Arwing (m · garde 7.5 m)</div>
        <svg viewBox="0 0 280 68" preserveAspectRatio="none">
          <rect x="120" y="0" width="92" height="68" fill="rgba(56,189,248,0.08)" />
          <line x1="0" :y1="distSvg.safeY" x2="280" :y2="distSvg.safeY" stroke="#34d399" stroke-width="1" stroke-dasharray="4 3" />
          <polyline :points="distSvg.legPts" fill="none" stroke="#f43f5e" stroke-width="1.6" stroke-dasharray="3 2" />
          <polyline :points="distSvg.newPts" fill="none" stroke="#22d3ee" stroke-width="2" />
          <line :x1="playheadPct * 2.8" y1="0" :x2="playheadPct * 2.8" y2="68" stroke="#facc15" stroke-width="1.2" />
        </svg>
      </div>

      <div class="cam-chart">
        <div class="chart-title">Focale (mm) & Enveloppe C² w(u)</div>
        <svg viewBox="0 0 280 68" preserveAspectRatio="none">
          <rect x="120" y="0" width="92" height="68" fill="rgba(56,189,248,0.08)" />
          <polyline :points="focalSvg.envPts" fill="none" stroke="#a78bfa" stroke-width="1.3" opacity="0.7" />
          <polyline :points="focalSvg.legPts" fill="none" stroke="#f43f5e" stroke-width="1.5" stroke-dasharray="3 2" />
          <polyline :points="focalSvg.newPts" fill="none" stroke="#22d3ee" stroke-width="2" />
          <line :x1="playheadPct * 2.8" y1="0" :x2="playheadPct * 2.8" y2="68" stroke="#facc15" stroke-width="1.2" />
        </svg>
      </div>
    </div>
  </div>
</template>

<style scoped>
.cam-lab-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: var(--vp-c-bg-soft);
  margin: 1rem 0;
}
.cam-lab-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
  padding: 9px 12px;
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 12px;
}
.cam-lab-bar-sub {
  background: var(--vp-c-bg-alt);
}
.cam-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px;
}
.cam-label {
  color: var(--vp-c-text-2);
  font-weight: 600;
}
.cam-btn {
  padding: 4px 9px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s, background 0.15s;
}
.cam-btn:hover {
  border-color: var(--vp-c-brand-1);
}
.cam-btn.active {
  background: var(--vp-c-brand-soft);
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}
.cam-warn-btn {
  border-color: rgba(244, 63, 94, 0.55);
  color: #fb7185;
}
.cam-slider {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}
.cam-slider input {
  width: 96px;
}
.cam-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  cursor: pointer;
}
.cam-viewport-wrap {
  position: relative;
  background: #070d19;
}
.cam-viewport {
  width: 100%;
  display: block;
}
.cam-phase-badge {
  position: absolute;
  top: 10px;
  left: 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 10px;
  border-radius: 8px;
  background: rgba(7, 13, 25, 0.82);
  border: 1px solid rgba(56, 189, 248, 0.4);
  color: #e2e8f0;
  font-size: 11px;
  pointer-events: none;
}
.cam-phase-badge strong {
  font-size: 12px;
  letter-spacing: 0.04em;
}
.cam-phase-badge.tone-reveal {
  border-color: rgba(34, 211, 238, 0.85);
}
.cam-phase-badge.tone-combat {
  border-color: rgba(52, 211, 153, 0.85);
}
.cam-pip-label {
  position: absolute;
  right: 12px;
  bottom: 12px;
  padding: 3px 7px;
  border-radius: 5px;
  background: rgba(7, 13, 25, 0.8);
  border: 1px solid rgba(34, 211, 238, 0.55);
  color: #e2e8f0;
  font-size: 11px;
  pointer-events: none;
}
.cam-timeline {
  padding: 8px 12px 10px;
  border-bottom: 1px solid var(--vp-c-divider);
}
.cam-timeline-bands {
  display: flex;
  width: 100%;
  font-size: 10px;
  font-weight: 600;
  margin-bottom: 4px;
  border-radius: 4px;
  overflow: hidden;
  text-align: center;
}
.band-approach {
  background: rgba(59, 130, 246, 0.22);
  color: #93c5fd;
  padding: 2px 4px;
}
.band-reveal {
  background: rgba(34, 211, 238, 0.25);
  color: #67e8f9;
  padding: 2px 4px;
}
.band-combat {
  background: rgba(16, 185, 129, 0.24);
  color: #6ee7b7;
  padding: 2px 4px;
}
.cam-scrubber {
  width: 100%;
  cursor: pointer;
}
.cam-metrics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 10px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--vp-c-divider);
}
.cam-metric-card {
  padding: 9px 11px;
  border-radius: 8px;
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  font-size: 12px;
}
.metric-new {
  border-left: 3px solid #22d3ee;
}
.metric-legacy {
  border-left: 3px solid #f43f5e;
}
.mc-head {
  display: flex;
  align-items: center;
  gap: 7px;
  margin-bottom: 6px;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
}
.dot-new {
  background: #22d3ee;
}
.dot-leg {
  background: #f43f5e;
}
.badge-ok,
.badge-bad,
.badge-warn {
  margin-left: auto;
  font-size: 10px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 99px;
}
.badge-ok {
  background: rgba(16, 185, 129, 0.18);
  color: #34d399;
}
.badge-bad {
  background: rgba(244, 63, 94, 0.2);
  color: #fb7185;
}
.badge-warn {
  background: rgba(245, 158, 11, 0.2);
  color: #fbbf24;
}
.mc-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  padding: 2px 0;
  color: var(--vp-c-text-2);
}
.mc-row b {
  color: var(--vp-c-text-1);
}
.mc-row small {
  font-weight: 400;
  color: var(--vp-c-text-2);
}
.cam-charts-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 10px;
  padding: 10px 12px 12px;
}
.cam-chart {
  background: var(--vp-c-bg);
  border: 1px solid var(--vp-c-divider);
  border-radius: 8px;
  padding: 7px 9px;
}
.chart-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--vp-c-text-2);
  margin-bottom: 4px;
}
.cam-chart svg {
  width: 100%;
  height: 68px;
  display: block;
}
</style>
