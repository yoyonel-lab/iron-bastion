import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { createDomMock } from './helpers/mocks.mjs';
import { createWorldArenas } from '../src/entities/worldArenas.js';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { createArwingRig } from '../src/entities/ArwingRig.js';
import { spawnCorridorScenery, createSpeedLines } from '../src/entities/scenery.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { applyInterpolatedTransforms } from '../src/graphics/GraphicEngine.js';
import { createPhotoController } from '../src/gameplay/photoMode.js';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { createGameLoop } from '../src/app/loop.js';

function makeRigAndWorld() {
  createDomMock();
  const scene = new THREE.Scene();
  const group = new THREE.Group();
  const tex = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  const mat = new THREE.MeshBasicMaterial();
  const mats = {
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    reliefRockMat: mat,
    foamCollarMat: mat,
    hdrFlareMat: mat,
    hdrStrobeMat: mat,
  };
  const arwing = createArwingRig({ arwingWhiteMap: tex, arwingBlueMap: tex });
  const boss = createIronBastionBoss(mats);
  const sceneryList = spawnCorridorScenery(group, mats);
  const speedLines = createSpeedLines(scene, 16);
  const arenas = createWorldArenas(group, { venomMap: tex, armorMap: tex });
  const { state, kin, keys } = createGameState();
  const camera = new THREE.PerspectiveCamera();
  const orbitControls = { enabled: false, target: new THREE.Vector3(), update() {} };
  return { arwing, boss, sceneryList, speedLines, arenas, state, kin, keys, camera, orbitControls };
}

test('applyInterpolatedTransforms updates Arwing, camera, speedLines, scenery, and arenas', () => {
  const ctx = makeRigAndWorld();
  forceGameState(ctx.state, GAME_STATE.CORRIDOR_PLAY);
  ctx.arenas.acquireEnemy('xfoil');
  ctx.arenas.acquireRing(false);
  const p = ctx.arenas.projectilePool.acquire();
  p.currPos.set(0, 6, -20);

  applyInterpolatedTransforms({
    alpha: 0.5,
    liveTime: 1.25,
    ...ctx,
  });
  assert.equal(ctx.speedLines.lines.visible, true);
  assert.ok(ctx.speedLines.mat.opacity > 0.15);
  assert.equal(ctx.speedLines.lines.geometry.attributes.position.version, 0, 'R7: zero per-frame VBO upload');
  assert.equal(ctx.speedLines.uniforms.uOpacity.value, ctx.speedLines.mat.opacity);
  assert.ok(ctx.speedLines.uniforms.uStreakLenScale.value > 1.0);
  assert.equal(ctx.speedLines.mat.customProgramCacheKey?.(), 'speed-lines-gpu-v1');
  ctx.kin.camShake.set(0.3, 0.2, 0.1);
  ctx.kin.shipJolt.set(0.1, -0.1, 0);
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 1.28, ...ctx });
  forceGameState(ctx.state, GAME_STATE.PAUSED_PHOTO);
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 1.3, ...ctx });

  // Active barrel roll and phase invuln drive the procedural rollVortex uniforms + contrail surge
  ctx.state.rollTimer = 0.21;
  ctx.state.rollDuration = 0.42;
  ctx.state.rollDir = -1;
  ctx.state.rollDeflectFlash = 0.12;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 1.5, ...ctx });
  assert.equal(ctx.arwing.rollVortex.group.visible, true);
  assert.equal(ctx.arwing.rollVortex.disc.visible, true);
  assert.ok(ctx.arwing.rollVortex.uniforms.uOpacity.value > 0.5);
  assert.equal(ctx.arwing.rollVortex.uniforms.uRollDir.value, -1);
  assert.ok(ctx.arwing.contrailMat.opacity > 0.44);

  ctx.state.rollTimer = 0;
  ctx.state.phaseInvulnTimer = 0.4;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 1.7, ...ctx });
  assert.equal(ctx.arwing.rollVortex.group.visible, true);
  assert.equal(ctx.arwing.rollVortex.disc.visible, false);
  assert.equal(ctx.arwing.rollVortex.uniforms.uPhaseMode.value, 1);

  ctx.state.phaseInvulnTimer = 0;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 1.9, ...ctx });
  assert.equal(ctx.arwing.rollVortex.group.visible, false);

  // Boss combat has zero forward Z-scroll -> speedLines hidden unless warpLinesBoost > 0
  const verBeforeBoss = ctx.speedLines.lines.geometry.attributes.position.version;
  forceGameState(ctx.state, GAME_STATE.BOSS_COMBAT);
  ctx.state.warpLinesBoost = 0;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 2.0, ...ctx });
  assert.equal(ctx.speedLines.lines.visible, false);
  assert.equal(ctx.speedLines.lines.geometry.attributes.position.version, verBeforeBoss);

  // Stage warp re-enables speedLines even from activePhase === 2 (pure uniform update, still 0 VBO upload)
  forceGameState(ctx.state, GAME_STATE.STAGE_WARP);
  ctx.state.warpLinesBoost = 1;
  ctx.state.prevPlateauY = 0;
  ctx.state.plateauY = 14;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 2.5, ...ctx });
  assert.equal(ctx.speedLines.lines.visible, true);
  assert.ok(ctx.speedLines.mat.opacity > 0.35);
  assert.equal(ctx.speedLines.uniforms.uYOff.value, 7);
  ctx.state.prevPlateauY = 14;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 2.5, ...ctx });
  assert.equal(ctx.speedLines.uniforms.uYOff.value, 14);
  assert.ok(ctx.speedLines.uniforms.uScrollPhase.value > 200);
  assert.equal(ctx.speedLines.lines.geometry.attributes.position.version, 0);

  // Corridor deceleration to approach speed (<= 14) fades speedLines out
  forceGameState(ctx.state, GAME_STATE.BOSS_APPROACH);
  ctx.state.warpLinesBoost = 0;
  ctx.state.worldSpeed = 14;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 3.0, ...ctx });
  assert.equal(ctx.speedLines.lines.visible, false);

  // Photo Orbit (orbitControls.enabled) always hides speedLines even at high corridor speed
  forceGameState(ctx.state, GAME_STATE.PLAYING);
  ctx.state.worldSpeed = 64;
  ctx.orbitControls.enabled = true;
  applyInterpolatedTransforms({ alpha: 0.5, liveTime: 3.2, ...ctx });
  assert.equal(ctx.speedLines.lines.visible, false);
  ctx.orbitControls.enabled = false;
});

test('createPhotoController toggles Photo Mode and cycles Tab targets', () => {
  const ctx = makeRigAndWorld();
  forceGameState(ctx.state, GAME_STATE.BOSS_COMBAT);
  ctx.boss.root.visible = true;
  const enemy = ctx.arenas.acquireEnemy('xfoil');
  enemy.mesh.position.set(2, 6, -25);

  let flushed = false;
  let photoActive = false;
  let lastLabel = '';
  let chromeHidden = false;
  const photo = createPhotoController({
    ...ctx,
    enemies: ctx.arenas.allEnemySlots,
    onResumeFlush: () => {
      flushed = true;
    },
    onPhotoEnter: () => {
      photoActive = true;
    },
    onPhotoExit: () => {
      photoActive = false;
    },
    onSubjectChange: (lbl) => {
      lastLabel = lbl;
    },
    onChromeToggle: (hidden) => {
      chromeHidden = hidden;
    },
  });

  photo.togglePhotoMode();
  assert.equal(ctx.state.simPaused, true);
  assert.equal(photoActive, true);
  assert.equal(ctx.orbitControls.enabled, true);

  assert.equal(photo.togglePhotoUi(), true);
  assert.equal(chromeHidden, true);

  ctx.state.photoTargetIndex = 1;
  photo.focusPhotoSubject(true);
  assert.equal(lastLabel, '2. NEAREST ENEMY CRAFT');

  ctx.state.photoTargetIndex = 2;
  photo.focusPhotoSubject(false);
  assert.ok(lastLabel.includes('OIL RIG'));

  const beforePos = ctx.camera.position.clone();
  const keys = new Set(['ArrowRight', 'Equal']);
  photo.stepKeyboardOrbit(keys, 0.25);
  assert.notEqual(ctx.camera.position.distanceTo(beforePos), 0);

  photo.stepKeyboardOrbit(new Set(['ArrowLeft', 'ArrowUp', 'ArrowDown', 'Minus']), 0.25);
  photo.stepKeyboardOrbit(new Set(), 0.25);

  // Level 2 & Level 3 photo subjects + no-enemy / no-landmark fallback
  ctx.arenas.releaseAll();
  const canyonScenery = [{ kind: 'butte', mesh: new THREE.Object3D() }];
  const jungleScenery = [{ kind: 'waterfall', mesh: new THREE.Object3D() }];
  canyonScenery[0].mesh.position.set(0, 0, -40);
  jungleScenery[0].mesh.position.set(0, 0, -50);
  const photoAll = createPhotoController({
    ...ctx,
    canyonBoss: { root: { visible: true, position: new THREE.Vector3(0, 0, -60) } },
    boaBoss: { root: { visible: true, position: new THREE.Vector3(0, 0, -60) } },
    canyonSceneryList: canyonScenery,
    jungleSceneryList: jungleScenery,
    enemies: ctx.arenas.allEnemySlots,
    onResumeFlush: () => {
      flushed = true;
    },
    onSubjectChange: (lbl) => {
      lastLabel = lbl;
    },
  });
  ctx.state.level = 2;
  ctx.state.photoTargetIndex = 3;
  photoAll.focusPhotoSubject(false);
  assert.ok(lastLabel.includes('GOLIATH'));
  ctx.state.level = 3;
  ctx.state.photoTargetIndex = 1;
  photoAll.focusPhotoSubject(false);
  assert.ok(lastLabel.includes('(NONE)'));
  ctx.state.photoTargetIndex = 3;
  photoAll.focusPhotoSubject(false);
  assert.ok(lastLabel.includes('MECHA-BOA'));

  photo.togglePhotoMode();
  assert.equal(photoActive, false);
  assert.equal(ctx.state.simPaused, false);
  assert.equal(ctx.state.fsm.current, GAME_STATE.BOSS_COMBAT);
  assert.equal(flushed, true);
  photo.stepKeyboardOrbit(keys, 0.25);

  forceGameState(ctx.state, GAME_STATE.BOSS_APPROACH);
  photo.togglePhotoMode();
  assert.equal(ctx.state.simPaused, true);
  assert.equal(ctx.state.fsm.current, GAME_STATE.PAUSED_PHOTO);
  photo.togglePhotoMode();
  assert.equal(ctx.state.simPaused, false);
  assert.equal(ctx.state.fsm.current, GAME_STATE.BOSS_APPROACH);
});

test('bindInputHandlers routes keyboard, mouse, and button events cleanly', () => {
  const ctx = makeRigAndWorld();
  forceGameState(ctx.state, GAME_STATE.CORRIDOR_PLAY);
  let bombs = 0;
  let homings = 0;
  let starts = 0;
  let retries = 0;
  let toggles = 0;
  const renderer = { domElement: document.createElement('canvas') };
  const sound = {
    init() {},
    toggleBgm: () => false,
    toggleMute: () => false,
    playUiClick() {},
    playBarrelRoll() {},
  };
  const sim = {
    startMission: () => {
      starts++;
    },
    retrySector: () => {
      starts++;
      retries++;
    },
    skipTransition: () => {
      toggles++;
    },
    enterPhase2Boss() {},
    triggerNovaBomb: () => {
      bombs++;
    },
    spawnHomingBolt: () => {
      homings++;
    },
  };
  const photo = {
    togglePhotoMode: () => {
      toggles++;
    },
    focusPhotoSubject() {},
  };
  let settingsOpen = false;
  let profOpen = false;
  const commandBus = createCommandBus();
  const uiShell = createUiShell({
    commandBus,
    settingsPanel: {
      isSettingsOpen: () => settingsOpen,
      isProfilerOpen: () => profOpen,
      toggleProfiler: (f) => {
        profOpen = f !== undefined ? f : !profOpen;
      },
      toggleSettings: (f) => {
        settingsOpen = f !== undefined ? f : !settingsOpen;
      },
    },
    doc: document,
  });
  commandBus.handle(CMD.MISSION_START, () => sim.startMission());
  commandBus.handle(CMD.MISSION_RETRY, () => sim.retrySector());
  commandBus.handle(CMD.DEBUG_TOGGLE_PROFILER, (f) => uiShell.settingsPanel.toggleProfiler(f));
  commandBus.handle(CMD.SETTINGS_TOGGLE, (f) => uiShell.settingsPanel.toggleSettings(f));
  commandBus.handle(CMD.AUDIO_TOGGLE_BGM, () =>
    uiShell.syncAudioPills({ bgmEnabled: Boolean(sound.toggleBgm()) })
  );
  commandBus.handle(CMD.AUDIO_TOGGLE_MUTE, () => uiShell.syncAudioPills({ muted: !sound.toggleMute() }));
  commandBus.handle(CMD.INPUT_TOGGLE_MOUSE_AIM, () => {
    ctx.state.mouseAim = !ctx.state.mouseAim;
    uiShell.syncInputModePill(ctx.state.mouseAim);
  });
  const postfx = { resizeRenderer() {} };

  bindInputHandlers({ ...ctx, renderer, sound, sim, photo, ui: uiShell, commandBus, postfx });

  window.dispatchEvent({ type: 'keydown', code: 'F2', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'F2', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'F3', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'F3', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'KeyN' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyV' });
  assert.equal(document.getElementById('sfx-pill').textContent, 'SFX: OFF');
  window.dispatchEvent({ type: 'keydown', code: 'KeyM' });
  assert.equal(ctx.state.mouseAim, true);
  // Single KeyQ arms bank (no roll), repeat ignored, release + 2nd KeyQ double-tap triggers roll
  window.dispatchEvent({ type: 'keydown', code: 'KeyQ', repeat: false });
  assert.equal(ctx.state.rollTimer, 0);
  assert.equal(ctx.state.bankTapDir, 1);
  window.dispatchEvent({ type: 'keydown', code: 'KeyQ', repeat: true });
  assert.equal(ctx.state.rollTimer, 0);
  window.dispatchEvent({ type: 'keyup', code: 'KeyQ' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyQ', repeat: false });
  assert.ok(ctx.state.rollTimer > 0);
  window.dispatchEvent({ type: 'keyup', code: 'KeyQ' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyB', shiftKey: true });
  window.dispatchEvent({ type: 'keydown', code: 'KeyB', shiftKey: false });
  window.dispatchEvent({ type: 'keydown', code: 'KeyL' });
  assert.equal(bombs, 2);
  window.dispatchEvent({ type: 'keydown', code: 'KeyJ' });
  window.dispatchEvent({ type: 'keyup', code: 'KeyJ' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyF' });
  assert.equal(ctx.state.fireHeld, true);
  window.dispatchEvent({ type: 'keyup', code: 'KeyF' });
  assert.equal(ctx.state.fireHeld, false);
  window.dispatchEvent({ type: 'keydown', code: 'KeyG' });
  assert.equal(ctx.state.rmbHeld, true);
  window.dispatchEvent({ type: 'keyup', code: 'KeyG' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyP' });
  assert.equal(toggles, 1);
  forceGameState(ctx.state, GAME_STATE.PAUSED_PHOTO);
  window.dispatchEvent({ type: 'keydown', code: 'Tab', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'KeyR' });
  window.dispatchEvent({ type: 'keydown', code: 'KeyH' });
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(toggles, 2);
  forceGameState(ctx.state, GAME_STATE.CORRIDOR_PLAY);

  ctx.state.lockedTarget = { alive: true, genId: 1 };
  ctx.state.lockedTargetGen = 1;
  window.dispatchEvent({ type: 'keyup', code: 'KeyK' });
  assert.equal(homings, 1);

  window.dispatchEvent({ type: 'mousemove', clientX: 640, clientY: 360 });
  window.dispatchEvent({ type: 'contextmenu', preventDefault() {} });
  renderer.domElement.dispatchEvent({ type: 'mousedown', button: 0 });
  window.dispatchEvent({ type: 'mouseup', button: 0 });
  renderer.domElement.dispatchEvent({ type: 'mousedown', button: 1, preventDefault() {} });
  renderer.domElement.dispatchEvent({ type: 'mousedown', button: 2 });
  ctx.state.rmbHoldTime = 0.05;
  window.dispatchEvent({ type: 'mouseup', button: 2 });
  assert.equal(bombs, 4);

  document.getElementById('btn-play').dispatchEvent({ type: 'click' });
  document.getElementById('btn-start-boss').dispatchEvent({ type: 'click' });
  document.getElementById('btn-replay').dispatchEvent({ type: 'click' });
  document.getElementById('btn-retry-sector').dispatchEvent({ type: 'click' });
  document.getElementById('input-mode-pill').dispatchEvent({ type: 'click' });
  document.getElementById('bgm-pill').dispatchEvent({ type: 'click' });
  document.getElementById('sfx-pill').dispatchEvent({ type: 'click' });
  assert.equal(starts, 4);

  // Escape closes settings/profiler, Space skips transition, long RMB releases homing lock
  settingsOpen = true;
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(settingsOpen, false);
  profOpen = true;
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(profOpen, false);

  forceGameState(ctx.state, GAME_STATE.BOSS_APPROACH);
  window.dispatchEvent({ type: 'keydown', code: 'Space' });
  forceGameState(ctx.state, GAME_STATE.CORRIDOR_PLAY);
  forceGameState(ctx.state, GAME_STATE.PAUSED_PHOTO);
  window.dispatchEvent({ type: 'keydown', code: 'Space' });
  forceGameState(ctx.state, GAME_STATE.CORRIDOR_PLAY);

  ctx.state.rmbHeld = true;
  ctx.state.rmbHoldTime = 0.35;
  ctx.state.lockedTarget = { alive: true, genId: 1 };
  ctx.state.lockedTargetGen = 1;
  window.dispatchEvent({ type: 'mouseup', button: 2 });
  assert.equal(homings, 2);

  forceGameState(ctx.state, GAME_STATE.TITLE);
  window.dispatchEvent({ type: 'keydown', code: 'ArrowRight', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'ArrowLeft', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'Digit1' });
  window.dispatchEvent({ type: 'keydown', code: 'Digit2' });
  window.dispatchEvent({ type: 'keydown', code: 'Digit3' });
  window.dispatchEvent({ type: 'keydown', code: 'Enter', preventDefault() {} });
  forceGameState(ctx.state, GAME_STATE.DYING_DIVE);
  window.dispatchEvent({ type: 'keydown', code: 'Space', preventDefault() {} });
  assert.equal(starts, 8);
  forceGameState(ctx.state, GAME_STATE.GAME_OVER);
  ctx.state.endScreenGuardTimer = 0.3;
  window.dispatchEvent({ type: 'keydown', code: 'Enter', preventDefault() {} });
  assert.equal(starts, 8);
  ctx.state.endScreenGuardTimer = 0;
  window.dispatchEvent({ type: 'keydown', code: 'Enter', preventDefault() {} });
  assert.equal(retries, 2);
  forceGameState(ctx.state, GAME_STATE.VICTORY);
  window.dispatchEvent({ type: 'keydown', code: 'KeyR', preventDefault() {} });
  assert.equal(starts, 10);
});

test('createGameLoop steps fixed physics accumulator and updates HUD', () => {
  const ctx = makeRigAndWorld();
  forceGameState(ctx.state, GAME_STATE.CORRIDOR_PLAY);
  let rafCb = null;
  globalThis.requestAnimationFrame = (cb) => {
    rafCb = cb;
    return 1;
  };

  let stepped = 0;
  let hudCalls = 0;
  let polls = 0;
  const telFrames = [];
  const loop = createGameLoop({
    ...ctx,
    pollInputs: () => {
      polls++;
    },
    onFrameTelemetry: (dtMs) => telFrames.push(dtMs),
    skyUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    oceanUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    waterReflections: { update() {} },
    renderer: { info: { reset() {} } },
    postfx: {
      getCinematicPass: () => ({ uniforms: { uTime: { value: 0 } } }),
      updateSunFlare() {},
      render() {},
      pollGpuQueries() {},
    },
    sim: {
      savePrevState() {},
      stepPhysics: () => {
        stepped++;
      },
    },
    hud: {
      updateHud: () => {
        hudCalls++;
      },
    },
  });

  loop.start();
  loop.start(); // idempotent start while already running
  rafCb(performance.now() + 34);
  assert.ok(stepped >= 1);
  assert.equal(hudCalls, 1);
  assert.equal(polls, 1);
  const prevSteps = stepped;
  ctx.state.userPaused = true;
  rafCb(performance.now() + 68);
  assert.equal(stepped, prevSteps);
  ctx.state.userPaused = false;
  ctx.state.debugClockPaused = true;
  rafCb(performance.now() + 102);
  assert.equal(stepped, prevSteps);
  ctx.state.debugClockPaused = false;
  loop.flushResumeClock();

  document.visibilityState = 'visible';
  document.dispatchEvent({ type: 'visibilitychange' });
  document.visibilityState = 'hidden';
  document.dispatchEvent({ type: 'visibilitychange' });

  let cancelled = false;
  globalThis.cancelAnimationFrame = () => {
    cancelled = true;
  };
  const staleRaf = rafCb;
  loop.stop();
  assert.equal(cancelled, true);
  staleRaf(performance.now() + 16);
});

test('createGameLoop works without a pollInputs hook', () => {
  const ctx = makeRigAndWorld();
  let rafCb = null;
  globalThis.requestAnimationFrame = (cb) => {
    rafCb = cb;
    return 1;
  };
  const loop = createGameLoop({
    ...ctx,
    skyUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    oceanUniforms: { uTime: { value: 0 }, uScrollZ: { value: 0 } },
    waterReflections: { update() {} },
    renderer: { info: { reset() {} } },
    postfx: { getCamera: () => ctx.camera, getCinematicPass: () => null, render() {}, pollGpuQueries() {} },
    sim: { savePrevState() {}, stepPhysics() {} },
    hud: { updateHud() {} },
  });
  loop.start();
  rafCb(performance.now() + 20);
});
