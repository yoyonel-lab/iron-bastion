import { PRESETS, saveSettings, blurActiveControl } from '../core/settings.js';

/** Wires F2 Hardware Profiler & F3 Fine-Grained Settings Drawer UI to engine/audio. */
export function initSettingsAndProfiler({ settings, renderer, scene, reliefSharedScale, sound, postfx }) {
  let profilerOpen = false;
  let settingsOpen = false;

  function toggleProfiler(force) {
    profilerOpen = force !== undefined ? force : !profilerOpen;
    document.getElementById('profiler-panel').classList.toggle('open', profilerOpen);
  }

  function toggleSettings(force) {
    settingsOpen = force !== undefined ? force : !settingsOpen;
    document.getElementById('settings-drawer').classList.toggle('open', settingsOpen);
  }

  function syncSettingsUI() {
    document.getElementById('set-res-scale').value = settings.resScale;
    document.getElementById('val-res-scale').textContent = `${settings.resScale}%`;
    document.getElementById('set-dpr-cap').value = settings.dprCap;
    document.getElementById('val-dpr-cap').textContent = settings.dprCap;
    document.getElementById('set-msaa').value = String(settings.msaa);
    document.getElementById('val-msaa').textContent = settings.msaa == 0 ? 'Off' : `${settings.msaa}x`;
    document.getElementById('set-pom').value = String(settings.pomMode);
    document.getElementById('val-pom').textContent = settings.pomMode == 0 ? 'Off' : 'On';
    document.getElementById('set-bloom-str').value = settings.bloomStr;
    document.getElementById('val-bloom-str').textContent = Number(settings.bloomStr).toFixed(2);
    document.getElementById('set-bloom-res').value = String(settings.bloomDiv);
    document.getElementById('val-bloom-res').textContent = `1/${settings.bloomDiv}`;
    document.getElementById('set-exposure').value = settings.exposure;
    document.getElementById('val-exposure').textContent = Number(settings.exposure).toFixed(2);
    document.getElementById('set-grain').value = settings.grain;
    document.getElementById('val-grain').textContent = Number(settings.grain).toFixed(3);
    document.getElementById('set-ca').value = settings.ca;
    document.getElementById('val-ca').textContent = Number(settings.ca).toFixed(4);
    document.getElementById('set-ibl').value = settings.ibl;
    document.getElementById('val-ibl').textContent = Number(settings.ibl).toFixed(2);
    document.getElementById('set-fps-floor').value = String(settings.fpsFloor);
    document.getElementById('val-fps-floor').textContent =
      settings.fpsFloor == 0 ? 'Off' : `>=${settings.fpsFloor}`;

    document.getElementById('set-vol-master').value = settings.volMaster;
    document.getElementById('val-vol-master').textContent = `${Math.round(settings.volMaster * 100)}%`;
    document.getElementById('set-vol-sfx').value = settings.volSfx;
    document.getElementById('val-vol-sfx').textContent = `${Math.round(settings.volSfx * 100)}%`;
    document.getElementById('set-vol-bgm').value = settings.volBgm;
    document.getElementById('val-vol-bgm').textContent = `${Math.round(settings.volBgm * 100)}%`;
    document.getElementById('set-vol-comms').value = settings.volComms;
    document.getElementById('val-vol-comms').textContent = `${Math.round(settings.volComms * 100)}%`;

    document.querySelectorAll('.preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === settings.preset);
    });
  }

  function applySettingsToEngine(rebuildTarget = false) {
    renderer.toneMappingExposure = settings.exposure;
    scene.environmentIntensity = settings.ibl;
    reliefSharedScale.value = parseInt(settings.pomMode, 10) === 0 ? 0.0 : 0.016;
    const bloomPass = postfx.getBloomPass();
    const cinematicPass = postfx.getCinematicPass();
    if (bloomPass) bloomPass.strength = settings.bloomStr;
    if (cinematicPass) {
      cinematicPass.uniforms.uGrainIntensity.value = settings.grain;
      cinematicPass.uniforms.uChromaticAberration.value = settings.ca;
    }
    sound.applyVolumes();
    if (rebuildTarget) postfx.buildComposer();
    else postfx.resizeRenderer();
    syncSettingsUI();
    saveSettings(settings);
  }

  document.getElementById('btn-profiler').addEventListener('click', () => {
    toggleProfiler();
    blurActiveControl();
  });
  document.getElementById('btn-close-prof').addEventListener('click', () => {
    toggleProfiler(false);
    blurActiveControl();
  });
  document.getElementById('btn-settings').addEventListener('click', () => {
    toggleSettings();
    blurActiveControl();
  });
  document.getElementById('btn-close-set').addEventListener('click', () => {
    toggleSettings(false);
    blurActiveControl();
  });

  document.querySelectorAll('.preset-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const p = PRESETS[btn.dataset.preset];
      if (!p) return;
      const prevMsaa = settings.msaa;
      Object.assign(settings, p, { preset: btn.dataset.preset });
      applySettingsToEngine(settings.msaa !== prevMsaa);
      blurActiveControl();
    });
  });

  const bindSlider = (id, key, rebuild = false) => {
    document.getElementById(id).addEventListener('input', (e) => {
      settings[key] = parseFloat(e.target.value);
      settings.preset = 'CUSTOM';
      applySettingsToEngine(rebuild);
    });
  };
  const bindSelect = (id, key, isInt = false, rebuild = false) => {
    document.getElementById(id).addEventListener('change', (e) => {
      settings[key] = isInt ? parseInt(e.target.value, 10) : e.target.value;
      settings.preset = 'CUSTOM';
      applySettingsToEngine(rebuild);
      blurActiveControl();
    });
  };

  bindSlider('set-res-scale', 'resScale', false);
  bindSelect('set-dpr-cap', 'dprCap', false, false);
  bindSelect('set-msaa', 'msaa', true, true);
  bindSelect('set-pom', 'pomMode', true, false);
  bindSlider('set-bloom-str', 'bloomStr', false);
  bindSelect('set-bloom-res', 'bloomDiv', true, false);
  bindSlider('set-exposure', 'exposure', false);
  bindSlider('set-grain', 'grain', false);
  bindSlider('set-ca', 'ca', false);
  bindSlider('set-ibl', 'ibl', false);
  bindSelect('set-fps-floor', 'fpsFloor', true, false);
  bindSlider('set-vol-master', 'volMaster', false);
  bindSlider('set-vol-sfx', 'volSfx', false);
  bindSlider('set-vol-bgm', 'volBgm', false);
  bindSlider('set-vol-comms', 'volComms', false);

  syncSettingsUI();

  return {
    toggleProfiler,
    toggleSettings,
    applySettingsToEngine,
    isProfilerOpen: () => profilerOpen,
  };
}
