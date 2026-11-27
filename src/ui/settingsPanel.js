import { PRESETS, saveSettings, blurActiveControl, shouldEnableShadows } from '../core/settings.js';

function syncPostfxUniforms(postfx, settings) {
  const bloomPass = postfx.getBloomPass();
  const cinematicPass = postfx.getCinematicPass();
  const useFastBloom = (parseInt(settings.bloomDiv, 10) || 2) >= 8;
  if (bloomPass) {
    bloomPass.strength = settings.bloomStr;
    bloomPass.enabled = !useFastBloom && settings.bloomStr > 0.001;
  }
  if (!cinematicPass) return;
  if (cinematicPass.uniforms.uExposure) cinematicPass.uniforms.uExposure.value = settings.exposure;
  cinematicPass.uniforms.uGrainIntensity.value = settings.grain;
  cinematicPass.uniforms.uChromaticAberration.value = settings.ca;
  if (cinematicPass.uniforms.uFastBloom) {
    cinematicPass.uniforms.uFastBloom.value = useFastBloom ? settings.bloomStr * 1.8 : 0;
  }
}

function syncEngineShadows(settings, renderer, sunLight) {
  const shadowsOn = shouldEnableShadows(settings);
  if (sunLight) sunLight.castShadow = shadowsOn;
  if (renderer?.shadowMap) renderer.shadowMap.enabled = shadowsOn;
}

function syncPrivacyUi(settings) {
  const elTel = document.getElementById('set-telemetry');
  const elTelVal = document.getElementById('val-telemetry');
  const telOn = settings.telemetry !== false;
  if (elTel) elTel.value = String(telOn);
  if (elTelVal) elTelVal.textContent = telOn ? 'On' : 'Off';
}

function syncGiUi(settings) {
  const giModeEl = document.getElementById('set-gi-mode');
  if (giModeEl) {
    const giLabels = ['Off', '1-Bounce', '2-Bounce'];
    giModeEl.value = String(settings.giMode ?? 2);
    document.getElementById('val-gi-mode').textContent = giLabels[settings.giMode ?? 2] || '2-Bounce';
  }
  const giQualEl = document.getElementById('set-gi-quality');
  if (giQualEl) {
    const qVal = settings.giQuality === 1 ? 1 : 2;
    giQualEl.value = String(qVal);
    document.getElementById('val-gi-quality').textContent = qVal === 1 ? 'Vertex' : 'Fragment';
  }
  const giIntEl = document.getElementById('set-gi-int');
  if (giIntEl) {
    giIntEl.value = settings.giIntensity ?? 1.0;
    document.getElementById('val-gi-int').textContent = Number(settings.giIntensity ?? 1.0).toFixed(2);
  }
}

function syncSunUi(settings) {
  const elSun = document.getElementById('set-sun-mode');
  if (!elSun) return;
  const sunLabels = ['Off', 'Disc Only', 'Disc + Flare'];
  const sunVal =
    settings.sunMode === undefined ? 2 : Math.max(0, Math.min(2, parseInt(settings.sunMode, 10) || 0));
  elSun.value = String(sunVal);
  const lbl = document.getElementById('val-sun-mode');
  if (lbl) lbl.textContent = sunLabels[sunVal] || 'Disc + Flare';
}

/** Wires F2 Hardware Profiler & F3 Fine-Grained Settings Drawer UI to engine/audio. */
export function initSettingsAndProfiler({
  settings,
  renderer,
  scene,
  reliefSharedScale,
  skyUniforms = null,
  oceanUniforms = null,
  syncAo = null,
  setAoDebug = null,
  getAoDebug = () => false,
  syncPrecomputedGi = null,
  syncStaticShadows = null,
  syncWaterReflections = null,
  setWaterDebug = null,
  getWaterDebug = () => 0,
  sound,
  postfx,
  sunLight = null,
  onSettingsApplied = () => {},
  onSettingsOpen = null,
}) {
  let profilerOpen = false;
  let settingsOpen = false;

  function toggleProfiler(force) {
    profilerOpen = force !== undefined ? force : !profilerOpen;
    document.getElementById('profiler-panel').classList.toggle('open', profilerOpen);
  }

  function toggleSettings(force) {
    const prev = settingsOpen;
    settingsOpen = force !== undefined ? force : !settingsOpen;
    const drawer = document.getElementById('settings-drawer');
    drawer.classList.toggle('open', settingsOpen);
    if (settingsOpen) {
      if (!prev) onSettingsOpen?.();
      const first = drawer.querySelector?.('.preset-btn, input, select');
      first?.focus?.();
    } else {
      blurActiveControl();
    }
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
    const aoLabels = ['Off', 'Baked', 'Full'];
    document.getElementById('set-ao-mode').value = String(settings.aoMode);
    document.getElementById('val-ao-mode').textContent = aoLabels[settings.aoMode] || 'Full';
    document.getElementById('set-ao-int').value = settings.aoIntensity;
    document.getElementById('val-ao-int').textContent = Number(settings.aoIntensity).toFixed(2);
    const aoDebugOn = Boolean(getAoDebug());
    document.getElementById('set-ao-debug').value = aoDebugOn ? '1' : '0';
    document.getElementById('val-ao-debug').textContent = aoDebugOn ? 'Debug' : 'Off';
    syncGiUi(settings);
    const shLabels = ['Off', 'Fast', 'High'];
    document.getElementById('set-shadow-mode').value = String(settings.staticShadowMode);
    document.getElementById('val-shadow-mode').textContent = shLabels[settings.staticShadowMode] || 'High';
    document.getElementById('set-shadow-str').value = settings.staticShadowStrength;
    document.getElementById('val-shadow-str').textContent = Number(settings.staticShadowStrength).toFixed(2);
    const wrLabels = ['Off', 'Planar 1/2', 'Planar Full'];
    document.getElementById('set-water-refl').value = String(settings.waterReflectionMode);
    document.getElementById('val-water-refl').textContent =
      wrLabels[settings.waterReflectionMode] || 'Planar Full';
    const wdLabels = ['Off', 'Planar', 'Penetration'];
    const wdVal = Number(getWaterDebug()) || 0;
    const wdSel = document.getElementById('set-water-debug');
    if (wdSel) {
      wdSel.value = String(wdVal);
      document.getElementById('val-water-debug').textContent = wdLabels[wdVal] || 'Off';
    }
    syncSunUi(settings);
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
    document.getElementById('set-sfx-sub').value = settings.sfxSubGain;
    document.getElementById('val-sfx-sub').textContent = `${Math.round(settings.sfxSubGain * 100)}%`;
    document.getElementById('set-sfx-rev').value = settings.sfxReverbMix;
    document.getElementById('val-sfx-rev').textContent = `${Math.round(settings.sfxReverbMix * 100)}%`;
    document.getElementById('set-sfx-del').value = settings.sfxDelayMix;
    document.getElementById('val-sfx-del').textContent = `${Math.round(settings.sfxDelayMix * 100)}%`;
    document.getElementById('set-aud-spatial').value = String(settings.audioSpatial);
    document.getElementById('val-aud-spatial').textContent = settings.audioSpatial ? 'On' : 'Off';
    document.getElementById('set-aud-duck').value = String(settings.audioDucking);
    document.getElementById('val-aud-duck').textContent = settings.audioDucking ? 'On' : 'Off';
    document.getElementById('set-aud-voices').value = String(settings.audioMaxVoices);
    document.getElementById('val-aud-voices').textContent = String(settings.audioMaxVoices);

    document.getElementById('set-touch-scale').value = settings.touchScale;
    document.getElementById('val-touch-scale').textContent = `${Math.round(settings.touchScale * 100)}%`;
    document.getElementById('set-touch-opacity').value = settings.touchOpacity;
    document.getElementById('val-touch-opacity').textContent = `${Math.round(settings.touchOpacity * 100)}%`;
    document.getElementById('set-touch-hand').value = String(settings.touchLeftHanded);
    document.getElementById('val-touch-hand').textContent = settings.touchLeftHanded ? 'Left' : 'Right';
    document.getElementById('set-haptics').value = String(settings.haptics);
    document.getElementById('val-haptics').textContent = settings.haptics ? 'On' : 'Off';
    document.getElementById('set-autofire').value = String(settings.autoFire);
    document.getElementById('val-autofire').textContent = settings.autoFire ? 'On' : 'Off';
    syncPrivacyUi(settings);

    document.querySelectorAll('.preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === settings.preset);
    });
  }

  function syncReliefDefines(pomEnabled) {
    if (typeof scene.traverse !== 'function') return;
    scene.traverse((obj) => {
      if (!obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      for (const m of mats) {
        if (!m?.userData?.reliefScaleUniform) continue;
        m.defines = m.defines || {};
        const had = Boolean(m.defines.USE_RELIEF);
        if (pomEnabled) m.defines.USE_RELIEF = 1;
        else delete m.defines.USE_RELIEF;
        if (had !== pomEnabled) m.needsUpdate = true;
      }
    });
  }

  function applySettingsToEngine(rebuildTarget = false) {
    saveSettings(settings);
    renderer.toneMappingExposure = settings.exposure;
    scene.environmentIntensity = settings.ibl;
    const pomEnabled = parseInt(settings.pomMode, 10) !== 0;
    reliefSharedScale.value = pomEnabled ? 0.016 : 0.0;
    syncReliefDefines(pomEnabled);
    syncAo?.(settings);
    syncPrecomputedGi?.(settings);
    syncStaticShadows?.(settings);
    syncWaterReflections?.(settings);
    if (skyUniforms?.uSunDiscScale) {
      const sunVal = settings.sunMode === undefined ? 1 : parseInt(settings.sunMode, 10) || 0;
      skyUniforms.uSunDiscScale.value = sunVal >= 1 ? 1.0 : 0.0;
    }
    if (oceanUniforms?.uWaterQuality) {
      oceanUniforms.uWaterQuality.value =
        settings.preset === 'MOBILE' || settings.preset === 'PERFORMANCE' ? 0.0 : 1.0;
    }
    syncPostfxUniforms(postfx, settings);
    sound.syncPresetGraph?.();
    sound.applyVolumes();
    syncEngineShadows(settings, renderer, sunLight);
    if (rebuildTarget) postfx.buildComposer();
    else postfx.resizeRenderer();
    syncSettingsUI();
    onSettingsApplied();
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
      Object.assign(settings, p, { preset: btn.dataset.preset, resCeiling: p.resScale });
      applySettingsToEngine(settings.msaa !== prevMsaa);
      blurActiveControl();
    });
  });

  const bindSlider = (id, key, rebuild = false, markCustom = true) => {
    document.getElementById(id).addEventListener('input', (e) => {
      settings[key] = parseFloat(e.target.value);
      if (key === 'resScale') settings.resCeiling = settings.resScale;
      if (markCustom) settings.preset = 'CUSTOM';
      applySettingsToEngine(rebuild);
    });
  };
  const bindSelect = (id, key, isInt = false, rebuild = false, markCustom = true) => {
    document.getElementById(id).addEventListener('change', (e) => {
      settings[key] = isInt ? parseInt(e.target.value, 10) : e.target.value;
      if (markCustom) settings.preset = 'CUSTOM';
      applySettingsToEngine(rebuild);
      blurActiveControl();
    });
  };

  const bindToggle = (id, key) => {
    document.getElementById(id).addEventListener('change', (e) => {
      settings[key] = e.target.value === 'true';
      applySettingsToEngine(false);
      blurActiveControl();
    });
  };

  bindSlider('set-res-scale', 'resScale', false);
  bindSelect('set-dpr-cap', 'dprCap', false, false);
  bindSelect('set-msaa', 'msaa', true, true);
  bindSelect('set-pom', 'pomMode', true, false);
  bindSelect('set-ao-mode', 'aoMode', true, false);
  bindSlider('set-ao-int', 'aoIntensity', false);
  document.getElementById('set-ao-debug').addEventListener('change', (e) => {
    setAoDebug?.(e.target.value === '1');
    syncSettingsUI();
    blurActiveControl();
  });
  bindSelect('set-gi-mode', 'giMode', true, false);
  bindSelect('set-gi-quality', 'giQuality', true, false);
  bindSlider('set-gi-int', 'giIntensity', false);
  bindSelect('set-shadow-mode', 'staticShadowMode', true, false);
  bindSlider('set-shadow-str', 'staticShadowStrength', false);
  bindSelect('set-water-refl', 'waterReflectionMode', true, false);
  const elWaterDebug = document.getElementById('set-water-debug');
  if (elWaterDebug) {
    elWaterDebug.addEventListener('change', (e) => {
      setWaterDebug?.(parseInt(e.target.value, 10) || 0);
      syncSettingsUI();
      blurActiveControl();
    });
  }
  if (document.getElementById('set-sun-mode')) bindSelect('set-sun-mode', 'sunMode', true, false);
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
  bindSlider('set-sfx-sub', 'sfxSubGain', false, false);
  bindSlider('set-sfx-rev', 'sfxReverbMix', false, false);
  bindSlider('set-sfx-del', 'sfxDelayMix', false, false);
  bindToggle('set-aud-spatial', 'audioSpatial');
  bindToggle('set-aud-duck', 'audioDucking');
  bindSelect('set-aud-voices', 'audioMaxVoices', true, false, false);
  bindSlider('set-touch-scale', 'touchScale', false, false);
  bindSlider('set-touch-opacity', 'touchOpacity', false, false);
  bindToggle('set-touch-hand', 'touchLeftHanded');
  bindToggle('set-haptics', 'haptics');
  bindToggle('set-autofire', 'autoFire');
  if (document.getElementById('set-telemetry')) bindToggle('set-telemetry', 'telemetry');

  syncSettingsUI();

  const api = {
    toggleProfiler,
    toggleSettings,
    applySettingsToEngine,
    isProfilerOpen: () => profilerOpen,
    isSettingsOpen: () => settingsOpen,
  };

  const bindInspectorBtn = (id, fn, closeSettings = false) => {
    document.getElementById(id)?.addEventListener('click', () => {
      if (closeSettings) toggleSettings(false);
      fn();
      blurActiveControl();
    });
  };
  bindInspectorBtn('btn-dbg-profiler', () => toggleProfiler());
  bindInspectorBtn('btn-dbg-st4d', () => api.toggleSt4dDebug?.());
  bindInspectorBtn('btn-dbg-analysis', () => api.toggleAnalysis?.());
  bindInspectorBtn('btn-dbg-shadows', () => api.toggleShadowInspector?.(), true);
  bindInspectorBtn('btn-dbg-gi', () => api.toggleGiInspector?.(), true);

  return api;
}
