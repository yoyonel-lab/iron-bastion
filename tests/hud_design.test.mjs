import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { createDomMock } from './helpers/mocks.mjs';
import { defaultSettings } from '../src/core/settings.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { createIronBastionBoss } from '../src/entities/IronBastionBoss.js';
import { createShipDamageState, applyShipPartDamage } from '../src/gameplay/shipDamage.js';
import {
  formatMissionClock,
  classifyShieldStatus,
  isCriticalVitals,
  formatCriticalBannerText,
  formatCriticalObjective,
  formatSectorTransition,
  formatTransitionCountdown,
  formatDriftChip,
  parseCommsSpeaker,
  sanitizeCommsText,
  resolveFlightHints,
  formatPhotoBannerHint,
  resolveBossPhaseIndex,
} from '../src/ui/statusStrings.js';
import { createComms } from '../src/ui/comms.js';
import { createHudOverlays } from '../src/ui/hudOverlays.js';
import { createHudController } from '../src/ui/hud.js';
import { writeTextInPlace, setCachedText, setCachedStyle, setCachedClass } from '../src/ui/domFast.js';
import {
  projectScoreOrigin,
  evaluateScoreFlight,
  createScorePopFlight,
  SCORE_POP_HOLD_SEC,
  SCORE_POP_TOTAL_SEC,
  SCORE_POP_REDUCED_SEC,
} from '../src/ui/scorePopFlight.js';
import { createOutbox, SIM_EVENT } from '../src/core/outbox.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';

test('statusStrings formats clocks, shield thresholds, drift, comms speakers, hints, and boss phases', () => {
  assert.equal(formatMissionClock(0), '00:00');
  assert.equal(formatMissionClock(134.9), '02:14');
  assert.equal(formatMissionClock(-5), '00:00');
  assert.equal(formatMissionClock(Number.NaN), '00:00');

  assert.deepEqual(classifyShieldStatus(82, false), { level: 'nominal', label: '', visible: false });
  assert.deepEqual(classifyShieldStatus(82, true), { level: 'safe', label: 'SAFE', visible: true });
  assert.deepEqual(classifyShieldStatus(65, false), {
    level: 'warn',
    label: 'CAUTION',
    visible: true,
  });
  assert.deepEqual(classifyShieldStatus(18, false), { level: 'crit', label: 'CRITICAL', visible: true });
  assert.deepEqual(classifyShieldStatus(30, false), { level: 'crit', label: 'CRITICAL', visible: true });

  assert.equal(isCriticalVitals(31, 41), false);
  assert.equal(isCriticalVitals(30, 100), true);
  assert.equal(isCriticalVitals(80, 40), true);
  assert.equal(isCriticalVitals(Number.NaN, Number.NaN), false);
  assert.equal(formatCriticalBannerText(25, 100), 'G-DIFFUSER CRITICAL — FALL BACK');
  assert.equal(formatCriticalBannerText(80, 35), 'AIRFRAME CRITICAL — FALL BACK');
  assert.equal(formatCriticalBannerText(80, 90), '');

  assert.equal(
    formatCriticalObjective({ phase: 1, phase1Duration: 50, phaseTimer: 45, worldSpeed: 76 }),
    'REACH THE SECTOR GATE — 380 M'
  );
  assert.equal(
    formatCriticalObjective({
      phase: 2,
      activeBoss: { subPhase: 'A', shieldGens: [{ alive: true }, { alive: false }, { alive: true }] },
    }),
    'BREACH CORE BARRICADE — 2 GENS'
  );
  assert.equal(
    formatCriticalObjective({ phase: 2, activeBoss: { subPhase: 'B', coreHp: 45, coreMaxHp: 100 } }),
    'STRIKE EXPOSED CORE — 45%'
  );

  assert.deepEqual(formatSectorTransition('SECTOR CLEARED', 'SECTOR 02 // RED CANYON'), {
    eyebrow: 'SECTOR TRANSITION',
    code: 'SECTOR 02',
    name: 'RED CANYON',
    desc: 'Low-altitude canyon run · Crosswinds · Turret nests on the ridges',
  });
  assert.equal(formatSectorTransition('', 'SECTOR 03 // GUIANA AMAZON').code, 'SECTOR 03');
  assert.equal(formatSectorTransition('', 'CORRIDOR', 1).code, 'SECTOR 01');
  assert.equal(formatSectorTransition('', '', 99).code, 'SECTOR 02');
  assert.equal(formatTransitionCountdown(2.46), 'HUD RESUMES IN 2.5 S');
  assert.equal(formatTransitionCountdown(-1), 'HUD RESUMES IN 0.0 S');

  assert.equal(formatDriftChip(0.1), null);
  assert.equal(formatDriftChip(-0.8), 'DRIFT L');
  assert.equal(formatDriftChip(0.9), 'DRIFT R');
  assert.equal(formatDriftChip(Number.NaN), null);

  assert.deepEqual(parseCommsSpeaker('FOX // LEADER', '#38d6ff'), {
    name: 'FOX',
    tag: 'WINGMAN',
    initial: 'F',
    tone: 'ally',
  });
  assert.deepEqual(parseCommsSpeaker('SLIPPY // TECH', '#3be8a8'), {
    name: 'SLIPPY',
    tag: 'TACTICAL',
    initial: 'S',
    tone: 'tactical',
  });
  assert.deepEqual(parseCommsSpeaker('FOX // LEADER', '#ff4c65'), {
    name: 'FOX',
    tag: 'URGENT',
    initial: 'F',
    tone: 'crit',
  });
  assert.deepEqual(parseCommsSpeaker('IRON COMMANDER', '#ff4c65'), {
    name: 'IRON COMMANDER',
    tag: 'HOSTILE',
    initial: 'I',
    tone: 'crit',
  });
  assert.equal(sanitizeCommsText('  All   range  wings\nlocked! '), 'All range wings locked!');

  const kbHints = resolveFlightHints({ isAzerty: false, isGamepad: false });
  assert.deepEqual(kbHints[1].keys, ['Q', 'E']);
  const azHints = resolveFlightHints({ isAzerty: true, isGamepad: false });
  assert.deepEqual(azHints[1].keys, ['A', 'E']);
  const padHints = resolveFlightHints({ isGamepad: true });
  assert.deepEqual(padHints[0].keys, ['RT']);
  const ds4Hints = resolveFlightHints({ isGamepad: true, gamepadFamily: 'playstation' });
  assert.deepEqual(ds4Hints[0].keys, ['R2']);
  assert.deepEqual(ds4Hints[1].keys, ['L1', 'R1']);
  assert.deepEqual(ds4Hints[2].keys, ['□']);
  const ds4Crit = resolveFlightHints({ isCritical: true, isGamepad: true, gamepadFamily: 'playstation' });
  assert.deepEqual(ds4Crit[0].keys, ['L2']);
  const ds4Core = resolveFlightHints({
    isBoss: true,
    isCoreExposed: true,
    isGamepad: true,
    gamepadFamily: 'playstation',
  });
  assert.deepEqual(ds4Core[0].keys, ['○']);
  assert.ok(formatPhotoBannerHint({ isGamepad: true, gamepadFamily: 'playstation' }).includes('[SHARE]'));
  assert.ok(formatPhotoBannerHint({ isGamepad: false, isAzerty: true }).includes('ARROWS/ZQSD'));
  assert.ok(formatPhotoBannerHint({ isGamepad: false, isAzerty: false }).includes('ARROWS/WASD'));
  assert.ok(formatPhotoBannerHint({ isGamepad: false, isAzerty: false }).includes('[SHIFT+LMB/MMB] PAN'));
  const bossCoreHints = resolveFlightHints({ isBoss: true, isCoreExposed: true });
  assert.ok(bossCoreHints[0].label.includes('Nova bomb'));
  const bossGenHints = resolveFlightHints({ isBoss: true, isCoreExposed: false });
  assert.ok(bossGenHints[0].label.includes('generators'));
  const critHints = resolveFlightHints({ isCritical: true });
  assert.ok(critHints[0].label.includes('air brake'));

  assert.equal(resolveBossPhaseIndex(null), 1);
  assert.equal(resolveBossPhaseIndex({ subPhase: 'B' }), 3);
  assert.equal(
    resolveBossPhaseIndex({
      subPhase: 'A',
      barbettes: [{ alive: true }, { alive: true }, { alive: true }, { alive: false }],
    }),
    1
  );
  assert.equal(
    resolveBossPhaseIndex({
      subPhase: 'A',
      barbettes: [{ alive: true }, { alive: false }, { alive: false }, { alive: false }],
    }),
    2
  );
});

test('createComms updates hexagonal avatar, tags, critical tone, and Escape dismiss', () => {
  createDomMock();
  let chirps = 0;
  let bleeps = 0;
  const sound = {
    duckForComms() {},
    playCommsChirp() {
      chirps++;
    },
    playVoiceBleep() {
      bleeps++;
    },
  };
  const comms = createComms(sound);
  assert.equal(comms.isCommsActive(), false);
  assert.equal(comms.dismissComms(), false);

  comms.pushComms('SLIPPY // TECH', 'Shield generators exposed!', '#3be8a8', 420, 4.0);
  assert.equal(comms.isCommsActive(), true);
  assert.equal(document.getElementById('comms-avatar').textContent, 'S');
  assert.equal(document.getElementById('comms-speaker').textContent, 'SLIPPY');
  assert.equal(document.getElementById('comms-tag').textContent, 'TACTICAL');
  assert.equal(document.getElementById('comms-box').classList.contains('crit'), false);
  assert.equal(chirps, 1);

  for (let i = 0; i < 20; i++) comms.updateComms(0.03);
  assert.equal(document.getElementById('comms-text').textContent, 'Shield generators exposed!');
  assert.ok(bleeps > 0);
  assert.equal(comms.dismissComms(), true);
  assert.equal(comms.isCommsActive(), false);
  assert.equal(document.getElementById('comms-box').classList.contains('active'), false);

  comms.pushComms('IRON COMMANDER', 'Destroy the intruder!', '#ff4c65', 200, 1.0);
  assert.equal(document.getElementById('comms-box').classList.contains('crit'), true);
  assert.equal(document.getElementById('comms-tag').textContent, 'HOSTILE');
  comms.updateComms(1.5);
  assert.equal(comms.isCommsActive(), false);

  // Critical mode upgrades ally comms to URGENT, locks out non-critical chatter, and dismisses stale URGENT on recovery
  comms.setCriticalMode(true);
  comms.pushComms('FOX // LEADER', 'Your G-Diffuser is critical — break off and recharge!', '#ff4d5e', 380, 5.0);
  assert.equal(document.getElementById('comms-box').classList.contains('crit'), true);
  assert.equal(document.getElementById('comms-tag').textContent, 'URGENT');
  comms.pushComms('FALCO // WINGMAN', 'Routine wave chatter', '#38d6ff', 360, 4.0);
  assert.equal(document.getElementById('comms-speaker').textContent, 'FOX');
  comms.setCriticalMode(false);
  assert.equal(comms.isCommsActive(), false);
  comms.pushComms('FALCO // WINGMAN', 'Back to nominal!', '#38d6ff', 360, 4.0);
  assert.equal(document.getElementById('comms-box').classList.contains('crit'), false);
  assert.equal(document.getElementById('comms-tag').textContent, 'WINGMAN');
  comms.setCriticalMode(true);
  assert.equal(document.getElementById('comms-box').classList.contains('crit'), true);
  assert.equal(document.getElementById('comms-tag').textContent, 'URGENT');
  comms.setCriticalMode(false);
  assert.equal(document.getElementById('comms-box').classList.contains('crit'), false);
  assert.equal(document.getElementById('comms-tag').textContent, 'WINGMAN');
});

test('createHudOverlays drives score popups, combo, 6s sector fade, 20s hints fade, and off-screen chevrons', async () => {
  const { makeEl } = createDomMock();
  const popLayer = document.getElementById('score-pop-layer');
  popLayer.children = [makeEl('span'), makeEl('span'), makeEl('span')];
  const offLayer = document.getElementById('offscreen-layer');
  offLayer.children = [makeEl('span'), makeEl('span')];
  const hintsEl = document.getElementById('hud-hints');
  document.createTextNode = (txt) => ({ textContent: txt });
  const origCreateEl = document.createElement;
  document.createElement = (tag) => {
    const el = origCreateEl(tag);
    el.children = [];
    el.appendChild = (child) => {
      el.children.push(child);
      el.textContent += child.textContent;
      return child;
    };
    return el;
  };
  hintsEl.replaceChildren = (...nodes) => {
    hintsEl.children = nodes;
    hintsEl.textContent = nodes.map((n) => n.textContent).join(' · ');
  };

  let layoutResolved = false;
  const overlays = createHudOverlays({
    doc: document,
    win: window,
    nav: {
      language: 'en-US',
      keyboard: {
        getLayoutMap: () => {
          layoutResolved = true;
          return Promise.resolve(new Map([['KeyW', 'z']]));
        },
      },
    },
    isGamepadActive: () => false,
  });
  await Promise.resolve();
  assert.equal(layoutResolved, true);

  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  camera.position.set(0, 5, 10);
  camera.lookAt(0, 5, -50);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();

  const offscreenEnemy = { alive: true, mesh: { visible: true, position: new THREE.Vector3(120, 5, -20) } };
  const behindEnemy = { alive: true, mesh: { visible: true, position: new THREE.Vector3(-40, 5, 4) } };
  const onscreenEnemy = { alive: true, mesh: { visible: true, position: new THREE.Vector3(0, 5, -30) } };
  const arenas = { allEnemySlots: [offscreenEnemy, behindEnemy, onscreenEnemy] };
  const state = {
    simTime: 0.1,
    score: 0,
    shield: 100,
    started: true,
    ended: false,
    attractMode: false,
    comboMult: 1,
    bestCombo: 1,
    sectorDamageTaken: 0,
  };

  overlays.update({
    state,
    arenas,
    activeBoss: null,
    camera,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.equal(document.getElementById('hud-sector-chip').classList.contains('is-faded'), false);
  assert.equal(hintsEl.classList.contains('is-faded'), false);
  assert.equal(offLayer.children[0].classList.contains('active'), true);
  assert.equal(document.getElementById('hud-nohit-badge').classList.contains('is-hidden'), false);

  // Simulation-authoritative combo multiplier + purely visual score popups
  state.simTime += 0.2;
  state.score += 100;
  state.comboMult = 4;
  state.bestCombo = 4;
  overlays.enqueueScorePop(100, 0, 5, -30);
  overlays.update({
    state,
    arenas,
    activeBoss: null,
    camera,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.equal(popLayer.children[0].textContent, '+100');
  assert.equal(popLayer.children[0].classList.contains('is-pop'), true);
  assert.equal(popLayer.children[0].classList.contains('is-active'), true);
  assert.equal(document.getElementById('score-combo').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('score-combo').textContent, '×4 COMBO');
  assert.equal(document.getElementById('score-combo').classList.contains('is-hot'), true);

  // High-value (+600 amber) and boss (+5000 green) world-space kills reuse pool slots cleanly
  state.simTime += 0.2;
  state.score += 600;
  overlays.enqueueScorePop(600, 0, 5, -30);
  overlays.update({
    state,
    arenas,
    activeBoss: null,
    camera,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.equal(popLayer.children[1].textContent, '+600');
  assert.equal(popLayer.children[1].classList.contains('is-big'), true);
  assert.equal(popLayer.children[1].classList.contains('is-active'), true);

  state.simTime += 0.2;
  state.score += 5000;
  overlays.enqueueScorePop(5000, -10, 8, -40);
  overlays.update({
    state,
    arenas,
    activeBoss: null,
    camera,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.equal(popLayer.children[2].textContent, '+5000');
  assert.equal(popLayer.children[2].classList.contains('is-boss'), true);
  assert.equal(popLayer.children[2].classList.contains('is-active'), true);

  // Boss combat offscreen generators (subPhase A) and exposed core (subPhase B) + sector chip hidden
  const bossGenGroup = new THREE.Group();
  bossGenGroup.position.set(160, 12, -40);
  bossGenGroup.updateMatrixWorld();
  const bossCoreGroup = new THREE.Group();
  bossCoreGroup.position.set(-160, 12, -40);
  bossCoreGroup.updateMatrixWorld();
  const mockBoss = {
    subPhase: 'A',
    shieldGens: [{ alive: true, group: bossGenGroup }],
    bridgeCoreGroup: bossCoreGroup,
  };
  state.simTime += 0.2;
  overlays.update({
    state,
    arenas,
    activeBoss: mockBoss,
    camera,
    sectorTagKey: '1:BOSS',
    isBossUi: true,
    isBossCombat: true,
    isCoreExposed: false,
  });
  assert.equal(document.getElementById('hud-sector-chip').classList.contains('is-hidden'), true);
  assert.equal(offLayer.children[0].classList.contains('active'), true);

  mockBoss.subPhase = 'B';
  state.simTime += 0.2;
  overlays.update({
    state,
    arenas,
    activeBoss: mockBoss,
    camera,
    sectorTagKey: '1:BOSS',
    isBossUi: true,
    isBossCombat: true,
    isCoreExposed: true,
  });
  assert.equal(offLayer.children[0].classList.contains('active'), true);

  // Step 6.5s -> sector chip fades out, hints stay visible until 20s; combo hides when sim resets comboMult=1
  state.comboMult = 1;
  for (let i = 0; i < 35; i++) {
    state.simTime += 0.2;
    overlays.update({
      state,
      arenas: { allEnemySlots: [] },
      activeBoss: null,
      camera,
      sectorTagKey: '1:CORRIDOR:0',
      isBossUi: false,
      isBossCombat: false,
      isCoreExposed: false,
    });
  }
  assert.equal(document.getElementById('hud-sector-chip').classList.contains('is-faded'), true);
  assert.equal(document.getElementById('score-combo').classList.contains('is-hidden'), true);
  assert.equal(hintsEl.classList.contains('is-faded'), false);
  assert.equal(offLayer.children[0].classList.contains('active'), false);

  // Step past 20s quiet flight -> hints fade out
  for (let i = 0; i < 80; i++) {
    state.simTime += 0.2;
    overlays.update({
      state,
      arenas: { allEnemySlots: [] },
      activeBoss: null,
      camera,
      sectorTagKey: '1:CORRIDOR:0',
      isBossUi: false,
      isBossCombat: false,
      isCoreExposed: false,
    });
  }
  assert.equal(hintsEl.classList.contains('is-faded'), true);

  // Taking damage resets quiet flight timer, hides NO-HIT badge, and keeps hints visible
  state.shield = 20;
  state.sectorDamageTaken = 80;
  state.simTime += 0.2;
  overlays.update({
    state,
    arenas: { allEnemySlots: [] },
    activeBoss: null,
    camera,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.equal(hintsEl.classList.contains('is-faded'), false);
  assert.equal(hintsEl.classList.contains('is-crit'), true);
  assert.equal(document.getElementById('hud-nohit-badge').classList.contains('is-hidden'), true);

  // Run reset clears trackers cleanly
  state.simTime = 0.05;
  state.score = 0;
  state.shield = 100;
  overlays.update({
    state,
    arenas: { allEnemySlots: [] },
    activeBoss: null,
    camera,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.equal(document.getElementById('score-combo').classList.contains('is-hidden'), true);

  // Fallback hint renderer when replaceChildren is unavailable
  delete hintsEl.replaceChildren;
  const fallbackOverlays = createHudOverlays({ doc: document, win: window, nav: {} });
  fallbackOverlays.update({
    state: { simTime: 0.1, score: 0, shield: 100 },
    arenas: null,
    activeBoss: null,
    camera,
    sectorTagKey: '1:CORRIDOR:0',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
  });
  assert.ok(hintsEl.textContent.includes('Boost'));
});

test('createHudController D3 vitals thresholds, single pulsation, drift chip, bomb pips, and Boss Plate', () => {
  const { makeEl } = createDomMock();
  const bombPips = document.getElementById('bomb-pips');
  bombPips.children = [makeEl('s'), makeEl('s'), makeEl('s')];
  const barPips = document.getElementById('boss-barricade-pips');
  barPips.children = [makeEl('s'), makeEl('s'), makeEl('s'), makeEl('s')];

  const mat = new THREE.MeshBasicMaterial();
  const boss = createIronBastionBoss({
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    foamCollarMat: mat,
  });
  const state = {
    level: 1,
    phaseTimer: 10,
    phase1Duration: 50,
    simTime: 134,
    shield: 85,
    boost: 100,
    weaponTier: 2,
    bombs: 2,
    score: 500,
    phaseInvulnTimer: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const hud = createHudController({
    state,
    boss,
    arenas: { allEnemySlots: [] },
    camera: new THREE.PerspectiveCamera(),
    renderer: { info: { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } } },
    postfx: { getInternalSize: () => ({ width: 1600, height: 900 }), gpuTimesMs: {} },
    settings: { ...defaultSettings, fpsFloor: 0 },
    applySettingsToEngine() {},
    isProfilerOpen: () => false,
  });

  const hist = new Float64Array(120);
  hist[0] = 16.6;
  const tick = (t) =>
    hud.updateHud(t, {
      frameHistoryMs: hist,
      frameCount: 1,
      lastSimCpuMs: 0.2,
      lastPrepCpuMs: 0.1,
      lastSubCpuMs: 0.5,
    });

  // Nominal corridor flight: status chips hidden, boss panel hidden, bomb pips reflect 2/3, clock formatted
  tick(1000);
  assert.equal(document.getElementById('shield-status').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('airframe-status').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('boss-panel').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('mission-clock').textContent, '02:14');
  assert.equal(bombPips.children[0].classList.contains('off'), false);
  assert.equal(bombPips.children[1].classList.contains('off'), false);
  assert.equal(bombPips.children[2].classList.contains('off'), true);
  assert.equal(document.getElementById('drift-chip').classList.contains('is-hidden'), true);

  // Under 70% shield -> amber CAUTION chip visible, not pulsing
  state.shield = 58;
  tick(1100);
  assert.equal(document.getElementById('shield-status').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('shield-status-txt').textContent, 'CAUTION');
  assert.equal(document.getElementById('shield-bar').classList.contains('is-pulsing'), false);

  // Under 30% shield + damaged wing -> red CRITICAL + single pulsation on shield-bar + DRIFT L chip
  state.shield = 18;
  applyShipPartDamage(state.shipDamage, { partId: 'wing_tip_l', amount: 30, impactType: 'terrain' });
  state.shipDamage.perf.integrityPct = 35;
  tick(1200);
  assert.equal(document.getElementById('shield-status-txt').textContent, 'CRITICAL');
  assert.equal(document.getElementById('shield-bar').classList.contains('is-pulsing'), true);
  assert.equal(document.getElementById('airframe-bar').classList.contains('is-pulsing'), false);
  assert.equal(document.getElementById('drift-chip').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('drift-chip').textContent, 'DRIFT L');

  // Boss Phase 2: Boss plate visible, barricade pips active, then subPhase B exposes core
  state.shield = 80;
  forceGameState(state, GAME_STATE.BOSS_COMBAT);
  boss.subPhase = 'A';
  boss.shieldGens[0].alive = false;
  tick(1300);
  assert.equal(document.getElementById('boss-panel').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('boss-label').textContent, 'DREADNOUGHT IRON BASTION');
  assert.equal(barPips.children[0].classList.contains('off'), false);
  assert.equal(barPips.children[1].classList.contains('off'), false);
  assert.equal(barPips.children[2].classList.contains('off'), true);
  assert.equal(barPips.children[3].style.display, 'none');
  assert.equal(document.getElementById('boss-core-chip').classList.contains('is-hidden'), true);

  boss.subPhase = 'B';
  boss.coreHp = boss.coreMaxHp * 0.5;
  tick(1400);
  assert.equal(document.getElementById('boss-core-chip').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('boss-core-chip').classList.contains('is-pulsing'), true);
  assert.equal(document.getElementById('boss-pct').textContent, '25%');
  assert.equal(document.getElementById('boss-p3').classList.contains('on'), true);
});

test('D4 critical state (shield <= 30% or airframe <= 40%) and Screen 05 sector transition HUD sync', () => {
  const { makeEl } = createDomMock();
  document.getElementById('bomb-pips').children = [makeEl('s'), makeEl('s'), makeEl('s')];
  document.getElementById('boss-barricade-pips').children = [makeEl('s'), makeEl('s'), makeEl('s'), makeEl('s')];

  const mat = new THREE.MeshBasicMaterial();
  const boss = createIronBastionBoss({
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    foamCollarMat: mat,
  });
  const state = {
    level: 1,
    phase: 1,
    phaseTimer: 44.7,
    phase1Duration: 50,
    worldSpeed: 72,
    simTime: 10,
    shield: 85,
    boost: 60,
    weaponTier: 2,
    bombs: 2,
    score: 4250,
    phaseInvulnTimer: 0,
    damageFlashTimer: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    transition: { active: false, seqId: null, t: 0, dur: 0 },
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  const alerts = [];
  const hud = createHudController({
    state,
    boss,
    arenas: { allEnemySlots: [] },
    camera: new THREE.PerspectiveCamera(),
    renderer: { info: { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } } },
    postfx: { getInternalSize: () => ({ width: 1600, height: 900 }), gpuTimesMs: {} },
    settings: { ...defaultSettings, fpsFloor: 0 },
    applySettingsToEngine() {},
    isProfilerOpen: () => false,
    onCriticalAlert: (kind) => alerts.push(kind),
  });

  const hist = new Float64Array(120);
  hist[0] = 16.6;
  const tick = (t) =>
    hud.updateHud(t, {
      frameHistoryMs: hist,
      frameCount: 1,
      lastSimCpuMs: 0.2,
      lastPrepCpuMs: 0.1,
      lastSubCpuMs: 0.5,
    });

  // Nominal corridor: critical overlays inactive
  tick(1000);
  assert.equal(document.getElementById('crit-vignette').classList.contains('active'), false);
  assert.equal(document.getElementById('crit-banner').classList.contains('is-hidden'), true);
  assert.equal(alerts.length, 0);

  // Trigger critical via shield = 30% + airframe 41% (CAUTION) -> Screen 03 state
  state.shield = 30;
  state.shipDamage.perf.integrityPct = 41;
  state.simTime += 0.1;
  tick(1100);
  assert.equal(document.getElementById('crit-vignette').classList.contains('active'), true);
  assert.equal(document.getElementById('damage-arc').classList.contains('active'), true);
  assert.equal(document.getElementById('crit-banner').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('crit-banner-text').textContent, 'G-DIFFUSER CRITICAL — FALL BACK');
  assert.equal(document.getElementById('hud-sector-chip').classList.contains('is-crit'), true);
  assert.equal(document.getElementById('hud-sector-chip').classList.contains('is-faded'), false);
  assert.ok(document.getElementById('sector-obj').textContent.includes('REACH THE SECTOR GATE'));
  assert.equal(document.getElementById('airframe-status').textContent, 'CAUTION');
  assert.equal(document.getElementById('hud-hints').classList.contains('is-crit'), true);
  assert.deepEqual(alerts, ['shield']);

  // Recover above thresholds and advance 13s so 12s comms cooldown expires
  state.shield = 75;
  state.shipDamage.perf.integrityPct = 90;
  for (let i = 0; i < 65; i++) {
    state.simTime += 0.2;
    tick(1200 + i * 20);
  }
  assert.equal(document.getElementById('crit-vignette').classList.contains('active'), false);
  assert.equal(document.getElementById('sector-obj').textContent, 'INTERCEPT THE X-FOIL SQUADRONS');

  state.shipDamage.perf.integrityPct = 40;
  state.shipDamage.perf.driftX = 0.8;
  state.simTime += 0.1;
  tick(1300);
  assert.equal(document.getElementById('crit-vignette').classList.contains('active'), true);
  assert.equal(document.getElementById('damage-arc').classList.contains('is-right'), true);
  assert.equal(document.getElementById('crit-banner-text').textContent, 'AIRFRAME CRITICAL — FALL BACK');
  assert.equal(document.getElementById('airframe-bar').classList.contains('is-pulsing'), true);
  assert.deepEqual(alerts, ['shield', 'airframe']);

  // Enter STAGE_WARP (Screen 05): critical suppressed, countdown + score synced in tabular mono
  forceGameState(state, GAME_STATE.STAGE_WARP);
  state.transition.t = 0.5;
  state.transition.dur = 1.8;
  state.score = 6400;
  state.simTime += 0.1;
  tick(1400);
  assert.equal(document.getElementById('crit-vignette').classList.contains('active'), false);
  assert.equal(document.getElementById('crit-banner').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('sector-countdown').textContent, 'HUD RESUMES IN 1.3 S');
  assert.equal(document.getElementById('sector-score-val').textContent, '006400');
});

test('domFast updates single Text nodes in-place and eliminates redundant steady-state HUD DOM writes', () => {
  const txtNode = { nodeType: 3, nodeValue: '000000' };
  let fallbackWrites = 0;
  const liveEl = {
    firstChild: txtNode,
    childNodes: [txtNode],
    set textContent(_v) {
      fallbackWrites++;
    },
  };
  writeTextInPlace(liveEl, '000500');
  assert.equal(txtNode.nodeValue, '000500');
  assert.equal(fallbackWrites, 0);
  writeTextInPlace(liveEl, '000500');
  assert.equal(fallbackWrites, 0);
  writeTextInPlace(null, 'noop');

  const cache = Object.create(null);
  const mockEl = {
    textContent: '',
    style: {},
    toggles: 0,
    classList: {
      toggle() {
        mockEl.toggles++;
      },
    },
  };
  setCachedText(cache, mockEl, 't', 'ABC');
  setCachedText(cache, mockEl, 't', 'ABC');
  assert.equal(mockEl.textContent, 'ABC');
  setCachedStyle(cache, mockEl, 'transform', 's', 'scaleX(1.000)');
  setCachedStyle(cache, mockEl, 'transform', 's', 'scaleX(1.000)');
  assert.equal(mockEl.style.transform, 'scaleX(1.000)');
  setCachedClass(cache, mockEl, 'c', 'active', true);
  setCachedClass(cache, mockEl, 'c', 'active', true);
  setCachedClass(cache, mockEl, 'c', 'active', false);
  assert.equal(mockEl.toggles, 2);

  // Steady-state HUD boss + combo frames perform zero redundant textContent/barricade DOM mutations
  const { makeEl } = createDomMock();
  document.getElementById('bomb-pips').children = [makeEl('s'), makeEl('s'), makeEl('s')];
  const barPips = document.getElementById('boss-barricade-pips');
  barPips.children = [makeEl('s'), makeEl('s'), makeEl('s'), makeEl('s')];
  const comboEl = document.getElementById('score-combo');
  let comboWrites = 0;
  let comboVal = '';
  Object.defineProperty(comboEl, 'textContent', {
    get: () => comboVal,
    set: (v) => {
      comboWrites++;
      comboVal = v;
    },
  });
  let pipStyleWrites = 0;
  Object.defineProperty(barPips.children[0].style, 'display', {
    get: () => '',
    set: () => {
      pipStyleWrites++;
    },
  });

  const mat = new THREE.MeshBasicMaterial();
  const boss = createIronBastionBoss({
    darkDeckMat: mat,
    reliefArmorMat: mat,
    yellowModuleMat: mat,
    foamCollarMat: mat,
  });
  const state = {
    level: 1,
    phaseTimer: 10,
    phase1Duration: 50,
    simTime: 10,
    shield: 85,
    boost: 100,
    weaponTier: 2,
    bombs: 2,
    score: 100,
    phaseInvulnTimer: 0,
    lockedTarget: null,
    lockedTargetGen: 0,
    shipDamage: createShipDamageState(),
  };
  forceGameState(state, GAME_STATE.BOSS_COMBAT);
  const hud = createHudController({
    state,
    boss,
    arenas: { allEnemySlots: [] },
    camera: new THREE.PerspectiveCamera(),
    renderer: { info: { render: { calls: 0, triangles: 0 }, memory: { geometries: 0, textures: 0 } } },
    postfx: { getInternalSize: () => ({ width: 1600, height: 900 }), gpuTimesMs: {} },
    settings: { ...defaultSettings, fpsFloor: 0 },
    applySettingsToEngine() {},
    isProfilerOpen: () => false,
  });
  const hist = new Float64Array(120);
  hist[0] = 16.6;
  const stats = { frameHistoryMs: hist, frameCount: 1, lastSimCpuMs: 0.2, lastPrepCpuMs: 0.1, lastSubCpuMs: 0.5 };
  // Build x2 combo from simulation state, then run 30 steady-state boss frames
  hud.updateHud(1000, stats);
  state.score = 200;
  state.comboMult = 2;
  state.simTime = 10.1;
  hud.updateHud(1016, stats);
  state.score = 300;
  state.simTime = 10.2;
  hud.updateHud(1032, stats);
  const writesAfterInit = comboWrites;
  const pipsAfterInit = pipStyleWrites;
  for (let i = 0; i < 30; i++) {
    state.simTime += 0.016;
    hud.updateHud(1050 + i * 16, stats);
  }
  assert.equal(comboWrites, writesAfterInit);
  assert.equal(pipStyleWrites, pipsAfterInit);
});

test('scorePopFlight projects 3D kills, curves magnetically into #score-val, pulses absorption, and routes via outbox', () => {
  const { makeEl } = createDomMock();
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 500);
  camera.position.set(0, 5, 10);
  camera.lookAt(0, 5, -50);
  camera.updateMatrixWorld();
  camera.updateProjectionMatrix();

  // Center enemy projects near viewport center; behind-camera enemy clamps to safe viewport bounds
  const pt = { x: 0, y: 0 };
  projectScoreOrigin(0, 5, -30, camera, 1600, 900, pt);
  assert.ok(Math.abs(pt.x - 800) < 20);
  assert.ok(Math.abs(pt.y - 450) < 20);

  projectScoreOrigin(5, 5, 40, camera, 1600, 900, pt);
  assert.ok(pt.x >= 56 && pt.x <= 1544);
  assert.ok(pt.y >= 64 && pt.y <= 822);

  // Full 3-phase flight: Pop & Hold -> Curved Bézier Homing -> Absorption pulse on #score-val & .score-box
  const elScoreVal = makeEl('div', 'score-val');
  elScoreVal.getBoundingClientRect = () => ({ left: 1380, top: 68, width: 180, height: 42 });
  const elScoreBox = makeEl('div', 'score-box');
  const pool = [makeEl('span'), makeEl('span'), makeEl('span'), makeEl('span')];
  const winMock = { innerWidth: 1600, innerHeight: 900, matchMedia: () => ({ matches: false }) };

  const flight = createScorePopFlight({ popPool: pool, elScoreVal, elScoreBox, win: winMock });
  flight.enqueue(100, 0, 5, -30, true);
  // Second kill at identical 3D spot triggers anti-stack nudge
  flight.enqueue(600, 0, 5, -30, true);
  flight.step(0.05, camera);
  assert.equal(flight.getActiveCount(), 2);
  assert.equal(pool[0].textContent, '+100');
  assert.equal(pool[1].textContent, '+600');
  assert.equal(pool[1].classList.contains('is-big'), true);
  assert.notEqual(pool[0].style.transform, pool[1].style.transform);

  // Advance into homing phase: popup moves toward target (1470, 89) and sets .is-homing
  const parseX = (tf) => Number(/translate3d\(([-\d.]+)px/.exec(tf)?.[1] ?? NaN);
  const startX = parseX(pool[0].style.transform);
  flight.step(SCORE_POP_HOLD_SEC + 0.25, camera);
  assert.equal(pool[0].classList.contains('is-homing'), true);
  const midX = parseX(pool[0].style.transform);
  assert.ok(midX > startX + 100 && midX < 1470, `expected magnetic pull toward 1470, got ${midX}`);

  // Complete flight -> hides popup and pulses #score-val & .score-box
  flight.step(SCORE_POP_TOTAL_SEC, camera);
  assert.equal(flight.getActiveCount(), 0);
  assert.equal(pool[0].style.opacity, '0');
  assert.equal(elScoreVal.classList.contains('is-absorb-a') || elScoreVal.classList.contains('is-absorb-b'), true);
  assert.equal(elScoreBox.classList.contains('is-absorb-big'), true);

  // Reduced-motion mode holds gently in place without homing travel
  const ev = { x: 0, y: 0, scale: 1, opacity: 0, homing: false, done: false };
  evaluateScoreFlight({ sx: 500, sy: 400, p0x: 500, p0y: 380, cx: 900, cy: 200, tx: 1470, ty: 89 }, 0.5, true, ev);
  assert.equal(ev.x, 500);
  assert.equal(ev.homing, false);
  assert.equal(ev.done, false);
  evaluateScoreFlight(
    { sx: 500, sy: 400, p0x: 500, p0y: 380, cx: 900, cy: 200, tx: 1470, ty: 89 },
    SCORE_POP_REDUCED_SEC,
    true,
    ev
  );
  assert.equal(ev.done, true);

  // Outbox SIM_EVENT.SCORE_POP routes (delta, x, y, z) to onScorePop callback
  const ob = createOutbox(8);
  const received = [];
  const consumer = createOutboxConsumer({ onScorePop: (d, x, y, z) => received.push([d, x, y, z]) });
  ob.emit(SIM_EVENT.SCORE_POP, 250, -4, 6, -35);
  consumer.flush(ob);
  assert.deepEqual(received, [[250, -4, 6, -35]]);

  flight.reset();
  assert.equal(flight.getActiveCount(), 0);
});

test('A4: index.html splash and all CSS stylesheets enforce @media (prefers-reduced-motion: reduce)', () => {
  const indexHtml = fs.readFileSync(path.resolve('index.html'), 'utf8');
  const styleBlock = indexHtml.match(/<style>([\s\S]*?)<\/style>/)?.[1] || '';
  assert.match(
    styleBlock,
    /@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*#splash-screen[\s\S]*#splash-bar-fill[\s\S]*transition:\s*none\s*!important/,
    'index.html inline splash styles must disable transitions under prefers-reduced-motion: reduce'
  );

  for (const rel of ['styles/components.css', 'styles/main.css']) {
    const css = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.match(
      css,
      /@media\s*\(prefers-reduced-motion:\s*reduce\)/,
      `${rel} must declare @media (prefers-reduced-motion: reduce)`
    );
    assert.match(css, /body\.reduce-motion/, `${rel} must mirror reduced motion on body.reduce-motion`);
    assert.match(css, /animation:\s*none\s*!important/, `${rel} must disable animations under reduced motion`);
  }
  const mainCss = fs.readFileSync(path.resolve('styles/main.css'), 'utf8');
  assert.match(
    mainCss,
    /\.bf-scanlines[\s\S]*\.sect-scanlines[\s\S]*\.pause-scanlines[\s\S]*display:\s*none\s*!important/,
    'main.css must hide decorative scanlines under reduced motion'
  );
});

test('T4: scorePopFlight honors runtime body.reduce-motion class and caches matchMedia (0-GC per frame)', () => {
  const { makeEl } = createDomMock();
  const pop = makeEl('span');
  let mmCalls = 0;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    document,
    matchMedia: () => {
      mmCalls++;
      return { matches: false };
    },
  };
  const flight = createScorePopFlight({ popPool: [pop], win });
  document.body.classList.add('reduce-motion');
  flight.enqueue(500, 0, 0, 0, false);
  flight.step(0.05, null);
  flight.step(SCORE_POP_REDUCED_SEC + 0.05, null);
  assert.equal(flight.getActiveCount(), 0);
  assert.equal(mmCalls, 1, 'matchMedia must be queried once at init (0-GC inside step loop)');
  document.body.classList.remove('reduce-motion');
});

test('T10: CSS enforces WCAG AA token contrasts, --ui-scale root variable, prefers-contrast and forced-colors', () => {
  const tokensCss = fs.readFileSync(path.resolve('styles/tokens.css'), 'utf8');
  const compCss = fs.readFileSync(path.resolve('styles/components.css'), 'utf8');
  const mainCss = fs.readFileSync(path.resolve('styles/main.css'), 'utf8');

  assert.match(tokensCss, /--ui-scale:\s*1;/, 'tokens.css must declare --ui-scale: 1');
  assert.match(
    tokensCss,
    /@media\s*\(prefers-contrast:\s*more\)/,
    'tokens.css must handle prefers-contrast: more'
  );
  assert.match(
    compCss,
    /@media\s*\(forced-colors:\s*active\)/,
    'components.css must handle forced-colors: active'
  );
  assert.match(mainCss, /@media\s*\(forced-colors:\s*active\)/, 'main.css must handle forced-colors: active');
  assert.match(mainCss, /zoom:\s*var\(--ui-scale,\s*1\)/, 'main.css must bind --ui-scale to UI shells');
  assert.equal(compCss.includes(':where('), false, 'components.css must not use :where()');
  assert.equal(mainCss.includes(':where('), false, 'main.css must not use :where()');

  // Verify WCAG 2.1 AA >= 4.5:1 on core foreground tokens against --bg1 (#0b1322)
  const hex2rgb = (h) => [1, 3, 5].map((i) => Number.parseInt(h.slice(i, i + 2), 16));
  const lin = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  const lum = (rgb) => 0.2126 * lin(rgb[0]) + 0.7152 * lin(rgb[1]) + 0.0722 * lin(rgb[2]);
  const ratio = (a, b) => {
    const [la, lb] = [lum(hex2rgb(a)), lum(hex2rgb(b))];
    return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  };
  const bg1 = tokensCss.match(/--bg1:\s*(#[0-9a-f]{6})/i)?.[1];
  assert.ok(bg1);
  for (const tok of ['--ink', '--mut', '--dim', '--cyan', '--cyan2', '--green', '--amber', '--red', '--hostile']) {
    const hex = tokensCss.match(new RegExp(`${tok}:\\s*(#[0-9a-f]{6})`, 'i'))?.[1];
    assert.ok(hex, `Missing token ${tok}`);
    assert.ok(ratio(hex, bg1) >= 4.5, `${tok} (${hex}) vs --bg1 (${bg1}) must pass WCAG AA >= 4.5:1`);
  }
});
