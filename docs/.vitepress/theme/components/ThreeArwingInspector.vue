<template>
  <div class="arwing-inspector-card">
    <div class="inspector-toolbar">
      <div class="toolbar-group">
        <span class="toolbar-label">Caméras :</span>
        <button class="ctrl-btn" :class="{ active: camPreset === 'hero' }" @click="setCamera('hero')">
          3/4 Avant (Star Fox Zero)
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'chase' }" @click="setCamera('chase')">
          Poursuite (Gameplay)
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'cockpit' }" @click="setCamera('cockpit')">
          Cockpit &amp; Verrière
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'side' }" @click="setCamera('side')">
          Profil G-Diffuser
        </button>
        <button class="ctrl-btn" :class="{ active: camPreset === 'top' }" @click="setCamera('top')">
          Plan Voilure
        </button>
      </div>
      <div class="toolbar-group">
        <button class="ctrl-btn roll-btn" @click="triggerBarrelRoll">Tonneau Défensif (G-Diffuser)</button>
        <button class="ctrl-btn" :class="{ active: showHitboxes }" @click="toggleHitboxes">
          Hitboxes 8-OBB : {{ showHitboxes ? 'ON' : 'OFF' }}
        </button>
        <button
          v-if="showHitboxes"
          class="ctrl-btn"
          :class="{ active: showBroadphase }"
          @click="showBroadphase = !showBroadphase"
        >
          Broadphase : {{ showBroadphase ? 'ON' : 'OFF' }}
        </button>
        <button class="ctrl-btn" :class="{ active: showReticles }" @click="toggleReticles">
          Réticules 3D : {{ showReticles ? 'ON' : 'OFF' }}
        </button>
      </div>
    </div>

    <div class="sliders-bar">
      <label class="slider-ctrl">
        <span>Vue Éclatée CAD : <strong>{{ Math.round(explode * 100) }}%</strong></span>
        <input v-model.number="explode" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="slider-ctrl">
        <span>Poussée Plasma : <strong>{{ Math.round(thrust * 100) }}%</strong></span>
        <input v-model.number="thrust" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="slider-ctrl">
        <span>Roulis / Ailerons : <strong>{{ bank.toFixed(2) }}</strong></span>
        <input v-model.number="bank" type="range" min="-1" max="1" step="0.04" @input="autoFly = false" />
      </label>
      <label class="slider-ctrl">
        <span>Lacet / Gouvernes : <strong>{{ yaw.toFixed(2) }}</strong></span>
        <input v-model.number="yaw" type="range" min="-1" max="1" step="0.04" @input="autoFly = false" />
      </label>
      <button class="ctrl-btn" :class="{ active: autoFly }" @click="autoFly = !autoFly">
        Vol Démo : {{ autoFly ? 'ON' : 'OFF' }}
      </button>
    </div>

    <div class="damage-bar">
      <div class="toolbar-group">
        <span class="toolbar-label">Détérioration (clic = brûler → arracher) :</span>
        <button
          v-for="item in PART_BUTTONS"
          :key="item.id"
          class="ctrl-btn part-btn"
          :class="partStateClass(item.id)"
          @click="hitPart(item.id)"
        >
          {{ item.label }} · {{ partBadge(item.id) }}
        </button>
      </div>
      <div class="toolbar-group">
        <button class="ctrl-btn seq-btn" :class="{ active: demoSeqActive }" @click="toggleDamageSequence">
          {{ demoSeqActive ? 'Stop Séq.' : 'Anim. Dégradation' }}
        </button>
        <button class="ctrl-btn boom-btn" @click="triggerDebrisExplosion">Explosion Débris</button>
        <button class="ctrl-btn repair-btn" @click="repairOnePart">Réparer (+G-Ring)</button>
        <button class="ctrl-btn" @click="triggerEnergyInfusion('gold')">Infusion Bouclier (Or)</button>
        <button class="ctrl-btn" @click="triggerEnergyInfusion('cyan')">Infusion Laser (Cyan)</button>
        <button class="ctrl-btn" @click="resetAirframe">Reset 100%</button>
      </div>
    </div>

    <div class="ao-bar">
      <div class="toolbar-group">
        <span class="toolbar-label">Ambient Occlusion (L1 ORMH + L2 Vertex) :</span>
        <button class="ctrl-btn" :class="{ active: aoView === 'full' }" @click="aoView = 'full'">Full (PBR)</button>
        <button class="ctrl-btn" :class="{ active: aoView === 'off' }" @click="aoView = 'off'">AO Off</button>
        <button class="ctrl-btn ao-debug-btn" :class="{ active: aoView === 'debug' }" @click="aoView = 'debug'">
          Carte AO (Debug)
        </button>
      </div>
      <div class="toolbar-group">
        <label class="slider-ctrl">
          <span>Intensité AO : <strong>{{ aoIntensity.toFixed(2) }}</strong></span>
          <input v-model.number="aoIntensity" type="range" min="0" max="1.5" step="0.05" />
        </label>
        <span class="ao-stat-pill">
          aAoOcc : min {{ aoStats.minAo.toFixed(2) }} · moy {{ aoStats.meanAo.toFixed(2) }} · max
          {{ aoStats.maxAo.toFixed(2) }} ({{ aoStats.bakedVerts }} v · {{ (aoStats.bytes / 1024).toFixed(1) }} Ko ·
          {{ aoStats.aoMapCount }} aoMaps)
        </span>
      </div>
    </div>

    <div ref="canvasWrap" class="canvas-wrap" :style="{ height: height + 'px' }">
      <div class="hud-overlay">
        <span class="hud-chip">7 Buckets (+0 draw call)</span>
        <span class="hud-chip">OBBs Actives : {{ activeObbCount }}/8</span>
        <span class="hud-chip" :class="{ warn: integrityPct < 65, crit: integrityPct < 35 }">
          Intégrité : {{ integrityPct }}%
        </span>
        <span class="hud-chip">Dérive X : {{ driftLabel }} · Bank : {{ bankBiasLabel }}</span>
        <span class="hud-chip">
          Canons : G{{ leftCannonOnline ? '✓' : '✗' }} D{{ rightCannonOnline ? '✓' : '✗' }} · Roll CD {{ rollCdLabel }}
        </span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';
import { createPhysicsHitboxOverlay } from '../utils/physicsHitboxOverlay.js';
import { computeGeometryAoStats } from '../utils/aoInspectUtils.js';
import { createLabStudioEnvironment } from '../utils/labStudioEnv.js';

defineProps({
  height: { type: Number, default: 440 },
});

const PART_BUTTONS = [
  { id: 'wing_tip_l', label: 'Pointe G' },
  { id: 'wing_inner_l', label: 'Aile G' },
  { id: 'gdiff_l', label: 'G-Diff G' },
  { id: 'gdiff_r', label: 'G-Diff D' },
  { id: 'wing_inner_r', label: 'Aile D' },
  { id: 'wing_tip_r', label: 'Pointe D' },
];

const canvasWrap = ref(null);
const camPreset = ref('hero');
const explode = ref(0);
const thrust = ref(0.85);
const bank = ref(0);
const yaw = ref(0);
const autoFly = ref(true);
const showReticles = ref(true);
const showHitboxes = ref(true);
const showBroadphase = ref(false);
const demoSeqActive = ref(false);
const aoView = ref('full');
const aoIntensity = ref(1.0);
const aoStats = ref({ verts: 0, bakedVerts: 0, bytes: 0, minAo: 1, meanAo: 1, maxAo: 1, aoMapCount: 0 });

const partUi = reactive({
  wing_tip_l: { pct: 100, detached: false },
  wing_inner_l: { pct: 100, detached: false },
  gdiff_l: { pct: 100, detached: false },
  gdiff_r: { pct: 100, detached: false },
  wing_inner_r: { pct: 100, detached: false },
  wing_tip_r: { pct: 100, detached: false },
});
const activeObbCount = ref(8);
const integrityPct = ref(100);
const driftX = ref(0);
const bankBias = ref(0);
const leftCannonOnline = ref(true);
const rightCannonOnline = ref(true);
const rollCooldown = ref(0.14);

const driftLabel = computed(() => `${driftX.value >= 0 ? '+' : ''}${driftX.value.toFixed(1)} u/s`);
const bankBiasLabel = computed(() => `${bankBias.value >= 0 ? '+' : ''}${bankBias.value.toFixed(2)} rad`);
const rollCdLabel = computed(() => `${rollCooldown.value.toFixed(2)}s`);

function partStateClass(id) {
  const st = partUi[id];
  if (!st) return '';
  if (st.detached) return 'is-lost';
  if (st.pct < 35) return 'is-crit';
  if (st.pct < 70) return 'is-worn';
  return 'is-intact';
}

function partBadge(id) {
  const st = partUi[id];
  if (!st) return '100%';
  return st.detached ? 'HS' : `${st.pct}%`;
}

let THREE_REF = null;
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let rig = null;
let textures = null;
let viewerLoop = null;
let resizeObs = null;
let rollTimer = 0;
let bucketMeshes = [];
let hitboxOverlay = null;
let shipCompound = null;
let shipDamage = null;
let damageMod = null;
let syncAoUniformsFn = null;

// Live debris + blast animation pools (disposed cleanly on unmount)
let debrisGeos = null;
let debrisMat = null;
const activeDebris = [];
const activeBlasts = [];
let blastCoreGeo = null;
let blastRingGeo = null;
let shipDestroyedTimer = 0;
let demoSeqTimer = 0;
let demoSeqStep = 0;

function syncUiFromDamage() {
  if (!shipDamage) return;
  for (const b of PART_BUTTONS) {
    const rec = shipDamage.parts[b.id];
    partUi[b.id].detached = Boolean(rec.detached);
    partUi[b.id].pct = rec.detached ? 0 : Math.round((rec.hp / rec.maxHp) * 100);
  }
  if (shipCompound && hitboxOverlay) {
    let cnt = 0;
    for (const p of shipCompound.parts) {
      const key = p.id === 'nose' || p.id === 'fuselage' ? 'core' : p.id;
      const shouldBeActive = shipDestroyedTimer <= 0 && !shipDamage.parts[key]?.detached;
      hitboxOverlay.setShipCompoundPartActive(shipCompound, p.id, shouldBeActive);
      if (shouldBeActive) cnt++;
    }
    activeObbCount.value = cnt;
  }
  integrityPct.value = shipDestroyedTimer > 0 ? 0 : shipDamage.perf.integrityPct;
  driftX.value = shipDamage.perf.driftX;
  bankBias.value = shipDamage.perf.bankBias;
  leftCannonOnline.value = shipDamage.perf.leftCannonOnline;
  rightCannonOnline.value = shipDamage.perf.rightCannonOnline;
  rollCooldown.value = shipDamage.perf.rollCooldown;
  rig?.syncDamageVisuals(shipDamage);
}

function clearDebrisAndBlasts() {
  for (const d of activeDebris) scene?.remove(d.mesh);
  activeDebris.length = 0;
  for (const b of activeBlasts) {
    scene?.remove(b.group);
    b.coreMat.dispose();
    b.ringMat.dispose();
  }
  activeBlasts.length = 0;
}

function spawnBlast(pos, scale = 0.7, withRing = true) {
  if (!THREE_REF || !scene || !blastCoreGeo) return;
  const THREE = THREE_REF;
  const group = new THREE.Group();
  group.position.copy(pos);
  const coreMat = new THREE.MeshBasicMaterial({
    color: 0xffb347,
    transparent: true,
    opacity: 0.95,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const core = new THREE.Mesh(blastCoreGeo, coreMat);
  group.add(core);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0xff6b2c,
    transparent: true,
    opacity: withRing ? 0.85 : 0,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const ring = new THREE.Mesh(blastRingGeo, ringMat);
  ring.visible = withRing;
  group.add(ring);
  scene.add(group);
  activeBlasts.push({ group, core, ring, coreMat, ringMat, age: 0, life: withRing ? 0.65 : 0.3, scale, withRing });
}

function spawnDebrisChunk(partId, burstScale = 1.0) {
  if (!THREE_REF || !scene || !rig || !debrisGeos?.[partId] || !damageMod) return;
  const THREE = THREE_REF;
  const spec = damageMod.SHIP_PART_SPECS[partId];
  const mesh = new THREE.Mesh(debrisGeos[partId], debrisMat);
  const qWorld = rig.attitudePivot.quaternion.clone().multiply(rig.rollSpinPivot.quaternion);
  const pos = new THREE.Vector3(spec.anchor[0], spec.anchor[1], spec.anchor[2])
    .applyQuaternion(qWorld)
    .add(rig.shipRoot.position);
  mesh.position.copy(pos);
  mesh.quaternion.copy(qWorld);
  scene.add(mesh);

  const side = spec.side || (Math.random() < 0.5 ? -1 : 1);
  activeDebris.push({
    mesh,
    vel: new THREE.Vector3(
      side * (3.2 + Math.random() * 2.8) * burstScale,
      (2.4 + Math.random() * 2.6) * burstScale,
      (1.8 + Math.random() * 2.4) * burstScale
    ),
    angVel: new THREE.Vector3(
      (Math.random() - 0.5) * 6.5,
      side * (3.0 + Math.random() * 4.0),
      -side * (4.0 + Math.random() * 4.5)
    ),
    age: 0,
    life: 2.6,
    sparkTimer: 0.08,
  });
  spawnBlast(pos, 0.45 * burstScale, burstScale >= 1.2);
}

function hitPart(partId) {
  if (!shipDamage || !damageMod) return;
  if (shipDestroyedTimer > 0) resetAirframe();
  const rec = shipDamage.parts[partId];
  if (!rec || rec.detached) return;
  // Two clicks burn -> critical -> shear off with debris cascade
  const stepDmg = Math.max(10, Math.ceil((rec.maxHp * 0.52) / 1.8));
  const detached = damageMod.applyShipPartDamage(shipDamage, {
    partId,
    amount: stepDmg,
    impactType: 'terrain',
    obsClass: 'heavy_structure',
    worldSpeed: 72,
    shieldPct: 35,
  });
  for (const id of detached) spawnDebrisChunk(id, 1.0);
  if (detached.length === 0 && THREE_REF && rig) {
    const spec = damageMod.SHIP_PART_SPECS[partId];
    const qWorld = rig.attitudePivot.quaternion.clone().multiply(rig.rollSpinPivot.quaternion);
    const p = new THREE_REF.Vector3(spec.anchor[0], spec.anchor[1], spec.anchor[2])
      .applyQuaternion(qWorld)
      .add(rig.shipRoot.position);
    spawnBlast(p, 0.3, false);
  }
  syncUiFromDamage();
}

let energyInfusionAge = -1;
let energyInfusionKind = 'gold';
const ENERGY_INFUSION_DUR = 0.68;
const INFUSION_TINTS = {
  gold: { in: [2.5, 1.88, 0.55], out: [1.4, 0.9, 0.18] },
  cyan: { in: [1.0, 2.35, 2.9], out: [0.28, 1.15, 2.0] },
  repair: { in: [1.05, 2.55, 1.55], out: [0.32, 1.35, 0.72] },
};

function triggerEnergyInfusion(kind = 'gold') {
  energyInfusionKind = kind;
  energyInfusionAge = 0;
}

function repairOnePart() {
  if (!shipDamage || !damageMod) return;
  if (shipDestroyedTimer > 0) {
    resetAirframe();
    return;
  }
  const rep = damageMod.repairShipParts(shipDamage, 1, 50);
  syncUiFromDamage();
  triggerEnergyInfusion(rep.length > 0 ? 'repair' : 'gold');
}

function resetAirframe() {
  demoSeqActive.value = false;
  demoSeqTimer = 0;
  demoSeqStep = 0;
  shipDestroyedTimer = 0;
  clearDebrisAndBlasts();
  if (rig) {
    rig.shipRoot.visible = true;
    rig.plumeGroup.visible = true;
  }
  if (shipDamage && damageMod) {
    damageMod.resetShipDamageState(shipDamage);
    syncUiFromDamage();
  }
}

function triggerDebrisExplosion() {
  if (!shipDamage || !damageMod || !rig || !THREE_REF) return;
  demoSeqActive.value = false;
  if (shipDestroyedTimer > 0) resetAirframe();
  for (const id of damageMod.REPAIR_PRIORITY_ORDER) {
    const rec = shipDamage.parts[id];
    if (!rec.detached) {
      rec.detached = true;
      rec.hp = 0;
      spawnDebrisChunk(id, 1.45);
    }
  }
  damageMod.recomputeHandlingProfile(shipDamage);
  spawnBlast(rig.shipRoot.position.clone(), 2.2, true);
  rig.shipRoot.visible = false;
  shipDestroyedTimer = 2.8;
  syncUiFromDamage();
}

function toggleDamageSequence() {
  if (demoSeqActive.value) {
    demoSeqActive.value = false;
    return;
  }
  resetAirframe();
  demoSeqActive.value = true;
  demoSeqTimer = 0.25;
  demoSeqStep = 0;
}

function stepDemoSequence(dt) {
  if (!demoSeqActive.value) return;
  demoSeqTimer -= dt;
  if (demoSeqTimer > 0) return;
  const actions = [
    () => hitPart('wing_inner_r'), // 0: scorch right wing
    () => hitPart('wing_tip_r'), // 1: scorch right tip
    () => hitPart('wing_tip_r'), // 2: shear right tip + tumbling yellow debris
    () => hitPart('gdiff_l'), // 3: scorch left G-Diffuser
    () => hitPart('gdiff_l'), // 4: shear left G-Diffuser + full left wing cascade!
    () => triggerDebrisExplosion(), // 5: final radial breakup explosion!
  ];
  if (demoSeqStep < actions.length) {
    actions[demoSeqStep++]();
    demoSeqTimer = demoSeqStep === actions.length ? 3.2 : 1.15;
  } else {
    resetAirframe();
    demoSeqActive.value = true;
    demoSeqTimer = 0.8;
    demoSeqStep = 0;
  }
}

function setCamera(preset) {
  camPreset.value = preset;
  if (!camera || !controls) return;
  if (preset === 'hero') {
    camera.position.set(5.4, 2.5, -6.2);
    controls.target.set(0, 0.25, -0.4);
  } else if (preset === 'chase') {
    camera.position.set(0, 2.2, 8.2);
    controls.target.set(0, 0.2, -1.5);
  } else if (preset === 'cockpit') {
    camera.position.set(2.1, 1.45, -2.1);
    controls.target.set(0, 0.52, -0.45);
  } else if (preset === 'side') {
    camera.position.set(7.8, 0.9, 0.2);
    controls.target.set(0, 0.25, -0.2);
  } else if (preset === 'top') {
    camera.position.set(0, 9.5, 0.4);
    controls.target.set(0, 0, -0.3);
  }
  controls.update();
}

function triggerBarrelRoll() {
  rollTimer = shipDamage?.perf?.rollDuration || 0.55;
}

function toggleReticles() {
  showReticles.value = !showReticles.value;
  if (rig) {
    rig.reticleNear.visible = showReticles.value;
    rig.reticleFar.visible = showReticles.value;
  }
}

function toggleHitboxes() {
  showHitboxes.value = !showHitboxes.value;
  if (hitboxOverlay) hitboxOverlay.group.visible = showHitboxes.value;
}

onMounted(async () => {
  const el = canvasWrap.value;
  if (!el) return;

  const [THREE, { OrbitControls }, { buildTextures }, { syncAoUniforms }, arwingMod, shipDmgMod] = await Promise.all([
    import('../utils/viewerSharedDeps.js').then((m) => m.THREE),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/graphics/materials.js'),
    import('../../../../src/entities/ArwingRig.js'),
    import('../../../../src/gameplay/shipDamage.js'),
  ]);
  THREE_REF = THREE;
  syncAoUniformsFn = syncAoUniforms;
  damageMod = shipDmgMod;
  shipDamage = shipDmgMod.createShipDamageState();

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x070d18);
  scene.fog = new THREE.FogExp2(0x070d18, 0.018);

  camera = new THREE.PerspectiveCamera(42, el.clientWidth / el.clientHeight, 0.1, 160);
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(el.clientWidth, el.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.18;
  el.appendChild(renderer.domElement);
  scene.environment = createLabStudioEnvironment(THREE, renderer);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;

  scene.add(new THREE.HemisphereLight(0xb8d8ff, 0x1a263a, 1.55));
  const keyLight = new THREE.DirectionalLight(0xfff4e2, 2.4);
  keyLight.position.set(12, 18, -10);
  scene.add(keyLight);
  const rimLight = new THREE.DirectionalLight(0x4ea8ff, 1.35);
  rimLight.position.set(-14, 8, 14);
  scene.add(rimLight);

  const grid = new THREE.GridHelper(28, 28, 0x1e3a5f, 0x0f1f36);
  grid.position.y = -1.35;
  scene.add(grid);

  textures = buildTextures();
  rig = arwingMod.createArwingRig(textures);
  aoStats.value = computeGeometryAoStats(rig.shipRoot);
  rig.reticleNear.position.set(0, 0.1, -6.5);
  rig.reticleFar.position.set(0, 0.1, -11.0);
  scene.add(rig.shipRoot);

  debrisGeos = arwingMod.createArwingDebrisGeometries(1.0);
  debrisMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.34 });
  blastCoreGeo = new THREE.IcosahedronGeometry(0.65, 1);
  blastRingGeo = new THREE.RingGeometry(0.6, 1.05, 20);

  hitboxOverlay = createPhysicsHitboxOverlay(THREE);
  hitboxOverlay.group.visible = showHitboxes.value;
  shipCompound = hitboxOverlay.createShipCompoundObb();
  scene.add(hitboxOverlay.group);

  // Capture static merged bucket meshes for CAD exploded view offsets
  const children = rig.rollSpinPivot.children;
  const explodeDirs = [
    [0, 0, 0],
    [0, 0.85, 0],
    [0, 0.35, -1.2],
    [0, 0.45, 0.85],
    [0, 0.95, 0.35],
    [0, -0.75, 0],
    [0, 0.55, 0.55],
    [0, 1.25, -0.15],
    [0, 1.65, -0.25],
  ];
  bucketMeshes = children.slice(0, 9).map((mesh, idx) => ({
    mesh,
    dir: explodeDirs[idx] || [0, 0, 0],
  }));

  syncUiFromDamage();
  setCamera('hero');

  const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _qStep = new THREE.Quaternion();
  const clock = new THREE.Clock();
  let prevBankVal = bank.value;

  const animate = () => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.getElapsedTime();

    stepDemoSequence(dt);

    // Auto-restore after radial explosion demo finishes
    if (shipDestroyedTimer > 0) {
      shipDestroyedTimer = Math.max(0, shipDestroyedTimer - dt);
      if (shipDestroyedTimer <= 0 && !demoSeqActive.value) {
        resetAirframe();
      }
    }

    if (autoFly.value) {
      bank.value = Number((Math.sin(t * 1.4) * 0.55).toFixed(2));
      yaw.value = Number((Math.cos(t * 1.1) * 0.45).toFixed(2));
    }

    // Apply CAD exploded view offsets
    const ex = explode.value;
    for (const item of bucketMeshes) {
      item.mesh.position.set(item.dir[0] * ex, item.dir[1] * ex, item.dir[2] * ex);
      item.mesh.updateMatrix();
    }

    // Attitude & asymmetric damage bank bias + turbulence
    const bias = shipDamage?.perf?.bankBias || 0;
    const turb = shipDamage?.perf?.turbulence || 0;
    const wobble = turb > 0 ? Math.sin(t * 17.3) * turb * 2.0 : 0;
    rig.attitudePivot.rotation.z = -bank.value * 0.55 + bias + wobble;
    rig.attitudePivot.rotation.y = -yaw.value * 0.25;
    rig.attitudePivot.rotation.x = Math.sin(t * 1.8) * 0.06 + (turb > 0 ? Math.cos(t * 14.1) * turb : 0);

    rig.ailerons[0].rotation.x = bank.value * 0.48;
    rig.ailerons[1].rotation.x = -bank.value * 0.48;
    rig.rudders[0].rotation.y = yaw.value * 0.45;
    rig.rudders[1].rotation.y = yaw.value * 0.45;

    // Barrel roll spin + procedural G-Diffuser motion-vortex shield
    if (rollTimer > 0) {
      const rollDur = shipDamage?.perf?.rollDuration || 0.55;
      rollTimer = Math.max(0, rollTimer - dt);
      const prog = 1 - rollTimer / rollDur;
      rig.rollSpinPivot.rotation.z = prog * Math.PI * 2;
      const flicker = (shipDamage?.perf?.lostGdiffs || 0) >= 2 ? 0.5 + 0.5 * Math.sin(t * 50) : 1;
      const env = Math.pow(Math.sin(prog * Math.PI), 0.52) * flicker;
      if (rig.rollVortex?.uniforms) {
        const u = rig.rollVortex.uniforms;
        u.uTime.value = t;
        u.uProgress.value = prog;
        u.uOpacity.value = env;
        u.uRollDir.value = 1;
        u.uDeflectFlash.value = 0;
        u.uPhaseMode.value = 0;
        rig.rollVortex.group.visible = true;
        rig.rollVortex.disc.visible = true;
        rig.rollVortex.shroud.visible = true;
      } else if (rig.rollRibbon) {
        rig.rollRibbon.visible = true;
        rig.rollRibbon.rotation.z = t * 8;
        rig.hexMat.opacity = env * 0.55;
      }
    } else {
      rig.rollSpinPivot.rotation.z = 0;
      if (rig.rollVortex?.uniforms) {
        rig.rollVortex.uniforms.uOpacity.value = 0;
        rig.rollVortex.group.visible = false;
      } else if (rig.rollRibbon) {
        rig.rollRibbon.visible = false;
      }
    }

    // Plasma afterburner thrust scaling + 10-port 6-DOF RCS thruster preview
    const pulse = 1 + Math.sin(t * 42) * 0.08;
    const th = 0.35 + thrust.value * 1.15;
    rig.plumeGroup.scale.set(0.85 + thrust.value * 0.3, 0.85 + thrust.value * 0.3, th * pulse);
    rig.shockDiamond.scale.set(0.78, 0.78, (1.4 + thrust.value * 1.2) * pulse);
    if (rig.rcsThrusters?.uniforms) {
      const pArr = rig.rcsThrusters.uniforms.uJetPower.value;
      pArr.fill(0);
      const bankRate = dt > 1e-4 ? (bank.value - prevBankVal) / dt : 0;
      prevBankVal = bank.value;
      let rollTorque = 0;
      if (rollTimer > 0) {
        const rollDur = shipDamage?.perf?.rollDuration || 0.55;
        const prog = 1 - rollTimer / rollDur;
        if (prog < 0.44) rollTorque = Math.pow(Math.sin((prog / 0.44) * Math.PI), 0.62);
        else if (prog > 0.56 && prog < 0.98) rollTorque = -Math.pow(Math.sin(((prog - 0.56) / 0.42) * Math.PI), 0.68) * 0.82;
      } else if (Math.abs(bankRate) > 0.35) {
        rollTorque = Math.max(-1, Math.min(1, -bankRate * 0.55));
      }
      pArr[0] = Math.max(0, rollTorque);
      pArr[1] = Math.max(0, -rollTorque);
      pArr[2] = Math.max(0, -rollTorque);
      pArr[3] = Math.max(0, rollTorque);
      const brakePwr = thrust.value < 0.28 ? Math.min(1, (0.28 - thrust.value) / 0.28) : 0;
      const boostPwr = thrust.value > 0.72 ? Math.min(1, (thrust.value - 0.72) / 0.28) : 0;
      pArr[6] = brakePwr;
      pArr[7] = brakePwr;
      pArr[8] = boostPwr;
      pArr[9] = boostPwr;
      const parts = shipDamage?.parts;
      let anyRcs = false;
      for (let i = 0; i < rig.rcsThrusters.specs.length; i++) {
        if (parts?.[rig.rcsThrusters.specs[i].wingPart]?.detached || shipDestroyedTimer > 0) pArr[i] = 0;
        if (pArr[i] > 0.01) anyRcs = true;
      }
      rig.rcsThrusters.mesh.visible = anyRcs;
      if (anyRcs) rig.rcsThrusters.uniforms.uTime.value = t;
    }

    if (rig.energyShell?.uniforms) {
      if (energyInfusionAge >= 0 && shipDestroyedTimer <= 0) {
        energyInfusionAge += dt;
        if (energyInfusionAge >= ENERGY_INFUSION_DUR) {
          energyInfusionAge = -1;
          rig.energyShell.mesh.visible = false;
        } else {
          const u = energyInfusionAge / ENERGY_INFUSION_DUR;
          const env = Math.sin(u * Math.PI) * Math.pow(1 - u * 0.35, 0.6);
          const tint = INFUSION_TINTS[energyInfusionKind] || INFUSION_TINTS.gold;
          const su = rig.energyShell.uniforms;
          rig.energyShell.mesh.visible = true;
          su.uTime.value = t;
          su.uProgress.value = u;
          su.uIntensity.value = env * 1.15;
          su.uColorInner.value.setRGB(tint.in[0], tint.in[1], tint.in[2]);
          su.uColorOuter.value.setRGB(tint.out[0], tint.out[1], tint.out[2]);
        }
      } else {
        rig.energyShell.mesh.visible = false;
      }
    }

    // Step 3D tumbling detached debris chunks
    for (let i = activeDebris.length - 1; i >= 0; i--) {
      const d = activeDebris[i];
      d.age += dt;
      d.vel.y -= 9.5 * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      if (d.mesh.position.y < -1.2) {
        d.mesh.position.y = -1.2;
        d.vel.y = Math.abs(d.vel.y) * 0.35;
        d.vel.x *= 0.78;
        d.vel.z *= 0.78;
      }
      _euler.set(d.angVel.x * dt, d.angVel.y * dt, d.angVel.z * dt, 'YXZ');
      _qStep.setFromEuler(_euler);
      d.mesh.quaternion.multiply(_qStep).normalize();
      d.sparkTimer -= dt;
      if (d.sparkTimer <= 0 && d.age < 1.2) {
        d.sparkTimer = 0.16;
        spawnBlast(d.mesh.position, 0.18, false);
      }
      if (d.age >= d.life) {
        scene.remove(d.mesh);
        activeDebris.splice(i, 1);
      }
    }

    // Step shear/explosion blasts
    for (let i = activeBlasts.length - 1; i >= 0; i--) {
      const b = activeBlasts[i];
      b.age += dt;
      const u = Math.min(1, b.age / b.life);
      b.core.scale.setScalar(b.scale * (0.6 + u * 1.4));
      b.coreMat.opacity = (1 - u) * 0.95;
      if (b.withRing) {
        b.ring.lookAt(camera.position);
        b.ring.scale.setScalar(b.scale * (0.8 + u * 3.2));
        b.ringMat.opacity = (1 - u) * 0.8;
      }
      if (u >= 1) {
        scene.remove(b.group);
        b.coreMat.dispose();
        b.ringMat.dispose();
        activeBlasts.splice(i, 1);
      }
    }

    // Sync live 8-OBB physics hitboxes with current damage, bank/yaw/roll attitude and CAD scale
    if (showHitboxes.value && hitboxOverlay && shipCompound) {
      hitboxOverlay.syncShip(
        shipCompound,
        rig.shipRoot.position,
        rig.attitudePivot.quaternion,
        rig.rollSpinPivot.quaternion,
        showBroadphase.value,
        rig.shipRoot.scale.x,
        shipDamage
      );
    }

    controls.update();
    syncAoUniformsFn?.({ aoMode: aoView.value === 'off' ? 0 : 2, aoIntensity: aoIntensity.value }, aoView.value === 'debug');
    renderer.render(scene, camera);
  };
  viewerLoop = startViewportLoop(el, animate);

  resizeObs = new ResizeObserver(() => {
    if (!el || !renderer || !camera) return;
    camera.aspect = el.clientWidth / el.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(el.clientWidth, el.clientHeight);
  });
  resizeObs.observe(el);
});

onBeforeUnmount(() => {
  syncAoUniformsFn?.({ aoMode: 2, aoIntensity: 1.0 }, false);
  clearDebrisAndBlasts();
  if (debrisGeos) Object.values(debrisGeos).forEach((g) => g.dispose());
  debrisMat?.dispose();
  blastCoreGeo?.dispose();
  blastRingGeo?.dispose();
  hitboxOverlay?.dispose();
  disposeThreeViewer({ loop: viewerLoop, resizeObserver: resizeObs, controls, scene, textures, renderer });
});
</script>

<style scoped>
.arwing-inspector-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: #070d18;
  margin: 18px 0;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
}
.inspector-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  background: rgba(12, 20, 36, 0.95);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
}
.toolbar-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.toolbar-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #93c5fd;
  margin-right: 4px;
}
.sliders-bar,
.damage-bar,
.ao-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  background: rgba(8, 14, 26, 0.92);
  border-bottom: 1px solid rgba(120, 170, 255, 0.12);
}
.damage-bar {
  background: rgba(15, 22, 38, 0.94);
}
.ao-bar {
  background: rgba(10, 19, 34, 0.96);
}
.ao-debug-btn {
  border-color: rgba(168, 85, 247, 0.55);
  color: #e9d5ff;
}
.ao-debug-btn.active {
  background: #7e22ce;
  border-color: #c084fc;
}
.ao-stat-pill {
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  color: #7dd3fc;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(14, 30, 56, 0.8);
  border: 1px solid rgba(120, 170, 255, 0.22);
}
.slider-ctrl {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: #cbd5e1;
}
.slider-ctrl input[type='range'] {
  width: 90px;
  accent-color: #38bdf8;
}
.ctrl-btn {
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(30, 46, 74, 0.75);
  color: #dbeafe;
  border: 1px solid rgba(120, 170, 255, 0.25);
  cursor: pointer;
  transition: all 0.15s ease;
}
.ctrl-btn:hover {
  background: rgba(45, 72, 115, 0.9);
  border-color: #60a5fa;
}
.ctrl-btn.active {
  background: #2563eb;
  color: #ffffff;
  border-color: #60a5fa;
}
.roll-btn {
  border-color: rgba(56, 189, 248, 0.45);
  color: #e0f2fe;
}
.part-btn.is-intact {
  border-color: rgba(68, 245, 154, 0.35);
}
.part-btn.is-worn {
  background: rgba(180, 115, 18, 0.35);
  border-color: #facc15;
  color: #fef08a;
}
.part-btn.is-crit {
  background: rgba(194, 65, 12, 0.45);
  border-color: #fb923c;
  color: #ffedd5;
}
.part-btn.is-lost {
  background: rgba(127, 29, 29, 0.45);
  border-color: #f43f5e;
  color: #fda4af;
  text-decoration: line-through;
}
.seq-btn {
  border-color: rgba(250, 204, 21, 0.5);
  color: #fef08a;
}
.boom-btn {
  background: rgba(159, 18, 57, 0.55);
  border-color: #fb7185;
  color: #ffe4e6;
}
.boom-btn:hover {
  background: rgba(190, 18, 60, 0.85);
}
.repair-btn {
  border-color: rgba(68, 245, 154, 0.55);
  color: #a7f3d0;
}
.canvas-wrap {
  position: relative;
  width: 100%;
}
.hud-overlay {
  position: absolute;
  left: 12px;
  bottom: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  pointer-events: none;
}
.hud-chip {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-family: var(--vp-font-family-mono);
  background: rgba(7, 12, 22, 0.82);
  color: #93c5fd;
  border: 1px solid rgba(120, 170, 255, 0.22);
}
.hud-chip.warn {
  color: #fde047;
  border-color: rgba(250, 204, 21, 0.45);
}
.hud-chip.crit {
  color: #fda4af;
  border-color: rgba(244, 63, 94, 0.55);
}
</style>
