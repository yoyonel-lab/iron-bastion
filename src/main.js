import * as THREE from 'three';

import { loadSettings } from './core/settings.js';
import { createOutbox } from './core/outbox.js';
import { createGameLoop } from './app/loop.js';
import { createOutboxConsumer } from './app/outboxConsumer.js';
import { createReplayController } from './app/replayController.js';
import { createDebugApi } from './app/debugApi.js';
import { createAudioEngine } from './audio/AudioEngine.js';
import { createGraphicEngine } from './graphics/GraphicEngine.js';
import { createSt4dDebugOverlay } from './graphics/st4dDebugOverlay.js';
import { createArwingRig } from './entities/ArwingRig.js';
import { createWorldArenas } from './entities/worldArenas.js';
import { spawnCorridorScenery, createSpeedLines } from './entities/scenery.js';
import { spawnCanyonScenery } from './entities/canyonScenery.js';
import { spawnJungleScenery } from './entities/jungleScenery.js';
import { createIronBastionBoss } from './entities/IronBastionBoss.js';
import { createCanyonGoliathBoss } from './entities/CanyonGoliathBoss.js';
import { createAmazonBoaBoss } from './entities/AmazonBoaBoss.js';
import { createGameState } from './gameplay/state.js';
import { stepEnemyMotion } from './gameplay/patterns.js';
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
const audio = createAudioEngine(settings);
const comms = createComms(audio);
const haptics = createHaptics(settings);

let uiPanelRef = { isProfilerOpen: () => false };
let touchRef = { applySettings: () => {} };

const gfx = createGraphicEngine({
  settings,
  fitCanvas: fitCanvasToViewport,
  isProfilerOpen: () => uiPanelRef.isProfilerOpen(),
});
const {
  renderer,
  scene,
  camera,
  orbitControls,
  textures,
  materials,
  reliefSharedScale,
  skyUniforms,
  oceanUniforms,
  oceanMat,
  sunLight,
  updateBiome,
  postfx,
  enableMeshShadows,
} = gfx;

uiPanelRef = initSettingsAndProfiler({
  settings,
  renderer,
  scene,
  reliefSharedScale,
  sound: audio,
  postfx,
  sunLight,
  onSettingsApplied: () => touchRef.applySettings(),
});
bindViewportEvents({ onResize: postfx.resizeRenderer });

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
  settings,
});

const outboxConsumer = createOutboxConsumer({
  audioEngine: audio,
  comms,
  haptics,
  onExposurePulse: gfx.setExposurePulse,
  onDesaturate: gfx.setDesaturate,
  onFogNear: gfx.setFogNear,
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
  sound: audio,
  applySettingsToEngine: uiPanelRef.applySettingsToEngine,
  isProfilerOpen: uiPanelRef.isProfilerOpen,
});

let loopRef = { flushResumeClock: () => {} };
const photo = createPhotoController({
  state,
  kin,
  fsm: sim.fsm,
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
  sound: audio,
  onResumeFlush: () => loopRef.flushResumeClock(),
});

const touch = createTouchControls({ state, kin, keys, sound: audio, sim, photo, settings, haptics });
touchRef = touch;
const gamepad = createGamepadController({ state, kin, keys, sound: audio, sim, photo, haptics });
const mobileShell = createMobileShell({ isTouchEnabled: touch.isEnabled });
mobileShell.suppressGestures();
mobileShell.bindTriggers([
  'btn-play',
  'btn-start-level2',
  'btn-start-level3',
  'btn-start-boss',
  'btn-start-boss2',
  'btn-start-boss3',
  'btn-retry-sector',
  'btn-replay',
]);
mobileShell.bindFullscreenButton('btn-fullscreen');

const st4dDebug = createSt4dDebugOverlay({
  scene,
  state,
  kin,
  arwing,
  physicsEngine: sim.physicsEngine,
  arenas,
  sceneryList,
  canyonSceneryList,
  jungleSceneryList,
  boss,
  canyonBoss,
  boaBoss,
  stepEnemyMotion,
});
if (window.location.search.includes('st4d=1')) st4dDebug.setEnabled(true);
uiPanelRef.toggleSt4dDebug = st4dDebug.toggle;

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
  onAfterInterpolate: () => st4dDebug.update(),
});

bindInputHandlers({
  state,
  kin,
  keys,
  renderer,
  sound: audio,
  sim,
  photo,
  ui: uiPanelRef,
  postfx,
  haptics,
});

const replay = createReplayController({
  state,
  keys,
  sim,
  scene,
  flushOutbox: () => outboxConsumer.flush(sim.outbox),
  setBeforePhysicsStep: (fn) => loopRef.setBeforePhysicsStep?.(fn),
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
  sound: audio.sound,
  touch,
  gamepad,
  haptics,
  sim,
  photo,
  uiPanelRef,
  getLoopRef: () => loopRef,
  replay,
  flushOutbox: () => outboxConsumer.flush(sim.outbox),
});

gfx.precompileSceneShaders({
  bosses: [boss, canyonBoss, boaBoss],
  sceneryLists: [sceneryList, canyonSceneryList, jungleSceneryList],
  arenas,
  arwing,
});

const urlParams = new URLSearchParams(window.location.search);
const captureMode = urlParams.get('capture') === '1';
const replayUrl = urlParams.get('replay');
if (replayUrl) {
  replay
    .loadReplayFromUrl(replayUrl)
    .then(() => {
      if (!captureMode) loopRef.start();
    })
    .catch((err) => {
      console.error('Replay bootstrap failed:', err);
      if (!captureMode) loopRef.start();
    });
} else if (!captureMode) {
  loopRef.start();
}
