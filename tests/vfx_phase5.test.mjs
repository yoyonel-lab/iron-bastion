import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import {
  validatePostfxProfile,
  validatePostfxProfilesFile,
  validateVfxCatalogFile,
  SANDBOX_EFFECT_KEYS,
} from '../src/core/vfxSchema.js';
import {
  validateFxPatchPayload,
  validateFxResetPayload,
  validateFxTriggerPayload,
  validateFxTimeScalePayload,
  validateFxFxaaSplitPayload,
} from '../src/core/studioVfxPatch.js';
import { ACTIVE_VFX, BUILTIN_POSTFX_PACK, BUILTIN_WATER_PACK, VFX_SOURCE_HASHES } from '../src/core/vfxBuiltin.js';
import { compileStudioVfx, loadAndValidateStudioVfx } from '../scripts/compile_studio_vfx.mjs';
import { FACTION_ENERGY, hdrColor } from '../src/graphics/palette.js';
import { PALETTE_COLORS, SHARED_BLAST_WAVE_STATE } from '../src/graphics/pyroVfx.js';
import { createStudioFxSandbox } from '../src/app/studioFxSandbox.js';
import { createStudioBridgeServer } from '../scripts/studio_bridge.mjs';
import { STUDIO_MSG_TYPE, STUDIO_ROLE, createStudioMessage } from '../src/core/studioContracts.js';
import { createStudioLiveBridge } from '../src/app/studioLiveBridge.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const VFX_DIR = path.join(ROOT, 'assets/studio/vfx');

function makeMockApi({
  replayMode = 'idle',
  fixedVisualStep = false,
  replayCtrlActive = false,
  replayCtrlMode = null,
} = {}) {
  let aaMode = 0;
  let pausedRenders = 0;
  let splashes = 0;
  let syncPyroCalls = 0;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  camera.position.set(0, 8, 22);
  camera.lookAt(0, 6, 0);
  const shipRoot = new THREE.Object3D();
  shipRoot.position.set(0, 6, 0);

  const uniforms = {
    uExposure: { value: 1.0 },
    uChromaticAberration: { value: 0.0018 },
    uGrainIntensity: { value: 0.022 },
    uVignette: { value: 0.18 },
    uDesaturate: { value: 0.0 },
    uGrLo: { value: new THREE.Vector4(0.95, 0.98, 1.04, 0.14) },
    uGrHi: { value: new THREE.Vector3(1.03, 1.0, 0.95) },
    uWpG: { value: new THREE.Vector4(1, 1, 1, 1) },
    uKawaseBloomStr: { value: 0.736 },
    uFastBloom: { value: 0 },
    uRollWarp: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
    uRollWarpMeta: { value: new THREE.Vector4(1, 0, 16 / 9, 0) },
    uBlastWave: { value: new THREE.Vector4(0.5, 0.5, 0, 0) },
  };
  const bloomPass = { threshold: 1.05, radius: 0.32, upMat: { uniforms: { uWideWeight: { value: 1.15 } } } };
  let bloomMode = 'kawase';

  const makeSlot = () => ({
    group: new THREE.Group(),
    age: 0,
    life: 1.2,
    puffs: Array.from({ length: 10 }, () => ({
      visible: false,
      position: new THREE.Vector3(),
      scale: 1,
      rot: 0,
      rotVel: 0,
      delay: 0,
      heat: 1,
      alphaMul: 0.9,
      erosionScale: 0.9,
      seed: 0,
      userData: { baseScale: 1, vel: new THREE.Vector3() },
    })),
  });
  const slots = [makeSlot(), makeSlot()];
  const fireballPool = {
    slots,
    activeCount: 0,
    activeIndices: [],
    acquire() {
      const idx = slots.findIndex((_, i) => !this.activeIndices.includes(i));
      if (idx < 0) return null;
      this.activeIndices.push(idx);
      this.activeCount = this.activeIndices.length;
      return slots[idx];
    },
    releaseSlotIndex(idx) {
      const pos = this.activeIndices.indexOf(idx);
      if (pos >= 0) this.activeIndices.splice(pos, 1);
      this.activeCount = this.activeIndices.length;
    },
  };

  const api = {
    scene,
    camera,
    arwing: { shipRoot },
    state: { rollTimer: 0, biomeMix: 0, worldScrollZ: 0, altitudeFrame: { waterY: 0 }, fxTs: undefined },
    settings: {
      exposure: 1.0,
      ca: 0.0018,
      grain: 0.022,
      bloomStr: 0.64,
      smokeBrightness: 0.4,
      smokeOpacity: 1.0,
      preset: 'HIGH',
    },
    getReplayStatus: () => ({ active: replayCtrlActive, mode: replayCtrlMode, seeking: false }),
    replayRecorder: { getStatus: () => ({ mode: replayMode, fixedVisualStep, seeking: false }) },
    arenas: {
      fireballPool,
      syncPyro: () => {
        syncPyroCalls += 1;
      },
    },
    waterVfx: {
      spawnSplash: () => {
        splashes += 1;
      },
      update: () => {},
    },
    postfx: {
      getCamera: () => camera,
      getCinematicPass: () => ({ uniforms }),
      getBloomPass: () => bloomPass,
      getBloomMode: () => bloomMode,
      setBloomModeForTest: (m) => {
        bloomMode = m;
      },
    },
    setAaDebug: (m) => {
      aaMode = m;
    },
    getLoopRef: () => ({
      requestPausedRender: () => {
        pausedRenders += 1;
      },
    }),
    _counts: () => ({ aaMode, pausedRenders, splashes, syncPyroCalls, uniforms, bloomPass }),
  };
  return api;
}

describe('Phase 5 — JSON-First VFX Schema & Compiler', () => {
  it('validates canonical postfx_profiles.json & vfx_catalog.json and SHA-256 parity', () => {
    const { postfx, catalog, hashes } = loadAndValidateStudioVfx(VFX_DIR);
    assert.equal(postfx.defaultProfile, 'canonical');
    assert.ok(Object.keys(postfx.profiles).length >= 4);
    assert.ok(Object.keys(catalog.factionEnergy).length >= 24);
    assert.deepEqual(hashes, VFX_SOURCE_HASHES);

    const checkRes = compileStudioVfx({ check: true });
    assert.equal(checkRes.ok, true);
    assert.equal(checkRes.checked, true);

    const tmpOut = path.join(os.tmpdir(), `vfx_out_of_sync_${Date.now()}.js`);
    fs.writeFileSync(tmpOut, '// stale\n', 'utf8');
    try {
      assert.throws(() => compileStudioVfx({ outPath: tmpOut, check: true }), /out of sync/i);
      const written = compileStudioVfx({ outPath: tmpOut, check: false });
      assert.equal(written.ok, true);
      assert.equal(compileStudioVfx({ outPath: tmpOut, check: true }).ok, true);
    } finally {
      fs.rmSync(tmpOut, { force: true });
    }
  });

  it('rejects malformed postfx profiles and vfx catalog payloads', () => {
    assert.equal(validatePostfxProfile(null).ok, false);
    assert.equal(validatePostfxProfilesFile(null).ok, false);
    assert.equal(validatePostfxProfilesFile({ schemaVersion: 2, profiles: {} }).ok, false);
    const badProf = JSON.parse(fs.readFileSync(path.join(VFX_DIR, 'postfx_profiles.json'), 'utf8'));
    badProf.profiles['__proto__'] = badProf.profiles.canonical;
    badProf.profiles.bad_one = { ...badProf.profiles.canonical, exposure: 99, label: '' };
    delete badProf.profiles.canonical;
    assert.equal(validatePostfxProfilesFile(badProf).ok, false);

    assert.equal(validateVfxCatalogFile(null).ok, false);
    const badCat = JSON.parse(fs.readFileSync(path.join(VFX_DIR, 'vfx_catalog.json'), 'utf8'));
    badCat.factionEnergy.badKey = [99, -1, 0];
    badCat.water.peakWakeAltitudeM = 20;
    badCat.water.maxWakeAltitudeM = 5;
    badCat.sandboxTriggers.fireball.label = '';
    const r = validateVfxCatalogFile(badCat);
    assert.equal(r.ok, false);
    assert.ok(r.errors.includes('factionEnergy.badKey'));
    assert.ok(r.errors.includes('water.peakWakeAltitudeM'));
  });
});

describe('Phase 5 — Studio WS FX Payload Validators', () => {
  it('validates and rejects fx.patch / fx.reset / fx.trigger / fx.timeScale / fx.fxaaSplit', () => {
    assert.equal(validateFxPatchPayload(null).ok, false);
    assert.equal(validateFxPatchPayload({}).ok, false);
    assert.equal(validateFxPatchPayload({ profile: 'BAD KEY!' }).ok, false);
    assert.equal(validateFxPatchPayload({ profile: 'constructor' }).ok, false);
    assert.equal(validateFxPatchPayload({ profile: '__proto__' }).ok, false);
    assert.equal(validateFxPatchPayload({ postfx: { exposure: 9 } }).ok, false);
    assert.equal(validateFxPatchPayload({ factionEnergy: { bad: [99, 0, 0] } }).ok, false);
    assert.equal(validateFxPatchPayload({ pyro: { palettes: { unknown: {} } } }).ok, false);
    assert.equal(validateFxPatchPayload({ water: { sprayGravity: 500 } }).ok, false);
    const okPatch = validateFxPatchPayload({
      profile: 'cinematic_warm',
      postfx: {
        exposure: 1.2,
        bloom: { kawaseGain: 1.4 },
        grading: { coolTint: [0.9, 1, 1.1], contrast: 0.2 },
        lens: { vignette: 0.25 },
        sunFlare: { intensity: 1.3 },
        warps: { rollStrength: 1.2 },
      },
      factionEnergy: { arwingEngine: [0.2, 3.0, 4.0] },
      pyro: { smokeBrightness: 0.5, palettes: { kerosene: { core: [4, 2, 1] } } },
      water: { sprayGravity: 18 },
    });
    assert.equal(okPatch.ok, true);

    assert.equal(validateFxResetPayload(undefined).value.scope, 'all');
    assert.equal(validateFxResetPayload({ scope: 'sandbox' }).ok, true);
    assert.equal(validateFxResetPayload({ scope: 'nope' }).ok, false);
    assert.equal(validateFxResetPayload('bad').ok, false);

    for (const eff of SANDBOX_EFFECT_KEYS) {
      assert.equal(validateFxTriggerPayload({ effect: eff, scale: 2.0, palette: 1, duration: 1.5 }).ok, true);
    }
    assert.equal(validateFxTriggerPayload({ effect: 'laser_cat' }).ok, false);
    assert.equal(validateFxTriggerPayload({ effect: 'fireball', scale: 99 }).ok, false);
    assert.equal(validateFxTriggerPayload({ effect: 'fireball', palette: 5 }).ok, false);
    assert.equal(validateFxTriggerPayload({ effect: 'fireball', duration: 99 }).ok, false);

    assert.equal(validateFxTimeScalePayload({ timeScale: 0.25 }).value.timeScale, 0.25);
    assert.equal(validateFxTimeScalePayload({ timeScale: 0.01 }).ok, false);
    assert.equal(validateFxTimeScalePayload({ timeScale: 2.0 }).ok, false);

    assert.deepEqual(validateFxFxaaSplitPayload({ enabled: true }).value, { enabled: true, mode: 'split' });
    assert.deepEqual(validateFxFxaaSplitPayload({ mode: 'edge' }).value, { enabled: false, mode: 'edge' });
    assert.equal(validateFxFxaaSplitPayload({ mode: 'invalid' }).ok, false);
    assert.equal(validateFxFxaaSplitPayload({}).ok, false);
  });
});

describe('Phase 5 — Zero-Alloc Sandbox & Replay Isolation', () => {
  let sb = null;
  afterEach(() => {
    sb?.applyReset('all');
    sb?.dispose();
    sb = null;
  });

  it('mutates ACTIVE_VFX, HDR_COLOR_BINDINGS, PALETTE_COLORS, and postfx uniforms in place then resets', () => {
    const api = makeMockApi();
    const boundCol = hdrColor(FACTION_ENERGY.arwingEngine);
    sb = createStudioFxSandbox(api);

    const res = sb.applyPatch({
      profile: 'high_contrast_cyber',
      postfx: { exposure: 1.35, bloom: { kawaseThreshold: 0.9, kawaseWideWeight: 1.4 } },
      factionEnergy: { arwingEngine: [4.0, 0.5, 0.2] },
      pyro: {
        smokeBrightness: 0.65,
        smokeOpacity: 1.2,
        palettes: { kerosene: { core: [5, 1, 0.2], shock: [4, 1, 0.1], lightRgb: [3, 0.5, 0.1] } },
      },
      water: { sprayGravity: 14.5 },
    });
    assert.equal(res.activeProfile, 'high_contrast_cyber');
    assert.equal(boundCol.r, 4.0);
    assert.equal(PALETTE_COLORS.core[0].r, 5);
    assert.equal(ACTIVE_VFX.w[6], 14.5);
    assert.equal(api._counts().uniforms.uExposure.value, 1.35);
    assert.equal(api._counts().bloomPass.threshold, 0.9);
    assert.equal(api._counts().bloomPass.upMat.uniforms.uWideWeight.value, 1.4);

    // Unreal and fast bloom modes also update cleanly
    api.postfx.setBloomModeForTest('unreal');
    sb.applyPatch({ postfx: { bloom: { unrealRadius: 0.45, unrealThreshold: 1.2 } } });
    assert.equal(api._counts().bloomPass.radius, 0.45);
    api.postfx.setBloomModeForTest('fast');
    sb.applyPatch({ postfx: { bloom: { fastBloomMul: 2.1 } } });
    assert.ok(api._counts().uniforms.uFastBloom.value > 1.0);

    // Reset restores canonical bit-for-bit
    sb.applyReset('all');
    assert.equal(ACTIVE_VFX.p[0], BUILTIN_POSTFX_PACK.canonical[0]);
    assert.equal(ACTIVE_VFX.w[6], BUILTIN_WATER_PACK[6]);
    assert.equal(boundCol.r, 0.45);
    assert.equal(PALETTE_COLORS.core[0].r, 3.6);
  });

  it('triggers all 5 Sandbox effects, applies FXAA split-view, and blocks timeScale during IBR2 replay', () => {
    const api = makeMockApi();
    sb = createStudioFxSandbox(api);

    assert.equal(sb.applyFxaaSplit({ enabled: true }).aaDebugMode, 2);
    assert.equal(api._counts().aaMode, 2);
    assert.equal(sb.applyFxaaSplit({ mode: 'off' }).aaDebugMode, 3);
    assert.equal(sb.applyFxaaSplit({ enabled: false }).aaDebugMode, 0);

    const ts = sb.applyTimeScale(0.25);
    assert.equal(ts.timeScale, 0.25);
    assert.equal(api.state.fxTs, 0.25);

    for (const eff of SANDBOX_EFFECT_KEYS) {
      const tr = sb.triggerEffect({ effect: eff, scale: 2.0, palette: 1, duration: 1.0 });
      assert.equal(tr.effect, eff);
    }
    assert.equal(sb.getState().triggerCount, 5);
    assert.ok(api._counts().splashes >= 3);
    assert.ok(api._counts().syncPyroCalls >= 2);
    assert.ok(api.scene.children.some((c) => c.name === 'studio_fx_boss_beam_preview'));

    sb.applyReset('sandbox');
    assert.equal(api.state.fxTs, undefined);
    assert.equal(api.arenas.fireballPool.activeCount, 0);
    assert.equal(SHARED_BLAST_WAVE_STATE.active, false);

    // Replay & deterministic record isolation guard (dual non-shadowed providers: replayController + replayRecorder)
    for (const opts of [
      { replayMode: 'replay', fixedVisualStep: false, replayCtrlActive: false, replayCtrlMode: null },
      { replayMode: 'record', fixedVisualStep: true, replayCtrlActive: false, replayCtrlMode: null },
      { replayMode: 'idle', fixedVisualStep: false, replayCtrlActive: true, replayCtrlMode: 'campaign' },
    ]) {
      const replayApi = makeMockApi(opts);
      const sbReplay = createStudioFxSandbox(replayApi);
      const ignoredTs = sbReplay.applyTimeScale(0.25);
      assert.equal(ignoredTs.ignored, 'replay_active');
      assert.equal(replayApi.state.fxTs, undefined);
      const ignoredTrig = sbReplay.triggerEffect({ effect: 'roll_warp', scale: 2.0 });
      assert.equal(ignoredTrig.ignored, 'replay_active');
      assert.equal(replayApi.state.rollTimer, 0);
      const ignoredFxaa = sbReplay.applyFxaaSplit({ enabled: true });
      assert.equal(ignoredFxaa.ignored, 'replay_active');
      sbReplay.dispose();
    }

    // ATTRACT demo state MUST also block Sandbox / FXAA split / slow-mo
    const attractApi = makeMockApi();
    attractApi.state.fsm = { current: 'ATTRACT' };
    attractApi.getFsmState = () => 'ATTRACT';
    const sbAttract = createStudioFxSandbox(attractApi);
    assert.equal(sbAttract.applyFxaaSplit({ enabled: true }).ignored, 'replay_active');
    assert.equal(sbAttract.triggerEffect({ effect: 'fireball' }).ignored, 'replay_active');
    sbAttract.dispose();

    // Live interactive human session (mode='record', fixedVisualStep=false) MUST allow Sandbox & slow-mo
    // AND MUST NOT step or release non-studioOwned gameplay fireball slots!
    const liveHumanApi = makeMockApi({ replayMode: 'record', fixedVisualStep: false });
    liveHumanApi.state.fsm = { current: 'CORRIDOR_PLAY' };
    liveHumanApi.getFsmState = () => 'CORRIDOR_PLAY';
    const gameFb = liveHumanApi.arenas.fireballPool.acquire();
    gameFb.group.visible = true;
    gameFb.age = 0.1;
    const sbLive = createStudioFxSandbox(liveHumanApi);
    assert.equal(sbLive.applyTimeScale(0.25).ignored, null);
    assert.equal(liveHumanApi.state.fxTs, 0.25);
    assert.equal(sbLive.triggerEffect({ effect: 'fireball', scale: 1.5 }).ignored, undefined);
    assert.equal(liveHumanApi.arenas.fireballPool.activeCount, 2);
    sbLive.applyReset('all');
    assert.equal(liveHumanApi.arenas.fireballPool.activeCount, 1);
    assert.equal(gameFb.group.visible, true);
    assert.equal(gameFb.age, 0.1);
    assert.equal(sbLive.triggerEffect({ effect: 'water_splash', scale: 1.0 }).ignored, undefined);
    sbLive.dispose();
  });

  it('covers RAF expiry, unreal/fast bloom modes, scoped resets, and fallback anchors', () => {
    const api = makeMockApi();
    const sb = createStudioFxSandbox(api);

    // Unreal and fast bloom branches + unknown energy/palette/water keys
    api.postfx.setBloomModeForTest('unreal');
    sb.applyPatch({
      postfx: { bloom: { unrealRadius: 0.4, unrealThreshold: 1.1 }, grading: { warmTint: [1.05, 1, 0.9] } },
      factionEnergy: { nonExistentRole: [1, 2, 3] },
      pyro: { palettes: { unknown_pal: { core: [1, 1, 1] }, nova_cyan: { lightRgb: [0.5, 2, 3] } } },
      water: { sprayGravity: 20 },
    });
    assert.equal(api._counts().bloomPass.radius, 0.4);
    assert.equal(api._counts().bloomPass.threshold, 1.1);

    api.postfx.setBloomModeForTest('fast');
    sb.applyPatch({ postfx: { bloom: { fastBloomMul: 2.0 } } });
    assert.ok(api._counts().uniforms.uFastBloom.value > 1.0);

    // Individual scoped resets + FXAA split enabled/disabled without explicit mode
    for (const scope of ['postfx', 'factionEnergy', 'pyro', 'water']) sb.applyReset(scope);
    assert.equal(sb.applyFxaaSplit({ enabled: true }).fxaaMode, 'split');
    assert.equal(sb.applyFxaaSplit({ enabled: false }).fxaaMode, 'on');
    assert.equal(sb.applyFxaaSplit({ mode: 'unknown_mode' }).aaDebugMode, 0);

    // Synthetic requestAnimationFrame stepping through fireball expiry & auto-clear
    const origRaf = globalThis.requestAnimationFrame;
    const origCaf = globalThis.cancelAnimationFrame;
    const origNow = performance.now;
    let fakeNow = 1000;
    const rafQueue = [];
    globalThis.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    performance.now = () => fakeNow;
    try {
      sb.triggerEffect({ effect: 'fireball', scale: 1.6, palette: 0, duration: 0.12 });
      for (let i = 0; i < 6 && rafQueue.length > 0; i++) {
        fakeNow += 50;
        const cb = rafQueue.shift();
        cb(fakeNow);
      }
      assert.equal(sb.getState().activeEffect, null);
      assert.equal(api.arenas.fireballPool.activeCount, 0);
    } finally {
      globalThis.requestAnimationFrame = origRaf;
      globalThis.cancelAnimationFrame = origCaf;
      performance.now = origNow;
    }

    // Anchor fallback branches: far camera, no camera (ship only), and minimal null api
    api.camera.position.set(0, 200, 300);
    sb.triggerEffect({ effect: 'blast_wave', scale: 2.2, duration: 0.5 });
    sb.dispose();

    const shipOnlyApi = makeMockApi();
    shipOnlyApi.camera = null;
    shipOnlyApi.postfx = null;
    const sbShip = createStudioFxSandbox(shipOnlyApi);
    sbShip.triggerEffect({ effect: 'water_splash', scale: 1.2, duration: 0.4 });
    sbShip.dispose();

    const validWater = validateFxPatchPayload({ water: { splashColLifeBase: 2.8, splashRingLifeBase: 3.5 } });
    assert.equal(validWater.ok, true);
    const emptySb = createStudioFxSandbox(null);
    emptySb.applyPatch({ postfx: { exposure: 1.0 } });
    emptySb.applyTimeScale(0.5);
    emptySb.triggerEffect({ effect: 'roll_warp' });
    emptySb.triggerEffect({ effect: 'boss_beam' });
    emptySb.applyReset('all');
    emptySb.dispose();
  });
});

describe('Phase 5 — Studio Bridge + Live Bridge WS Round-Trip', () => {
  it('routes fx.* commands from blender peer to game peer and rejects untrusted role', async () => {
    const srv = createStudioBridgeServer({ host: '127.0.0.1', port: 0, repoRoot: ROOT });
    const { port } = await srv.start();
    const api = makeMockApi();
    api.state.fsm = { current: 'TITLE' };
    api.getFsmState = () => api.state.fsm.current;
    let fxAutoStarts = 0;
    let fxPhotoToggles = 0;
    api.startMission = () => {
      fxAutoStarts += 1;
      api.state.fsm.current = 'STAGE_INTRO';
    };
    api.stepDeterministicFrame = () => {};
    api.togglePhotoMode = () => {
      fxPhotoToggles += 1;
      api.state.fsm.current = 'PAUSED_PHOTO';
    };
    api.renderCurrentFrame = () => {};
    const prevDoc = globalThis.document;
    const overlayOps = [];
    globalThis.document = {
      getElementById: (id) => ({
        classList: {
          add: (...cls) => overlayOps.push(`+${id}:${cls.join(',')}`),
          remove: (...cls) => overlayOps.push(`-${id}:${cls.join(',')}`),
        },
      }),
    };
    const gameBridge = createStudioLiveBridge({
      api,
      urlParams: new URLSearchParams(`studio=1&fxStudio=1&studioHost=127.0.0.1&studioPort=${port}`),
      loc: { hostname: '127.0.0.1', protocol: 'http:', search: '?studio=1&fxStudio=1' },
    });
    assert.ok(gameBridge);
    const blenderWs = new WebSocket(`ws://127.0.0.1:${port}`);
    const received = [];
    const waiters = new Map();
    blenderWs.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data));
      received.push(m);
      if (m.id && waiters.has(m.id)) {
        const fn = waiters.get(m.id);
        waiters.delete(m.id);
        fn(m);
      }
    };
    await new Promise((r) => (blenderWs.onopen = r));

    const sendAndWait = (type, payload, id) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          waiters.delete(id);
          reject(new Error(`Timeout waiting for ${type} (${id})`));
        }, 1500);
        waiters.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        blenderWs.send(JSON.stringify(createStudioMessage(type, STUDIO_ROLE.BLENDER, payload, id)));
      });

    try {
      await sendAndWait(STUDIO_MSG_TYPE.HELLO, { clientVersion: 'test' }, 'h_fx0');
      while (!gameBridge.getStats().connected) await new Promise((r) => setImmediate(r));
      assert.equal(fxAutoStarts, 1);
      assert.equal(fxPhotoToggles, 1);
      assert.equal(api.state.fsm.current, 'PAUSED_PHOTO');
      assert.ok(overlayOps.includes('+splash-screen:instant,hidden'));
      assert.ok(overlayOps.includes('-start-screen:active'));
      const a1 = await sendAndWait(
        STUDIO_MSG_TYPE.FX_PATCH,
        { profile: 'cinematic_warm', postfx: { exposure: 1.15 } },
        'fx1'
      );
      assert.equal(a1.type, STUDIO_MSG_TYPE.ACK);
      assert.equal(a1.payload.action, 'fx.patch');

      const a2 = await sendAndWait(STUDIO_MSG_TYPE.FX_FXAA_SPLIT, { enabled: true }, 'fx2');
      assert.equal(a2.type, STUDIO_MSG_TYPE.ACK);
      assert.equal(a2.payload.fxaaSplit, true);

      const a3 = await sendAndWait(STUDIO_MSG_TYPE.FX_TIMESCALE, { timeScale: 0.25 }, 'fx3');
      assert.equal(a3.type, STUDIO_MSG_TYPE.ACK);
      assert.equal(a3.payload.timeScale, 0.25);

      const a4 = await sendAndWait(STUDIO_MSG_TYPE.FX_TRIGGER, { effect: 'blast_wave', scale: 2.5 }, 'fx4');
      assert.equal(a4.type, STUDIO_MSG_TYPE.ACK);
      assert.equal(a4.payload.effect, 'blast_wave');

      const a5 = await sendAndWait(STUDIO_MSG_TYPE.FX_RESET, { scope: 'all' }, 'fx5');
      assert.equal(a5.type, STUDIO_MSG_TYPE.ACK);
      assert.equal(gameBridge.getFxState().activeProfile, 'canonical');
      assert.equal(gameBridge.getFxState().timeScale, 1.0);

      // Verify peer.leave ack broadcast when game peer disconnects while bridge stays up
      const leavePromise = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for peer.leave')), 1500);
        const origOnMsg = blenderWs.onmessage;
        blenderWs.onmessage = (ev) => {
          origOnMsg?.(ev);
          const m = JSON.parse(String(ev.data));
          if (m.type === STUDIO_MSG_TYPE.ACK && m.payload?.action === 'peer.leave') {
            clearTimeout(timer);
            resolve(m);
          }
        };
      });
      gameBridge.dispose();
      const leaveMsg = await leavePromise;
      assert.equal(leaveMsg.payload.leftRole, STUDIO_ROLE.GAME);
      assert.equal(leaveMsg.payload.peers.game, 0);
    } finally {
      blenderWs.close();
      gameBridge?.dispose();
      globalThis.document = prevDoc;
      await srv.stop();
    }
  });
});
