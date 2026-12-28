// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';

import { createDomMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import {
  compileBranchDelta,
  compileCorridorSpline,
  createCorridorFrameOut,
  evaluateCorridorSpline,
  projectRailLocalToCameraFrame,
} from '../src/core/corridorSpline.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { validateLevelDefinition } from '../src/core/levelSchema.js';
import { buildV2RailDemoLevel } from '../src/core/v2DemoLevel.js';
import { createCameraDirector } from '../src/gameplay/cameraDirector.js';
import { createShipDamageState } from '../src/gameplay/shipDamage.js';
import { createV2RailRuntime, stepV2RailDirector, updateTelegraphState } from '../src/gameplay/v2RailRuntime.js';
import { createV2ForkBeacons } from '../src/graphics/v2ForkBeacons.js';
import { createHudController } from '../src/ui/hud.js';
import { LEVEL_HUD_META, formatSectorTransition } from '../src/ui/statusStrings.js';
import { createV2ForkHud, formatForkLaneLabel, formatV2ActTag } from '../src/ui/v2ForkHud.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function makeCompiledS4Level() {
  const raw = buildV2RailDemoLevel();
  const val = validateLevelDefinition(raw);
  assert.equal(val.ok, true, val.errors.join(', '));
  const lvl = val.value;
  const compiledCorridorSpline = compileCorridorSpline(lvl.corridorSpline);
  const compiledBranches = new Map();
  for (const seg of lvl.segments) {
    if (seg.kind !== 'branch_split') continue;
    const map = new Map();
    for (const [bId, bDef] of Object.entries(seg.branches)) {
      map.set(bId, compileBranchDelta(bId, bDef, seg.startS, seg.reconvergeS));
    }
    compiledBranches.set(seg.id, map);
  }
  return { ...lvl, compiledCorridorSpline, compiledBranches };
}

function makeTestKin(floorY = 0) {
  return {
    shipPos: new THREE.Vector3(0, floorY + 6.5, 0),
    shipPrevPos: new THREE.Vector3(0, floorY + 6.5, 0),
    shipLocal: { s: 0, u: 0, v: 6.5 },
    shipJolt: new THREE.Vector3(),
    camPos: new THREE.Vector3(0, floorY + 9, 18),
    camPrevPos: new THREE.Vector3(0, floorY + 9, 18),
    camVel: new THREE.Vector3(),
    lookPos: new THREE.Vector3(0, floorY + 6, -40),
    lookVel: new THREE.Vector3(),
    camQuat: new THREE.Quaternion(),
    camPrevQuat: new THREE.Quaternion(),
    camShake: new THREE.Vector3(),
    camPrevShake: new THREE.Vector3(),
    camRoll: 0,
    camRollVel: 0,
    bank: 0,
    focal: 45,
    prevFocal: 45,
    focalVel: 0,
  };
}

function makeMockOutbox() {
  const events = [];
  return {
    events,
    emit(...args) {
      events.push(args);
    },
  };
}

test('v2ForkBeacons stays hidden on v1/Phase 2/non-telegraph, aligns in Bishop 3D frame, color-codes & highlights aim', () => {
  const lvl = makeCompiledS4Level();
  const rail = createV2RailRuntime(lvl);
  assert.ok(rail);
  const scene = new THREE.Scene();
  const beacons = createV2ForkBeacons(scene);
  assert.equal(scene.children.includes(beacons.group), true);
  assert.equal(beacons.group.name, 'v2-fork-beacons');
  assert.ok(beacons.getStats().meshCount <= 8, 'mesh count must stay <= 8');
  assert.equal(beacons.group.visible, false);

  const kin = makeTestKin();
  const state = { v2Rail: null, fsm: { activePhase: 1 } };
  beacons.update(state, kin, 500, 1.0);
  assert.equal(beacons.group.visible, false);
  assert.equal(beacons.getStats().drawCalls, 0);

  // Switch to S4 v2 rail outside telegraph window
  state.v2Rail = rail;
  updateTelegraphState(rail, 100, null, true);
  beacons.update(state, kin, 100, 1.0);
  assert.equal(beacons.group.visible, false);

  // Enter first fork telegraph window (act2_island_fork: startS=680, leadS=340)
  const curS = 500;
  rail.shipU = -8;
  rail.shipV = 8;
  evaluateCorridorSpline(rail.spline, curS, rail.frame, null);
  updateTelegraphState(rail, curS, null, true);
  assert.equal(rail.telegraphActive, true);
  assert.equal(rail.telegraphAimedBranchId, 'high_ridge');

  beacons.update(state, kin, curS, 2.5);
  const statsL = beacons.getStats();
  assert.equal(statsL.visible, true);
  assert.equal(statsL.drawCalls, statsL.meshCount);
  assert.equal(statsL.aimedBranchId, 'high_ridge');
  assert.equal(statsL.telegraphSegmentId, 'act2_island_fork');
  assert.equal(statsL.colorLeft, 0xffb020); // rewardBonus > 0 -> Amber
  assert.equal(statsL.colorRight, 0x3be8a8); // speedMul 1.22 > 1.05 -> Emerald

  // Exact Bishop camera-frame projection check for divider (u=0, minY) and left/right lane centers
  const pf = createCorridorFrameOut();
  const gf = createCorridorFrameOut();
  const sc = createCorridorFrameOut();
  evaluateCorridorSpline(rail.spline, curS, pf, null);
  evaluateCorridorSpline(rail.spline, 680, gf, null);
  const expectedDiv = projectRailLocalToCameraFrame(
    rail.spline,
    pf,
    680,
    0,
    gf.minY,
    null,
    { x: 0, y: 0, z: 0 },
    sc
  );
  const divider = beacons.group.getObjectByName('v2-fork-divider');
  assert.ok(Math.abs(divider.position.x - expectedDiv.x) < 1e-4);
  assert.ok(Math.abs(divider.position.y - expectedDiv.y) < 1e-4);
  assert.ok(Math.abs(divider.position.z - expectedDiv.z) < 1e-4);

  const leftGate = beacons.group.getObjectByName('v2-fork-gate-left');
  const rightGate = beacons.group.getObjectByName('v2-fork-gate-right');
  assert.ok(leftGate.material.opacity > rightGate.material.opacity);
  assert.ok(leftGate.scale.x > rightGate.scale.x);

  // Switch aim to right lane (low_gorge) near gate -> highlight flips & early lead chevron culled
  rail.shipU = 10;
  updateTelegraphState(rail, 640, null, true);
  beacons.update(state, kin, 640, 3.0);
  assert.equal(beacons.getStats().aimedBranchId, 'low_gorge');
  assert.ok(rightGate.material.opacity > leftGate.material.opacity);
  assert.ok(rightGate.scale.x > leftGate.scale.x);

  // Fallback renderScrollZ & kin=null + raw seg.branches neutral color coding (rewardBonus=0, speedMul=1.0 -> cyan)
  const neutralRail = createV2RailRuntime(lvl);
  neutralRail.compiledBranches = null;
  neutralRail.segments[1] = {
    ...neutralRail.segments[1],
    branches: {
      ...neutralRail.segments[1].branches,
      low_gorge: { ...neutralRail.segments[1].branches.low_gorge, rewardBonus: 0, speedMul: 1.0 },
    },
  };
  evaluateCorridorSpline(neutralRail.spline, 500, neutralRail.frame, null);
  updateTelegraphState(neutralRail, 500, null, true);
  neutralRail.telegraphAimedBranchId = null;
  beacons.update({ v2Rail: neutralRail, fsm: { activePhase: 1 } }, null);
  assert.equal(beacons.getStats().colorRight, 0x38d6ff);

  // Phase 2 hides beacons immediately
  beacons.update({ v2Rail: rail, fsm: { activePhase: 2 } }, kin, 640, 3.0);
  assert.equal(beacons.group.visible, false);

  // Empty gates or missing telegraph segment gracefully hides
  const savedGates = rail.segments[1].gates;
  rail.segments[1].gates = [];
  beacons.update({ v2Rail: rail, fsm: { activePhase: 1 } }, kin, 500, 3.0);
  assert.equal(beacons.group.visible, false);
  rail.segments[1].gates = savedGates;

  rail.telegraphSegmentId = 'nonexistent_seg';
  beacons.update({ v2Rail: rail, fsm: { activePhase: 1 } }, kin, 500, 3.0);
  assert.equal(beacons.group.visible, false);

  beacons.dispose();
  assert.equal(scene.children.includes(beacons.group), false);
});

test('v2RailRuntime telegraph metadata, reconvergeBlend ramp & adaptive cameraDirector guidance (v1 bit-exact no-op)', () => {
  const lvl = makeCompiledS4Level();
  const rail = createV2RailRuntime(lvl);
  const kin = makeTestKin();
  const outbox = makeMockOutbox();
  const state = {
    v2Rail: null,
    worldScrollZ: 0,
    plateauY: 0,
    score: 0,
    trauma: 0,
    traumaTime: 0,
    fsm: { activePhase: 1 },
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  // Baseline v1 camera step (must stay bit-exact with no rail ops)
  const camV1 = createCameraDirector({ state, kin });
  camV1.stepCamera(1 / 60, 0, 45);
  const v1Focal = kin.focal;
  const v1CamZ = kin.camPos.z;
  const v1CamY = kin.camPos.y;
  const v1Roll = kin.camRoll;
  assert.equal(Number.isFinite(v1Focal), true);

  // v2 telegraph ramp inside act2_island_fork (startS=680, leadS=340)
  const hook = { spawnEnemy() {}, spawnRing() {}, outbox, fsm: { dispatch() {} } };
  const kinForkL = makeTestKin();
  const stateForkL = { ...state, v2Rail: createV2RailRuntime(lvl), worldScrollZ: 600 };
  kinForkL.shipPos.set(-10, 8, 0);
  stepV2RailDirector(stateForkL, kinForkL, 1 / 60, hook);
  assert.equal(stateForkL.v2Rail.telegraphActive, true);
  assert.equal(stateForkL.v2Rail.telegraphLeadS, 340);
  assert.equal(stateForkL.v2Rail.telegraphAimedBranchId, 'high_ridge');
  assert.equal(stateForkL.v2Rail.reconvergeBlend, 0);

  const kinForkR = makeTestKin();
  const stateForkR = { ...state, v2Rail: createV2RailRuntime(lvl), worldScrollZ: 600 };
  kinForkR.shipPos.set(10, 8, 0);
  stepV2RailDirector(stateForkR, kinForkR, 1 / 60, hook);
  assert.equal(stateForkR.v2Rail.telegraphAimedBranchId, 'low_gorge');

  // Compare camera guidance vs plain non-telegraph rail at identical s
  const kinNoTele = makeTestKin();
  const stateNoTele = { ...state, v2Rail: createV2RailRuntime(lvl), worldScrollZ: 600 };
  evaluateCorridorSpline(stateNoTele.v2Rail.spline, 600, stateNoTele.v2Rail.frame, null);
  createCameraDirector({ state: stateNoTele, kin: kinNoTele }).stepCamera(1 / 60, 0, 45);
  createCameraDirector({ state: stateForkL, kin: kinForkL }).stepCamera(1 / 60, 0, 45);
  createCameraDirector({ state: stateForkR, kin: kinForkR }).stepCamera(1 / 60, 0, 45);

  assert.ok(kinForkL.focal < kinNoTele.focal, 'fork approach should widen FOV (lower focal mm)');
  assert.ok(kinForkL.camPos.z > kinNoTele.camPos.z, 'fork approach should pull camera back');
  assert.ok(kinForkL.camPos.y > kinNoTele.camPos.y, 'fork approach should lift camera slightly');
  assert.ok(
    kinForkL.lookPos.x < kinForkR.lookPos.x,
    'aimed left lane should bias lookX left relative to aimed right lane'
  );

  // Reconvergence blend: ramp pre-reconverge (reconvergeS=1240 -> 1185 is midpoint of last 110m) and post (1285)
  const rState = { ...state, v2Rail: rail, worldScrollZ: 690 };
  const rKin = makeTestKin();
  stepV2RailDirector(rState, rKin, 1 / 60, hook);
  assert.equal(rail.activeBranchId, 'high_ridge');
  assert.equal(rail.reconvergeBlend, 0);

  rState.worldScrollZ = 1185;
  stepV2RailDirector(rState, rKin, 1 / 60, hook);
  assert.ok(rail.reconvergeBlend > 0.45 && rail.reconvergeBlend < 0.55);

  rState.worldScrollZ = 1239;
  stepV2RailDirector(rState, rKin, 1 / 60, hook);
  assert.ok(rail.reconvergeBlend > 0.99);

  // Compare camera roll sensitivity with vs without reconvergeBlend
  rail.frame.rollRad = 0.5;
  const kNoBlend = makeTestKin();
  const sNoBlend = { ...rState, v2Rail: { ...rail, reconvergeBlend: 0 } };
  createCameraDirector({ state: sNoBlend, kin: kNoBlend }).stepCamera(1 / 60, 0, 45);
  const kWithBlend = makeTestKin();
  const sWithBlend = { ...rState, v2Rail: { ...rail, reconvergeBlend: 1 } };
  createCameraDirector({ state: sWithBlend, kin: kWithBlend }).stepCamera(1 / 60, 0, 45);
  assert.ok(
    Math.abs(kWithBlend.camRoll) < Math.abs(kNoBlend.camRoll),
    'reconvergeBlend must damp roll sensitivity'
  );

  // Cross reconvergeS=1240 -> post-reconvergence decays smoothly over 90m
  rState.worldScrollZ = 1285;
  stepV2RailDirector(rState, rKin, 1 / 60, hook);
  assert.equal(rail.activeBranchId, null);
  assert.ok(rail.reconvergeBlend > 0.45 && rail.reconvergeBlend < 0.55);

  rState.worldScrollZ = 1340;
  stepV2RailDirector(rState, rKin, 1 / 60, hook);
  assert.equal(rail.reconvergeBlend, 0);

  // Re-verify v1 kinematics stay unaffected by v2 state mutations
  const kinV1b = makeTestKin();
  createCameraDirector({ state, kin: kinV1b }).stepCamera(1 / 60, 0, 45);
  assert.equal(kinV1b.focal, v1Focal);
  assert.equal(kinV1b.camPos.z, v1CamZ);
  assert.equal(kinV1b.camPos.y, v1CamY);
  assert.equal(kinV1b.camRoll, v1Roll);
});

test('Deep Flight HUD #hud-fork-guide, LEVEL_HUD_META[4], 10m quantization, zero churn & CSS token parity', () => {
  assert.equal(LEVEL_HUD_META[4].sectorCode, 'SECTOR 04');
  assert.equal(LEVEL_HUD_META[4].sectorName, 'BISHOP CANYON');
  assert.equal(LEVEL_HUD_META[4].p1Tag, 'SECTOR 04 // BISHOP CANYON');
  assert.equal(formatSectorTransition('', 'SECTOR 04 // BISHOP CANYON FORK').code, 'SECTOR 04');
  assert.equal(
    formatForkLaneLabel({ branchId: 'high_ridge', label: 'LEFT // HIGH RIDGE (+1500)' }),
    'HIGH RIDGE (+1500)'
  );
  assert.equal(formatForkLaneLabel({ branchId: 'low_gorge' }), 'LOW GORGE');
  assert.equal(formatForkLaneLabel(null), '');
  assert.equal(formatV2ActTag('SECTOR 04 // BISHOP CANYON', null), 'SECTOR 04 // BISHOP CANYON');
  assert.equal(
    formatV2ActTag('SECTOR 04 // BISHOP CANYON', { activeBranchId: 'high_ridge' }),
    'SECTOR 04 // BISHOP CANYON // HIGH RIDGE'
  );

  // Static HTML/CSS guardrails: no inline styles in index.html fork guide, no custom --* outside tokens.css
  const html = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  const fgMatch = html.match(/<div[^>]*id="hud-fork-guide"[^>]*>/);
  assert.ok(fgMatch, 'index.html must contain #hud-fork-guide');
  assert.equal(/style=/i.test(fgMatch[0]), false, '#hud-fork-guide must not use inline styles');

  const mainCss = fs.readFileSync(path.join(REPO_ROOT, 'styles/main.css'), 'utf8');
  const fgCssIdx = mainCss.indexOf('#hud-fork-guide.fork-guide');
  assert.ok(fgCssIdx > 0, 'styles/main.css must style #hud-fork-guide.fork-guide');
  const fgBlock = mainCss.slice(fgCssIdx, fgCssIdx + 1800);
  assert.equal(/--[a-z0-9-]+\s*:/i.test(fgBlock), false, 'fork-guide CSS must not declare new custom properties');
  assert.ok(fgBlock.includes('body.photo-mode #hud-fork-guide'));
  assert.ok(fgBlock.includes('body.analysis-open #hud-fork-guide'));

  // Dynamic HUD controller behavior & zero redundant DOM writes
  const { makeEl } = createDomMock();
  document.getElementById('bomb-pips').children = [makeEl('s'), makeEl('s'), makeEl('s')];
  document.getElementById('boss-barricade-pips').children = [makeEl('s'), makeEl('s'), makeEl('s'), makeEl('s')];

  const lvl = makeCompiledS4Level();
  const rail = createV2RailRuntime(lvl);
  const state = {
    level: 4,
    phaseTimer: 10,
    phase1Duration: 60,
    simTime: 10,
    shield: 100,
    boost: 100,
    weaponTier: 2,
    bombs: 3,
    score: 0,
    phaseInvulnTimer: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    v2Rail: null,
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const elForkGuide = document.getElementById('hud-fork-guide');
  const elForkLeft = document.getElementById('fork-left');
  const elForkRight = document.getElementById('fork-right');
  const elForkDist = document.getElementById('fork-dist');
  const v2ForkHud = createV2ForkHud({
    elForkGuide,
    elForkLeft,
    elForkRight,
    elForkDist,
    domCache: Object.create(null),
  });

  const hud = createHudController({
    state,
    boss: { root: { visible: false }, shieldGens: [] },
    arenas: { allEnemySlots: [] },
    camera: new THREE.PerspectiveCamera(),
    settings: { ...defaultSettings, fpsFloor: 0 },
    isProfilerOpen: () => false,
    v2ForkHud,
  });
  let distWrites = 0;
  let distVal = '';
  Object.defineProperty(elForkDist, 'textContent', {
    get: () => distVal,
    set: (v) => {
      distWrites++;
      distVal = v;
    },
  });
  let leftToggles = 0;
  const origLeftToggle = elForkLeft.classList.toggle;
  elForkLeft.classList.toggle = (c, f) => {
    leftToggles++;
    return origLeftToggle(c, f);
  };

  const hist = new Float64Array(120);
  hist[0] = 16.6;
  const stats = { frameHistoryMs: hist, frameCount: 1, lastSimCpuMs: 0.2, lastPrepCpuMs: 0.1, lastSubCpuMs: 0.5 };

  // Hidden on v1 (v2Rail === null)
  hud.updateHud(1000, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), true);
  assert.equal(distWrites, 0);

  // Visible during S4 telegraph with 10m quantization
  state.v2Rail = rail;
  rail.shipU = -10;
  updateTelegraphState(rail, 547, null, true); // dist = 133 -> ceil to 140M
  hud.updateHud(1016, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), false);
  assert.equal(distVal, '140M');
  assert.equal(elForkLeft.textContent, 'HIGH RIDGE (+1500)');
  assert.equal(elForkRight.textContent, 'FAST GORGE (1.22X)');
  assert.equal(elForkLeft.classList.contains('is-aimed'), true);
  assert.equal(elForkLeft.classList.contains('is-reward'), true);
  assert.equal(elForkRight.classList.contains('is-aimed'), false);
  assert.equal(elForkRight.classList.contains('is-fast'), true);
  const writesAfterShow = distWrites;
  const togglesAfterShow = leftToggles;

  // Steady frames within same 10m bucket -> ZERO redundant DOM writes or toggles
  rail.telegraphDistS = 131.2;
  hud.updateHud(1032, stats);
  rail.telegraphDistS = 130.1;
  hud.updateHud(1048, stats);
  assert.equal(distWrites, writesAfterShow);
  assert.equal(leftToggles, togglesAfterShow);

  // Cross into next 10m bucket and flip aim right
  rail.shipU = 12;
  updateTelegraphState(rail, 558, null, true); // dist = 122 -> 130M
  hud.updateHud(1064, stats);
  assert.equal(distVal, '130M');
  assert.equal(elForkLeft.classList.contains('is-aimed'), false);
  assert.equal(elForkRight.classList.contains('is-aimed'), true);

  // Active branch traversal updates #phase-tag and #sector-obj, hides fork guide
  rail.telegraphActive = false;
  rail.activeBranchId = 'low_gorge';
  hud.updateHud(1080, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('phase-tag').textContent, 'SECTOR 04 // BISHOP CANYON // LOW GORGE');
  assert.equal(document.getElementById('sector-obj').textContent, 'ACTIVE ROUTE // LOW GORGE');

  // Raw seg.branches fallback (no compiledBranches) & empty gates must hide #hud-fork-guide
  rail.activeBranchId = null;
  rail.telegraphActive = true;
  rail.compiledBranches = null;
  hud.updateHud(1096, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), false);
  // Reversed gate order (right before left) must still map left/right lanes distinctly
  rail.telegraphGates = [
    { branchId: 'low_gorge', uRange: [0, 26], label: 'RIGHT // FAST GORGE (1.22X)' },
    { branchId: 'high_ridge', uRange: [-26, 0], label: 'LEFT // HIGH RIDGE (+1500)' },
  ];
  rail.telegraphAimedBranchId = 'high_ridge';
  hud.updateHud(1104, stats);
  assert.equal(elForkLeft.textContent, 'HIGH RIDGE (+1500)');
  assert.equal(elForkRight.textContent, 'FAST GORGE (1.22X)');
  assert.equal(elForkLeft.classList.contains('is-aimed'), true);
  assert.equal(elForkRight.classList.contains('is-aimed'), false);

  rail.telegraphGates = [];
  hud.updateHud(1112, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), true);
});

test('240 consecutive 120 Hz frames reuse cached distance/labels in updateForkGuideHud & v2ForkBeacons.update', () => {
  const { makeEl } = createDomMock();
  document.getElementById('bomb-pips').children = [makeEl('s'), makeEl('s'), makeEl('s')];
  document.getElementById('boss-barricade-pips').children = [makeEl('s'), makeEl('s'), makeEl('s'), makeEl('s')];

  const lvl = makeCompiledS4Level();
  const rail = createV2RailRuntime(lvl);
  const state = {
    level: 4,
    phaseTimer: 10,
    phase1Duration: 60,
    simTime: 10,
    shield: 100,
    boost: 100,
    weaponTier: 2,
    bombs: 3,
    score: 0,
    phaseInvulnTimer: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    v2Rail: rail,
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const elForkDist = document.getElementById('fork-dist');
  const elForkLeft = document.getElementById('fork-left');
  const elForkRight = document.getElementById('fork-right');
  const elForkGuide = document.getElementById('hud-fork-guide');
  const v2ForkHud = createV2ForkHud({
    elForkGuide,
    elForkLeft,
    elForkRight,
    elForkDist,
    domCache: Object.create(null),
  });

  const hud = createHudController({
    state,
    boss: { root: { visible: false }, shieldGens: [] },
    arenas: { allEnemySlots: [] },
    camera: new THREE.PerspectiveCamera(),
    settings: { ...defaultSettings, fpsFloor: 0 },
    isProfilerOpen: () => false,
    v2ForkHud,
  });
  let distWrites = 0;
  let distVal = '';
  let leftWrites = 0;
  let leftVal = '';
  let rightWrites = 0;
  let rightVal = '';
  Object.defineProperty(elForkDist, 'textContent', {
    get: () => distVal,
    set: (v) => {
      distWrites++;
      distVal = v;
    },
  });
  Object.defineProperty(elForkLeft, 'textContent', {
    get: () => leftVal,
    set: (v) => {
      leftWrites++;
      leftVal = v;
    },
  });
  Object.defineProperty(elForkRight, 'textContent', {
    get: () => rightVal,
    set: (v) => {
      rightWrites++;
      rightVal = v;
    },
  });

  const scene = new THREE.Scene();
  const beacons = createV2ForkBeacons(scene);
  const kin = makeTestKin();
  const hist = new Float64Array(120);
  hist[0] = 8.33;
  const stats = { frameHistoryMs: hist, frameCount: 1, lastSimCpuMs: 0.1, lastPrepCpuMs: 0.1, lastSubCpuMs: 0.2 };

  rail.shipU = -10;
  evaluateCorridorSpline(rail.spline, 541, rail.frame, null);
  updateTelegraphState(rail, 541, null, true); // dist = 139 -> 140M bucket

  for (let i = 0; i < 240; i++) {
    // Drift gently within the same 10m bucket (139 -> 130.04m)
    const s = 541 + i * 0.037;
    rail.telegraphDistS = 680 - s;
    beacons.update(state, kin, s, i / 120);
    hud.updateHud(2000 + i * 8.33, stats);
  }

  assert.equal(distWrites, 1, '240 frames inside same 10m bucket must write fork distance exactly once');
  assert.equal(leftWrites, 1, '240 frames on same fork must write left label exactly once');
  assert.equal(rightWrites, 1, '240 frames on same fork must write right label exactly once');
  assert.equal(beacons.getStats().updates, 240);
  assert.equal(beacons.getStats().visible, true);

  beacons.dispose();
});

test('createHudController lazily loads v2ForkHud only when state.v2Rail is truthy', async () => {
  const { makeEl } = createDomMock();
  document.getElementById('bomb-pips').children = [makeEl('s'), makeEl('s'), makeEl('s')];
  document.getElementById('boss-barricade-pips').children = [makeEl('s'), makeEl('s'), makeEl('s'), makeEl('s')];

  const lvl = makeCompiledS4Level();
  const rail = createV2RailRuntime(lvl);
  const state = {
    level: 4,
    phaseTimer: 10,
    phase1Duration: 60,
    simTime: 10,
    shield: 100,
    boost: 100,
    weaponTier: 2,
    bombs: 3,
    score: 0,
    phaseInvulnTimer: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    v2Rail: null,
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const hud = createHudController({
    state,
    boss: { root: { visible: false }, shieldGens: [] },
    arenas: { allEnemySlots: [] },
    camera: new THREE.PerspectiveCamera(),
    settings: { ...defaultSettings, fpsFloor: 0 },
    isProfilerOpen: () => false,
  });

  const elForkGuide = document.getElementById('hud-fork-guide');
  const hist = new Float64Array(120);
  hist[0] = 16.6;
  const stats = { frameHistoryMs: hist, frameCount: 1, lastSimCpuMs: 0.1, lastPrepCpuMs: 0.1, lastSubCpuMs: 0.2 };

  hud.updateHud(1000, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), true);

  state.v2Rail = rail;
  rail.shipU = -10;
  updateTelegraphState(rail, 547, null, true);
  hud.updateHud(1016, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), true);

  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  hud.updateHud(1032, stats);
  assert.equal(elForkGuide.classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('fork-dist').textContent, '140M');
});

test('MIN-1: updateForkGuideHud resets lazy-load backoff immediately when a new state.v2Rail starts', async () => {
  const { makeEl } = createDomMock();
  document.getElementById('bomb-pips').children = [makeEl('s'), makeEl('s'), makeEl('s')];
  document.getElementById('boss-barricade-pips').children = [makeEl('s'), makeEl('s'), makeEl('s'), makeEl('s')];

  const lvl = makeCompiledS4Level();
  const rail1 = createV2RailRuntime(lvl);
  const rail2 = createV2RailRuntime(lvl);
  const state = {
    level: 4,
    phaseTimer: 10,
    phase1Duration: 60,
    simTime: 10,
    shield: 100,
    boost: 100,
    weaponTier: 2,
    bombs: 3,
    score: 0,
    phaseInvulnTimer: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    v2Rail: rail1,
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const hud = createHudController({
    state,
    boss: { root: { visible: false }, shieldGens: [] },
    arenas: { allEnemySlots: [] },
    camera: new THREE.PerspectiveCamera(),
    settings: { ...defaultSettings, fpsFloor: 0 },
    isProfilerOpen: () => false,
  });

  const elForkGuide = document.getElementById('hud-fork-guide');
  const hist = new Float64Array(120);
  hist[0] = 16.6;
  const stats = { frameHistoryMs: hist, frameCount: 1, lastSimCpuMs: 0.1, lastPrepCpuMs: 0.1, lastSubCpuMs: 0.2 };
  const origGetById = document.getElementById;
  const origWarn = console.warn;
  let shouldThrow = true;
  let attempts = 0;
  document.getElementById = (id) => {
    if (id === 'fork-left' && shouldThrow) {
      attempts++;
      throw new Error('transient_hud_init');
    }
    return origGetById(id);
  };
  console.warn = () => {};
  try {
    rail1.shipU = -10;
    updateTelegraphState(rail1, 547, null, true);
    hud.updateHud(1000, stats);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(attempts, 1);
    assert.equal(elForkGuide.classList.contains('is-hidden'), true);

    // Same rail stays in backoff window (no retry yet)
    shouldThrow = false;
    hud.updateHud(1016, stats);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(elForkGuide.classList.contains('is-hidden'), true, 'backoff must hold on same rail');

    // New rail instance resets backoff immediately and loads v2ForkHud
    rail2.shipU = -10;
    updateTelegraphState(rail2, 547, null, true);
    state.v2Rail = rail2;
    hud.updateHud(1032, stats);
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    hud.updateHud(1048, stats);
    assert.equal(elForkGuide.classList.contains('is-hidden'), false, 'new rail must reset backoff and show HUD');
  } finally {
    document.getElementById = origGetById;
    console.warn = origWarn;
  }
});
