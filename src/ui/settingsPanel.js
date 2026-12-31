// @ts-check
import { blurActiveControl } from '../core/keyBindings.js';
import { deriveReplaySurfaceAlphas, sanitizeUiScale } from '../core/settingsSpecs.js';
import { CMD } from '../core/commandBus.js';
import { COSMETIC_LOCKS_ENABLED } from '../core/featureFlags.js';
import {
  getFinishUnlockHint,
  getLiveryUnlockHint,
  isFinishUnlocked,
  isLiveryUnlocked,
  loadPlayerUnlocks,
} from '../core/playerProgress.js';
import { createLiveAnnouncer } from './a11yAnnouncer.js';
import { HUD_TRANSLUCENT_SHADOW, SELECT_DEFS, SETTINGS_SECTIONS, SLIDER_DEFS } from './settingsSchema.js';
import { getControlLabel, mountSettingsDom, setControlPair, syncD1Sliders } from './settingsDomBuilder.js';
import {
  bindShipControls,
  createKeyRemapController,
  syncGpuProfileBanner,
  syncShipColorControls,
} from './settingsWidgets.js';

/** Re-exported declarative schema and DOM mounter for `uiWiring.js` and tests. */
export { SETTINGS_SECTIONS, mountSettingsDom };

const HUD_TEXT_SHADOW_THRESHOLD = 0.78;

const parseSettingValue = (raw, type) =>
  type === 'int'
    ? Number.parseInt(raw, 10)
    : type === 'float'
      ? Number.parseFloat(raw)
      : type === 'bool'
        ? raw === 'true'
        : raw;

function syncUiThemeVars(settings) {
  const rs = document.documentElement?.style;
  const hudOp = Math.max(0, Math.min(1, Number(settings.hudBgOpacity ?? 0.25)));
  const modalOp = Math.max(0.35, Math.min(1, Number(settings.uiModalOpacity ?? 0.78)));
  const repOp = Math.max(0, Math.min(0.95, Number(settings.replayBgOpacity ?? 0.25)));
  const blurOn = settings.uiBlur !== false;
  if (rs?.setProperty) {
    const rep = deriveReplaySurfaceAlphas(repOp);
    const props = [
      ['--hud-vitals-alpha', hudOp.toFixed(2)],
      ['--hud-alert-alpha', hudOp <= 0.01 ? '0.00' : Math.min(0.96, hudOp * 1.15).toFixed(2)],
      ['--hud-bg-alpha', Math.min(0.96, hudOp * 0.86).toFixed(2)],
      ['--hud-badge-alpha', Math.min(0.92, hudOp * 0.72).toFixed(2)],
      ['--hud-inset-alpha', (hudOp * 0.45).toFixed(2)],
      ['--touch-btn-bg-alpha', Math.min(0.75, hudOp * 0.9).toFixed(2)],
      ['--touch-fire-bg-alpha', Math.min(0.55, hudOp * 0.85).toFixed(2)],
      ['--touch-stick-bg-alpha', Math.min(0.45, hudOp * 0.75).toFixed(2)],
      ['--ui-modal-alpha', modalOp.toFixed(2)],
      ['--ui-panel-alpha', Math.min(0.96, modalOp * 0.85).toFixed(2)],
      ['--ui-backdrop-alpha', Math.min(0.86, modalOp * 0.66).toFixed(2)],
      ['--replay-bg-alpha', rep.bg],
      ['--replay-btn-alpha', rep.btn],
      ['--replay-popover-alpha', rep.popover],
      ['--replay-blur', blurOn && repOp > 0.05 ? '5px' : '0px'],
      ['--hud-blur', blurOn && hudOp > 0.04 ? '5px' : '0px'],
      ['--ui-blur', blurOn ? '10px' : '0px'],
      ['--ui-scale', String(sanitizeUiScale(settings.uiScale))],
      ['--hud-text-shadow', hudOp < HUD_TEXT_SHADOW_THRESHOLD ? HUD_TRANSLUCENT_SHADOW : 'none'],
    ];
    for (const [k, v] of props) rs.setProperty(k, v);
  }
  document.body?.classList?.toggle('show-fps', settings.showFps !== false);
  document.body?.classList?.toggle('reduce-motion', Boolean(settings.reduceMotion));
}

function applyUnlockBtnState(btn, locked, hint) {
  btn.classList?.toggle?.('is-locked', locked);
  btn.setAttribute?.('aria-disabled', locked ? 'true' : 'false');
  if (locked && hint) {
    btn.title = `Locked — ${hint}`;
    if (btn.dataset) btn.dataset.unlockHint = hint;
  } else {
    if (btn.dataset && 'unlockHint' in btn.dataset) delete btn.dataset.unlockHint;
    if (typeof btn.title === 'string' && btn.title.startsWith('Locked — ')) btn.title = '';
  }
}

function syncUnlockStates(unlockCtx) {
  const opts = { bypassUnlocks: unlockCtx.bypassUnlocks };
  for (const btn of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('.livery-btn[data-livery]'))) {
    const key = btn.dataset.livery;
    const locked = !isLiveryUnlocked(key, unlockCtx.unlocks, opts);
    applyUnlockBtnState(btn, locked, getLiveryUnlockHint(key));
  }
  for (const grp of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('[data-setting]'))) {
    if (grp.dataset.setting !== 'shipFinish') continue;
    for (const btn of /** @type {Iterable<HTMLElement>} */ (grp.querySelectorAll('button[data-val]'))) {
      const key = btn.dataset.val;
      const locked = !isFinishUnlocked(key, unlockCtx.unlocks, opts);
      applyUnlockBtnState(btn, locked, getFinishUnlockHint(key));
    }
  }
}

function syncGroupsAndToggles(settings, unlockCtx) {
  for (const grp of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('[data-setting]'))) {
    const curVal = String(settings[grp.dataset.setting]);
    for (const btn of /** @type {Iterable<HTMLElement>} */ (grp.querySelectorAll('button[data-val]'))) {
      const on = btn.dataset.val === curVal;
      btn.classList.toggle('on', on);
      btn.setAttribute?.('aria-pressed', String(on));
    }
  }
  for (const btn of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('[data-setting-bool]'))) {
    const on = settings[btn.dataset.settingBool] !== false;
    btn.classList.toggle('on', on);
    btn.setAttribute?.('aria-checked', String(on));
  }
  const giTog = document.getElementById('tog-gi-enabled');
  if (giTog) {
    const on = (settings.giMode ?? 2) > 0;
    giTog.classList.toggle('on', on);
    giTog.setAttribute?.('aria-checked', String(on));
  }
  for (const btn of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('.livery-btn[data-livery]'))) {
    const on = btn.dataset.livery === settings.shipLivery;
    btn.classList.toggle('on', on);
    btn.setAttribute?.('aria-pressed', String(on));
  }
  syncUnlockStates(unlockCtx);
  syncShipColorControls(settings);
}

function bindDeclarativeControls(settingsStore, announcer, unlockCtx) {
  const say = (label, value) => announcer?.announce?.(`${label}: ${value}`);
  const opts = { bypassUnlocks: unlockCtx.bypassUnlocks };
  const isLiveryLocked = (k) => !isLiveryUnlocked(k, unlockCtx.unlocks, opts);
  const isFinishLocked = (k) => !isFinishUnlocked(k, unlockCtx.unlocks, opts);
  for (const [slug, key, fmt, flags] of SLIDER_DEFS) {
    document.getElementById(`set-${slug}`)?.addEventListener('input', (e) => {
      const val = Number.parseFloat(/** @type {HTMLInputElement} */ (e.target).value);
      settingsStore.patch(
        { [key]: val },
        { markCustom: flags.includes('c'), markThemeCustom: flags.includes('t') }
      );
      say(getControlLabel(`set-${slug}`, key), fmt(val));
    });
  }
  for (const [slug, key, fmt, flags] of SELECT_DEFS) {
    document.getElementById(`set-${slug}`)?.addEventListener('change', (e) => {
      const val = Number.parseInt(/** @type {HTMLSelectElement} */ (e.target).value, 10);
      settingsStore.patch({ [key]: val }, { markCustom: flags.includes('c') });
      say(getControlLabel(`set-${slug}`, key), fmt(val));
    });
  }
  for (const grp of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('[data-setting]'))) {
    const { setting: key, type, custom, rebuild } = grp.dataset;
    const grpLabel = grp.getAttribute?.('aria-label') || key;
    for (const btn of /** @type {Iterable<HTMLElement>} */ (grp.querySelectorAll('button[data-val]'))) {
      btn.addEventListener('click', () => {
        if (key === 'shipFinish' && isFinishLocked(btn.dataset.val)) {
          say('Locked Finish', getFinishUnlockHint(btn.dataset.val) || 'Keep flying to unlock');
          return;
        }
        if (type === 'theme') settingsStore.applyThemePreset(btn.dataset.val);
        else
          settingsStore.patch(
            { [key]: parseSettingValue(btn.dataset.val, type) },
            { markCustom: custom === '1', rebuildTarget: rebuild === '1' }
          );
        say(grpLabel, btn.textContent?.trim() || btn.dataset.val);
      });
    }
  }
  for (const btn of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('[data-setting-bool]'))) {
    const { settingBool: key, custom, themeCustom } = btn.dataset;
    btn.addEventListener('click', () => {
      const next = settingsStore.get()[key] === false;
      settingsStore.patch({ [key]: next }, { markCustom: custom === '1', markThemeCustom: themeCustom === '1' });
      say(btn.getAttribute?.('aria-label') || key, next ? 'On' : 'Off');
    });
  }
  document.getElementById('tog-gi-enabled')?.addEventListener('click', () => {
    const next = (settingsStore.get().giMode ?? 2) > 0 ? 0 : 2;
    settingsStore.patch({ giMode: next }, { markCustom: true });
    say('Global Illumination', next > 0 ? 'On' : 'Off');
  });
  return bindShipControls(settingsStore, say, { isLiveryLocked, getLiveryHint: getLiveryUnlockHint });
}

/**
 * Pure UI controller for F2 Hardware Profiler & F3 Settings Drawer.
 * @param {object} opts Controller dependencies.
 * @param {any} opts.settingsStore Reactive settings store.
 * @param {any} [opts.commandBus=null] Command bus for developer inspector actions.
 * @param {((on: boolean) => void)|null} [opts.setAoDebug=null] AO debug view setter.
 * @param {() => boolean} [opts.getAoDebug] AO debug view getter.
 * @param {((mode: number) => void)|null} [opts.setWaterDebug=null] Water debug mode setter.
 * @param {() => number} [opts.getWaterDebug] Water debug mode getter.
 * @param {((mode: number) => void)|null} [opts.setShipReflDebug=null] Ship reflection debug mode setter.
 * @param {() => number} [opts.getShipReflDebug] Ship reflection debug mode getter.
 * @param {((mode: number) => void)|null} [opts.setCloudDebug=null] Cloud debug mode setter.
 * @param {() => number} [opts.getCloudDebug] Cloud debug mode getter.
 * @param {((mode: number) => void)|null} [opts.setAaDebug=null] Anti-aliasing debug mode setter.
 * @param {() => number} [opts.getAaDebug] Anti-aliasing debug mode getter.
 * @param {((on: boolean) => void)|null} [opts.setWireframe=null] Wireframe toggle setter.
 * @param {() => boolean} [opts.getWireframe] Wireframe toggle getter.
 * @param {() => any} [opts.getGpuProfile] Detected GPU profile getter.
 * @param {() => number|null} [opts.getEffectiveMsaa] Active MSAA sample count getter.
 * @param {() => string} [opts.getBloomMode] Active bloom resolution label getter.
 * @param {(() => void)|null} [opts.onSettingsOpen=null] Callback when settings drawer opens without PauseMenu.
 * @param {Storage|null|undefined} [opts.storage=globalThis.localStorage] Storage backend for unlock states.
 * @param {boolean} [opts.bypassUnlocks=!COSMETIC_LOCKS_ENABLED] Bypass cosmetic unlock locks (defaults to `!COSMETIC_LOCKS_ENABLED`; pass `false` to enforce locks).
 * @returns {object} Settings and profiler UI controller API.
 */
export function initSettingsAndProfiler({
  settingsStore,
  commandBus = null,
  setAoDebug = null,
  getAoDebug = () => false,
  setWaterDebug = null,
  getWaterDebug = () => 0,
  setShipReflDebug = null,
  getShipReflDebug = () => 0,
  setCloudDebug = null,
  getCloudDebug = () => 0,
  setAaDebug = null,
  getAaDebug = () => 0,
  setWireframe = null,
  getWireframe = () => false,
  getGpuProfile = () => null,
  getEffectiveMsaa = () => null,
  getBloomMode = () => '',
  onSettingsOpen = null,
  storage = globalThis.localStorage,
  bypassUnlocks = !COSMETIC_LOCKS_ENABLED,
}) {
  mountSettingsDom(document);
  const unlockCtx = { unlocks: loadPlayerUnlocks(storage), bypassUnlocks: Boolean(bypassUnlocks) };
  const announcer = createLiveAnnouncer(document, {
    id: 'settings-live-announcer',
    host: document.getElementById?.('settings-drawer') || document.body,
  });
  const keyRemap = createKeyRemapController(settingsStore, announcer);
  let profilerOpen = false;
  let settingsOpen = false;
  let pauseMenu = null;

  /** @type {ReadonlyArray<[string, () => number, (v: string) => void, string[]]>} */
  const debugSelects = [
    ['ao-debug', () => (getAoDebug() ? 1 : 0), (v) => setAoDebug?.(v === '1'), ['Off', 'Debug']],
    [
      'water-debug',
      () => Number(getWaterDebug()) || 0,
      (v) => setWaterDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Planar', 'Penetration'],
    ],
    [
      'ship-refl-debug',
      () => Number(getShipReflDebug()) || 0,
      (v) => setShipReflDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Chrome', 'Chrome + Cube', '3D Cube Cage'],
    ],
    [
      'cloud-debug',
      () => Number(getCloudDebug()) || 0,
      (v) => setCloudDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Sky & Bands', 'Ocean Shadows', 'Split A/B'],
    ],
    [
      'aa-debug',
      () => Number(getAaDebug()) || 0,
      (v) => setAaDebug?.(Number.parseInt(v, 10) || 0),
      ['Off', 'Edges', 'Split A/B', 'Spec Var'],
    ],
    ['wireframe-debug', () => (getWireframe() ? 1 : 0), (v) => setWireframe?.(v === '1'), ['Off', 'Wireframe']],
  ];

  function toggleProfiler(force) {
    profilerOpen = force !== undefined ? force : !profilerOpen;
    document.getElementById('profiler-panel')?.classList?.toggle('open', profilerOpen);
    document.body?.classList?.toggle('profiler-open', profilerOpen);
    return profilerOpen;
  }

  function toggleSettings(force) {
    if (pauseMenu) return (settingsOpen = pauseMenu.toggleSettings(force));
    const prev = settingsOpen;
    settingsOpen = force !== undefined ? force : !settingsOpen;
    const drawer = document.getElementById('settings-drawer');
    drawer?.classList?.toggle('open', settingsOpen);
    if (settingsOpen) {
      if (!prev) onSettingsOpen?.();
      /** @type {HTMLElement|null} */ (drawer?.querySelector?.('.preset-btn, input, select'))?.focus?.();
    } else {
      blurActiveControl();
    }
    return settingsOpen;
  }

  function syncSettingsUI() {
    const settings = settingsStore.get();
    for (const [slug, key, fmt, , def] of SLIDER_DEFS) {
      const raw = settings[key] ?? def ?? 0;
      setControlPair(`set-${slug}`, `val-${slug}`, raw, fmt(raw), true);
    }
    for (const [slug, key, fmt, , def, read] of SELECT_DEFS) {
      const raw = read ? read(settings) : (settings[key] ?? def ?? 0);
      setControlPair(`set-${slug}`, `val-${slug}`, String(raw), fmt(raw));
    }
    for (const [slug, get, , labels] of debugSelects) {
      const v = get();
      setControlPair(`set-${slug}`, `val-${slug}`, String(v), labels[v] || 'Off');
    }
    syncUiThemeVars(settings);
    const gpuProfile = getGpuProfile?.() ?? null;
    const advice = syncGpuProfileBanner(
      settings,
      gpuProfile,
      getEffectiveMsaa?.() ?? null,
      getBloomMode?.() ?? ''
    );
    for (const b of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('.preset-btn'))) {
      const on = b.dataset.preset === settings.preset;
      b.classList.toggle('active', on);
      b.classList.toggle('on', on);
      b.classList.toggle('recommended', Boolean(gpuProfile) && b.dataset.preset === advice.recommendedPreset);
      b.setAttribute?.('aria-pressed', String(on));
    }
    syncGroupsAndToggles(settings, unlockCtx);
    shipColorEditor?.sync?.(settings);
    syncD1Sliders();
    keyRemap.syncUI(settings);
  }

  const bindClick = (id, fn, blur = false) =>
    document.getElementById(id)?.addEventListener('click', () => {
      fn();
      if (blur) blurActiveControl();
    });
  bindClick('btn-profiler', () => toggleProfiler(), true);
  bindClick('btn-close-prof', () => toggleProfiler(false), true);
  bindClick('btn-settings', () => toggleSettings(), true);
  bindClick('btn-close-set', () => toggleSettings(false), true);
  bindClick('btn-open-controls-showcase', () => commandBus?.dispatch?.(CMD.UI_OPEN_CONTROLS_SHOWCASE), false);
  bindClick('btn-gpu-auto', () => {
    const gp = getGpuProfile?.();
    if (gp) settingsStore.applyGpuProfileDefaults(gp);
  });
  for (const btn of /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('.preset-btn'))) {
    btn.addEventListener('click', () => {
      settingsStore.applyPreset(btn.dataset.preset);
      announcer.announce(`Quality Preset: ${btn.textContent?.trim() || btn.dataset.preset}`);
    });
  }
  for (const [slug, , set, labels] of debugSelects) {
    document.getElementById(`set-${slug}`)?.addEventListener('change', (e) => {
      const val = /** @type {HTMLSelectElement} */ (e.target).value;
      set(val);
      syncSettingsUI();
      announcer.announce(`${getControlLabel(`set-${slug}`, slug)}: ${labels[Number(val)] || 'Off'}`);
    });
  }

  const shipColorEditor = bindDeclarativeControls(settingsStore, announcer, unlockCtx);
  settingsStore.subscribe('all', syncSettingsUI);
  syncSettingsUI();

  /** @type {any} */
  const api = {
    toggleProfiler,
    toggleSettings,
    applySettingsToEngine: (rebuildTarget = false) =>
      settingsStore.commit({ rebuildTarget: Boolean(rebuildTarget) }),
    syncSettingsUI,
    refreshUnlocks: (nextUnlocks = null) => {
      unlockCtx.unlocks = nextUnlocks || loadPlayerUnlocks(storage);
      syncUnlockStates(unlockCtx);
    },
    attachPauseMenu: (menu) => {
      pauseMenu = menu;
    },
    isProfilerOpen: () => profilerOpen,
    isSettingsOpen: () => (pauseMenu ? pauseMenu.isOpen() : settingsOpen),
    isCapturingKey: () => keyRemap.isCapturingKey(),
    handleCaptureKeydown: (e) => keyRemap.handleCaptureKeydown(e),
    cancelKeyCapture: () => keyRemap.cancelKeyCapture(),
    isShipColorEditorOpen: () => Boolean(shipColorEditor?.isOpen?.()),
    closeShipColorEditor: (opts) => Boolean(shipColorEditor?.close?.(opts)),
    getShipPreviewElements: () => ({
      canvas: document.getElementById('ship-preview-canvas'),
      container: document.getElementById('ship-preview-wrap'),
    }),
    bindShipPreviewControls: (onCamPreset) => {
      const btns = /** @type {Iterable<HTMLElement>} */ (document.querySelectorAll('.ship-cam-btn[data-cam]'));
      for (const btn of btns) {
        btn.addEventListener('click', () => {
          for (const b of btns) b.classList.toggle('on', b === btn);
          onCamPreset(btn.dataset.cam);
        });
      }
    },
  };

  const dispatchOr = (cmd, fb) => (commandBus?.hasHandler?.(cmd) ? commandBus.dispatch(cmd) : fb());
  /** @type {ReadonlyArray<[string, number, () => void, boolean]>} */
  const dbgBtns = [
    ['btn-dbg-profiler', CMD.DEBUG_TOGGLE_PROFILER, () => toggleProfiler(), false],
    ['btn-dbg-st4d', CMD.DEBUG_TOGGLE_ST4D, () => api.toggleSt4dDebug?.(), false],
    ['btn-dbg-analysis', CMD.DEBUG_TOGGLE_ANALYSIS, () => api.toggleAnalysis?.(), false],
    ['btn-dbg-shadows', CMD.DEBUG_TOGGLE_SHADOWS, () => api.toggleShadowInspector?.(), true],
    ['btn-dbg-gi', CMD.DEBUG_TOGGLE_GI, () => api.toggleGiInspector?.(), true],
  ];
  for (const [id, cmd, fb, close] of dbgBtns) {
    bindClick(
      id,
      () => {
        if (close) toggleSettings(false);
        dispatchOr(cmd, fb);
      },
      close
    );
  }
  return api;
}
