import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { createGameState } from '../src/gameplay/state.js';
import { GAME_STATE, forceGameState } from '../src/core/gameFsm.js';
import { SESSION_STATE, createSessionFsm, forceSessionState } from '../src/core/sessionFsm.js';
import { SIM_EVENT, createOutbox } from '../src/core/outbox.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createPauseMenuController, PAUSE_TABS } from '../src/ui/pauseMenu.js';
import {
  formatSpacedScore,
  formatPauseStatusChip,
  resolveDeathTip,
  classifyMissionRank,
  computeMissionReport,
} from '../src/ui/statusStrings.js';
import { bindInputHandlers } from '../src/input/keyboardMouse.js';
import { createGamepadController, PAD } from '../src/input/gamepad.js';
import { CMD, createCommandBus } from '../src/core/commandBus.js';
import { createUiShell } from '../src/ui/uiShell.js';
import { defaultSettings } from '../src/core/settings.js';
import { createSettingsStore } from '../src/core/settingsStore.js';
import { applyGraphicSettings } from '../src/graphics/GraphicEngine.js';
import { initSettingsAndProfiler, mountSettingsDom } from '../src/ui/settingsPanel.js';
import { createLiveAnnouncer } from '../src/ui/a11yAnnouncer.js';
import { createReplaySettingsMenu } from '../src/ui/replaySettingsMenu.js';

function attachAttrs(el) {
  el._attrs = new Map();
  el.setAttribute = (k, v) => el._attrs.set(k, String(v));
  el.getAttribute = (k) => el._attrs.get(k) ?? null;
  el.click = () => el.dispatchEvent({ type: 'click', target: el });
  return el;
}

test('statusStrings D5 helpers: pause chip, death tips, rank classification, and score breakdown parity', () => {
  assert.equal(formatSpacedScore(18250), '018 250');
  assert.equal(formatSpacedScore(0), '000 000');

  assert.equal(
    formatPauseStatusChip({ level: 1, phase: 1, simTime: 134, score: 500 }),
    'SECTOR 01 // CORRIDOR · 02:14 · SCORE 000500'
  );
  assert.equal(
    formatPauseStatusChip({ level: 2, phase: 2, simTime: 245, score: 12750 }),
    'SECTOR 02 // GOLIATH · 04:05 · SCORE 012750'
  );

  // Death tips cover every impactType and sector
  assert.ok(resolveDeathTip('boss_beam', 1, 2).includes('beam'));
  assert.ok(resolveDeathTip('boss_physical', 2, 2).includes('swoops'));
  assert.ok(resolveDeathTip('boss_bolt', 1, 2).includes('deflect'));
  assert.ok(resolveDeathTip('terrain', 1, 1).includes('oil-rig'));
  assert.ok(resolveDeathTip('terrain', 2, 1).includes('sandstone'));
  assert.ok(resolveDeathTip('terrain', 3, 1).includes('canopy'));
  assert.ok(resolveDeathTip('enemy', 1, 1).includes('homing'));
  assert.ok(resolveDeathTip('projectile', 1, 1).includes('rig legs'));
  assert.ok(resolveDeathTip(null, 2, 1).includes('turret'));
  assert.ok(resolveDeathTip(null, 3, 1).includes('G-Rings'));
  assert.ok(resolveDeathTip(null, 1, 2).includes('deflect'));

  // Rank thresholds S / A / B / C
  assert.equal(classifyMissionRank({ accuracyPct: 80, damageTaken: 20, bombsLost: 0 }).letter, 'S');
  assert.equal(classifyMissionRank({ accuracyPct: 68, damageTaken: 120, bombsLost: 1 }).letter, 'A');
  assert.equal(classifyMissionRank({ accuracyPct: 45, damageTaken: 260, bombsLost: 2 }).letter, 'B');
  assert.equal(classifyMissionRank({ accuracyPct: 20, damageTaken: 420, bombsLost: 3 }).letter, 'C');

  // Victory report breakdown uses authoritative sim runStats and sums strictly to total score
  const winRep = computeMissionReport({
    victory: true,
    level: 1,
    score: 18250,
    runStats: {
      enemiesKilled: 40,
      barbettesDestroyed: 3,
      gensDestroyed: 2,
      bossesDefeated: 1,
      bombsUsed: 1,
      deflects: 4,
      comboBonusPts: 1800,
      deflectBonusPts: 600,
      noHitBonusPts: 0,
      unusedBombBonusPts: 1000,
    },
    runTimeSec: 252,
    bestCombo: 4,
    shotsFired: 100,
    shotsHit: 68,
    damageTaken: 124,
    bombsLeft: 2,
  });
  assert.equal(winRep.eyebrow, 'MISSION COMPLETE');
  assert.equal(winRep.title, 'IRON BASTION SUNK');
  assert.equal(winRep.rank.letter, 'A');
  assert.equal(winRep.stats.timeStr, '04:12');
  assert.equal(winRep.stats.kills, '46');
  assert.equal(winRep.stats.accuracyStr, '68%');
  assert.equal(winRep.nextSector.level, 2);
  const parseNum = (s) => Number(String(s).replace(/[^\d]/g, ''));
  const sum =
    parseNum(winRep.breakdown.baseText) +
    parseNum(winRep.breakdown.comboText) +
    parseNum(winRep.breakdown.deflectText) +
    parseNum(winRep.breakdown.noHitText) +
    parseNum(winRep.breakdown.bombsText) +
    parseNum(winRep.breakdown.bossText);
  assert.equal(sum, 18250);

  // Defeat report provides contextual death tip and retry label
  const failRep = computeMissionReport({
    victory: false,
    level: 2,
    retryLevel: 2,
    score: 4250,
    runStats: { enemiesKilled: 12, enemiesSpawned: 20 },
    runTimeSec: 151,
    bestCombo: 4,
    impactType: 'terrain',
    phase: 1,
  });
  assert.equal(failRep.eyebrow, 'ARWING CRITICAL');
  assert.equal(failRep.title, 'MISSION FAILED');
  assert.ok(failRep.subtitle.includes('Sector 02'));
  assert.equal(failRep.retrySectorLabel, 'RETRY SECTOR 02');
  assert.ok(failRep.tip.includes('sandstone'));
  assert.equal(failRep.nextSector, null);
});

test('createPauseMenuController handles pause freeze, BGM 30% ducking, tabs, abort confirm [Q], and Ctrl+Shift+D debug gate', () => {
  const { makeEl } = createDomMock();
  const tabEls = PAUSE_TABS.map((t) => {
    const el = attachAttrs(makeEl('button'));
    el.dataset.tab = t;
    el.classList.add('pause-tab');
    return el;
  });
  const origQsa = document.querySelectorAll;
  document.querySelectorAll = (sel) => (sel === '.pause-tab' ? tabEls : origQsa(sel));
  document.querySelector = (sel) => tabEls.find((t) => sel.includes(t.dataset.tab)) || null;

  for (const id of [
    'pause-screen',
    'settings-drawer',
    'pause-title',
    'pause-mission-chip',
    'pause-esc-hint',
    'btn-pause-resume',
    'btn-pause-restart',
    'btn-pause-abort',
    'btn-pause-abort-cancel',
    'btn-pause-fullscreen',
    'sys-debug-hint',
    ...PAUSE_TABS.map((t) => `pause-tab-${t}`),
  ]) {
    attachAttrs(document.getElementById(id));
  }

  const duckTargets = [];
  let silenced = 0;
  const sound = {
    silenceEngine: () => silenced++,
    setPauseDuck: (active) => {
      duckTargets.push({ v: active ? 0.3 : 1.0, active });
      return true;
    },
  };

  const { state } = createGameState();
  state.level = 1;
  state.simTime = 134;
  state.score = 500;
  let entered = 0;
  let exited = 0;
  let restarted = 0;
  let aborted = 0;
  let fsToggled = 0;

  const menu = createPauseMenuController({
    state,
    sound,
    doc: document,
    win: window,
    onPauseEnter: () => entered++,
    onPauseExit: () => exited++,
    onRestartSector: () => restarted++,
    onAbortMission: () => aborted++,
    onToggleFullscreen: () => fsToggled++,
  });

  // Cannot enter pause mode while on TITLE, but toggleSettings opens in settings mode
  assert.equal(menu.togglePause(true), false);
  assert.equal(menu.toggleSettings(true), true);
  assert.equal(menu.getMode(), 'settings');
  assert.equal(document.getElementById('pause-title').textContent, 'SETTINGS');
  assert.equal(menu.isPaused(), false);
  menu.closeModal();

  // Active flight -> togglePause freezes simulation and smoothly ducks BGM to 0.3
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  assert.equal(menu.togglePause(true), true);
  assert.equal(menu.isPaused(), true);
  assert.equal(state.userPaused, true);
  assert.equal(entered, 1);
  assert.equal(silenced, 1);
  assert.equal(duckTargets[0].v, 0.3);
  assert.equal(document.getElementById('pause-title').textContent, 'PAUSED');
  assert.equal(
    document.getElementById('pause-mission-chip').textContent,
    'SECTOR 01 // CORRIDOR · 02:14 · SCORE 000500'
  );
  assert.equal(document.getElementById('pause-screen').getAttribute('aria-hidden'), 'false');

  // Tab cycling + direct select
  assert.equal(menu.getActiveTab(), 'graphics');
  assert.equal(menu.cycleTab(1), 'controls');
  assert.equal(menu.cycleTab(1), 'audio');
  assert.equal(menu.cycleTab(-1), 'controls');
  assert.equal(document.getElementById('pause-tab-controls').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('pause-tab-graphics').classList.contains('is-hidden'), true);

  // Debug gate hidden by default, unlocked by Ctrl+Shift+D
  assert.equal(menu.isDebugUnlocked(), false);
  assert.equal(document.body.classList.contains('debug-unlocked'), false);
  assert.equal(
    menu.handleDialogKeydown({ code: 'KeyD', ctrlKey: true, shiftKey: true, preventDefault() {} }),
    true
  );
  assert.equal(menu.isDebugUnlocked(), true);
  assert.equal(document.body.classList.contains('debug-unlocked'), true);

  // F11 toggles fullscreen
  assert.equal(menu.handleDialogKeydown({ code: 'F11', preventDefault() {} }), true);
  assert.equal(fsToggled, 1);

  // Inline Abort confirmation -> Cancel resets -> re-arm -> Q confirms abort
  document.getElementById('btn-pause-abort').click();
  assert.equal(menu.isAbortConfirming(), true);
  assert.equal(document.getElementById('btn-pause-abort').textContent, 'CONFIRM ABORT? [Q]');
  document.getElementById('btn-pause-abort-cancel').click();
  assert.equal(menu.isAbortConfirming(), false);

  document.getElementById('btn-pause-abort').click();
  assert.equal(menu.handleDialogKeydown({ code: 'KeyQ', preventDefault() {} }), true);
  assert.equal(aborted, 1);
  assert.equal(menu.isOpen(), false);
  assert.equal(state.userPaused, false);
  assert.equal(exited, 1);
  assert.equal(duckTargets[duckTargets.length - 1].v, 1.0);

  // Restart sector button closes pause and triggers restart callback
  menu.togglePause(true);
  document.getElementById('btn-pause-restart').click();
  assert.equal(restarted, 1);
  assert.equal(menu.isOpen(), false);

  // Focus trap (Tab & Shift+Tab), tab arrow navigation, fullscreen chip, and backdrop click close
  menu.togglePause(true);
  const f1 = attachAttrs(makeEl('button'));
  const f2 = attachAttrs(makeEl('button'));
  f1.closest = () => null;
  f2.closest = () => null;
  document.getElementById('settings-drawer').querySelectorAll = () => [f1, f2];
  document.activeElement = f2;
  assert.equal(menu.handleDialogKeydown({ code: 'Tab', shiftKey: false, preventDefault() {} }), true);
  assert.equal(document.activeElement, f1);
  assert.equal(menu.handleDialogKeydown({ code: 'Tab', shiftKey: true, preventDefault() {} }), true);
  assert.equal(document.activeElement, f2);

  document.activeElement = f1;
  assert.equal(menu.navigateGamepad(0, 1), true);
  assert.equal(document.activeElement, f2);
  let f2Clicks = 0;
  f2.addEventListener('click', () => f2Clicks++);
  assert.equal(menu.activateGamepad(), true);
  assert.equal(f2Clicks, 1);

  // backGamepad cancels abort confirmation before closing pause
  document.getElementById('btn-pause-abort').click();
  assert.equal(menu.isAbortConfirming(), true);
  assert.equal(menu.backGamepad(), true);
  assert.equal(menu.isAbortConfirming(), false);
  assert.equal(menu.isOpen(), true);
  assert.equal(menu.backGamepad(), true);
  assert.equal(menu.isOpen(), false);
  assert.equal(menu.navigateGamepad(0, 1), false);
  assert.equal(menu.activateGamepad(), false);
  assert.equal(menu.backGamepad(), false);
  menu.togglePause(true);

  document.activeElement = tabEls[0];
  assert.equal(menu.handleDialogKeydown({ code: 'ArrowRight', preventDefault() {} }), true);
  assert.equal(menu.handleDialogKeydown({ code: 'ArrowLeft', preventDefault() {} }), true);

  document.getElementById('btn-pause-fullscreen').click();
  assert.equal(fsToggled, 2);
  document.getElementById('pause-screen').dispatchEvent({
    type: 'click',
    target: document.getElementById('pause-screen'),
  });
  assert.equal(menu.isOpen(), false);

  // Resume button and click on Ship tab directly
  menu.togglePause(true);
  tabEls[3].click();
  assert.equal(menu.getActiveTab(), 'ship');
  // Invalid tab leaves activeTab untouched
  assert.equal(menu.selectTab('nonexistent'), 'ship');
  // Second click on Abort confirms directly
  document.getElementById('btn-pause-abort').click();
  document.getElementById('btn-pause-abort').click();
  assert.equal(aborted, 2);
  assert.equal(menu.isOpen(), false);
  // Closing when already closed returns false
  assert.equal(menu.closeModal(), false);

  // Toggle without force argument + focus trap edge cases + replaceChildren + ?debug=1
  const prevBtn = attachAttrs(makeEl('button'));
  document.activeElement = prevBtn;
  const resumeBtn = document.getElementById('btn-pause-resume');
  resumeBtn.replaceChildren = (...nodes) => {
    resumeBtn._children = nodes;
  };
  assert.equal(menu.togglePause(), true);
  assert.equal(Array.isArray(resumeBtn._children), true);
  // Calling open while already open refreshes without re-entering pause
  assert.equal(menu.toggleSettings(true), true);
  assert.equal(entered, 6);
  // Backdrop click on inner child does NOT close modal
  document.getElementById('pause-screen').dispatchEvent({ type: 'click', target: resumeBtn });
  assert.equal(menu.isOpen(), true);
  // Focus trap filtering (disabled, hidden, sr-control, debug-only) & middle element Tab passthrough
  menu.setDebugUnlocked(false);
  const fDisabled = attachAttrs(makeEl('button'));
  fDisabled.disabled = true;
  const fHidden = attachAttrs(makeEl('button'));
  fHidden.classList.add('is-hidden');
  const fSr = attachAttrs(makeEl('button'));
  fSr.classList.add('sr-control');
  const fInHidden = attachAttrs(makeEl('button'));
  fInHidden.closest = (s) => (s === '.is-hidden' ? {} : null);
  const fDebug = attachAttrs(makeEl('button'));
  fDebug.closest = (s) => (s === '.debug-only' ? {} : null);
  const fMid = attachAttrs(makeEl('button'));
  fMid.closest = () => null;
  document.getElementById('settings-drawer').querySelectorAll = () => [
    fDisabled,
    fHidden,
    fSr,
    fInHidden,
    fDebug,
    f1,
    fMid,
    f2,
  ];
  document.activeElement = fMid;
  assert.equal(menu.handleDialogKeydown({ code: 'Tab', shiftKey: false, preventDefault() {} }), false);
  // Non-arrow key on pause tab returns false
  document.activeElement = tabEls[0];
  assert.equal(menu.handleDialogKeydown({ code: 'KeyX', preventDefault() {} }), false);
  // Empty focusable container returns false on Tab
  document.getElementById('settings-drawer').querySelectorAll = () => [];
  assert.equal(menu.handleDialogKeydown({ code: 'Tab', shiftKey: false, preventDefault() {} }), false);
  document.getElementById('settings-drawer').querySelectorAll = null;
  assert.equal(menu.handleDialogKeydown({ code: 'Tab', shiftKey: false, preventDefault() {} }), false);
  // Close via togglePause() restores focus to prevBtn
  assert.equal(menu.togglePause(), false);
  assert.equal(document.activeElement, prevBtn);
  // Keydown while closed returns false (except Ctrl/Meta+Shift+D)
  assert.equal(menu.handleDialogKeydown({ code: 'F11', preventDefault() {} }), false);
  assert.equal(
    menu.handleDialogKeydown({ code: 'KeyD', metaKey: true, shiftKey: true, preventDefault() {} }),
    true
  );
  // Attract mode and photo mode block pause; null sound & ?debug=1 work safely
  state.attractMode = true;
  assert.equal(menu.togglePause(true), false);
  state.attractMode = false;
  const menuDebug = createPauseMenuController({
    state,
    sound: null,
    doc: document,
    win: { location: { search: '?debug=1' } },
  });
  assert.equal(menuDebug.isDebugUnlocked(), true);
  assert.equal(menuDebug.toggleSettings(), true);
  assert.equal(menuDebug.toggleSettings(), false);
});

test('settingsPanel syncs D1 sliders, declarative segmented selectors, toggle switches, and attached pauseMenu', () => {
  const { makeEl, presetBtns } = createDomMock();
  const sliderWrap = makeEl('div');
  const sliderInput = makeEl('input');
  sliderInput.min = '65';
  sliderInput.max = '150';
  sliderInput.value = '100';
  sliderWrap.querySelector = () => sliderInput;

  const segGrp = makeEl('div');
  segGrp.dataset.setting = 'msaa';
  segGrp.dataset.type = 'int';
  segGrp.dataset.rebuild = '1';
  segGrp.dataset.custom = '1';
  const segOff = attachAttrs(makeEl('button'));
  segOff.dataset.val = '0';
  const seg2x = attachAttrs(makeEl('button'));
  seg2x.dataset.val = '2';
  segGrp.querySelectorAll = () => [segOff, seg2x];

  const themeGrp = makeEl('div');
  themeGrp.dataset.setting = 'hudStyle';
  themeGrp.dataset.type = 'theme';
  const themeMin = attachAttrs(makeEl('button'));
  themeMin.dataset.val = 'MINIMAL';
  const themeGlass = attachAttrs(makeEl('button'));
  themeGlass.dataset.val = 'GLASS';
  themeGrp.querySelectorAll = () => [themeMin, themeGlass];

  const scaleGrp = makeEl('div');
  scaleGrp.dataset.setting = 'uiScale';
  scaleGrp.dataset.type = 'float';
  const scale90 = attachAttrs(makeEl('button'));
  scale90.dataset.val = '0.9';
  const scale110 = attachAttrs(makeEl('button'));
  scale110.dataset.val = '1.1';
  scaleGrp.querySelectorAll = () => [scale90, scale110];

  const togBtn = attachAttrs(makeEl('button'));
  togBtn.dataset.settingBool = 'haptics';
  const blurBtn = attachAttrs(makeEl('button'));
  blurBtn.dataset.settingBool = 'uiBlur';
  blurBtn.dataset.themeCustom = '1';
  const fpsBtn = attachAttrs(makeEl('button'));
  fpsBtn.dataset.settingBool = 'showFps';
  const rmBtn = attachAttrs(makeEl('button'));
  rmBtn.dataset.settingBool = 'reduceMotion';

  const giTog = attachAttrs(document.getElementById('tog-gi-enabled'));

  document.querySelectorAll = (sel) => {
    if (sel === '.preset-btn') return presetBtns;
    if (sel === '.d1-slider') return [sliderWrap];
    if (sel === '[data-setting]') return [segGrp, themeGrp, scaleGrp];
    if (sel === '[data-setting-bool]') return [togBtn, blurBtn, fpsBtn, rmBtn];
    return [];
  };

  const settings = { ...defaultSettings };
  let rebuilt = 0;
  const store = createSettingsStore(settings);
  store.subscribe('graphics', (_cfg, meta) => {
    if (meta.rebuildTarget) rebuilt++;
  });
  const panel = initSettingsAndProfiler({ settingsStore: store });

  // Clicking segmented button patches SettingsStore directly without hidden <select>
  seg2x.click();
  assert.equal(settings.msaa, 2);
  assert.equal(seg2x.classList.contains('on'), true);
  assert.ok(rebuilt >= 1);

  // Clicking boolean toggle flips setting directly on SettingsStore
  togBtn.click();
  assert.equal(settings.haptics, false);
  assert.equal(togBtn.classList.contains('on'), false);

  // T4 & T10: reduceMotion toggle reflects on body.reduce-motion and uiScale updates --ui-scale without stealing focus
  let blurredCount = 0;
  rmBtn.blur = () => blurredCount++;
  scale110.blur = () => blurredCount++;
  document.activeElement = rmBtn;
  rmBtn.click();
  assert.equal(settings.reduceMotion, true);
  assert.equal(document.body.classList.contains('reduce-motion'), true);
  assert.equal(document.activeElement, rmBtn, 'Toggling a setting must keep focus on the toggle');
  document.activeElement = scale110;
  scale110.click();
  assert.equal(settings.uiScale, 1.1);
  assert.equal(document.documentElement.style['--ui-scale'], '1.1');
  assert.equal(document.activeElement, scale110, 'Selecting a segmented option must keep focus on the button');
  assert.equal(blurredCount, 0, 'In-modal setting controls must never blur activeElement');
  scale90.click();
  assert.equal(settings.uiScale, 0.9);
  assert.equal(document.documentElement.style['--ui-scale'], '0.9');

  // Clicking GI toggle switches giMode 2 -> 0 -> 2
  giTog.click();
  assert.equal(settings.giMode, 0);
  assert.equal(giTog.classList.contains('on'), false);
  giTog.click();
  assert.equal(settings.giMode, 2);
  assert.equal(giTog.classList.contains('on'), true);

  // Also cover fast bloom (bloomDiv=8), relief define toggling (on & off), sky/ocean uniforms, and D1 slider edge cases
  const emptyWrap = makeEl('div');
  emptyWrap.querySelector = () => null;
  const flatWrap = makeEl('div');
  const flatInput = makeEl('input');
  flatInput.min = '10';
  flatInput.max = '10';
  flatInput.value = '10';
  flatWrap.querySelector = () => flatInput;
  const origQsa2 = document.querySelectorAll;
  document.querySelectorAll = (sel) => (sel === '.d1-slider' ? [sliderWrap, emptyWrap, flatWrap] : origQsa2(sel));

  const mat = { userData: { reliefScaleUniform: true }, defines: {} };
  const plainMat = { userData: {} };
  const skyUniforms = { uSunDiscScale: { value: 1 } };
  const oceanUniforms = { uWaterQuality: { value: 1 } };
  const fastSettings = { ...defaultSettings, preset: 'MOBILE', bloomDiv: 8, pomMode: 1, sunMode: 0 };
  const fastStore = createSettingsStore(fastSettings);
  const gfxRenderer = { toneMappingExposure: 1, shadowMap: { enabled: true } };
  const gfxScene = {
    environmentIntensity: 0.62,
    traverse: (fn) => {
      fn({});
      fn({ material: plainMat });
      fn({ material: [mat] });
    },
  };
  const gfxPostfx = {
    getBloomPass: () => ({ strength: 0.2, enabled: true }),
    getCinematicPass: () => ({
      uniforms: {
        uExposure: { value: 1 },
        uGrainIntensity: { value: 0 },
        uChromaticAberration: { value: 0 },
        uFastBloom: { value: 0 },
      },
    }),
    buildComposer() {},
    resizeRenderer() {},
  };
  fastStore.subscribe('graphics', (cfg, meta) =>
    applyGraphicSettings({
      settings: cfg,
      renderer: gfxRenderer,
      scene: gfxScene,
      reliefSharedScale: { value: 0.016 },
      skyUniforms,
      oceanUniforms,
      sunLight: { castShadow: true },
      postfx: gfxPostfx,
      rebuildTarget: meta.rebuildTarget,
    })
  );
  const panelFast = initSettingsAndProfiler({ settingsStore: fastStore });
  panelFast.applySettingsToEngine(false);
  assert.equal(mat.defines.USE_RELIEF, 1);
  assert.equal(skyUniforms.uSunDiscScale.value, 0);
  assert.equal(oceanUniforms.uWaterQuality.value, 0);

  // Disable POM and switch preset to HIGH + sunMode 2 to cover deletion & high water quality branches
  fastSettings.pomMode = 0;
  fastSettings.preset = 'HIGH';
  fastSettings.sunMode = 2;
  fastSettings.giMode = undefined;
  panelFast.applySettingsToEngine(false);
  assert.equal(mat.defines.USE_RELIEF, undefined);
  assert.equal(skyUniforms.uSunDiscScale.value, 1);
  assert.equal(oceanUniforms.uWaterQuality.value, 1);

  // Exercise non-attached toggleSettings and selects/sliders with markCustom=false
  assert.equal(panelFast.isSettingsOpen(), false);
  assert.equal(panelFast.toggleSettings(), true);
  assert.equal(panelFast.toggleSettings(), false);
  document.getElementById('set-aud-voices').dispatchEvent({ type: 'change', target: { value: '16' } });
  document.getElementById('set-sfx-sub').dispatchEvent({ type: 'input', target: { value: '0.5' } });
  assert.equal(fastSettings.audioMaxVoices, 16);
  assert.equal(fastSettings.sfxSubGain, 0.5);

  // Live CSS custom property UI theme presets & sliders
  const cssVars = new Map();
  document.documentElement = { style: { setProperty: (k, v) => cssVars.set(k, v) } };
  themeMin.click();
  assert.equal(fastSettings.hudStyle, 'MINIMAL');
  assert.equal(fastSettings.hudBgOpacity, 0.15);
  assert.equal(fastSettings.uiModalOpacity, 0.68);
  assert.equal(fastSettings.uiBlur, false);
  assert.equal(cssVars.get('--hud-vitals-alpha'), '0.15');
  assert.equal(cssVars.get('--touch-btn-bg-alpha'), '0.14');
  assert.equal(cssVars.get('--touch-fire-bg-alpha'), '0.13');
  assert.equal(cssVars.get('--hud-inset-alpha'), '0.07');
  assert.equal(cssVars.get('--ui-panel-alpha'), '0.58');
  assert.equal(cssVars.get('--hud-blur'), '0px');
  assert.ok(cssVars.get('--hud-text-shadow').includes('rgba'));

  document.getElementById('set-hud-opacity').dispatchEvent({ type: 'input', target: { value: '0' } });
  assert.equal(cssVars.get('--hud-vitals-alpha'), '0.00');
  assert.equal(cssVars.get('--hud-alert-alpha'), '0.00');
  assert.equal(cssVars.get('--touch-btn-bg-alpha'), '0.00');
  assert.equal(cssVars.get('--touch-fire-bg-alpha'), '0.00');
  assert.equal(cssVars.get('--hud-inset-alpha'), '0.00');

  document.getElementById('set-hud-opacity').dispatchEvent({ type: 'input', target: { value: '0.9' } });
  assert.equal(fastSettings.hudStyle, 'CUSTOM');
  assert.equal(cssVars.get('--hud-vitals-alpha'), '0.90');
  assert.equal(cssVars.get('--hud-text-shadow'), 'none');

  document.getElementById('set-ui-modal-opacity').dispatchEvent({ type: 'input', target: { value: '0.7' } });
  assert.equal(cssVars.get('--ui-modal-alpha'), '0.70');

  blurBtn.click();
  assert.equal(fastSettings.uiBlur, true);
  assert.equal(cssVars.get('--ui-blur'), '10px');
  assert.equal(document.body.classList.contains('show-fps'), true);
  fpsBtn.click();
  assert.equal(fastSettings.showFps, false);
  assert.equal(document.body.classList.contains('show-fps'), false);
  fpsBtn.click();
  assert.equal(fastSettings.showFps, true);
  assert.equal(document.body.classList.contains('show-fps'), true);
  delete document.documentElement;

  // Attaching pauseMenu delegates toggleSettings / isSettingsOpen
  let pOpen = false;
  panel.attachPauseMenu({
    toggleSettings: (force) => {
      pOpen = typeof force === 'boolean' ? force : !pOpen;
      return pOpen;
    },
    isOpen: () => pOpen,
  });
  assert.equal(panel.toggleSettings(true), true);
  assert.equal(panel.isSettingsOpen(), true);
  assert.equal(panel.toggleSettings(false), false);
});

test('outboxConsumer populates Screen 07 Victory & Screen 08 Defeat DOM with real combat telemetry', () => {
  createDomMock();
  for (const id of ['end-screen', 'btn-retry-sector', 'btn-replay', 'btn-next-sector']) {
    attachAttrs(document.getElementById(id));
  }
  const { state } = createGameState();
  state.level = 1;
  state.simTime = 10;
  state.bombs = 2;
  state.bestCombo = 5;
  state.runStats.enemiesKilled = 18;
  state.runStats.bossesDefeated = 1;
  state.runStats.bombsUsed = 1;
  state.runStats.deflects = 2;
  state.runStats.deflectBonusPts = 300;
  state.runStats.unusedBombBonusPts = 1000;
  state.runStats.damageTaken = 64;

  const consumer = createOutboxConsumer({
    state,
    getRunMetrics: () => ({ bestCombo: 2, damageTaken: 12 }),
  });
  const ob = createOutbox(32);
  ob.emit(SIM_EVENT.MISSION_UI_START);
  consumer.flush(ob);

  // Fire 4 shots (tier 2 -> 2 bolts each = 8), land 6 hits -> 75% accuracy
  state.simTime = 142;
  for (let i = 0; i < 4; i++) ob.emit(SIM_EVENT.AUDIO_LASER, 2, 0);
  for (let i = 0; i < 6; i++) ob.emit(SIM_EVENT.AUDIO_HIT, 1, 0, 10);
  ob.emit(SIM_EVENT.MISSION_UI_END, 1, 0, 9500, 1);
  consumer.flush(ob);

  assert.equal(document.getElementById('end-eyebrow').textContent, 'MISSION COMPLETE');
  assert.equal(document.getElementById('end-title').textContent, 'IRON BASTION SUNK');
  assert.equal(document.getElementById('end-stat-time').textContent, '02:12');
  assert.equal(document.getElementById('end-stat-acc').textContent, '75%');
  assert.equal(document.getElementById('end-stat-dmg').textContent, '64');
  assert.equal(document.getElementById('end-stat-bombs').textContent, '2');
  assert.equal(document.getElementById('end-stat-score').textContent, '009500');
  assert.equal(document.getElementById('end-rank-badge').textContent, 'A');
  assert.equal(document.getElementById('end-bd-total-val').textContent, '009 500');
  assert.equal(document.getElementById('end-victory-body').classList.contains('is-hidden'), false);
  assert.equal(document.getElementById('end-defeat-body').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('btn-next-sector').classList.contains('is-hidden'), false);

  // Defeat with terrain impact populates Screen 08 tip & mini-stats
  state.shipDamage.lastEvent.impactType = 'terrain';
  ob.emit(SIM_EVENT.MISSION_UI_END, 0, 1, 1200, 1);
  consumer.flush(ob);
  assert.equal(document.getElementById('end-eyebrow').textContent, 'ARWING CRITICAL');
  assert.equal(document.getElementById('end-title').textContent, 'MISSION FAILED');
  assert.equal(document.getElementById('end-victory-body').classList.contains('is-hidden'), true);
  assert.equal(document.getElementById('end-defeat-body').classList.contains('is-hidden'), false);
  assert.ok(document.getElementById('end-tip-text').textContent.includes('oil-rig'));
  assert.equal(document.getElementById('end-fail-combo').textContent, '×5');
  assert.equal(document.getElementById('btn-retry-sector').classList.contains('is-hidden'), false);
});

test('Keyboard Escape and Gamepad START toggle pause, cycle tabs, and navigate end-screen reports', () => {
  createDomMock();
  for (const id of [
    'btn-retry-sector',
    'btn-replay',
    'btn-mission-select',
    'btn-next-sector',
    'btn-pause-resume',
    'btn-pause-restart',
    'btn-pause-abort',
    'btn-pause-fullscreen',
  ]) {
    attachAttrs(document.getElementById(id));
  }
  const { state, kin, keys } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  let paused = false;
  let tabCycles = 0;
  let missionSelects = 0;
  let starts = 0;
  let lastStartArg = null;
  const ui = {
    toggleProfiler() {},
    toggleSettings: (force) => {
      paused = typeof force === 'boolean' ? force : !paused;
    },
    togglePause: (force) => {
      paused = typeof force === 'boolean' ? force : !paused;
    },
    isPauseOpen: () => paused,
    isSettingsOpen: () => paused,
    cyclePauseTab: (dir) => {
      tabCycles += dir;
    },
    returnToMissionSelect: () => missionSelects++,
  };
  const sim = {
    startMission: (arg) => {
      starts++;
      lastStartArg = arg;
    },
    retrySector() {},
    enterPhase2Boss() {},
    triggerNovaBomb() {},
    spawnHomingBolt() {},
  };

  const commandBus = createCommandBus();
  const uiShell = createUiShell({ commandBus, doc: document });
  ui.cycleFocus = uiShell.cycleFocus;
  ui.activateFocusedButton = uiShell.activateFocusedButton;
  commandBus.handle(CMD.MISSION_ABORT, () => missionSelects++);
  commandBus.handle(CMD.MISSION_NEXT_SECTOR, (lvl) => sim.startMission({ startLevel: lvl }));

  bindInputHandlers({
    state,
    kin,
    keys,
    renderer: { domElement: document.createElement('canvas') },
    sound: { init() {}, playUiClick() {}, toggleBgm: () => true, toggleMute: () => true },
    sim,
    photo: { togglePhotoMode() {} },
    ui,
    commandBus,
  });

  // Escape opens pause in flight, Escape again resumes
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(paused, true);
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(paused, false);

  // Tab focus-trap wraps across visible end-screen buttons
  forceGameState(state, GAME_STATE.VICTORY);
  state.endScreenGuardTimer = 0;
  document.getElementById('btn-retry-sector').classList.add('is-hidden');
  document.getElementById('btn-next-sector').classList.add('is-hidden');
  for (const id of ['btn-replay', 'btn-mission-select']) {
    const el = document.getElementById(id);
    el.focus = () => {
      document.activeElement = el;
    };
  }
  document.getElementById('btn-replay').focus();
  let tabPrevented = false;
  window.dispatchEvent({
    type: 'keydown',
    code: 'Tab',
    shiftKey: false,
    preventDefault: () => {
      tabPrevented = true;
    },
  });
  assert.equal(tabPrevented, true);
  assert.equal(document.activeElement, document.getElementById('btn-mission-select'));
  window.dispatchEvent({ type: 'keydown', code: 'Tab', shiftKey: true, preventDefault() {} });
  assert.equal(document.activeElement, document.getElementById('btn-replay'));
  document.getElementById('btn-retry-sector').classList.remove('is-hidden');
  document.getElementById('btn-next-sector').classList.remove('is-hidden');
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);

  // Mission Select & Next Sector button bindings
  document.getElementById('btn-mission-select').click();
  assert.equal(missionSelects, 1);
  document.getElementById('btn-next-sector').dataset.nextLevel = '2';
  document.getElementById('btn-next-sector').click();
  assert.equal(starts, 1);
  assert.deepEqual(lastStartArg, { startLevel: 2 });

  // Gamepad START pauses in flight, RB cycles tab, B resumes
  const pad = {
    connected: true,
    axes: [0, 0, 0, 0],
    buttons: Array.from({ length: 17 }, () => ({ pressed: false })),
  };
  const gp = createGamepadController({
    state,
    kin,
    keys,
    sound: { playBarrelRoll() {}, playUiClick() {} },
    sim,
    photo: { togglePhotoMode() {} },
    ui,
    getPads: () => [pad],
  });
  window.dispatchEvent({ type: 'gamepadconnected' });
  pad.buttons[PAD.START].pressed = true;
  gp.poll();
  assert.equal(paused, true);
  pad.buttons[PAD.START].pressed = false;
  gp.poll();

  pad.buttons[PAD.RB].pressed = true;
  gp.poll();
  assert.equal(tabCycles, 1);
  pad.buttons[PAD.RB].pressed = false;
  gp.poll();

  pad.buttons[PAD.B].pressed = true;
  gp.poll();
  assert.equal(paused, false);
  pad.buttons[PAD.B].pressed = false;
  gp.poll();

  // Keyboard & Gamepad navigation on GAME_OVER & VICTORY reports
  forceGameState(state, GAME_STATE.GAME_OVER);
  state.endScreenGuardTimer = 0;
  window.dispatchEvent({ type: 'keydown', code: 'ArrowRight', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'ArrowLeft', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'KeyR', preventDefault() {} });
  window.dispatchEvent({ type: 'keydown', code: 'Enter', preventDefault() {} });

  pad.buttons[PAD.RIGHT].pressed = true;
  gp.poll();
  pad.buttons[PAD.RIGHT].pressed = false;
  gp.poll();
  pad.buttons[PAD.A].pressed = true;
  gp.poll();
  pad.buttons[PAD.A].pressed = false;
  gp.poll();

  forceGameState(state, GAME_STATE.VICTORY);
  window.dispatchEvent({ type: 'keydown', code: 'KeyR', preventDefault() {} });
  assert.ok(starts >= 2);
});

test('Universal Escape unwinds replay popover, pause sub-states, all debug inspectors, reveal, end screens & title', () => {
  createDomMock();
  const { state, kin, keys } = createGameState();
  const sessionFsm = createSessionFsm({ state, initial: SESSION_STATE.TITLE_IDLE });
  const commandBus = createCommandBus();
  const events = [];

  let replayEscHandled = true;
  let pauseEscHandled = true;
  let settingsOpen = false;
  let giOpen = true;
  let shadowOpen = true;
  let analysisOpen = true;
  let st4dOpen = true;
  let profOpen = true;
  let revealOpen = true;
  let commsActive = true;

  commandBus.handle(CMD.DEBUG_TOGGLE_GI, (f) => {
    giOpen = Boolean(f);
    events.push(`gi:${giOpen}`);
  });
  commandBus.handle(CMD.DEBUG_TOGGLE_SHADOWS, (f) => {
    shadowOpen = Boolean(f);
    events.push(`shadow:${shadowOpen}`);
  });
  commandBus.handle(CMD.DEBUG_TOGGLE_ANALYSIS, (f) => {
    analysisOpen = Boolean(f);
    events.push(`analysis:${analysisOpen}`);
  });
  commandBus.handle(CMD.DEBUG_TOGGLE_ST4D, (f) => {
    st4dOpen = Boolean(f);
    events.push(`st4d:${st4dOpen}`);
  });
  commandBus.handle(CMD.DEBUG_TOGGLE_PROFILER, (f) => {
    profOpen = Boolean(f);
    events.push(`prof:${profOpen}`);
  });
  commandBus.handle(CMD.SETTINGS_TOGGLE, (f) => {
    settingsOpen = typeof f === 'boolean' ? f : !settingsOpen;
    events.push(`settings:${settingsOpen}`);
  });
  commandBus.handle(CMD.PAUSE_TOGGLE, (f) => {
    settingsOpen = Boolean(f);
    events.push(`pause:${settingsOpen}`);
  });
  commandBus.handle(CMD.MISSION_ABORT, () => events.push('abort'));
  commandBus.handle(CMD.REPLAY_EXIT, () => events.push('replayExit'));
  commandBus.handle(CMD.COMMS_DISMISS, () => {
    if (!commsActive) return false;
    commsActive = false;
    events.push('comms');
    return true;
  });

  const ui = {
    handleReplayEscape: () => {
      if (!replayEscHandled) return false;
      replayEscHandled = false;
      events.push('replayMenu');
      return true;
    },
    handlePauseEscape: () => {
      if (!pauseEscHandled) return false;
      pauseEscHandled = false;
      settingsOpen = false;
      events.push('pauseEsc');
      return true;
    },
    isSettingsOpen: () => settingsOpen,
    isPauseOpen: () => settingsOpen,
    isGiInspectorOpen: () => giOpen,
    isShadowInspectorOpen: () => shadowOpen,
    isAnalysisOpen: () => analysisOpen,
    isSt4dOpen: () => st4dOpen,
    isProfilerOpen: () => profOpen,
    isRevealOpen: () => revealOpen,
    exitReveal: () => {
      revealOpen = false;
      events.push('revealExit');
    },
  };

  let photoToggles = 0;
  bindInputHandlers({
    state,
    kin,
    keys,
    renderer: { domElement: document.createElement('canvas') },
    sound: { init() {}, playUiClick() {} },
    sim: { startMission() {} },
    photo: { togglePhotoMode: () => photoToggles++ },
    ui,
    commandBus,
  });

  // 1. Replay popover -> 2. Pause modal -> 3..8. All debug inspectors + reveal
  settingsOpen = true;
  for (let i = 0; i < 8; i++) window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.deepEqual(events.slice(0, 8), [
    'replayMenu',
    'pauseEsc',
    'gi:false',
    'shadow:false',
    'analysis:false',
    'st4d:false',
    'prof:false',
    'revealExit',
  ]);

  // 9. Photo mode exit
  forceGameState(state, GAME_STATE.PAUSED_PHOTO);
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(photoToggles, 1);

  // 10. REPLAY_ENDED -> Pause/Settings modal (NOT exit); Escape again closes modal
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  forceSessionState(state, SESSION_STATE.REPLAY_ENDED);
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(events.at(-1), 'pause:true');
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(events.at(-1), 'settings:false');

  // 11. End screen (VICTORY / GAME_OVER) respects guard timer then returns to Mission Select
  forceSessionState(state, SESSION_STATE.LIVE_PLAY);
  forceGameState(state, GAME_STATE.VICTORY);
  state.endScreenGuardTimer = 0.4;
  const beforeGuard = events.length;
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(events.length, beforeGuard);
  state.endScreenGuardTimer = 0;
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(events.at(-1), 'abort');

  // 12. Start screen: dismisses comms first, then opens Settings modal on Escape
  forceSessionState(state, SESSION_STATE.TITLE_IDLE);
  forceGameState(state, GAME_STATE.TITLE);
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(events.at(-1), 'comms');
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.equal(events.at(-1), 'settings:true');

  // PauseMenu handleEscape unwinds abortConfirm -> open <details> -> closeModal, and shows EXIT REPLAY in replay session
  const ids = [
    'pause-screen',
    'settings-drawer',
    'pause-title',
    'pause-mission-chip',
    'pause-esc-hint',
    'btn-pause-resume',
    'btn-pause-restart',
    'btn-pause-abort',
    'btn-pause-abort-cancel',
    'btn-pause-fullscreen',
    'sys-debug-hint',
    'pause-tab-graphics',
    'pause-tab-controls',
    'pause-tab-audio',
    'pause-tab-ship',
    'pause-tab-system',
  ];
  for (const id of ids) attachAttrs(document.getElementById(id));
  const openDetails = { open: true, querySelector: () => ({ focus() {} }) };
  document.getElementById('pause-tab-graphics').querySelector = (sel) =>
    sel.includes('details') && openDetails.open ? openDetails : null;
  forceSessionState(state, SESSION_STATE.REPLAY_PLAY);
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const menu = createPauseMenuController({ state, sessionFsm, doc: document, win: window });
  assert.equal(menu.togglePause(true), true);
  assert.equal(document.getElementById('pause-title').textContent, 'REPLAY PAUSED');
  assert.equal(document.getElementById('btn-pause-restart').textContent, 'RESTART REPLAY');
  assert.equal(document.getElementById('btn-pause-abort').textContent, 'EXIT REPLAY');

  document.getElementById('btn-pause-abort').click();
  assert.equal(menu.isAbortConfirming(), true);
  assert.equal(menu.handleEscape(), true); // cancels abort confirm first
  assert.equal(menu.isAbortConfirming(), false);
  assert.equal(menu.isOpen(), true);
  assert.equal(menu.handleEscape(), true); // collapses open <details>
  assert.equal(openDetails.open, false);
  assert.equal(menu.isOpen(), true);
  assert.equal(menu.handleEscape(), true); // closes modal
  assert.equal(menu.isOpen(), false);

  // Direct UI fallback paths (without commandBus) keep keyboardMouse.js fallback closures covered
  createDomMock();
  const fbState = createGameState().state;
  const fbCalls = [];
  let fbAnalysis = true;
  let fbSt4d = true;
  let fbSettings = false;
  bindInputHandlers({
    state: fbState,
    kin,
    keys: new Set(),
    renderer: { domElement: document.createElement('canvas') },
    sound: { init() {}, playUiClick() {} },
    sim: { startMission() {} },
    photo: { togglePhotoMode() {} },
    ui: {
      isAnalysisOpen: () => fbAnalysis,
      toggleAnalysis: (f) => {
        fbAnalysis = Boolean(f);
        fbCalls.push('analysis');
      },
      isSt4dOpen: () => fbSt4d,
      toggleSt4dDebug: (f) => {
        fbSt4d = Boolean(f);
        fbCalls.push('st4d');
      },
      isSettingsOpen: () => fbSettings,
      toggleSettings: (f) => {
        fbSettings = Boolean(f);
        fbCalls.push(`settings:${fbSettings}`);
      },
      exitReplay: () => fbCalls.push('exitReplay'),
      returnToMissionSelect: () => fbCalls.push('title'),
    },
  });
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  forceSessionState(fbState, SESSION_STATE.REPLAY_ENDED);
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  forceSessionState(fbState, SESSION_STATE.REPLAY_SEEKING);
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  forceSessionState(fbState, SESSION_STATE.LIVE_PLAY);
  forceGameState(fbState, GAME_STATE.GAME_OVER);
  fbState.endScreenGuardTimer = 0;
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  forceSessionState(fbState, SESSION_STATE.TITLE_IDLE);
  forceGameState(fbState, GAME_STATE.TITLE);
  window.dispatchEvent({ type: 'keydown', code: 'Escape' });
  assert.deepEqual(fbCalls, [
    'analysis',
    'st4d',
    'settings:true',
    'settings:false',
    'exitReplay',
    'title',
    'settings:true',
  ]);
});

test('mountSettingsDom populates all 6 settings tab slots with exact IDs and zero wrapper divs', () => {
  const mkNode = (tag) => {
    const n = {
      tag,
      className: '',
      textContent: '',
      attrs: {},
      dataset: {},
      children: [],
      parentNode: null,
      setAttribute(k, v) {
        this.attrs[k] = v;
        if (k === 'id') this.id = v;
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      append(...list) {
        for (const c of list) this.appendChild(c);
      },
      insertBefore(c, ref) {
        c.parentNode = this;
        const idx = this.children.indexOf(ref);
        if (idx >= 0) this.children.splice(idx, 0, c);
        else this.children.push(c);
      },
      removeChild(c) {
        const idx = this.children.indexOf(c);
        if (idx >= 0) this.children.splice(idx, 1);
        c.parentNode = null;
      },
    };
    return n;
  };
  const slots = ['graphics', 'controls', 'audio', 'ship', 'system-top', 'system-debug', 'unknown'].map((name) => {
    const parent = mkNode('div');
    const slot = mkNode('div');
    slot.dataset.settingsMount = name;
    parent.appendChild(slot);
    return { name, parent, slot };
  });
  const doc = {
    createElement: mkNode,
    querySelectorAll: (sel) => (sel === '[data-settings-mount]' ? slots.map((s) => s.slot) : []),
  };
  assert.equal(mountSettingsDom(null), 0);
  assert.equal(mountSettingsDom(doc), 6);
  const ids = new Set();
  const walk = (n) => {
    if (n.id) ids.add(n.id);
    assert.ok(!String(n.textContent || '').includes('cls='), `leaked schema attr in text: ${n.textContent}`);
    for (const c of n.children || []) walk(c);
  };
  for (const s of slots.slice(0, 6)) {
    assert.ok(!s.parent.children.includes(s.slot), `slot ${s.name} removed`);
    walk(s.parent);
  }
  for (const req of [
    'set-res-scale',
    'tog-fxaa',
    'tog-gi-enabled',
    'set-fps-cap',
    'input-mode-pill',
    'ctrl-steer-kbd',
    'bgm-pill',
    'sfx-pill',
    'set-aud-voices',
    'set-ship-primary',
    'hex-ship-primary',
    'set-hud-opacity',
    'btn-dbg-gi',
    'set-aa-debug',
    'set-wireframe-debug',
  ]) {
    assert.ok(ids.has(req), `expected mounted control #${req}`);
  }
});

test('T3 (#87): createLiveAnnouncer throttles <= 1/200ms and settings/replay expose aria-valuetext + aria-live', () => {
  // 1. Deterministic clock + timer test for 200ms leading/trailing throttle
  let clock = 1000;
  const scheduled = [];
  let cleared = 0;
  const host = {
    children: [],
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
    },
  };
  const liveDoc = {
    body: host,
    createElement: (tag) => ({
      tag,
      className: '',
      textContent: '',
      attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
    }),
  };
  const ann = createLiveAnnouncer(liveDoc, {
    id: 'test-live',
    host,
    minIntervalMs: 200,
    now: () => clock,
    schedule: (fn, ms) => {
      const h = { fn, ms, active: true };
      scheduled.push(h);
      return h;
    },
    clear: (h) => {
      h.active = false;
      cleared++;
    },
  });
  assert.equal(ann.element.attrs['aria-live'], 'polite');
  assert.equal(ann.element.attrs.role, 'status');
  assert.equal(ann.element.className, 'sr-control');
  assert.equal(ann.announce(''), false);
  assert.equal(ann.announce(null), false);
  assert.equal(ann.announce('Master Volume: 80%'), true);
  assert.equal(ann.element.textContent, 'Master Volume: 80%');
  clock += 50;
  assert.equal(ann.announce('Master Volume: 82%'), false);
  assert.equal(ann.announce('Master Volume: 84%'), false);
  assert.equal(ann.element.textContent, 'Master Volume: 80%');
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 150);
  clock += 150;
  scheduled[0].fn();
  assert.equal(ann.element.textContent, 'Master Volume: 84%');
  // Dispose cancels pending timer cleanly
  clock += 40;
  ann.announce('Master Volume: 90%');
  ann.dispose();
  assert.equal(cleared, 1);

  // 2. Settings panel sets aria-valuetext on sliders and updates aria-live announcer on interaction
  const { makeEl, presetBtns } = createDomMock();
  const resSlider = attachAttrs(document.getElementById('set-res-scale'));
  const liveNode = attachAttrs(document.getElementById('settings-live-announcer'));
  const origQs = document.querySelector;
  document.querySelector = (sel) =>
    sel === 'label[for="set-res-scale"]' ? { textContent: 'RESOLUTION SCALE' } : null;
  const segGrp = attachAttrs(makeEl('div'));
  segGrp.dataset.setting = 'dprCap';
  segGrp.setAttribute('aria-label', 'DPR Cap');
  const segBtn = attachAttrs(makeEl('button'));
  segBtn.dataset.val = '1.75';
  segBtn.textContent = '1.75';
  segGrp.querySelectorAll = () => [segBtn];
  document.querySelectorAll = (sel) => {
    if (sel === '.preset-btn') return presetBtns;
    if (sel === '[data-setting]') return [segGrp];
    return [];
  };
  const store = createSettingsStore({ ...defaultSettings });
  initSettingsAndProfiler({ settingsStore: store });
  assert.equal(resSlider.getAttribute('aria-valuetext'), '100%');
  assert.equal(liveNode.getAttribute('aria-live'), 'polite');
  resSlider.value = '120';
  resSlider.dispatchEvent({ type: 'input', target: resSlider });
  assert.equal(resSlider.getAttribute('aria-valuetext'), '120%');
  assert.equal(liveNode.textContent, 'RESOLUTION SCALE: 120%');
  document.querySelector = origQs;

  // 3. Replay settings popover sets aria-valuetext on speed & opacity sliders and announces updates
  const nodes = new Map();
  const mkRNode = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      textContent: '',
      value: '',
      attrs: {},
      dataset: {},
      children: [],
      listeners: {},
      classList: {
        set: new Set(),
        add(...c) {
          c.forEach((x) => this.set.add(x));
        },
        toggle(c, f) {
          if (f) this.set.add(c);
          else this.set.delete(c);
        },
      },
      setAttribute(k, v) {
        this.attrs[k] = String(v);
      },
      getAttribute(k) {
        return this.attrs[k] ?? null;
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        if (c.id) nodes.set(c.id, c);
        return c;
      },
      addEventListener(t, fn) {
        (this.listeners[t] ||= []).push(fn);
      },
      trigger(t) {
        for (const fn of this.listeners[t] || []) fn({ target: this, stopPropagation() {} });
      },
    };
    return el;
  };
  const rDoc = {
    body: mkRNode('body'),
    createElement: mkRNode,
    getElementById: (id) => nodes.get(id) || null,
  };
  let spd = 1;
  let op = 0.25;
  createReplaySettingsMenu({
    doc: rDoc,
    getSpeed: () => spd,
    onSpeedChange: (v) => (spd = v),
    getOpacity: () => op,
    onOpacityChange: (v) => (op = v),
  });
  const spdSlider = nodes.get('replay-speed-slider');
  const opSlider = nodes.get('replay-opacity-slider');
  const repLive = nodes.get('replay-live-announcer');
  assert.equal(spdSlider.getAttribute('aria-valuetext'), '1.00x');
  assert.equal(opSlider.getAttribute('aria-valuetext'), '25%');
  assert.equal(repLive.getAttribute('aria-live'), 'polite');
  spdSlider.value = '1.5';
  spdSlider.trigger('input');
  assert.equal(spdSlider.getAttribute('aria-valuetext'), '1.50x');
  assert.equal(repLive.textContent, 'Playback speed: 1.50x');
});

test('T6 (#90): pauseMenu restores focus to last modified setting, reopens closed <details>, keeps first-open default', () => {
  const { makeEl } = createDomMock();
  const tabEls = PAUSE_TABS.map((t) => {
    const el = attachAttrs(makeEl('button'));
    el.dataset.tab = t;
    el.classList.add('pause-tab');
    return el;
  });
  const origQsa = document.querySelectorAll;
  document.querySelectorAll = (sel) => (sel === '.pause-tab' ? tabEls : origQsa(sel));
  document.querySelector = (sel) => tabEls.find((t) => sel.includes(t.dataset.tab)) || null;
  for (const id of [
    'pause-screen',
    'settings-drawer',
    'pause-title',
    'pause-mission-chip',
    'pause-esc-hint',
    'btn-pause-resume',
    'btn-pause-restart',
    'btn-pause-abort',
    'btn-pause-abort-cancel',
    'btn-pause-fullscreen',
    'sys-debug-hint',
    ...PAUSE_TABS.map((t) => `pause-tab-${t}`),
  ]) {
    attachAttrs(document.getElementById(id));
  }

  const { state } = createGameState();
  forceGameState(state, GAME_STATE.CORRIDOR_PLAY);
  const menu = createPauseMenuController({ state, doc: document, win: window });

  // 1. Very first opening focuses Resume (unchanged behavior)
  let resumeFocused = 0;
  const btnResume = document.getElementById('btn-pause-resume');
  btnResume.focus = () => {
    resumeFocused++;
    document.activeElement = btnResume;
  };
  btnResume.blur = () => {
    document.activeElement = document.body;
  };
  document.activeElement = document.body;
  assert.equal(menu.togglePause(true), true);
  assert.equal(resumeFocused, 1);

  // 2. Simulate modifying "Wave Whitecaps" slider inside <details class="adv-details">
  const detailsEl = { open: true };
  const panelEl = { id: 'pause-tab-graphics' };
  let foamFocused = 0;
  let foamScrolled = 0;
  const foamSlider = attachAttrs(makeEl('input'));
  foamSlider.id = 'set-water-swell-foam';
  foamSlider.type = 'range';
  foamSlider.closest = (sel) => {
    if (sel === 'details') return detailsEl;
    if (sel === '.pause-tabpanel') return panelEl;
    if (sel === 'input, select, button') return foamSlider;
    return null;
  };
  foamSlider.focus = () => {
    foamFocused++;
    document.activeElement = foamSlider;
  };
  foamSlider.scrollIntoView = () => foamScrolled++;

  document.getElementById('settings-drawer').dispatchEvent({ type: 'input', target: foamSlider });

  // Close details, exit pause, reopen pause -> details reopens & focus restores to foam slider
  detailsEl.open = false;
  menu.closeModal();
  assert.equal(menu.togglePause(true), true);
  assert.equal(detailsEl.open, true);
  assert.equal(foamFocused, 1);
  assert.equal(foamScrolled, 1);
  assert.equal(document.activeElement, foamSlider);

  // 3. Gamepad LB/RB tab cycling works; reopening on a different tab falls back to Resume
  assert.equal(menu.cycleTab(1), 'controls');
  menu.closeModal();
  assert.equal(menu.togglePause(true), true);
  assert.equal(resumeFocused, 2);

  // 4. Switching back to graphics tab & reopening restores foam slider again
  menu.selectTab('graphics');
  menu.closeModal();
  assert.equal(menu.togglePause(true), true);
  assert.equal(foamFocused, 2);

  // 5. Clicking a setting toggle button updates lastModifiedControl
  let togFocused = 0;
  const fxaaBtn = attachAttrs(makeEl('button'));
  fxaaBtn.id = 'tog-fxaa';
  fxaaBtn.closest = (sel) => {
    if (sel === '.pause-tabpanel') return panelEl;
    if (sel === 'input, select, button') return fxaaBtn;
    return null;
  };
  fxaaBtn.focus = () => {
    togFocused++;
    document.activeElement = fxaaBtn;
  };
  document.getElementById('settings-drawer').dispatchEvent({ type: 'click', target: fxaaBtn });
  menu.closeModal();
  assert.equal(menu.togglePause(true), true);
  assert.equal(togFocused, 1);

  // 6. Restarting sector or confirming abort resets lastModifiedControl so fresh run focuses Resume
  document.getElementById('btn-pause-restart').click();
  assert.equal(menu.togglePause(true), true);
  assert.equal(resumeFocused, 3);
  assert.equal(togFocused, 1);

  document.getElementById('settings-drawer').dispatchEvent({ type: 'click', target: fxaaBtn });
  document.getElementById('btn-pause-abort').click();
  document.getElementById('btn-pause-abort').click();
  assert.equal(menu.togglePause(true), true);
  assert.equal(resumeFocused, 4);
  assert.equal(togFocused, 1);
  document.querySelectorAll = origQsa;
});

test('T7 (#91): Arwing ship hex inputs validate via normalizeHexColor, switch to CUSTOM, and fallback safely', () => {
  const { makeEl, presetBtns } = createDomMock();
  const colorInp = attachAttrs(document.getElementById('set-ship-primary'));
  colorInp.id = 'set-ship-primary';
  colorInp.dataset.shipColor = 'shipPrimary';
  colorInp.value = '#eef3fa';
  const valSpan = attachAttrs(document.getElementById('val-ship-primary'));
  const hexInp = attachAttrs(document.getElementById('hex-ship-primary'));
  hexInp.dataset.shipHex = 'shipPrimary';
  hexInp.setAttribute('aria-label', 'PRIMARY HULL hex color');
  hexInp.value = '#EEF3FA';
  const wolfBtn = attachAttrs(makeEl('button'));
  wolfBtn.dataset.livery = 'STAR_WOLF';
  wolfBtn.textContent = 'Star Wolf';

  document.querySelectorAll = (sel) => {
    if (sel === '.preset-btn') return presetBtns;
    if (sel === 'input[data-ship-color]') return [colorInp];
    if (sel === 'input[data-ship-hex]') return [hexInp];
    if (sel === '.livery-btn[data-livery]') return [wolfBtn];
    return [];
  };

  const settings = { ...defaultSettings };
  const store = createSettingsStore(settings);
  initSettingsAndProfiler({ settingsStore: store, bypassUnlocks: true });

  // 1. Typing valid hex updates store, switches to CUSTOM, syncs color picker & badge
  document.activeElement = hexInp;
  hexInp.value = '#ff00aa';
  hexInp.dispatchEvent({ type: 'input', target: hexInp });
  assert.equal(settings.shipLivery, 'CUSTOM');
  assert.equal(settings.shipPrimary, '#ff00aa');
  assert.equal(colorInp.value, '#ff00aa');
  assert.equal(valSpan.textContent, '#FF00AA');
  assert.equal(hexInp.getAttribute('aria-invalid'), 'false');

  // 2. Pasting bare 6-digit hex without '#' works too
  hexInp.value = '00cc88';
  hexInp.dispatchEvent({ type: 'input', target: hexInp });
  assert.equal(settings.shipPrimary, '#00cc88');
  assert.equal(colorInp.value, '#00cc88');

  // 3. Invalid input marks aria-invalid without corrupting store, and blur restores fallback visibly
  hexInp.value = 'not-a-hex';
  hexInp.dispatchEvent({ type: 'input', target: hexInp });
  assert.equal(settings.shipPrimary, '#00cc88');
  assert.equal(hexInp.getAttribute('aria-invalid'), 'true');
  assert.equal(hexInp.classList.contains('is-invalid'), true);

  document.activeElement = document.body;
  hexInp.dispatchEvent({ type: 'blur', target: hexInp });
  assert.equal(hexInp.value, '#00CC88');
  assert.equal(hexInp.getAttribute('aria-invalid'), 'false');
  assert.equal(hexInp.classList.contains('is-invalid'), false);

  // 4. Applying a livery preset syncs both color picker and hex text field
  wolfBtn.click();
  assert.equal(settings.shipLivery, 'STAR_WOLF');
  assert.equal(colorInp.value, '#3e4756');
  assert.equal(hexInp.value, '#3E4756');
});

test('T8 (#92): mountSettingsDom mounts DS2/DS4 gamepad guide with adapter hint hidden by default', () => {
  const mkNode = (tag) => ({
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    attrs: {},
    dataset: {},
    children: [],
    parentNode: null,
    setAttribute(k, v) {
      this.attrs[k] = v;
      if (k === 'id') this.id = v;
    },
    appendChild(c) {
      c.parentNode = this;
      this.children.push(c);
      return c;
    },
    append(...list) {
      for (const c of list) this.appendChild(c);
    },
    insertBefore(c, ref) {
      c.parentNode = this;
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
    },
    removeChild(c) {
      const idx = this.children.indexOf(c);
      if (idx >= 0) this.children.splice(idx, 1);
      c.parentNode = null;
    },
  });
  const parent = mkNode('div');
  const slot = mkNode('div');
  slot.dataset.settingsMount = 'controls';
  parent.appendChild(slot);
  const doc = {
    createElement: mkNode,
    createElementNS: (_ns, tag) => mkNode(tag),
    querySelectorAll: (sel) => (sel === '[data-settings-mount]' ? [slot] : []),
  };
  assert.equal(mountSettingsDom(doc), 1);
  const walk = (n) => [n, ...(n.children || []).flatMap(walk)];
  const nodes = walk(parent);
  const guide = nodes.find((n) => n.id === 'ctrl-gamepad-guide');
  const hint = nodes.find((n) => n.id === 'ctrl-gamepad-adapter-hint');
  const svg = nodes.find((n) => n.tagName === 'SVG');
  assert.ok(guide, 'CONTROLS tab must mount #ctrl-gamepad-guide');
  assert.equal(guide.attrs.tabindex, '0', 'Gamepad guide must be focusable for keyboard/D-Pad scroll');
  assert.ok(hint, 'CONTROLS tab must mount #ctrl-gamepad-adapter-hint');
  assert.ok(svg, 'CONTROLS tab must render inline SVG controller map');
  assert.ok(hint.className.includes('is-hidden'));
  const text = nodes.map((n) => n.textContent || '').join(' ');
  assert.match(text, /DS2.*DS4/i);
  assert.match(text, /binary/i);
  assert.match(text, /rumble/i);
  assert.ok(
    nodes.find((n) => n.id === 'ctrl-key-remap'),
    'CONTROLS tab must mount #ctrl-key-remap'
  );
  assert.ok(
    nodes.find((n) => n.id === 'btn-reset-keybindings'),
    'CONTROLS tab must mount #btn-reset-keybindings'
  );
  assert.ok(
    nodes.find((n) => n.id === 'set-pad-stick-dz'),
    'CONTROLS tab must mount #set-pad-stick-dz'
  );
  assert.ok(
    nodes.find((n) => n.id === 'set-pad-trig-dz'),
    'CONTROLS tab must mount #set-pad-trig-dz'
  );
  assert.ok(
    nodes.find((n) => n.id === 'set-pad-sens'),
    'CONTROLS tab must mount #set-pad-sens'
  );
  assert.ok(
    nodes.find((n) => n.id === 'set-pad-curve'),
    'CONTROLS tab must mount #set-pad-curve'
  );
});

test('T5 (#89): settingsPanel key capture, ESC cancel, reserved-key guard, conflict banner & reset work end-to-end', () => {
  const { makeEl } = createDomMock();
  const fireBtn = attachAttrs(makeEl('button'));
  fireBtn.id = 'btn-remap-fire';
  fireBtn.dataset.remapAction = 'fire';
  const fireKbd = makeEl('kbd');
  fireKbd.textContent = 'J';
  fireBtn.querySelector = (s) => (s === '.remap-kbd' ? fireKbd : null);

  const boostBtn = attachAttrs(makeEl('button'));
  boostBtn.id = 'btn-remap-boost';
  boostBtn.dataset.remapAction = 'boost';
  const boostKbd = makeEl('kbd');
  boostKbd.textContent = 'SPACE';
  boostBtn.querySelector = (s) => (s === '.remap-kbd' ? boostKbd : null);

  const resetKeysBtn = attachAttrs(makeEl('button'));
  resetKeysBtn.id = 'btn-reset-keybindings';
  const resetPadBtn = attachAttrs(makeEl('button'));
  resetPadBtn.id = 'btn-reset-gamepad-tuning';
  const conflictBanner = makeEl('div');
  conflictBanner.id = 'ctrl-remap-conflict';
  const statusEl = makeEl('div');
  statusEl.id = 'ctrl-remap-status';
  const layoutChip = makeEl('span');
  layoutChip.id = 'ctrl-kbd-layout-chip';
  const svgDz = makeEl('text');
  svgDz.id = 'pad-svg-dz-label';

  const origById = document.getElementById.bind(document);
  const byId = new Map([
    ['btn-remap-fire', fireBtn],
    ['btn-remap-boost', boostBtn],
    ['btn-reset-keybindings', resetKeysBtn],
    ['btn-reset-gamepad-tuning', resetPadBtn],
    ['ctrl-remap-conflict', conflictBanner],
    ['ctrl-remap-status', statusEl],
    ['ctrl-kbd-layout-chip', layoutChip],
    ['pad-svg-dz-label', svgDz],
  ]);
  document.getElementById = (id) => byId.get(id) || origById(id);
  const origQsa = document.querySelectorAll.bind(document);
  document.querySelectorAll = (sel) =>
    sel === '.remap-btn[data-remap-action]' ? [fireBtn, boostBtn] : origQsa(sel);

  const settings = { ...defaultSettings, keyBindings: { ...defaultSettings.keyBindings } };
  const store = createSettingsStore(settings, { persist: () => {} });
  const panel = initSettingsAndProfiler({ settingsStore: store });

  assert.equal(panel.isCapturingKey(), false);
  assert.equal(conflictBanner.classList.contains('is-hidden'), true);

  // 1. Enter capture mode & cancel with Escape (keeps Pause open)
  fireBtn.click();
  assert.equal(panel.isCapturingKey(), true);
  assert.equal(fireKbd.textContent, 'PRESS KEY…');
  assert.equal(panel.handleCaptureKeydown({ code: 'Escape', preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(panel.isCapturingKey(), false);
  assert.equal(fireKbd.textContent, 'J');

  // 2. Enter capture mode, reject reserved F3, then bind Space -> conflict with boost!
  fireBtn.click();
  assert.equal(panel.handleCaptureKeydown({ code: 'F3', preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(panel.isCapturingKey(), true);
  assert.match(statusEl.textContent, /reserved/i);

  assert.equal(panel.handleCaptureKeydown({ code: 'Space', preventDefault() {}, stopPropagation() {} }), true);
  assert.equal(panel.isCapturingKey(), false);
  assert.equal(settings.keyBindings.fire, 'Space');
  assert.equal(fireBtn.classList.contains('is-conflict'), true);
  assert.equal(boostBtn.classList.contains('is-conflict'), true);
  assert.equal(conflictBanner.classList.contains('is-hidden'), false);
  assert.match(conflictBanner.textContent, /SPACE/i);

  // 3. Reset keys clears conflict banner & restores default keyBindings
  resetKeysBtn.click();
  assert.equal(settings.keyBindings.fire, 'KeyJ');
  assert.equal(conflictBanner.classList.contains('is-hidden'), true);
  assert.equal(fireBtn.classList.contains('is-conflict'), false);

  // 4. Deadzone update syncs SVG label & reset gamepad restores 18%
  store.patch({ gamepadStickDeadzone: 0.3 });
  assert.equal(svgDz.textContent, 'Flight Steer (DZ 30%)');
  resetPadBtn.click();
  assert.equal(settings.gamepadStickDeadzone, 0.18);
  assert.equal(svgDz.textContent, 'Flight Steer (DZ 18%)');
});

test('Issue #100: SHIP DOM HSL color editor prevents native popup in gamepad-nav, syncs 1:1 with hex/mouse, and unwinds via B/ESC', () => {
  const { makeEl, presetBtns } = createDomMock();
  const byId = new Map();
  const mkWired = (tag, id = '') => {
    const el = attachAttrs(makeEl(tag));
    el.id = id;
    el.style = {
      props: {},
      setProperty(k, v) {
        this.props[k] = v;
      },
    };
    el.scrollIntoView = () => {};
    el.focus = () => {
      document.activeElement = el;
    };
    if (id) byId.set(id, el);
    return el;
  };

  const chipPrimary = mkWired('div');
  chipPrimary.classList.add('color-chip');
  const colorPrimary = mkWired('input', 'set-ship-primary');
  colorPrimary.type = 'color';
  colorPrimary.dataset.shipColor = 'shipPrimary';
  colorPrimary.value = '#eef3fa';
  colorPrimary.closest = (sel) => (sel === '.color-chip' ? chipPrimary : null);
  const valPrimary = mkWired('span', 'val-ship-primary');
  const hexPrimary = mkWired('input', 'hex-ship-primary');
  hexPrimary.dataset.shipHex = 'shipPrimary';
  hexPrimary.value = '#EEF3FA';

  const chipAccent = mkWired('div');
  chipAccent.classList.add('color-chip');
  const colorAccent = mkWired('input', 'set-ship-accent');
  colorAccent.type = 'color';
  colorAccent.dataset.shipColor = 'shipAccent';
  colorAccent.value = '#ffd800';
  colorAccent.closest = (sel) => (sel === '.color-chip' ? chipAccent : null);
  mkWired('span', 'val-ship-accent');
  const hexAccent = mkWired('input', 'hex-ship-accent');
  hexAccent.dataset.shipHex = 'shipAccent';
  hexAccent.value = '#FFD800';

  const editor = mkWired('div', 'ship-hsl-editor');
  editor.classList.add('is-hidden');
  const preview = mkWired('span', 'ship-hsl-preview');
  const zoneEl = mkWired('span', 'ship-hsl-zone');
  const hslHex = mkWired('span', 'ship-hsl-hex');
  const closeBtn = mkWired('button', 'btn-ship-hsl-close');
  const slH = mkWired('input', 'set-ship-hsl-h');
  const slS = mkWired('input', 'set-ship-hsl-s');
  const slL = mkWired('input', 'set-ship-hsl-l');
  const valH = mkWired('span', 'val-ship-hsl-h');
  const valS = mkWired('span', 'val-ship-hsl-s');
  const valL = mkWired('span', 'val-ship-hsl-l');
  const swCrimson = mkWired('button');
  swCrimson.dataset.shipSwatch = '#e61e2a';
  swCrimson.setAttribute('aria-label', 'Squadron Crimson (#E61E2A)');

  const origById = document.getElementById.bind(document);
  document.getElementById = (id) => byId.get(id) || origById(id);
  document.querySelector = (sel) =>
    sel === 'input[data-ship-color="shipPrimary"]'
      ? colorPrimary
      : sel === 'input[data-ship-color="shipAccent"]'
        ? colorAccent
        : null;
  document.querySelectorAll = (sel) => {
    if (sel === '.preset-btn') return presetBtns;
    if (sel === 'input[data-ship-color]') return [colorPrimary, colorAccent];
    if (sel === 'input[data-ship-hex]') return [hexPrimary, hexAccent];
    if (sel === '.ship-hsl-swatch[data-ship-swatch]') return [swCrimson];
    return [];
  };

  const settings = { ...defaultSettings };
  const store = createSettingsStore(settings, { persist: () => {} });
  const panel = initSettingsAndProfiler({ settingsStore: store });

  // 1. Mouse click outside gamepad-nav does NOT preventDefault (native OS picker preserved)
  document.body.classList.remove('gamepad-nav');
  let mousePrevented = false;
  colorPrimary.dispatchEvent({
    type: 'click',
    target: colorPrimary,
    preventDefault: () => (mousePrevented = true),
  });
  assert.equal(mousePrevented, false);
  assert.equal(panel.isShipColorEditorOpen(), false);

  // 2. Gamepad A/× click inside body.gamepad-nav prevents native popup, opens HSL editor, and focuses HUE
  document.body.classList.add('gamepad-nav');
  let padPrevented = false;
  colorPrimary.dispatchEvent({ type: 'click', target: colorPrimary, preventDefault: () => (padPrevented = true) });
  assert.equal(padPrevented, true);
  assert.equal(panel.isShipColorEditorOpen(), true);
  assert.equal(editor.classList.contains('is-hidden'), false);
  assert.equal(chipPrimary.classList.contains('is-editing'), true);
  assert.equal(colorPrimary.dataset.hslActive, 'true');
  assert.equal(zoneEl.textContent, 'PRIMARY HULL');
  assert.equal(document.activeElement, slH);

  // 3. Sliding H/S/L updates store, switches livery to CUSTOM, syncs input[color], hex input, preview & readout
  slH.value = '180';
  slH.dispatchEvent({ type: 'input', target: slH });
  slS.value = '100';
  slS.dispatchEvent({ type: 'input', target: slS });
  slL.value = '50';
  slL.dispatchEvent({ type: 'input', target: slL });
  assert.equal(settings.shipLivery, 'CUSTOM');
  assert.equal(settings.shipPrimary, '#00ffff');
  assert.equal(colorPrimary.value, '#00ffff');
  assert.equal(hexPrimary.value, '#00FFFF');
  assert.equal(valPrimary.textContent, '#00FFFF');
  assert.equal(hslHex.textContent, '#00FFFF');
  assert.equal(preview.style.background, '#00ffff');
  assert.equal(valH.textContent, '180°');
  assert.equal(valS.textContent, '100%');
  assert.equal(valL.textContent, '50%');

  // 4. Clicking tactical swatch syncs sliders, hex, and marks swatch .on
  swCrimson.click();
  assert.equal(settings.shipPrimary, '#e61e2a');
  assert.equal(hexPrimary.value, '#E61E2A');
  assert.equal(swCrimson.classList.contains('on'), true);
  assert.equal(swCrimson.getAttribute('aria-pressed'), 'true');

  // 5. Mouse native picker input on another zone switches & syncs open HSL editor 1:1
  colorAccent.value = '#22e58c';
  colorAccent.dispatchEvent({ type: 'input', target: colorAccent });
  assert.equal(zoneEl.textContent, 'WINGTIPS');
  assert.equal(hslHex.textContent, '#22E58C');
  assert.equal(hexAccent.value, '#22E58C');

  // 6. ESC / Gamepad B closes HSL editor via uiShell without closing Pause and restores focus to trigger chip
  let pauseClosed = 0;
  const shell = createUiShell({
    settingsPanel: panel,
    pauseMenu: {
      isOpen: () => true,
      handleEscape: () => (pauseClosed++, true),
      backGamepad: () => (pauseClosed++, true),
    },
    doc: document,
    nav: { language: 'en-US' },
  });
  assert.equal(shell.backPauseGamepad(), true);
  assert.equal(panel.isShipColorEditorOpen(), false);
  assert.equal(pauseClosed, 0);
  assert.equal(document.activeElement, colorAccent);

  // 7. Keyboard Enter on color chip opens HSL editor and ESC unwinds without closing Pause
  let keyPrevented = false;
  colorPrimary.dispatchEvent({
    type: 'keydown',
    code: 'Enter',
    target: colorPrimary,
    preventDefault: () => (keyPrevented = true),
  });
  assert.equal(keyPrevented, true);
  assert.equal(panel.isShipColorEditorOpen(), true);
  assert.equal(shell.handlePauseEscape(), true);
  assert.equal(panel.isShipColorEditorOpen(), false);
  assert.equal(pauseClosed, 0);
  assert.equal(document.activeElement, colorPrimary);

  // 8. DONE button closes editor and restores focus
  colorPrimary.dispatchEvent({ type: 'keydown', code: 'Space', target: colorPrimary, preventDefault: () => {} });
  assert.equal(panel.isShipColorEditorOpen(), true);
  closeBtn.click();
  assert.equal(panel.isShipColorEditorOpen(), false);
  assert.equal(document.activeElement, colorPrimary);
});
