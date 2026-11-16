import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import { loadSettings } from './core/settings.js';
import { createWorldArenas } from './core/arena.js';
import { createGameLoop } from './core/loop.js';
import { SoundEngine } from './audio/SoundEngine.js';
import { buildTextures } from './graphics/textures.js';
import { createMaterialLibrary } from './graphics/materials.js';
import { createEnvironment } from './graphics/environment.js';
import { createPostFX } from './graphics/postfx.js';
import { createArwingRig } from './entities/ArwingRig.js';
import { spawnCorridorScenery, createSpeedLines } from './entities/scenery.js';
import { createIronBastionBoss } from './entities/IronBastionBoss.js';
import { createGameState } from './gameplay/state.js';
import { createPhotoController } from './gameplay/photoMode.js';
import { createSimulation } from './gameplay/physics.js';
import { bindInputHandlers } from './gameplay/input.js';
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

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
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

const camera = new THREE.PerspectiveCamera(37.8, window.innerWidth / window.innerHeight, 0.3, 620);
camera.setFocalLength(33);
camera.position.set(0, 8.2, 10.8);

const orbitControls = new OrbitControls(camera, renderer.domElement);
orbitControls.enableDamping = true;
orbitControls.dampingFactor = 0.07;
orbitControls.minDistance = 3.5;
orbitControls.maxDistance = 95;
orbitControls.enabled = false;

const textures = buildTextures();
const reliefSharedScale = { value: settings.pomMode === 0 ? 0.0 : 0.016 };
const materials = createMaterialLibrary(textures, reliefSharedScale);
const { skyUniforms, oceanUniforms } = createEnvironment(scene, renderer, textures, settings);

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
  onSettingsApplied: () => touchRef.applySettings(),
});
bindViewportEvents({ onResize: postfx.resizeRenderer });

const arwing = createArwingRig(textures);
scene.add(arwing.shipRoot);
arwing.shipRoot.position.set(0, 6.5, 0);

const boss = createIronBastionBoss(materials);
scene.add(boss.root);

const worldPropsGroup = new THREE.Group();
scene.add(worldPropsGroup);
const sceneryList = spawnCorridorScenery(worldPropsGroup, materials);
const speedLines = createSpeedLines(scene);

const dynamicGroup = new THREE.Group();
scene.add(dynamicGroup);

const arenas = createWorldArenas(dynamicGroup, textures);
const { state, kin, keys } = createGameState();

const sim = createSimulation({
  state,
  kin,
  keys,
  arwing,
  boss,
  arenas,
  sceneryList,
  camera,
  orbitControls,
  sound,
  comms,
  haptics,
});

const hud = createHudController({
  state,
  boss,
  arenas,
  camera,
  renderer,
  postfx,
  settings,
  applySettingsToEngine: uiPanelRef.applySettingsToEngine,
  isProfilerOpen: uiPanelRef.isProfilerOpen,
});

let loopRef = { flushResumeClock: () => {} };
const photo = createPhotoController({
  state,
  kin,
  arwing,
  boss,
  enemies: arenas.allEnemySlots,
  sceneryList,
  camera,
  orbitControls,
  onResumeFlush: () => loopRef.flushResumeClock(),
});

const touch = createTouchControls({ state, kin, keys, sound, sim, photo, settings, haptics });
touchRef = touch;
const gamepad = createGamepadController({ state, kin, keys, sound, sim, photo, haptics });
const mobileShell = createMobileShell({ isTouchEnabled: touch.isEnabled });
mobileShell.suppressGestures();
mobileShell.bindTriggers(['btn-play', 'btn-start-boss', 'btn-replay']);
mobileShell.bindFullscreenButton('btn-fullscreen');

loopRef = createGameLoop({
  state,
  kin,
  arwing,
  camera,
  orbitControls,
  sceneryList,
  speedLines,
  arenas,
  skyUniforms,
  oceanUniforms,
  renderer,
  postfx,
  sim,
  hud,
  pollInputs: gamepad.poll,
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

window.__IRON_BASTION__ = {
  state,
  kin,
  arwing,
  boss,
  arenas,
  enemies: arenas.allEnemySlots,
  sceneryList,
  camera,
  orbitControls,
  settings,
  sound,
  touch,
  gamepad,
  haptics,
  togglePhotoMode: photo.togglePhotoMode,
  toggleProfiler: uiPanelRef.toggleProfiler,
  toggleSettings: uiPanelRef.toggleSettings,
  enterPhase2Boss: sim.enterPhase2Boss,
  startMission: sim.startMission,
  getDrawCalls: () => renderer.info.render.calls,
  getMemoryInfo: () => ({
    geometries: renderer.info.memory.geometries,
    textures: renderer.info.memory.textures,
    arena: arenas.getStats(),
  }),
};

loopRef.start();
