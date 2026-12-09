import { blurActiveControl, deriveReplaySurfaceAlphas, resolveSunMode } from '../core/settings.js';
import { OCEAN_CLOUD_SHADOW_SPEC } from '../core/cloudBudgets.js';
import { CMD } from '../core/commandBus.js';
import { evaluateGpuSettingsAdvice } from '../core/gpuProfile.js';

const HUD_TRANSLUCENT_SHADOW = '0 1px 3px rgba(4, 7, 13, 0.95), 0 0 6px rgba(4, 7, 13, 0.72)';

const fmtPct = (v) => `${Math.round(Number(v) * 100)}%`;
const fmtFixed2 = (v) => Number(v).toFixed(2);

const SLIDER_SPECS = Object.freeze([
  { id: 'set-res-scale', valId: 'val-res-scale', key: 'resScale', fmt: (v) => `${v}%`, markCustom: true },
  { id: 'set-ao-int', valId: 'val-ao-int', key: 'aoIntensity', fmt: fmtFixed2, markCustom: true },
  { id: 'set-gi-int', valId: 'val-gi-int', key: 'giIntensity', fmt: fmtFixed2, markCustom: true, def: 1.0 },
  { id: 'set-shadow-str', valId: 'val-shadow-str', key: 'staticShadowStrength', fmt: fmtFixed2, markCustom: true },
  {
    id: 'set-water-shadow-str',
    valId: 'val-water-shadow-str',
    key: 'waterShadowStrength',
    fmt: fmtPct,
    def: OCEAN_CLOUD_SHADOW_SPEC.waterShadowDefault,
  },
  { id: 'set-water-swell-h', valId: 'val-water-swell-h', key: 'waterSwellHeight', fmt: fmtPct, def: 1.0 },
  {
    id: 'set-water-swell-spd',
    valId: 'val-water-swell-spd',
    key: 'waterSwellSpeed',
    fmt: (v) => `${Number(v).toFixed(2)}x`,
    def: 1.0,
  },
  { id: 'set-water-swell-foam', valId: 'val-water-swell-foam', key: 'waterSwellFoam', fmt: fmtPct, def: 1.0 },
  { id: 'set-bloom-str', valId: 'val-bloom-str', key: 'bloomStr', fmt: fmtFixed2, markCustom: true },
  { id: 'set-exposure', valId: 'val-exposure', key: 'exposure', fmt: fmtFixed2, markCustom: true },
  { id: 'set-smoke-bright', valId: 'val-smoke-bright', key: 'smokeBrightness', fmt: fmtFixed2, def: 0.4 },
  { id: 'set-smoke-opacity', valId: 'val-smoke-opacity', key: 'smokeOpacity', fmt: fmtPct, def: 1.0 },
  { id: 'set-grain', valId: 'val-grain', key: 'grain', fmt: (v) => Number(v).toFixed(3), markCustom: true },
  { id: 'set-ca', valId: 'val-ca', key: 'ca', fmt: (v) => Number(v).toFixed(4), markCustom: true },
  { id: 'set-ibl', valId: 'val-ibl', key: 'ibl', fmt: fmtFixed2, markCustom: true },
  { id: 'set-vol-master', valId: 'val-vol-master', key: 'volMaster', fmt: fmtPct, markCustom: true },
  { id: 'set-vol-sfx', valId: 'val-vol-sfx', key: 'volSfx', fmt: fmtPct, markCustom: true },
  { id: 'set-vol-bgm', valId: 'val-vol-bgm', key: 'volBgm', fmt: fmtPct, markCustom: true },
  { id: 'set-vol-comms', valId: 'val-vol-comms', key: 'volComms', fmt: fmtPct, markCustom: true },
  { id: 'set-sfx-sub', valId: 'val-sfx-sub', key: 'sfxSubGain', fmt: fmtPct },
  { id: 'set-sfx-rev', valId: 'val-sfx-rev', key: 'sfxReverbMix', fmt: fmtPct },
  { id: 'set-sfx-del', valId: 'val-sfx-del', key: 'sfxDelayMix', fmt: fmtPct },
  { id: 'set-touch-scale', valId: 'val-touch-scale', key: 'touchScale', fmt: fmtPct },
  { id: 'set-touch-opacity', valId: 'val-touch-opacity', key: 'touchOpacity', fmt: fmtPct },
  {
    id: 'set-hud-opacity',
    valId: 'val-hud-opacity',
    key: 'hudBgOpacity',
    fmt: fmtPct,
    markThemeCustom: true,
    def: 0.25,
  },
  {
    id: 'set-ui-modal-opacity',
    valId: 'val-ui-modal-opacity',
    key: 'uiModalOpacity',
    fmt: fmtPct,
    markThemeCustom: true,
    def: 0.78,
  },
  {
    id: 'set-replay-opacity',
    valId: 'val-replay-opacity',
    key: 'replayBgOpacity',
    fmt: fmtPct,
    markThemeCustom: true,
    def: 0.25,
  },
]);

const SELECT_SPECS = Object.freeze([
  {
    id: 'set-pom',
    valId: 'val-pom',
    key: 'pomMode',
    isInt: true,
    markCustom: true,
    fmt: (v) => (v == 0 ? 'Off' : 'On'),
  },
  {
    id: 'set-ao-mode',
    valId: 'val-ao-mode',
    key: 'aoMode',
    isInt: true,
    markCustom: true,
    fmt: (v) => ['Off', 'Baked', 'Full'][v] || 'Full',
  },
  {
    id: 'set-gi-mode',
    valId: 'val-gi-mode',
    key: 'giMode',
    isInt: true,
    markCustom: true,
    def: 2,
    fmt: (v) => ['Off', '1-Bounce', '2-Bounce'][v] || '2-Bounce',
  },
  {
    id: 'set-gi-quality',
    valId: 'val-gi-quality',
    key: 'giQuality',
    isInt: true,
    markCustom: true,
    read: (s) => (s.giQuality === 1 ? 1 : 2),
    fmt: (v) => (v === 1 ? 'Vertex' : 'Fragment'),
  },
  {
    id: 'set-shadow-mode',
    valId: 'val-shadow-mode',
    key: 'staticShadowMode',
    isInt: true,
    markCustom: true,
    fmt: (v) => ['Off', 'Fast', 'High'][v] || 'High',
  },
  {
    id: 'set-water-refl',
    valId: 'val-water-refl',
    key: 'waterReflectionMode',
    isInt: true,
    markCustom: true,
    fmt: (v) => ['Off', 'Planar 1/2', 'Planar Full'][v] || 'Planar Full',
  },
  {
    id: 'set-ship-refl',
    valId: 'val-ship-refl',
    key: 'shipReflectionMode',
    isInt: true,
    markCustom: true,
    fmt: (v) => ['Off', 'Cube 32px', 'Cube 64px 1/2', 'Cube 64px Full', 'Cube 128px'][v] || 'Cube 64px Full',
  },
  {
    id: 'set-sun-mode',
    valId: 'val-sun-mode',
    key: 'sunMode',
    isInt: true,
    markCustom: true,
    read: (s) => resolveSunMode(s),
    fmt: (v) => ['Off', 'Disc Only', 'Disc + Flare'][v] || 'Disc + Flare',
  },
  {
    id: 'set-bloom-res',
    valId: 'val-bloom-res',
    key: 'bloomDiv',
    isInt: true,
    markCustom: true,
    fmt: (v) => `1/${v}`,
  },
  {
    id: 'set-fps-floor',
    valId: 'val-fps-floor',
    key: 'fpsFloor',
    isInt: true,
    markCustom: true,
    fmt: (v) => (v == 0 ? 'Off' : `>=${v}`),
  },
  {
    id: 'set-fps-cap',
    valId: 'val-fps-cap',
    key: 'fpsCap',
    isInt: true,
    fmt: (v) => (v == 0 ? 'Native' : `${v} Hz`),
  },
  { id: 'set-aud-voices', valId: 'val-aud-voices', key: 'audioMaxVoices', isInt: true, fmt: (v) => String(v) },
]);

function setControlPair(ctrlId, valId, value, label) {
  const ctrl = document.getElementById(ctrlId);
  if (ctrl) ctrl.value = value;
  const lbl = document.getElementById(valId);
  if (lbl) lbl.textContent = label;
}

function syncUiThemeVars(settings) {
  const rootStyle = document.documentElement?.style;
  const hudOp = Math.max(0, Math.min(1, Number(settings.hudBgOpacity ?? 0.25)));
  const modalOp = Math.max(0.35, Math.min(1, Number(settings.uiModalOpacity ?? 0.78)));
  const repOp = Math.max(0, Math.min(0.95, Number(settings.replayBgOpacity ?? 0.25)));
  const blurOn = settings.uiBlur !== false;
  if (rootStyle?.setProperty) {
    rootStyle.setProperty('--hud-vitals-alpha', hudOp.toFixed(2));
    rootStyle.setProperty('--hud-alert-alpha', hudOp <= 0.01 ? '0.00' : Math.min(0.96, hudOp * 1.15).toFixed(2));
    rootStyle.setProperty('--hud-bg-alpha', Math.min(0.96, hudOp * 0.86).toFixed(2));
    rootStyle.setProperty('--hud-badge-alpha', Math.min(0.92, hudOp * 0.72).toFixed(2));
    rootStyle.setProperty('--hud-inset-alpha', (hudOp * 0.45).toFixed(2));
    rootStyle.setProperty('--touch-btn-bg-alpha', Math.min(0.75, hudOp * 0.9).toFixed(2));
    rootStyle.setProperty('--touch-fire-bg-alpha', Math.min(0.55, hudOp * 0.85).toFixed(2));
    rootStyle.setProperty('--touch-stick-bg-alpha', Math.min(0.45, hudOp * 0.75).toFixed(2));
    rootStyle.setProperty('--ui-modal-alpha', modalOp.toFixed(2));
    rootStyle.setProperty('--ui-panel-alpha', Math.min(0.96, modalOp * 0.85).toFixed(2));
    rootStyle.setProperty('--ui-backdrop-alpha', Math.min(0.86, modalOp * 0.66).toFixed(2));
    const repAlphas = deriveReplaySurfaceAlphas(repOp);
    rootStyle.setProperty('--replay-bg-alpha', repAlphas.bg);
    rootStyle.setProperty('--replay-btn-alpha', repAlphas.btn);
    rootStyle.setProperty('--replay-popover-alpha', repAlphas.popover);
    rootStyle.setProperty('--replay-blur', blurOn && repOp > 0.05 ? '5px' : '0px');
    rootStyle.setProperty('--hud-blur', blurOn && hudOp > 0.04 ? '5px' : '0px');
    rootStyle.setProperty('--ui-blur', blurOn ? '10px' : '0px');
    rootStyle.setProperty('--hud-text-shadow', hudOp < 0.78 ? HUD_TRANSLUCENT_SHADOW : 'none');
  }
  document.body?.classList?.toggle('show-fps', settings.showFps !== false);
}

function syncD1Sliders() {
  for (const wrap of document.querySelectorAll('.d1-slider')) {
    const input = wrap.querySelector('input[type="range"]');
    if (!input) continue;
    const min = Number.parseFloat(input.min);
    const max = Number.parseFloat(input.max);
    const val = Number.parseFloat(input.value);
    const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    wrap.style.setProperty('--slider-pct', `${pct.toFixed(1)}%`);
  }
}

function parseSettingValue(raw, type) {
  if (type === 'int') return Number.parseInt(raw, 10);
  if (type === 'bool') return raw === 'true';
  return raw;
}

function syncSegmentedGroups(settings) {
  for (const grp of document.querySelectorAll('[data-setting]')) {
    const key = grp.dataset.setting;
    const curVal = String(settings[key]);
    for (const btn of grp.querySelectorAll('button[data-val]')) {
      const on = btn.dataset.val === curVal;
      btn.classList.toggle('on', on);
      btn.setAttribute?.('aria-pressed', String(on));
    }
  }
}

function syncToggleSwitches(settings) {
  for (const btn of document.querySelectorAll('[data-setting-bool]')) {
    const key = btn.dataset.settingBool;
    const on = settings[key] !== false;
    btn.classList.toggle('on', on);
    btn.setAttribute?.('aria-checked', String(on));
  }
  const giTog = document.getElementById('tog-gi-enabled');
  if (giTog) {
    const on = (settings.giMode ?? 2) > 0;
    giTog.classList.toggle('on', on);
    giTog.setAttribute?.('aria-checked', String(on));
  }
}

function syncDebugSelects(getAoDebug, getWaterDebug, getShipReflDebug, getCloudDebug, getAaDebug) {
  const aoDebugOn = Boolean(getAoDebug());
  setControlPair('set-ao-debug', 'val-ao-debug', aoDebugOn ? '1' : '0', aoDebugOn ? 'Debug' : 'Off');
  const wdLabels = ['Off', 'Planar', 'Penetration'];
  const wdVal = Number(getWaterDebug()) || 0;
  setControlPair('set-water-debug', 'val-water-debug', String(wdVal), wdLabels[wdVal] || 'Off');
  const srLabels = ['Off', 'Chrome', 'Chrome + Cube', '3D Cube Cage'];
  const srVal = Number(getShipReflDebug()) || 0;
  setControlPair('set-ship-refl-debug', 'val-ship-refl-debug', String(srVal), srLabels[srVal] || 'Off');
  const cldLabels = ['Off', 'Sky & Bands', 'Ocean Shadows', 'Split A/B'];
  const cldVal = Number(getCloudDebug()) || 0;
  setControlPair('set-cloud-debug', 'val-cloud-debug', String(cldVal), cldLabels[cldVal] || 'Off');
  const aaLabels = ['Off', 'Edges', 'Split A/B', 'Spec Var'];
  const aaVal = Number(getAaDebug()) || 0;
  setControlPair('set-aa-debug', 'val-aa-debug', String(aaVal), aaLabels[aaVal] || 'Off');
}

function syncShipLiveryControls(settings) {
  for (const btn of document.querySelectorAll('.livery-btn[data-livery]')) {
    const on = btn.dataset.livery === settings.shipLivery;
    btn.classList.toggle('on', on);
    btn.setAttribute?.('aria-pressed', String(on));
  }
  for (const inp of document.querySelectorAll('input[data-ship-color]')) {
    const key = inp.dataset.shipColor;
    const hex = settings[key];
    if (typeof hex !== 'string') continue;
    if (inp.value.toLowerCase() !== hex.toLowerCase()) inp.value = hex;
    const valEl = document.getElementById(inp.id.replace('set-', 'val-'));
    if (valEl) valEl.textContent = hex.toUpperCase();
  }
}

function bindDeclarativeControls(settingsStore) {
  for (const spec of SLIDER_SPECS) {
    document.getElementById(spec.id)?.addEventListener('input', (e) => {
      settingsStore.patch(
        { [spec.key]: Number.parseFloat(e.target.value) },
        { markCustom: Boolean(spec.markCustom), markThemeCustom: Boolean(spec.markThemeCustom) }
      );
    });
  }
  for (const spec of SELECT_SPECS) {
    document.getElementById(spec.id)?.addEventListener('change', (e) => {
      const val = spec.isInt ? Number.parseInt(e.target.value, 10) : e.target.value;
      settingsStore.patch({ [spec.key]: val }, { markCustom: Boolean(spec.markCustom) });
      blurActiveControl();
    });
  }
  for (const grp of document.querySelectorAll('[data-setting]')) {
    const { setting: key, type, custom, rebuild } = grp.dataset;
    for (const btn of grp.querySelectorAll('button[data-val]')) {
      btn.addEventListener('click', () => {
        if (type === 'theme') {
          settingsStore.applyThemePreset(btn.dataset.val);
        } else {
          const val = parseSettingValue(btn.dataset.val, type);
          settingsStore.patch({ [key]: val }, { markCustom: custom === '1', rebuildTarget: rebuild === '1' });
        }
        blurActiveControl();
      });
    }
  }
  for (const btn of document.querySelectorAll('[data-setting-bool]')) {
    const key = btn.dataset.settingBool;
    const markCustom = btn.dataset.custom === '1';
    const markThemeCustom = btn.dataset.themeCustom === '1';
    btn.addEventListener('click', () => {
      const cur = settingsStore.get()[key] !== false;
      settingsStore.patch({ [key]: !cur }, { markCustom, markThemeCustom });
      blurActiveControl();
    });
  }
  document.getElementById('tog-gi-enabled')?.addEventListener('click', () => {
    const next = (settingsStore.get().giMode ?? 2) > 0 ? 0 : 2;
    settingsStore.patch({ giMode: next }, { markCustom: true });
    blurActiveControl();
  });
  for (const btn of document.querySelectorAll('.livery-btn[data-livery]')) {
    btn.addEventListener('click', () => {
      settingsStore.applyShipLiveryPreset(btn.dataset.livery);
      blurActiveControl();
    });
  }
  for (const inp of document.querySelectorAll('input[data-ship-color]')) {
    const key = inp.dataset.shipColor;
    inp.addEventListener('input', (e) => {
      settingsStore.patch({ [key]: e.target.value }, { markShipCustom: true });
    });
  }
}

/**
 * Pure UI controller for F2 Hardware Profiler & F3 Settings Drawer.
 * Zero Three.js / WebAudio mutations — reads/writes exclusively via `SettingsStore`.
 */
function formatGpuBadgeText(gpuProfile) {
  if (!gpuProfile) return 'GPU AUTO';
  const lbl = gpuProfile.label.toUpperCase();
  const arch = gpuProfile.architecture.toUpperCase();
  return lbl.includes(arch) ? lbl : `${lbl} · ${arch}`;
}

function setTextById(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function syncGpuProfileBanner(settings, gpuProfile, effectiveMsaa, bloomMode) {
  const advice = evaluateGpuSettingsAdvice(settings, gpuProfile, { effectiveMsaa, bloomMode });
  const banner = document.getElementById('gpu-profile-banner');
  if (banner) {
    banner.classList.toggle('is-warn', advice.level === 'warn');
    setTextById('gpu-profile-badge', formatGpuBadgeText(gpuProfile));
    setTextById('gpu-profile-name', advice.gpuName);
    setTextById('gpu-profile-summary', advice.summary);
    setTextById('gpu-profile-advice', advice.level === 'warn' ? `⚠ ${advice.message}` : `✓ ${advice.message}`);
  }
  return advice;
}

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
  getGpuProfile = () => null,
  getEffectiveMsaa = () => null,
  getBloomMode = () => '',
  onSettingsOpen = null,
}) {
  let profilerOpen = false;
  let settingsOpen = false;
  let pauseMenu = null;

  function toggleProfiler(force) {
    profilerOpen = force !== undefined ? force : !profilerOpen;
    document.getElementById('profiler-panel')?.classList?.toggle('open', profilerOpen);
    document.body?.classList?.toggle('profiler-open', profilerOpen);
  }

  function toggleSettings(force) {
    if (pauseMenu) {
      settingsOpen = pauseMenu.toggleSettings(force);
      return settingsOpen;
    }
    const prev = settingsOpen;
    settingsOpen = force !== undefined ? force : !settingsOpen;
    const drawer = document.getElementById('settings-drawer');
    drawer?.classList?.toggle('open', settingsOpen);
    if (settingsOpen) {
      if (!prev) onSettingsOpen?.();
      drawer?.querySelector?.('.preset-btn, input, select')?.focus?.();
    } else {
      blurActiveControl();
    }
    return settingsOpen;
  }

  function syncSettingsUI() {
    const settings = settingsStore.get();
    for (const spec of SLIDER_SPECS) {
      const raw = settings[spec.key] ?? spec.def ?? 0;
      setControlPair(spec.id, spec.valId, raw, spec.fmt(raw));
    }
    for (const spec of SELECT_SPECS) {
      const raw = spec.read ? spec.read(settings) : (settings[spec.key] ?? spec.def ?? 0);
      setControlPair(spec.id, spec.valId, String(raw), spec.fmt(raw));
    }
    syncDebugSelects(getAoDebug, getWaterDebug, getShipReflDebug, getCloudDebug, getAaDebug);
    syncUiThemeVars(settings);
    const gpuProfile = getGpuProfile?.() ?? null;
    const advice = syncGpuProfileBanner(
      settings,
      gpuProfile,
      getEffectiveMsaa?.() ?? null,
      getBloomMode?.() ?? ''
    );
    for (const b of document.querySelectorAll('.preset-btn')) {
      const on = b.dataset.preset === settings.preset;
      const isRec = Boolean(gpuProfile) && b.dataset.preset === advice.recommendedPreset;
      b.classList.toggle('active', on);
      b.classList.toggle('on', on);
      b.classList.toggle('recommended', isRec);
      b.setAttribute?.('aria-pressed', String(on));
    }
    syncD1Sliders();
    syncSegmentedGroups(settings);
    syncToggleSwitches(settings);
    syncShipLiveryControls(settings);
  }

  function applySettingsToEngine(rebuildTarget = false) {
    settingsStore.commit({ rebuildTarget: Boolean(rebuildTarget) });
  }

  document.getElementById('btn-profiler')?.addEventListener('click', () => {
    toggleProfiler();
    blurActiveControl();
  });
  document.getElementById('btn-close-prof')?.addEventListener('click', () => {
    toggleProfiler(false);
    blurActiveControl();
  });
  document.getElementById('btn-settings')?.addEventListener('click', () => {
    toggleSettings();
    blurActiveControl();
  });
  document.getElementById('btn-close-set')?.addEventListener('click', () => {
    toggleSettings(false);
    blurActiveControl();
  });

  for (const btn of document.querySelectorAll('.preset-btn')) {
    btn.addEventListener('click', () => {
      settingsStore.applyPreset(btn.dataset.preset);
      blurActiveControl();
    });
  }

  document.getElementById('btn-gpu-auto')?.addEventListener('click', () => {
    const gp = getGpuProfile?.();
    if (gp) settingsStore.applyGpuProfileDefaults(gp);
    blurActiveControl();
  });

  document.getElementById('set-ao-debug')?.addEventListener('change', (e) => {
    setAoDebug?.(e.target.value === '1');
    syncSettingsUI();
    blurActiveControl();
  });
  document.getElementById('set-water-debug')?.addEventListener('change', (e) => {
    setWaterDebug?.(Number.parseInt(e.target.value, 10) || 0);
    syncSettingsUI();
    blurActiveControl();
  });
  document.getElementById('set-ship-refl-debug')?.addEventListener('change', (e) => {
    setShipReflDebug?.(Number.parseInt(e.target.value, 10) || 0);
    syncSettingsUI();
    blurActiveControl();
  });
  document.getElementById('set-cloud-debug')?.addEventListener('change', (e) => {
    setCloudDebug?.(Number.parseInt(e.target.value, 10) || 0);
    syncSettingsUI();
    blurActiveControl();
  });
  document.getElementById('set-aa-debug')?.addEventListener('change', (e) => {
    setAaDebug?.(Number.parseInt(e.target.value, 10) || 0);
    syncSettingsUI();
    blurActiveControl();
  });

  bindDeclarativeControls(settingsStore);
  settingsStore.subscribe('all', syncSettingsUI);
  syncSettingsUI();

  const api = {
    toggleProfiler,
    toggleSettings,
    applySettingsToEngine,
    syncSettingsUI,
    attachPauseMenu: (menu) => {
      pauseMenu = menu;
    },
    isProfilerOpen: () => profilerOpen,
    isSettingsOpen: () => (pauseMenu ? pauseMenu.isOpen() : settingsOpen),
    getShipPreviewElements: () => ({
      canvas: document.getElementById('ship-preview-canvas'),
      container: document.getElementById('ship-preview-wrap'),
    }),
    bindShipPreviewControls: (onCamPreset) => {
      const btns = document.querySelectorAll('.ship-cam-btn[data-cam]');
      for (const btn of btns) {
        btn.addEventListener('click', () => {
          for (const b of btns) b.classList.toggle('on', b === btn);
          onCamPreset(btn.dataset.cam);
          blurActiveControl();
        });
      }
    },
  };

  const bindInspectorBtn = (id, fn, closeSettings = false) => {
    document.getElementById(id)?.addEventListener('click', () => {
      if (closeSettings) toggleSettings(false);
      fn();
      blurActiveControl();
    });
  };
  const dispatchOrFallback = (cmd, fallback) => {
    if (commandBus?.hasHandler?.(cmd)) commandBus.dispatch(cmd);
    else fallback();
  };
  bindInspectorBtn('btn-dbg-profiler', () =>
    dispatchOrFallback(CMD.DEBUG_TOGGLE_PROFILER, () => toggleProfiler())
  );
  bindInspectorBtn('btn-dbg-st4d', () => dispatchOrFallback(CMD.DEBUG_TOGGLE_ST4D, () => api.toggleSt4dDebug?.()));
  bindInspectorBtn('btn-dbg-analysis', () =>
    dispatchOrFallback(CMD.DEBUG_TOGGLE_ANALYSIS, () => api.toggleAnalysis?.())
  );
  bindInspectorBtn(
    'btn-dbg-shadows',
    () => dispatchOrFallback(CMD.DEBUG_TOGGLE_SHADOWS, () => api.toggleShadowInspector?.()),
    true
  );
  bindInspectorBtn(
    'btn-dbg-gi',
    () => dispatchOrFallback(CMD.DEBUG_TOGGLE_GI, () => api.toggleGiInspector?.()),
    true
  );

  return api;
}
