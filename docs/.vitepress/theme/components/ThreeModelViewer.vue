<script setup>
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';
import { createPhysicsHitboxOverlay } from '../utils/physicsHitboxOverlay.js';
import { createModelTopologyOverlay, TOPOLOGY_COLORS } from '../utils/modelTopologyOverlay.js';
import { computeGeometryAoStats } from '../utils/aoInspectUtils.js';
import { createLabStudioEnvironment, createLabStudioLights } from '../utils/labStudioEnv.js';

const props = defineProps({
  initialModel: { type: String, default: 'arwing' },
  height: { type: Number, default: 420 },
});

const ENEMY_MODEL_IDS = new Set([
  'xfoil',
  'frigate',
  'skimmer',
  'interceptor',
  'crawler',
  'gunship',
  'wasp',
  'wasp_macaw',
  'piranha',
  'cayman',
]);

const PART_LABELS = {
  foil_diag_a: 'Ailes Diag. A',
  foil_diag_b: 'Ailes Diag. B',
  pod_l: 'Nacelle G',
  pod_r: 'Nacelle D',
  ventral_fin: 'Quille Ventr.',
  rotor_l: 'Rotor G',
  rotor_r: 'Rotor D',
  wing_l: 'Aile G',
  wing_r: 'Aile D',
  fin_l: 'Nageoire G',
  fin_r: 'Nageoire D',
  leg_0: 'Patte 0',
  leg_1: 'Patte 1',
  leg_2: 'Patte 2',
  leg_3: 'Patte 3',
};

const models = [
  { id: 'arwing', label: 'Arwing MK-IV (Player — 8 OBBs)', dist: 9 },
  { id: 'xfoil', label: 'Venom X-Foil (Sector 01)', dist: 7.5 },
  { id: 'frigate', label: 'Crimson Frigate (Sector 01)', dist: 16 },
  { id: 'skimmer', label: 'Hydro-Skimmer (Sector 01)', dist: 7.5 },
  { id: 'interceptor', label: 'Canyon Interceptor (Sector 02)', dist: 7.5 },
  { id: 'crawler', label: 'River Crawler (Sector 02)', dist: 8.5 },
  { id: 'gunship', label: 'Canyon Gunship (Sector 02)', dist: 12 },
  { id: 'wasp', label: 'Mecha-Toucan (Sector 03 — v0)', dist: 9 },
  { id: 'wasp_macaw', label: 'Mecha-Ara Macaw (Sector 03 — v1)', dist: 10 },
  { id: 'piranha', label: 'Mecha-Caiman Skimmer (Sector 03)', dist: 9.5 },
  { id: 'cayman', label: 'Mecha-Mygale Spider-Robot (Sector 03 — 11 OBBs)', dist: 12 },
  { id: 'bastion', label: 'Iron Bastion Boss (Sector 01)', dist: 46 },
  { id: 'goliath', label: 'Canyon Goliath Boss (Sector 02)', dist: 38 },
  { id: 'boa', label: 'Mecha-Boa Constrictor Boss (Sector 03)', dist: 52 },
  { id: 'oilrig', label: 'Offshore Oil Rig (heavy_structure)', dist: 42 },
  { id: 'radar', label: 'Marine Radar Bastion (heavy_structure)', dist: 34 },
  { id: 'seastack', label: 'Offshore Sea Stack (rock_terrain)', dist: 28 },
  { id: 'bridge', label: 'Red Canyon Bridge (heavy_structure)', dist: 48 },
  { id: 'butte', label: 'Arizona Canyon Butte (rock_terrain)', dist: 36 },
  { id: 'boulder', label: 'River Canyon Boulder (rock_terrain)', dist: 14 },
  { id: 'junglearch', label: 'Guiana Mossy Arch (rock_terrain)', dist: 48 },
  { id: 'junglebank', label: 'Amazon Rainforest Bank (décor)', dist: 38 },
  { id: 'snag', label: 'Petit-Saut Flooded Snags (timber_structure)', dist: 22 },
  { id: 'islet', label: 'Kourou River Islet (rock + timber + foliage)', dist: 24 },
  { id: 'carbet', label: 'Riverside Carbet Hut (timber_structure)', dist: 18 },
  { id: 'raft', label: 'Amazon River Raft (floating_vessel)', dist: 14 },
  { id: 'pirogue', label: 'Amazon River Pirogue (floating_vessel)', dist: 14 },
  { id: 'waterfall', label: 'Guiana Plateau Waterfall (rock_terrain)', dist: 62 },
  { id: 'gring', label: 'G-Rings (Standard & Upgrade)', dist: 12 },
];

const selected = ref(props.initialModel);
const autoRotate = ref(true);
const wireframe = ref(false);
const showHitboxes = ref(true);
const showTopology = ref(false);
const pomEnabled = ref(true);
const animateParts = ref(true);
const bloomEnabled = ref(true);
const iblEnabled = ref(true);
const ringProximity = ref(0.25);
const aoView = ref('full');
const aoIntensity = ref(1.0);
const aoStats = ref({ verts: 0, bakedVerts: 0, bytes: 0, minAo: 1, meanAo: 1, maxAo: 1, aoMapCount: 0 });
const stats = ref({ meshes: 0, tris: 0 });
const hitboxSummary = ref({ count: 0, badges: [] });
const topologySummary = ref(null);
const enemyPartButtons = ref([]);
const enemyCanAgony = ref(false);
const enemyStatus = ref('INTACT');
const activeDebrisCount = ref(0);
const containerRef = ref(null);

const isEnemySelected = computed(() => ENEMY_MODEL_IDS.has(selected.value));
const isGRingSelected = computed(() => selected.value === 'gring');

let THREE_REF = null;
let enemyDmgMod = null;
let enemyDebrisMod = null;
let enemyDebrisGeos = null;
let debrisMat = null;
let blastCoreGeo = null;
let blastRingGeo = null;

let renderer = null;
let composer = null;
let bloomPass = null;
let studioEnvMap = null;
let ringCollectVfx = null;
let ringTargetPos = null;
let scene = null;
let camera = null;
let controls = null;
let currentRoot = null;
let currentAnim = null;
let currentSyncHitbox = null;
let currentEnemyProxy = null;
let hitboxOverlay = null;
let topologyOverlay = null;
let shipCompound = null;
let reliefUniform = { value: 0.016 };
let viewerLoop = null;
let resizeObs = null;
let textures = null;
let builders = null;
let syncAoUniformsFn = null;

const activeDebris = [];
const activeBlasts = [];
let autoRestoreTimer = 0;

function countGeometry(root) {
  let meshes = 0;
  let tris = 0;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.geometry || !obj.visible) return;
    meshes++;
    const geo = obj.geometry;
    tris += geo.index ? geo.index.count / 3 : (geo.attributes.position?.count || 0) / 3;
  });
  stats.value = { meshes, tris: Math.round(tris) };
}

function applyWireframe(root, enabled) {
  if (!root) return;
  root.traverse((obj) => {
    if (!obj.isMesh || !obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) m.wireframe = enabled;
  });
}

function clearFx() {
  for (let i = activeDebris.length - 1; i >= 0; i--) {
    scene?.remove(activeDebris[i].mesh);
  }
  activeDebris.length = 0;
  for (let i = activeBlasts.length - 1; i >= 0; i--) {
    const b = activeBlasts[i];
    scene?.remove(b.group);
    b.coreMat.dispose();
    b.ringMat?.dispose();
  }
  activeBlasts.length = 0;
  ringCollectVfx?.clear?.();
  activeDebrisCount.value = 0;
  autoRestoreTimer = 0;
}

function triggerGRingPreview(isUpgrade, repairedCount = 0) {
  if (!ringCollectVfx || !THREE_REF) return;
  const rx = isUpgrade ? 4.2 : -4.2;
  if (ringTargetPos) ringTargetPos.set(isUpgrade ? 1.1 : -1.1, 0.35, 3.1);
  ringCollectVfx.trigger(rx, 0, 0, isUpgrade, repairedCount);
}

function spawnBlast(pos, scale = 0.65, withRing = true) {
  if (!THREE_REF || !scene || !blastCoreGeo) return;
  const group = new THREE_REF.Group();
  group.position.copy(pos);
  const coreMat = new THREE_REF.MeshBasicMaterial({
    color: 0xffae33,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  });
  const core = new THREE_REF.Mesh(blastCoreGeo, coreMat);
  core.scale.setScalar(scale);
  group.add(core);
  let ring = null;
  let ringMat = null;
  if (withRing && blastRingGeo) {
    ringMat = new THREE_REF.MeshBasicMaterial({
      color: 0xff6b2b,
      transparent: true,
      opacity: 0.85,
      side: THREE_REF.DoubleSide,
      blending: THREE_REF.AdditiveBlending,
      depthWrite: false,
    });
    ring = new THREE_REF.Mesh(blastRingGeo, ringMat);
    ring.scale.setScalar(scale);
    group.add(ring);
  }
  scene.add(group);
  activeBlasts.push({
    group,
    core,
    coreMat,
    ring,
    ringMat,
    age: 0,
    life: withRing ? 0.45 : 0.24,
    scale,
    withRing,
  });
}

function spawnChunk(geoKey, localAnchor, dir, speed, spin, rotY = 0, rotZ = 0) {
  if (!THREE_REF || !scene || !enemyDebrisGeos?.[geoKey] || !currentEnemyProxy) return;
  const sc = currentEnemyProxy.baseScale || 1;
  const mesh = new THREE_REF.Mesh(enemyDebrisGeos[geoKey], debrisMat);
  mesh.scale.setScalar(sc);
  const pos = new THREE_REF.Vector3(localAnchor[0] * sc, localAnchor[1] * sc, localAnchor[2] * sc)
    .applyQuaternion(currentEnemyProxy.currQuat)
    .add(currentEnemyProxy.currPos);
  mesh.position.copy(pos);
  mesh.quaternion.copy(currentEnemyProxy.currQuat);
  if (rotY || rotZ) {
    const qOff = new THREE_REF.Quaternion().setFromEuler(new THREE_REF.Euler(0, rotY, rotZ, 'YXZ'));
    mesh.quaternion.multiply(qOff);
  }
  scene.add(mesh);
  activeDebris.push({
    mesh,
    vel: new THREE_REF.Vector3(
      dir[0] * speed * 0.45 + (Math.random() - 0.5) * 2.2,
      dir[1] * speed * 0.45 + 1.8 + Math.random() * 2.0,
      dir[2] * speed * 0.45 + (Math.random() - 0.5) * 2.2
    ),
    angVel: new THREE_REF.Vector3(
      (Math.random() - 0.5) * spin,
      (Math.random() - 0.5) * spin,
      (Math.random() - 0.5) * spin
    ),
    age: 0,
    life: 2.4,
    sparkTimer: 0.1,
  });
  activeDebrisCount.value = activeDebris.length;
}

function syncEnemyPartButtons() {
  const proxy = currentEnemyProxy;
  if (!proxy || !enemyDmgMod) {
    enemyPartButtons.value = [];
    enemyCanAgony.value = false;
    enemyStatus.value = 'INTACT';
    return;
  }
  const spec = enemyDmgMod.getEnemyDamageSpec(proxy);
  const mask = proxy.detachedMask || 0;
  enemyPartButtons.value = spec
    ? Object.values(spec.partMap).map((p) => ({
        id: p.id,
        label: PART_LABELS[p.id] || p.id,
        detached: (mask & p.mask) !== 0,
      }))
    : [];
  enemyCanAgony.value = Boolean(spec && !spec.surface && spec.agonySec > 0);
  if (!proxy.mesh.visible) enemyStatus.value = 'DÉFRAGMENTÉ';
  else if (proxy.dying) enemyStatus.value = 'AGONIE EN VRILLE';
  else if (mask !== 0) enemyStatus.value = 'MUTILÉ';
  else enemyStatus.value = 'INTACT';
}

function shearEnemyPart(partId) {
  const proxy = currentEnemyProxy;
  if (!proxy || !enemyDmgMod || !enemyDebrisMod || !proxy.mesh.visible || proxy.dying) return;
  const spec = enemyDmgMod.getEnemyDamageSpec(proxy);
  const part = spec?.partMap?.[partId];
  if (!part || (proxy.detachedMask & part.mask) !== 0) return;
  proxy.hp = Math.max(1, proxy.hp - part.threshold);
  const sheared = enemyDmgMod.applyEnemyPartHit(proxy, partId, part.threshold + 1);
  enemyDebrisMod.syncEnemyDamageVisuals(proxy);
  for (let i = 0; i < sheared.length; i++) {
    const p = sheared[i];
    const sx = p.side || (i % 2 === 0 ? -1 : 1);
    spawnChunk(p.geoKey, p.anchor, [sx * 0.9, 0.55, 0.25], 13, 8.0, p.rotY, p.rotZ);
    spawnBlast(
      new THREE_REF.Vector3(p.anchor[0], p.anchor[1], p.anchor[2])
        .multiplyScalar(proxy.baseScale || 1)
        .add(proxy.currPos),
      0.42,
      i === 0
    );
  }
  if (hitboxOverlay && currentSyncHitbox) hitboxSummary.value = currentSyncHitbox();
  syncEnemyPartButtons();
}

function triggerEnemyShatter() {
  const proxy = currentEnemyProxy;
  if (!proxy || !enemyDmgMod || !proxy.mesh.visible) return;
  const chunks = enemyDmgMod.collectEnemyDeathChunks(proxy, 8);
  for (let i = 0; i < chunks.length; i++) {
    const ch = chunks[i];
    spawnChunk(ch.geoKey, ch.anchor, ch.dir, ch.speed, ch.spin, ch.rotY, ch.rotZ);
  }
  spawnBlast(proxy.currPos, proxy.kind === 'frigate' ? 1.8 : 1.05, true);
  proxy.dying = false;
  proxy.mesh.visible = false;
  autoRestoreTimer = 2.6;
  if (hitboxOverlay) hitboxSummary.value = hitboxOverlay.clear();
  syncEnemyPartButtons();
}

function triggerEnemyAgony() {
  const proxy = currentEnemyProxy;
  if (!proxy || !enemyDmgMod || !enemyDebrisMod || !proxy.mesh.visible || proxy.dying) return;
  if (!enemyCanAgony.value) {
    triggerEnemyShatter();
    return;
  }
  enemyDmgMod.beginEnemyAgony(proxy, 1);
  proxy.agonyDur = Math.max(0.75, proxy.agonyDur * 1.45);
  proxy.agonyTimer = proxy.agonyDur;
  enemyDebrisMod.syncEnemyDamageVisuals(proxy);
  spawnBlast(proxy.currPos, 0.6, true);
  syncEnemyPartButtons();
}

function resetEnemyModel() {
  const proxy = currentEnemyProxy;
  if (!proxy || !enemyDmgMod || !enemyDebrisMod) return;
  clearFx();
  enemyDmgMod.resetEnemyDamageState(proxy, proxy.maxHp || 60);
  proxy.hp = proxy.maxHp || 60;
  proxy.currPos.set(0, 0, 0);
  proxy.currQuat.identity();
  proxy.mesh.position.set(0, 0, 0);
  proxy.mesh.quaternion.identity();
  proxy.mesh.visible = true;
  enemyDebrisMod.syncEnemyDamageVisuals(proxy);
  if (hitboxOverlay && currentSyncHitbox) hitboxSummary.value = currentSyncHitbox();
  syncEnemyPartButtons();
}

function loadModel(id) {
  if (!scene || !builders) return;
  clearFx();
  if (currentRoot) {
    scene.remove(currentRoot);
    currentRoot = null;
    currentAnim = null;
    currentSyncHitbox = null;
    currentEnemyProxy = null;
  }
  const entry = models.find((m) => m.id === id) || models[0];
  const built = builders.build(entry.id);
  currentRoot = built.root;
  currentAnim = built.step || null;
  currentSyncHitbox = built.syncHitbox || null;
  currentEnemyProxy = built.enemyProxy || null;
  scene.add(currentRoot);
  applyWireframe(currentRoot, wireframe.value);
  countGeometry(currentRoot);
  aoStats.value = computeGeometryAoStats(currentRoot);
  if (hitboxOverlay) {
    hitboxOverlay.group.visible = showHitboxes.value;
    hitboxSummary.value = currentSyncHitbox ? currentSyncHitbox() : hitboxOverlay.clear();
  }
  syncTopologyOverlay();
  syncEnemyPartButtons();

  const d = entry.dist;
  camera.position.set(d * 0.72, d * 0.38, d * 0.72);
  controls.target.set(0, 0, 0);
  controls.update();
}

function syncTopologyOverlay() {
  if (!topologyOverlay) return;
  topologyOverlay.group.visible = showTopology.value;
  topologySummary.value =
    showTopology.value && currentRoot ? topologyOverlay.sync(currentRoot) : topologyOverlay.clear();
}

watch(selected, (id) => loadModel(id));
watch(wireframe, (v) => applyWireframe(currentRoot, v));
watch(showHitboxes, (v) => {
  if (hitboxOverlay) hitboxOverlay.group.visible = v;
});
watch(showTopology, () => syncTopologyOverlay());
watch(pomEnabled, (v) => {
  reliefUniform.value = v ? 0.016 : 0.0;
});
watch(autoRotate, (v) => {
  if (controls) controls.autoRotate = v;
});
watch(bloomEnabled, (v) => {
  if (bloomPass) bloomPass.enabled = v;
});
watch(iblEnabled, (v) => {
  if (scene) scene.environment = v ? studioEnvMap : null;
});

onMounted(async () => {
  const el = containerRef.value;
  if (!el) return;

  const [
    THREE,
    { OrbitControls },
    { EffectComposer },
    { RenderPass },
    { UnrealBloomPass },
    { OutputPass },
    {
      buildTextures,
      hydrateBakedAoAtlases,
      hydrateS1EnemyBakedAoAtlases,
      hydrateS2EnemyBakedAoAtlases,
      hydrateS3EnemyBakedAoAtlases,
    },
    { createMaterialLibrary, syncAoUniforms },
    { createRingCollectVfx },
    { createArwingRig },
    enemies,
    amazonEnemies,
    enemyDebris,
    enemyDmg,
    scenery,
    canyonScenery,
    jungleScenery,
    { createIronBastionBoss },
    { createCanyonGoliathBoss },
    { createAmazonBoaBoss, stepBoaKinematics },
  ] = await Promise.all([
    import('../utils/viewerSharedDeps.js').then((m) => m.THREE),
    import('three/addons/controls/OrbitControls.js'),
    import('three/addons/postprocessing/EffectComposer.js'),
    import('three/addons/postprocessing/RenderPass.js'),
    import('three/addons/postprocessing/UnrealBloomPass.js'),
    import('three/addons/postprocessing/OutputPass.js'),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/graphics/materials.js'),
    import('../../../../src/graphics/ringCollectVfx.js'),
    import('../../../../src/entities/ArwingRig.js'),
    import('../../../../src/entities/enemies.js'),
    import('../../../../src/entities/amazonEnemies.js'),
    import('../../../../src/entities/enemyDebris.js'),
    import('../../../../src/gameplay/enemyDamage.js'),
    import('../../../../src/entities/scenery.js'),
    import('../../../../src/entities/canyonScenery.js'),
    import('../../../../src/entities/jungleScenery.js'),
    import('../../../../src/entities/IronBastionBoss.js'),
    import('../../../../src/entities/CanyonGoliathBoss.js'),
    import('../../../../src/entities/AmazonBoaBoss.js'),
  ]);

  THREE_REF = THREE;
  syncAoUniformsFn = syncAoUniforms;
  enemyDmgMod = enemyDmg;
  enemyDebrisMod = enemyDebris;
  enemyDebrisGeos = enemyDebris.createEnemyDebrisGeometries();
  debrisMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.42, metalness: 0.34 });
  blastCoreGeo = new THREE.IcosahedronGeometry(0.65, 1);
  blastRingGeo = new THREE.RingGeometry(0.6, 1.05, 20);

  textures = buildTextures();
  const materials = createMaterialLibrary(textures, reliefUniform);
  hydrateBakedAoAtlases(textures, materials, {
    urls: {
      s1_world: new URL('../../../../assets/ao/s1_world_ao.webp', import.meta.url).href,
      s2_world: new URL('../../../../assets/ao/s2_world_ao.webp', import.meta.url).href,
      s2_compact: new URL('../../../../assets/ao/s2_compact_ao.webp', import.meta.url).href,
      s3_world: new URL('../../../../assets/ao/s3_world_ao.webp', import.meta.url).href,
      s3_riverside_carbet: new URL('../../../../assets/ao/s3_riverside_carbet_ao.webp', import.meta.url).href,
      s3_boss_amazon_boa: new URL('../../../../assets/ao/s3_boss_amazon_boa_ao.webp', import.meta.url).href,
      s3_flooded_snags: new URL('../../../../assets/ao/s3_flooded_snags_ao.webp', import.meta.url).href,
      s3_river_raft: new URL('../../../../assets/ao/s3_river_raft_ao.webp', import.meta.url).href,
    },
  });
  hydrateS1EnemyBakedAoAtlases(textures, enemies.getS1EnemyBakedAoMaterials(textures), {
    urls: {
      s1_enemies: new URL('../../../../assets/ao/s1_enemies_ao.webp', import.meta.url).href,
    },
  });
  hydrateS2EnemyBakedAoAtlases(textures, enemies.getS2EnemyBakedAoMaterials(textures), {
    urls: {
      s2_compact: new URL('../../../../assets/ao/s2_compact_ao.webp', import.meta.url).href,
    },
  });
  hydrateS3EnemyBakedAoAtlases(textures, amazonEnemies.getS3EnemyBakedAoMaterials(textures), {
    urls: {
      s3_enemies: new URL('../../../../assets/ao/s3_enemies_ao.webp', import.meta.url).href,
    },
  });
  hitboxOverlay = createPhysicsHitboxOverlay(THREE);
  topologyOverlay = createModelTopologyOverlay(THREE);
  shipCompound = hitboxOverlay.createShipCompoundObb();

  const makeEnemyEntry = (kind, root, variant = 0) => {
    const proxy = {
      kind,
      variant,
      poolIdx: 0,
      baseScale: root.scale.x || 1,
      mesh: root,
      hp: 80,
      maxHp: 80,
      currPos: root.position,
      currQuat: root.quaternion,
      wingFlap: 0,
      spiderLift: 0,
    };
    enemyDmg.resetEnemyDamageState(proxy, 80);
    const anim = root.userData?.anim;
    const step = anim
      ? (t) => {
          if (!root.visible) return;
          if (anim.type === 'bird') {
            const flap = Math.sin(t * 5.2) * 0.48;
            anim.wingL.rotation.z = -flap;
            anim.wingR.rotation.z = flap;
            proxy.wingFlap = flap;
          } else if (anim.type === 'caiman') {
            anim.jawPivot.rotation.x = -(0.14 + Math.max(0, Math.sin(t * 4.0)) * 0.38);
          } else if (anim.type === 'spider') {
            anim.coreSpinner.rotation.y = t * 3.2;
            const lift = Math.max(0, Math.sin(t * 2.4)) * (proxy.jumpHeightMul ?? 1);
            anim.legsPivot.position.y = lift * -0.26;
            anim.legsPivot.rotation.x = lift * 0.24;
            proxy.spiderLift = lift;
          } else if (anim.type === 'gunship') {
            anim.rotorL.rotation.z = t * 14.0;
            anim.rotorR.rotation.z = -t * 14.0;
          }
        }
      : null;
    return {
      root,
      step,
      enemyProxy: proxy,
      syncHitbox: () => (root.visible ? hitboxOverlay.syncEnemy(proxy) : hitboxOverlay.clear()),
    };
  };
  const makeObstacleEntry = (kind, root, step = null) => ({
    root,
    step,
    syncHitbox: () => hitboxOverlay.syncObstacle({ kind, mesh: root }),
  });

  builders = {
    build(id) {
      if (id === 'arwing') {
        const rig = createArwingRig(textures);
        return {
          root: rig.shipRoot,
          step(t) {
            const sway = Math.sin(t * 2.2) * 0.32;
            rig.ailerons[0].rotation.x = sway;
            rig.ailerons[1].rotation.x = -sway;
            rig.rudders[0].rotation.y = sway * 0.7;
            rig.rudders[1].rotation.y = sway * 0.7;
            const pulse = 1 + Math.sin(t * 38) * 0.1;
            rig.plumeGroup.scale.set(1.05, 1.05, 1.2 * pulse);
          },
          syncHitbox: () =>
            hitboxOverlay.syncShip(
              shipCompound,
              rig.shipRoot.position,
              rig.attitudePivot.quaternion,
              rig.rollSpinPivot.quaternion,
              false,
              rig.shipRoot.scale.x
            ),
        };
      }
      if (id === 'xfoil') return makeEnemyEntry('xfoil', enemies.createXFoilMesh(textures));
      if (id === 'frigate') return makeEnemyEntry('frigate', enemies.createFrigateMesh(textures));
      if (id === 'skimmer') return makeEnemyEntry('skimmer', enemies.createHydroSkimmerMesh(textures));
      if (id === 'interceptor') return makeEnemyEntry('interceptor', enemies.createInterceptorMesh(textures));
      if (id === 'crawler') return makeEnemyEntry('crawler', enemies.createCrawlerMesh(textures));
      if (id === 'gunship') return makeEnemyEntry('gunship', enemies.createGunshipMesh(textures));
      if (id === 'wasp') return makeEnemyEntry('wasp', enemies.createWaspMesh(textures, 0), 0);
      if (id === 'wasp_macaw') return makeEnemyEntry('wasp', enemies.createWaspMesh(textures, 1), 1);
      if (id === 'piranha') return makeEnemyEntry('piranha', enemies.createPiranhaMesh(textures));
      if (id === 'cayman') return makeEnemyEntry('cayman', enemies.createCaymanMesh(textures));
      if (id === 'bastion') {
        const b = createIronBastionBoss(materials);
        b.root.visible = true;
        b.root.position.set(0, -6, 0);
        b.root.rotation.y = 0;
        return {
          root: b.root,
          step(t) {
            for (const g of b.shieldGens) {
              g.rotor.rotation.y = t * 2.4;
              g.rotor.rotation.x = t * 1.3;
            }
          },
          syncHitbox: () => hitboxOverlay.syncBoss(b),
        };
      }
      if (id === 'goliath') {
        const g = createCanyonGoliathBoss(materials);
        g.root.visible = true;
        g.root.position.set(0, 0, 0);
        g.carrierHull.position.set(0, 0, 0);
        g.coreSphere.visible = true;
        g.beamChargeOrb.visible = true;
        return {
          root: g.root,
          step(t) {
            for (let i = 0; i < g.shieldGens.length; i++) {
              g.shieldGens[i].rotor.rotation.y = t * 2.6;
              g.shieldGens[i].rotor.rotation.x = t * 1.4;
            }
            g.coreSphere.rotation.y = t * 2.2;
            const s = 0.85 + Math.sin(t * 6) * 0.25;
            g.beamChargeOrb.scale.setScalar(s);
          },
          syncHitbox: () => hitboxOverlay.syncBoss(g),
        };
      }
      if (id === 'boa') {
        const boa = createAmazonBoaBoss(materials);
        boa.root.visible = true;
        boa.root.position.set(0, -8, 12);
        boa.coreSphere.visible = true;
        boa.beamChargeOrb.visible = true;
        return {
          root: boa.root,
          step(t) {
            stepBoaKinematics(boa, t, null);
            for (let i = 0; i < boa.shieldGens.length; i++) {
              boa.shieldGens[i].rotor.rotation.y = t * 2.6;
              boa.shieldGens[i].rotor.rotation.x = t * 1.4;
            }
            boa.coreSphere.rotation.y = t * 2.2;
          },
          syncHitbox: () => hitboxOverlay.syncBoss(boa),
        };
      }
      if (id === 'oilrig') {
        const rig = scenery.createOffshoreOilRig(materials);
        rig.position.set(0, -10, 0);
        return makeObstacleEntry('oilrig', rig, (t) => {
          const ud = rig.userData;
          const flick = 0.85 + Math.sin(t * 25) * 0.22;
          ud.flareFlame.scale.set(0.9 + flick * 0.2, flick * 1.18, 0.9 + flick * 0.2);
          ud.strobe.visible = Math.sin(t * 4.5) > 0;
          for (let i = 0; i < ud.puffs.length; i++) {
            const cyc = (t * 0.45 + i * 0.25) % 1;
            ud.puffs[i].position.set(cyc * 3.8, cyc * 9.0, 0);
            ud.puffs[i].scale.setScalar(0.8 + cyc * 1.4);
          }
        });
      }
      if (id === 'radar') {
        const rad = scenery.createRadarBastion(materials);
        rad.position.set(0, -8, 0);
        return makeObstacleEntry('bastion', rad, (t) => {
          rad.userData.radarDish.rotation.y = t * 1.5;
        });
      }
      if (id === 'seastack') {
        const st = scenery.createSeaStack(materials, true);
        st.position.set(0, -8, 0);
        return makeObstacleEntry('seastack', st);
      }
      if (id === 'bridge') {
        const br = canyonScenery.createCanyonBridge(materials);
        br.position.set(0, -8, 0);
        return makeObstacleEntry('bridge', br);
      }
      if (id === 'butte') {
        const bt = canyonScenery.createDesertButte(materials, true);
        bt.position.set(0, -10, 0);
        return makeObstacleEntry('butte', bt);
      }
      if (id === 'boulder') {
        const bd = canyonScenery.createRiverBoulder(materials);
        bd.position.set(0, -1, 0);
        return makeObstacleEntry('boulder', bd);
      }
      if (id === 'junglearch') {
        const ar = jungleScenery.createJungleArch(materials);
        ar.position.set(0, -8, 0);
        return makeObstacleEntry('junglearch', ar);
      }
      if (id === 'junglebank') {
        const bk = jungleScenery.createJungleBank(materials, 0);
        bk.position.set(0, -8, 0);
        return { root: bk };
      }
      if (id === 'snag') {
        const sn = jungleScenery.createFloodedSnags(materials, 1);
        sn.position.set(0, -6, 0);
        return makeObstacleEntry('snag', sn);
      }
      if (id === 'islet') {
        const isl = jungleScenery.createJungleIslet(materials, 0);
        isl.position.set(0, -4, 0);
        return makeObstacleEntry('islet', isl);
      }
      if (id === 'carbet') {
        const cb = jungleScenery.createRiversideCarbet(materials, 0);
        cb.position.set(0, -2, 0);
        return makeObstacleEntry('carbet', cb);
      }
      if (id === 'raft') {
        const rf = jungleScenery.createRiverRaft(materials, 0);
        rf.position.set(0, -1, 0);
        return makeObstacleEntry('raft', rf);
      }
      if (id === 'pirogue') {
        const pr = jungleScenery.createRiverRaft(materials, 1);
        pr.position.set(0, -1, 0);
        return makeObstacleEntry('raft', pr);
      }
      if (id === 'waterfall') {
        const wf = jungleScenery.createBossWaterfallBackdrop(materials);
        wf.visible = true;
        wf.position.set(0, -14, 0);
        return makeObstacleEntry('waterfall', wf, (t) => {
          if (wf.userData.waterfallMat) wf.userData.waterfallMat.uniforms.uTime.value = t;
        });
      }
      const grp = new THREE.Group();
      const rStd = scenery.createGRing(false);
      rStd.position.x = -4.2;
      const rUpg = scenery.createGRing(true);
      rUpg.position.x = 4.2;
      grp.add(rStd, rUpg);
      return {
        root: grp,
        step(t) {
          const p = ringProximity.value;
          scenery.updateGRingAnimations(t);
          rStd.userData.setProximity(p);
          rUpg.userData.setProximity(p);
          const spin = 1.1 + p * 3.0;
          rStd.rotation.z = t * spin;
          rUpg.rotation.z = -t * spin;
        },
        syncHitbox: () =>
          hitboxOverlay.syncGRings([
            [-4.2, 0, 0],
            [4.2, 0, 0],
          ]),
      };
    },
  };

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x091220);
  const grid = new THREE.GridHelper(48, 24, 0x264b73, 0x162942);
  grid.position.y = -2.2;
  scene.add(grid);
  scene.add(hitboxOverlay.group);
  scene.add(topologyOverlay.group);

  createLabStudioLights(THREE, scene);

  const w = el.clientWidth || 640;
  const h = props.height;
  camera = new THREE.PerspectiveCamera(45, w / h, 0.2, 300);

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  el.appendChild(renderer.domElement);

  studioEnvMap = createLabStudioEnvironment(THREE, renderer);
  scene.environment = iblEnabled.value ? studioEnvMap : null;

  ringCollectVfx = createRingCollectVfx(scene);
  ringTargetPos = new THREE.Vector3(0, 0.35, 3.1);

  const rt = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: 4 });
  composer = new EffectComposer(renderer, rt);
  composer.addPass(new RenderPass(scene, camera));
  bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.26, 0.36, 1.18);
  bloomPass.enabled = bloomEnabled.value;
  composer.addPass(bloomPass);
  composer.addPass(new OutputPass());

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.autoRotate = autoRotate.value;
  controls.autoRotateSpeed = 1.4;

  loadModel(selected.value);

  resizeObs = new ResizeObserver(() => {
    if (!renderer || !camera || !el) return;
    const nw = el.clientWidth || 640;
    camera.aspect = nw / h;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, h);
    composer?.setSize(nw, h);
    bloomPass?.setSize(nw, h);
  });
  resizeObs.observe(el);

  const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _qStep = new THREE.Quaternion();
  let lastNow = performance.now();
  const t0 = lastNow;
  const tick = (now) => {
    const dt = Math.min(Math.max(0.001, (now - lastNow) * 0.001), 0.05);
    lastNow = now;

    if (autoRestoreTimer > 0) {
      autoRestoreTimer = Math.max(0, autoRestoreTimer - dt);
      if (autoRestoreTimer <= 0 && currentEnemyProxy) resetEnemyModel();
    }

    if (currentEnemyProxy?.dying) {
      const p = currentEnemyProxy;
      const res = enemyDmg.stepEnemyAgony(p, dt, -2.2);
      // Keep agony spin centered in viewer frame while pitching & rolling dramatically
      p.currPos.set(Math.sin(p.agonyRoll * 0.7) * 0.45, Math.max(-0.8, p.currPos.y * 0.25), 0);
      _euler.set(p.agonyPitch, 0, p.agonyRoll, 'YXZ');
      p.currQuat.setFromEuler(_euler);
      if (res.spark) spawnBlast(p.currPos, 0.32, false);
      if (res.midShed) {
        const shed = enemyDmg.shedOneAgonyPart(p);
        enemyDebris.syncEnemyDamageVisuals(p);
        for (let i = 0; i < shed.length; i++) {
          const sp = shed[i];
          spawnChunk(sp.geoKey, sp.anchor, [sp.side || 1, 0.6, 0.2], 12, 8.0, sp.rotY, sp.rotZ);
        }
        syncEnemyPartButtons();
      }
      if (res.detonate) triggerEnemyShatter();
    } else if (animateParts.value && currentAnim) {
      currentAnim((now - t0) * 0.001);
      if (showHitboxes.value && currentSyncHitbox) currentSyncHitbox();
    }

    for (let i = activeDebris.length - 1; i >= 0; i--) {
      const d = activeDebris[i];
      d.age += dt;
      d.vel.y -= 9.5 * dt;
      d.mesh.position.addScaledVector(d.vel, dt);
      if (d.mesh.position.y < -2.0) {
        d.mesh.position.y = -2.0;
        d.vel.y = Math.abs(d.vel.y) * 0.35;
        d.vel.x *= 0.78;
        d.vel.z *= 0.78;
      }
      _euler.set(d.angVel.x * dt, d.angVel.y * dt, d.angVel.z * dt, 'YXZ');
      _qStep.setFromEuler(_euler);
      d.mesh.quaternion.multiply(_qStep).normalize();
      d.sparkTimer -= dt;
      if (d.sparkTimer <= 0 && d.age < 1.1) {
        d.sparkTimer = 0.18;
        spawnBlast(d.mesh.position, 0.18, false);
      }
      if (d.age >= d.life) {
        scene.remove(d.mesh);
        activeDebris.splice(i, 1);
        activeDebrisCount.value = activeDebris.length;
      }
    }

    for (let i = activeBlasts.length - 1; i >= 0; i--) {
      const b = activeBlasts[i];
      b.age += dt;
      const u = Math.min(1, b.age / b.life);
      b.core.scale.setScalar(b.scale * (0.6 + u * 1.4));
      b.coreMat.opacity = (1 - u) * 0.95;
      if (b.withRing && b.ring) {
        b.ring.lookAt(camera.position);
        b.ring.scale.setScalar(b.scale * (0.8 + u * 3.0));
        b.ringMat.opacity = (1 - u) * 0.8;
      }
      if (u >= 1) {
        scene.remove(b.group);
        b.coreMat.dispose();
        b.ringMat?.dispose();
        activeBlasts.splice(i, 1);
      }
    }

    ringCollectVfx?.update?.(dt, ringTargetPos);
    controls.update();
    syncAoUniformsFn?.(
      { aoMode: aoView.value === 'off' ? 0 : 2, aoIntensity: aoIntensity.value },
      aoView.value === 'debug'
    );
    if (composer) composer.render();
    else renderer.render(scene, camera);
  };
  viewerLoop = startViewportLoop(el, tick);
});

onBeforeUnmount(() => {
  syncAoUniformsFn?.({ aoMode: 2, aoIntensity: 1.0 }, false);
  clearFx();
  ringCollectVfx?.dispose?.();
  ringCollectVfx = null;
  composer?.dispose?.();
  composer = null;
  bloomPass = null;
  if (scene) scene.environment = studioEnvMap;
  studioEnvMap = null;
  if (enemyDebrisGeos) Object.values(enemyDebrisGeos).forEach((g) => g.dispose());
  debrisMat?.dispose();
  blastCoreGeo?.dispose();
  blastRingGeo?.dispose();
  hitboxOverlay?.dispose();
  topologyOverlay?.dispose();
  disposeThreeViewer({ loop: viewerLoop, resizeObserver: resizeObs, controls, scene, textures, renderer });
});
</script>

<template>
  <div class="three-viewer-card">
    <div class="three-viewer-toolbar">
      <select v-model="selected" class="tv-select" aria-label="Modèle 3D">
        <option v-for="m in models" :key="m.id" :value="m.id">{{ m.label }}</option>
      </select>
      <label class="tv-check"><input v-model="showHitboxes" type="checkbox" /> Hitboxes Physique</label>
      <label class="tv-check"><input v-model="showTopology" type="checkbox" /> Inspection Topologique</label>
      <label class="tv-check"><input v-model="autoRotate" type="checkbox" /> Rotation</label>
      <label class="tv-check"><input v-model="animateParts" type="checkbox" /> Animation</label>
      <label class="tv-check"><input v-model="pomEnabled" type="checkbox" /> Relief POM</label>
      <label class="tv-check"><input v-model="iblEnabled" type="checkbox" /> IBL Studio</label>
      <label class="tv-check"><input v-model="bloomEnabled" type="checkbox" /> Bloom HDR</label>
      <label class="tv-check"><input v-model="wireframe" type="checkbox" /> Wireframe</label>
      <span class="tv-stats">{{ stats.meshes }} draw calls &middot; {{ stats.tris }} tris</span>
    </div>
    <div class="tv-ao-bar">
      <span class="tv-ao-lbl">Ambient Occlusion :</span>
      <button class="tv-btn" :class="{ isActive: aoView === 'full' }" @click="aoView = 'full'">Full (PBR)</button>
      <button class="tv-btn" :class="{ isActive: aoView === 'off' }" @click="aoView = 'off'">Off</button>
      <button class="tv-btn tv-btn-ao-dbg" :class="{ isActive: aoView === 'debug' }" @click="aoView = 'debug'">
        Carte AO (Debug)
      </button>
      <label class="tv-ao-slider">
        <span
          >Intensité <strong>{{ aoIntensity.toFixed(2) }}</strong></span
        >
        <input v-model.number="aoIntensity" type="range" min="0" max="1.5" step="0.05" />
      </label>
      <span v-if="aoStats.bakedVerts > 0" class="tv-ao-chip">
        aAoOcc : min {{ aoStats.minAo.toFixed(2) }} · moy {{ aoStats.meanAo.toFixed(2) }} · max
        {{ aoStats.maxAo.toFixed(2) }} ({{ aoStats.bakedVerts }} v · {{ (aoStats.bytes / 1024).toFixed(1) }} Ko ·
        {{ aoStats.aoMapCount }} aoMaps)
      </span>
      <span v-else class="tv-ao-chip"> {{ aoStats.aoMapCount }} aoMap · sans attribut aAoOcc (fallback 1.0) </span>
    </div>
    <div v-if="isEnemySelected" class="tv-destruct-bar">
      <span class="tv-destruct-status" :class="{ isCrit: enemyStatus !== 'INTACT' }">{{ enemyStatus }}</span>
      <button
        v-for="p in enemyPartButtons"
        :key="p.id"
        class="tv-btn"
        :class="{ isLost: p.detached }"
        :disabled="p.detached"
        @click="shearEnemyPart(p.id)"
      >
        {{ p.label }} {{ p.detached ? '✗' : '✂' }}
      </button>
      <button v-if="enemyCanAgony" class="tv-btn tv-btn-agony" @click="triggerEnemyAgony">
        Agonie en vrille → Éclatement
      </button>
      <button class="tv-btn tv-btn-shatter" @click="triggerEnemyShatter">Défragmentation 3D</button>
      <button class="tv-btn" @click="resetEnemyModel">Reset 100%</button>
      <span class="tv-debris-chip">Fragments actifs : {{ activeDebrisCount }}</span>
    </div>
    <div v-if="isGRingSelected" class="tv-destruct-bar">
      <span class="tv-ao-lbl">Champ Magnétique G-Ring :</span>
      <label class="tv-ao-slider">
        <span
          >Proximité Vaisseau <strong>{{ Math.round(ringProximity * 100) }}%</strong></span
        >
        <input v-model.number="ringProximity" type="range" min="0" max="1" step="0.05" />
      </label>
      <button class="tv-btn" @click="triggerGRingPreview(false, 0)">Activer Or (Standard)</button>
      <button class="tv-btn" @click="triggerGRingPreview(false, 1)">Activer Or + Réparation Aile</button>
      <button class="tv-btn" @click="triggerGRingPreview(true, 0)">Activer Cyan (Upgrade)</button>
    </div>
    <div v-if="showHitboxes && hitboxSummary.count > 0" class="tv-hitbox-legend">
      <span class="tv-hb-count">SSOT Physique : {{ hitboxSummary.count }} volumes</span>
      <span v-for="b in hitboxSummary.badges" :key="b.label" class="tv-hb-badge">
        <i class="tv-hb-dot" :style="{ background: b.color }"></i>{{ b.label }}
      </span>
    </div>
    <div v-if="showTopology && topologySummary" class="tv-topo-legend">
      <span class="tv-topo-status" :class="`is-${topologySummary.statusKind}`">{{
        topologySummary.statusLabel
      }}</span>
      <span class="tv-hb-badge">
        <i class="tv-hb-dot" :style="{ background: TOPOLOGY_COLORS.boundary }"></i>Bords ∂M :
        {{ topologySummary.boundaryEdges }} ({{ topologySummary.boundaryLoops }} boucles)
      </span>
      <span class="tv-hb-badge">
        <i class="tv-hb-dot" :style="{ background: TOPOLOGY_COLORS.nonManifold }"></i>Non-manifold :
        {{ topologySummary.nonManifoldEdges }} · Pinch : {{ topologySummary.pinchVertices }}
      </span>
      <span class="tv-hb-badge">
        <i class="tv-hb-dot" :style="{ background: TOPOLOGY_COLORS.winding }"></i>Winding :
        {{ topologySummary.windingConflicts }}
      </span>
      <span class="tv-hb-badge">
        <i class="tv-hb-dot" :style="{ background: TOPOLOGY_COLORS.selfIntersect }"></i>Auto-intersections :
        {{ topologySummary.selfIntersectingPairs }} ({{ topologySummary.selfIntersectingTris }} tris)
      </span>
      <span class="tv-topo-meta">
        Coques : {{ topologySummary.shells
        }}<template v-if="topologySummary.skippedSheets > 0">
          · {{ topologySummary.skippedSheets }} sheets VFX ignorés</template
        >
        · {{ topologySummary.computeMs }} ms
      </span>
    </div>
    <div ref="containerRef" class="three-viewer-canvas" :style="{ height: height + 'px' }"></div>
  </div>
</template>

<style scoped>
.three-viewer-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  overflow: hidden;
  margin: 16px 0;
  background: #0b1422;
}
.three-viewer-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 13px;
}
.tv-destruct-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 14px;
  background: rgba(14, 24, 42, 0.96);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
  font-size: 12px;
}
.tv-ao-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 7px 14px;
  background: rgba(10, 19, 34, 0.96);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
  font-size: 12px;
  color: #cbd5e1;
}
.tv-ao-lbl {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: #93c5fd;
}
.tv-ao-slider {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.tv-ao-slider input[type='range'] {
  width: 84px;
  accent-color: #38bdf8;
}
.tv-btn.isActive {
  background: #2563eb;
  border-color: #60a5fa;
  color: #fff;
}
.tv-btn-ao-dbg {
  border-color: rgba(168, 85, 247, 0.6);
  color: #e9d5ff;
}
.tv-btn-ao-dbg.isActive {
  background: #7e22ce;
  border-color: #c084fc;
}
.tv-ao-chip {
  margin-left: auto;
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  color: #7dd3fc;
}
.tv-destruct-status {
  font-family: var(--vp-font-family-mono);
  font-weight: 700;
  color: #38f8c4;
  padding: 2px 8px;
  border-radius: 4px;
  background: rgba(56, 248, 196, 0.12);
}
.tv-destruct-status.isCrit {
  color: #ffbe4d;
  background: rgba(255, 190, 77, 0.16);
}
.tv-btn {
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(30, 41, 59, 0.8);
  color: #e2e8f0;
  cursor: pointer;
  font-size: 12px;
}
.tv-btn:hover:not(:disabled) {
  border-color: #38bdf8;
  color: #fff;
}
.tv-btn.isLost {
  opacity: 0.45;
  text-decoration: line-through;
  cursor: not-allowed;
}
.tv-btn-agony {
  border-color: rgba(251, 146, 60, 0.65);
  color: #fed7aa;
}
.tv-btn-shatter {
  border-color: rgba(244, 63, 94, 0.7);
  color: #fecdd3;
}
.tv-debris-chip {
  margin-left: auto;
  font-family: var(--vp-font-family-mono);
  color: #93c5fd;
}
.tv-select {
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}
.tv-check {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  cursor: pointer;
}
.tv-stats {
  margin-left: auto;
  font-family: var(--vp-font-family-mono);
  font-size: 12px;
  color: var(--vp-c-text-2);
}
.tv-hitbox-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 6px 14px;
  background: rgba(9, 17, 30, 0.94);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
  font-size: 12px;
  color: #cbd5e1;
}
.tv-hb-count {
  font-family: var(--vp-font-family-mono);
  font-weight: 600;
  color: #38f8c4;
}
.tv-hb-badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 1px 8px;
  border-radius: 999px;
  background: rgba(30, 41, 59, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.2);
}
.tv-hb-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 999px;
}
.tv-topo-legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 6px 14px;
  background: rgba(12, 16, 30, 0.96);
  border-bottom: 1px solid rgba(168, 85, 247, 0.28);
  font-size: 12px;
  color: #cbd5e1;
}
.tv-topo-status {
  font-family: var(--vp-font-family-mono);
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 4px;
}
.tv-topo-status.is-ok {
  color: #38f8c4;
  background: rgba(56, 248, 196, 0.14);
}
.tv-topo-status.is-warn {
  color: #d8b4fe;
  background: rgba(168, 85, 247, 0.22);
}
.tv-topo-status.is-fail {
  color: #ff6b81;
  background: rgba(255, 45, 85, 0.2);
}
.tv-topo-meta {
  margin-left: auto;
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  color: #94a3b8;
}
.three-viewer-canvas {
  width: 100%;
  cursor: grab;
}
.three-viewer-canvas:active {
  cursor: grabbing;
}
</style>
