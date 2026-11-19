import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { loadSettings, shouldEnableShadows } from './core/settings.js';
import { isCoarsePointer } from './core/device.js';
import { createOutbox } from './core/outbox.js';
import { createGameLoop } from './app/loop.js';
import { createOutboxConsumer } from './app/outboxConsumer.js';
import { createDebugApi } from './app/debugApi.js';
import { SoundEngine } from './audio/SoundEngine.js';
import { buildTextures, applyTextureAnisotropy } from './graphics/textures.js';
import { createMaterialLibrary } from './graphics/materials.js';
import { createEnvironment } from './graphics/environment.js';
import { createPostFX } from './graphics/postfx.js';
import { createArwingRig } from './entities/ArwingRig.js';
import { createWorldArenas } from './entities/worldArenas.js';
import { spawnCorridorScenery, createSpeedLines } from './entities/scenery.js';
import { spawnCanyonScenery } from './entities/canyonScenery.js';
import { spawnJungleScenery } from './entities/jungleScenery.js';
import { createIronBastionBoss } from './entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from './entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from './entities/AmazonBoaBoss.js';
import { createGameState } from './gameplay/state.js';
import { createPhotoController } from './gameplay/photoMode.js';
import { createSimulation } from './gameplay/physics.js';
import { bindInputHandlers } from './input/keyboardMouse.js';
import { createComms } from './ui/comms.js';
import { initSettingsAndProfiler } from './ui/settingsPanel.js';
import { createHudController } from './ui/hud.js';
import { createMobileShell } from './ui/mobileShell.js';
import { fitCanvasToViewport, bindViewportEvents } from './ui/viewport.js';
import { createHaptics } from './input/haptics.js';
import { createTouchControls } from './input/touchControls.js';
import { createGamepadController } from './input/gamepad.js';

const settings = loadSettings();
const sound = new SoundEngine(settings);
const comms = createComms(sound);
const haptics = createHaptics(settings);

const renderer = new THREE.WebGLRenderer({
  antialias: false,
  powerPreference: 'high-performance',
});
renderer.info.autoReset = false;
renderer.setPixelRatio(1);
// updateStyle = false: three.js must never pin the canvas to a stale pixel size (breaks rotation / resize).
renderer.setSize(window.innerWidth, window.innerHeight, false);
fitCanvasToViewport(renderer.domElement);
renderer.toneMapping = THREE.AgXToneMapping;
renderer.toneMappingExposure = settings.exposure;
renderer.outputColorSpace = THREE.SRGBColorSpace;
document.body.prepend(renderer.domElement);

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x98a6be, 95, 320);

const camera = new THREE.PerspectiveCamera(61.9, window.innerWidth / window.innerHeight, 0.3, 620);
camera.setFocalLength(20);
camera.position.set(0, 8.8, 13.5);

const orbitControls = new OrbitControls(camera, renderer.domElement);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.07;
orbitControls.minDistance = 3.5;
orbitControls.maxDistance = 95;
orbitControls.enabled = false;

const textures = buildTextures();
const maxAniso = renderer.capabilities?.getMaxAnisotropy?.() || 8;
applyTextureAnisotropy(textures, isCoarsePointer() ? 1 : Math.min(8, maxAniso));
const reliefSharedScale = { value: settings.pomMode === 0 ? 0.0 : 0.016 };
const materials = createMaterialLibrary(textures, reliefSharedScale);
const { skyUniforms, oceanUniforms, oceanMat, sunLight, updateBiome } = createEnvironment(
  scene,
  renderer,
  textures,
  settings
);
const shadowsOn = shouldEnableShadows(settings);
renderer.shadowMap.enabled = shadowsOn;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
sunLight.castShadow = shadowsOn;

let uiPanelRef = { isProfilerOpen: () => false };
let touchRef = { applySettings: () => {} };
const postfx = createPostFX({
  renderer,
  scene,
  camera,
  settings,
  isProfilerOpen: () => uiPanelRef.isProfilerOpen(),
});
uiPanelRef = initSettingsAndProfiler({
  settings,
  renderer,
  scene,
  reliefSharedScale,
  sound,
  postfx,
  sunLight,
  onSettingsApplied: () => touchRef.applySettings(),
});
bindViewportEvents({ onResize: postfx.resizeRenderer });

const enableMeshShadows = (root) => {
  root?.traverse?.((obj) => {
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
  });
};

const arwing = createArwingRig(textures);
arwing.shipRoot.scale.setScalar(0.68);
enableMeshShadows(arwing.shipRoot);
scene.add(arwing.shipRoot);
arwing.shipRoot.position.set(0, 6.5, 0);

const boss = createIronBastionBoss(materials);
enableMeshShadows(boss.root);
scene.add(boss.root);
const canyonBoss = createCanyonGoliathBoss(materials);
enableMeshShadows(canyonBoss.root);
scene.add(canyonBoss.root);
const boaBoss = createAmazonBoaBoss(materials);
enableMeshShadows(boaBoss.root);
scene.add(boaBoss.root);

const worldPropsGroup = new THREE.Group();
scene.add(worldPropsGroup);
const sceneryList = spawnCorridorScenery(worldPropsGroup, materials);
const canyonSceneryList = spawnCanyonScenery(worldPropsGroup, materials);
const jungleSceneryList = spawnJungleScenery(worldPropsGroup, materials, oceanMat);
const speedLines = createSpeedLines(scene);

const dynamicGroup = new THREE.Group();
scene.add(dynamicGroup);

const arenas = createWorldArenas(dynamicGroup, textures);
const { state, kin, keys } = createGameState();
const outbox = createOutbox(256);

const sim = createSimulation({
  state,
  kin,
  keys,
  arwing,
  boss,
  canyonBoss,
  boaBoss,
  arenas,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  camera,
  orbitControls,
  outbox,
});

const outboxConsumer = createOutboxConsumer({
  sound,
  comms,
  haptics,
  onExposurePulse: (delta) => {
    const pass = postfx.getCinematicPass();
    if (pass?.uniforms?.uExposure) pass.uniforms.uExposure.value = settings.exposure + delta;
  },
  onFogNear: (near) => {
    if (scene.fog) scene.fog.near = near;
  },
});

const hud = createHudController({
  state,
  boss,
  canyonBoss,
  boaBoss,
  arenas,
  camera,
  renderer,
  postfx,
  settings,
  sound,
  applySettingsToEngine: uiPanelRef.applySettingsToEngine,
  isProfilerOpen: uiPanelRef.isProfilerOpen,
});

let loopRef = { flushResumeClock: () => {} };
const photo = createPhotoController({
  state,
  kin,
  arwing,
  boss,
  canyonBoss,
  boaBoss,
  enemies: arenas.allEnemySlots,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  camera,
  orbitControls,
  sound,
  onResumeFlush: () => loopRef.flushResumeClock(),
});

const touch = createTouchControls({ state, kin, keys, sound, sim, photo, settings, haptics });
touchRef = touch;
const gamepad = createGamepadController({ state, kin, keys, sound, sim, photo, haptics });
const mobileShell = createMobileShell({ isTouchEnabled: touch.isEnabled });
mobileShell.suppressGestures();
mobileShell.bindTriggers([
  'btn-play',
  'btn-start-level2',
  'btn-start-level3',
  'btn-start-boss',
  'btn-start-boss2',
  'btn-start-boss3',
  'btn-replay',
]);
mobileShell.bindFullscreenButton('btn-fullscreen');

loopRef = createGameLoop({
  state,
  kin,
  arwing,
  camera,
  orbitControls,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  speedLines,
  arenas,
  skyUniforms,
  oceanUniforms,
  updateBiome,
  renderer,
  postfx,
  sim,
  hud,
  pollInputs: (dt) => {
    gamepad.poll();
    photo.stepKeyboardOrbit(keys, dt);
  },
  onAfterPhysics: (dt) => {
    outboxConsumer.flush(sim.outbox);
    comms.updateComms(dt);
  },
});

bindInputHandlers({
  state,
  kin,
  keys,
  renderer,
  sound,
  sim,
  photo,
  ui: uiPanelRef,
  postfx,
  haptics,
});

window.__IRON_BASTION__ = createDebugApi({
  state,
  kin,
  arwing,
  boss,
  canyonBoss,
  boaBoss,
  arenas,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  camera,
  orbitControls,
  settings,
  postfx,
  renderer,
  sound,
  touch,
  gamepad,
  haptics,
  sim,
  photo,
  uiPanelRef,
  getLoopRef: () => loopRef,
  flushOutbox: () => outboxConsumer.flush(sim.outbox),
});

function precompileSceneShaders({ renderer, scene, camera, bosses, sceneryLists, arenas, arwing }) {
  const savedVis = [];
  const savedCounts = [];
  const showTemp = (obj) => {
    if (!obj) return;
    savedVis.push([obj, obj.visible]);
    obj.visible = true;
  };
  const showInstTemp = (inst) => {
    if (!inst) return;
    showTemp(inst);
    savedCounts.push([inst, inst.count]);
    if (inst.count === 0) inst.count = 1;
  };
  for (const b of bosses) showTemp(b?.root);
  showTemp(arwing?.rollRibbon);
  for (const list of sceneryLists) {
    showTemp(list?.bossBackdrop);
    list?.forEach?.((s) => showTemp(s?.mesh));
    list?.instancedMeshes?.forEach(showInstTemp);
  }
  arenas.enemyPoolList.forEach((p) => showTemp(p.slots[0]?.mesh));
  arenas.ringPoolList.forEach((p) => showTemp(p.slots[0]?.mesh));
  Object.values(arenas.boltVariants).forEach((b) => showInstTemp(b.inst));
  arenas.fbInsts?.forEach(showInstTemp);
  renderer.compile(scene, camera);
  for (const [inst, count] of savedCounts) inst.count = count;
  for (let i = savedVis.length - 1; i >= 0; i--) savedVis[i][0].visible = savedVis[i][1];
}

precompileSceneShaders({
  renderer,
  scene,
  camera,
  bosses: [boss, canyonBoss, boaBoss],
  sceneryLists: [sceneryList, canyonSceneryList, jungleSceneryList],
  arenas,
  arwing,
});

loopRef.start();
