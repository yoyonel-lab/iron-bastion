// @ts-check
import { DEBUG_CLOCK_SPEEDS, DEBUG_SCENE_PRESETS } from '../core/debugClockSpecs.js';
import { el, mkBtn, mkBtnGroup, mkSlider, setBtnActive, mkSectionTitle, mkRow } from './inspectorDom.js';

const CENSUS_THROTTLE_MS = 220;
const DEFAULT_SCRUB_MAX_TICKS = 360;

const ROLE_LEGEND_ITEMS = [
  ['#f97316', 'Static SM+Recv'],
  ['#ec4899', 'Boss SM+Recv'],
  ['#a855f7', 'AO L3+Recv'],
  ['#06b6d4', 'Recv Seul'],
  ['#22c55e', 'Cast+Recv (mode Recv)'],
  ['#64748b', 'Hors Ombres'],
];
/** @type {ReadonlyArray<[number, string]>} */
const STEPS = [
  [-30, '-30f'],
  [-5, '-5f'],
  [-1, '-1f'],
  [1, '+1f'],
  [5, '+5f'],
  [30, '+30f'],
];
/** @type {ReadonlyArray<[string, string, string?]>} */
const CAM_PRESETS = [
  ['overview', 'Overview 355m'],
  ['side', 'Side Z/Y'],
  ['light_eye', 'Light Eye'],
  ['boss_focus', 'Boss Focus'],
];
/** @type {ReadonlyArray<[number, string, string?]>} */
const SURF_SPECS = [
  [0, 'Mat: Off'],
  [1, 'Mat: Static 1:1', '#4ade80'],
  [2, 'Mat: Boss 1:1', '#ec4899'],
];
/** @type {ReadonlyArray<[number, string, string?]>} */
const PATCH_SPECS = [
  [0, 'Patch: Off'],
  [1, 'Projeté', '#38bdf8'],
  [2, 'Micro-Patchs', '#f59e0b'],
  [3, 'Patchs + Sol', '#4ade80'],
];
/** @type {ReadonlyArray<[string, string, string?]>} */
const ROLE_SPECS = [
  ['off', 'Rôles: Off', '#57e6ff'],
  ['all', 'Tous', '#f97316'],
  ['occluders', 'Occluders', '#ec4899'],
  ['receivers', 'Receivers', '#06b6d4'],
];
/** @type {Record<number, number>} */
const GRID_CYCLE = { 16: 8, 8: 4, 4: 2, 2: 1 };
const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n || 0));

function formatParticipationLines(rep) {
  if (!rep) return 'Recensement passes indisponible';
  const { staticMap: sm, bossMap: bm, contactAo: ao } = rep.passes;
  const r = rep.sceneByRole;
  const smList = sm.items.map((x) => `${x.label}×${x.count}`).join(', ') || 'aucun';
  return [
    `[Static SM · ${sm.mode}] ${sm.drawCalls} DC · ${sm.instances} inst (${sm.ghosts} ghost) · ${fmtK(sm.triangles)}t`,
    `  → ${smList}`,
    `[Boss SM] ${bm.active ? `${bm.label} · ${bm.drawCalls} DC · ${fmtK(bm.triangles)}t (${bm.mapSize}px)` : 'Inactif (0 DC)'}`,
    `[Contact AO L3] ${ao.drawCalls} DC · ${ao.slots}/${ao.maxSlots} slots (Arw:${ao.arwing} Enm:${ao.enemies} Boss:${ao.bosses})`,
    `[Scène Visible · ${rep.totals.visibleDrawCalls} DC] Occl:${rep.totals.occluderDrawCalls} · Recv:${rep.totals.receiverDrawCalls} · Hors:${rep.totals.excludedDrawCalls}`,
    `  Static+R:${r.static_caster_recv.drawCalls}dc(${r.static_caster_recv.instances}i) · Boss+R:${r.boss_caster_recv.drawCalls}dc · AO+R:${r.ao_caster_recv.drawCalls}dc`,
    `  RecvSeul:${r.receiver_only.drawCalls}dc (${r.receiver_only.labels.slice(0, 4).join(',') || '-'}) · Hors:${r.none.drawCalls}dc`,
  ].join('\n');
}

/**
 * Floating Shadow Inspector Dock (`F6`, `?shadowInspector=1`). Lazy DOM on first open.
 * @param {object} opts Panel dependencies.
 * @param {any} opts.debugClock Deterministic 60 Hz timeline clock controller.
 * @param {any} opts.shadowDebugger 3D shadow debugger overlay controller.
 * @param {any} opts.staticShadows Static/cascaded shadow pass controller.
 * @param {any} opts.renderer WebGL renderer exposing `info.memory`.
 * @param {() => void} [opts.onVisualChange] Callback invoked after visual debug option/tuning changes.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @param {Window} [opts.win=globalThis.window] Window host for `Space`/`[`/`]` hotkeys.
 * @returns {object} Shadow inspector panel controller API.
 */
export function createShadowInspectorPanel({
  debugClock,
  shadowDebugger,
  staticShadows,
  renderer,
  onVisualChange = () => {},
  doc = globalThis.document,
  win = globalThis.window,
}) {
  let open = false,
    panel = null,
    refs = null,
    lastCensusMs = -1;

  const setOpt = (k, v) => {
    shadowDebugger.setOption(k, v);
    syncUi();
    onVisualChange();
  };
  const toggleOpt = (k) => setOpt(k, !shadowDebugger.getOptions()[k]);

  function buildTimelineSection(container) {
    container.appendChild(mkSectionTitle(doc, 'Horloge & Timeline (60 Hz)'));
    const playRow = mkRow(doc);
    const playBtn = mkBtn(doc, 'Pause (Space)', () => {
      debugClock.togglePause();
      syncUi();
    });
    playRow.appendChild(playBtn);
    for (const [d, lbl] of STEPS)
      playRow.appendChild(
        mkBtn(doc, lbl, () => {
          if (d < 0) debugClock.stepBackward(-d);
          else debugClock.stepForward(d);
          syncUi();
        })
      );
    container.appendChild(playRow);
    const spdRow = mkRow(doc);
    const speedBtns = DEBUG_CLOCK_SPEEDS.map((s) => {
      const b = mkBtn(doc, `${s}x`, () => {
        debugClock.setSpeed(s);
        syncUi();
      });
      spdRow.appendChild(b);
      return b;
    });
    container.appendChild(spdRow);
    const scrubWrap = el(doc, 'div', 'display:flex;align-items:center;gap:6px;margin:3px 0;');
    const scrub = el(doc, 'input', 'flex:1;accent-color:#f59e0b;cursor:pointer;');
    Object.assign(scrub, { type: 'range', min: '0', max: String(DEFAULT_SCRUB_MAX_TICKS), value: '0' });
    const scrubVal = el(
      doc,
      'span',
      'min-width:68px;text-align:right;color:#fcd34d;',
      `0/${DEFAULT_SCRUB_MAX_TICKS}`
    );
    scrub.addEventListener('input', () => {
      debugClock.setPaused(true);
      debugClock.seekToTick(Number(scrub.value));
      syncUi();
    });
    scrubWrap.appendChild(scrub);
    scrubWrap.appendChild(scrubVal);
    container.appendChild(scrubWrap);
    const sceneRow = mkRow(doc);
    const presetBtns = mkBtnGroup(
      doc,
      sceneRow,
      DEBUG_SCENE_PRESETS.map((p) => [p.id, p.label]),
      (id) => {
        debugClock.loadPreset(id, { startPaused: true, initialTick: 0 });
        syncUi();
      }
    );
    container.appendChild(sceneRow);
    return { playBtn, speedBtns, scrub, scrubVal, presetBtns };
  }

  function buildCameraAndOverlay(container) {
    container.appendChild(mkSectionTitle(doc, '3e Caméra & Frustums'));
    const camRow = mkRow(doc);
    const playerBtn = mkBtn(doc, 'Player Cam', () => setOpt('useThirdCam', false));
    const thirdBtn = mkBtn(doc, '3rd Cam', () => setOpt('useThirdCam', true));
    const pipBtn = mkBtn(doc, 'Player PiP', () => toggleOpt('showPlayerPip'));
    const frustBtn = mkBtn(doc, 'Frustums', () => toggleOpt('showFrustums'));
    for (const b of [playerBtn, thirdBtn, pipBtn, frustBtn]) camRow.appendChild(b);
    container.appendChild(camRow);
    const viewRow = mkRow(doc);
    const viewBtns = mkBtnGroup(doc, viewRow, CAM_PRESETS, (id) => {
      shadowDebugger.setOption('useThirdCam', true);
      setOpt('camPreset', id);
    });
    container.appendChild(viewRow);

    container.appendChild(mkSectionTitle(doc, 'Depth Map & Micro-Patchs (Fullscreen GPU)'));
    const r1 = mkRow(doc);
    const depthPipBtn = mkBtn(doc, 'Depth PiP', () => toggleOpt('showDepthPip'));
    const maskBtn = mkBtn(doc, 'Shadow Mask', () => toggleOpt('shadowMaskOnly'));
    r1.appendChild(depthPipBtn);
    r1.appendChild(maskBtn);
    const surfBtns = mkBtnGroup(doc, r1, SURF_SPECS, (m) => setOpt('lixelSurfaceMode', m));
    container.appendChild(r1);
    const r2 = mkRow(doc);
    const patchBtns = mkBtnGroup(doc, r2, PATCH_SPECS, (m) => setOpt('microPatchMode', m));
    container.appendChild(r2);
    const r3 = mkRow(doc);
    const srcBtn = mkBtn(doc, 'Src: Static', () =>
      setOpt('lixelSource', shadowDebugger.getOptions().lixelSource === 'static' ? 'boss' : 'static')
    );
    const gridBtn = mkBtn(doc, 'Grid: 8x', () =>
      setOpt('microPatchGridDiv', GRID_CYCLE[shadowDebugger.getOptions().microPatchGridDiv || 8] || 16)
    );
    const hideOcclBtn = mkBtn(doc, 'Masquer Occl', () => toggleOpt('hideOccluders'));
    const xrayBtn = mkBtn(doc, 'X-Ray', () => toggleOpt('microPatchXRay'));
    for (const b of [srcBtn, gridBtn, hideOcclBtn, xrayBtn]) r3.appendChild(b);
    container.appendChild(r3);
    return {
      playerBtn,
      thirdBtn,
      pipBtn,
      frustBtn,
      viewBtns,
      depthPipBtn,
      maskBtn,
      surfBtns,
      patchBtns,
      srcBtn,
      gridBtn,
      hideOcclBtn,
      xrayBtn,
    };
  }

  function buildRoleAndTuning(container) {
    container.appendChild(mkSectionTitle(doc, 'Rôles Ombres & Recensement Passes'));
    const rRole = mkRow(doc);
    const roleBtns = mkBtnGroup(doc, rRole, ROLE_SPECS, (id) => setOpt('roleViewMode', id));
    container.appendChild(rRole);
    const legend = el(
      doc,
      'div',
      'display:flex;flex-wrap:wrap;gap:4px 8px;margin:2px 0 4px;font:9.5px/1.2 monospace;color:#cbd5e1;'
    );
    for (const [color, label] of ROLE_LEGEND_ITEMS) {
      const item = el(doc, 'span', 'display:inline-flex;align-items:center;gap:4px;');
      item.appendChild(
        el(doc, 'span', `display:inline-block;width:8px;height:8px;border-radius:2px;background:${color};`)
      );
      item.appendChild(el(doc, 'span', '', label));
      legend.appendChild(item);
    }
    container.appendChild(legend);
    const censusEl = el(
      doc,
      'div',
      'font:9.5px/1.32 monospace;color:#cbd5e1;background:rgba(10,20,34,0.85);padding:4px 6px;border-radius:4px;white-space:pre-wrap;word-break:break-word;margin-bottom:3px;'
    );
    container.appendChild(censusEl);

    container.appendChild(mkSectionTitle(doc, 'Réglages Live (Sans Rechargement)'));
    const cur = staticShadows?.getTuning?.() || {
      normalOffset: 0.34,
      depthBias: 0.00155,
      pcfRadiusMul: 1.0,
      sunElevationDeg: 26,
    };
    /** @type {ReadonlyArray<[string, string, number, number, number, (v: number) => string]>} */
    const sliderSpecs = [
      ['normalOffset', 'Normal Bias', 0, 1.2, 0.02, (v) => v.toFixed(2)],
      ['depthBias', 'Depth Bias', 0, 0.006, 0.0001, (v) => v.toFixed(4)],
      ['pcfRadiusMul', 'Poisson Rad', 0.25, 3.5, 0.05, (v) => `${v.toFixed(2)}x (~${(v * 2.35).toFixed(1)}tx)`],
      ['sunElevationDeg', 'Sun Elev', 10, 65, 1, (v) => `${Math.round(v)}°`],
    ];
    const sliders = sliderSpecs.map(([key, lbl, min, max, step, fmt]) => {
      const s = mkSlider(doc, lbl, min, max, step, cur[key], fmt, (v) => {
        staticShadows?.setTuning?.({ [key]: v });
        onVisualChange();
      });
      container.appendChild(s.wrap);
      return /** @type {const} */ ([key, s]);
    });
    const resetRow = mkRow(doc);
    resetRow.appendChild(
      mkBtn(doc, 'Reset Tuning', () => {
        staticShadows?.resetTuning?.();
        const t = staticShadows?.getTuning?.();
        if (t) for (const [key, s] of sliders) s.setValue(t[key]);
        onVisualChange();
      })
    );
    container.appendChild(resetRow);
    return { roleBtns, censusEl };
  }

  function ensureDom() {
    if (panel) return;
    panel = el(
      doc,
      'div',
      'position:fixed;top:46px;left:12px;z-index:960;width:348px;max-height:calc(100vh - 64px);overflow-y:auto;padding:8px 10px;background:rgba(6,13,22,0.92);border:1px solid rgba(87,230,255,0.52);border-radius:8px;color:#d7eeff;font:11px/1.3 monospace;backdrop-filter:blur(6px);box-shadow:0 8px 28px rgba(0,0,0,0.55);'
    );
    panel.id = 'shadow-inspector-panel';
    const hdr = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;');
    hdr.appendChild(el(doc, 'strong', 'color:#57e6ff;font-size:11px;', 'SHADOW INSPECTOR (F6)'));
    hdr.appendChild(mkBtn(doc, 'Close', () => setOpen(false)));
    panel.appendChild(hdr);
    const tel = el(
      doc,
      'div',
      'font:10px/1.35 monospace;color:#93c5fd;background:rgba(12,24,40,0.8);padding:4px 6px;border-radius:4px;margin-bottom:4px;white-space:pre-line;'
    );
    panel.appendChild(tel);
    refs = { tel, ...buildTimelineSection(panel), ...buildCameraAndOverlay(panel), ...buildRoleAndTuning(panel) };
    doc.body?.appendChild?.(panel);
  }

  function syncUi() {
    if (!panel || !refs) return;
    const clk = debugClock.getStatus(),
      o = shadowDebugger.getOptions();
    refs.playBtn.textContent = clk.paused ? 'Play (Space)' : 'Pause (Space)';
    setBtnActive(refs.playBtn, clk.paused, '#f59e0b');
    refs.speedBtns.forEach((b, i) => setBtnActive(b, clk.speedMul === DEBUG_CLOCK_SPEEDS[i]));
    refs.scrub.max = String(clk.maxTicks);
    refs.scrub.value = String(clk.tick);
    refs.scrubVal.textContent = `${clk.tick}/${clk.maxTicks}`;
    refs.presetBtns.forEach(({ id, btn }) => setBtnActive(btn, clk.presetId === id, '#f59e0b'));
    setBtnActive(refs.playerBtn, !o.useThirdCam);
    setBtnActive(refs.thirdBtn, o.useThirdCam);
    setBtnActive(refs.pipBtn, o.showPlayerPip);
    setBtnActive(refs.frustBtn, o.showFrustums);
    refs.viewBtns.forEach(({ id, btn }) => setBtnActive(btn, o.useThirdCam && o.camPreset === id));
    setBtnActive(refs.depthPipBtn, o.showDepthPip);
    setBtnActive(refs.maskBtn, o.shadowMaskOnly);
    refs.surfBtns.forEach(({ id, btn, accent }) => setBtnActive(btn, o.lixelSurfaceMode === id, accent));
    refs.patchBtns.forEach(({ id, btn, accent }) => setBtnActive(btn, o.microPatchMode === id, accent));
    refs.srcBtn.textContent = o.lixelSource === 'boss' ? 'Src: Boss' : 'Src: Static';
    setBtnActive(refs.srcBtn, o.lixelSource === 'boss', '#ec4899');
    refs.gridBtn.textContent = `Grid: ${o.microPatchGridDiv || 8}x`;
    setBtnActive(refs.gridBtn, o.microPatchGridDiv === 1, '#f59e0b');
    setBtnActive(refs.hideOcclBtn, Boolean(o.hideOccluders), '#fb923c');
    setBtnActive(refs.xrayBtn, Boolean(o.microPatchXRay), '#a855f7');
    const curRole = o.roleViewMode || 'off';
    refs.roleBtns.forEach(({ id, btn, accent }) => setBtnActive(btn, curRole === id, accent));
  }

  function renderTelemetry() {
    if (!open || !refs) return;
    const clk = debugClock.getStatus(),
      st = staticShadows?.getStats?.() || {},
      mem = renderer?.info?.memory || { textures: 0, geometries: 0 };
    refs.scrub.value = String(clk.tick);
    refs.scrubVal.textContent = `${clk.tick}/${clk.maxTicks}`;
    const slotTxt = st.bossShadowActive
      ? `Boss: ON (${st.bossShadowMapSize}px ${st.bossShadowTriangles}t)`
      : st.heroFocusActive
        ? `HeroFocus: ON (${st.heroFocusKind || 'hero'} ${st.bossShadowMapSize}px ${((st.heroFocusTexelU || 0) * 100).toFixed(1)}cm f=${(st.heroFocusFade || 0).toFixed(2)})`
        : 'Boss: OFF';
    refs.tel.textContent =
      `FSM: ${clk.fsm} | revT=${clk.bossRevealT.toFixed(2)} | ${clk.presetLabel}\n` +
      `Static: ${st.lastBakeMode} | bakes=${st.bakesTotal} | dZ=${(st.scrollDeltaZ || 0).toFixed(1)}m | tex=${(st.texelU || 0).toFixed(2)}x${(st.texelV || 0).toFixed(2)}m\n` +
      `${slotTxt} | Mem: tex=${mem.textures} geo=${mem.geometries}`;
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    if (lastCensusMs < 0 || now - lastCensusMs >= CENSUS_THROTTLE_MS) {
      lastCensusMs = now;
      refs.censusEl.textContent = formatParticipationLines(shadowDebugger.getParticipationReport?.());
    }
  }

  function onKeyDown(e) {
    if (!open) return;
    const step = e.shiftKey ? 5 : 1;
    if (e.code === 'Space') debugClock.togglePause();
    else if (e.code === 'BracketRight' || e.code === 'Period') debugClock.stepForward(step);
    else if (e.code === 'BracketLeft' || e.code === 'Comma') debugClock.stepBackward(step);
    else return;
    e.preventDefault();
    e.stopImmediatePropagation?.();
    syncUi();
  }

  function setOpen(next) {
    const target = Boolean(next);
    if (target === open) return open;
    open = target;
    if (open) {
      ensureDom();
      panel.style.display = 'block';
      debugClock.setActive(true);
      shadowDebugger.setEnabled(true);
      win?.addEventListener?.('keydown', onKeyDown, true);
      syncUi();
      renderTelemetry();
    } else {
      win?.removeEventListener?.('keydown', onKeyDown, true);
      if (panel) panel.style.display = 'none';
      debugClock.setActive(false);
      shadowDebugger.setEnabled(false);
    }
    onVisualChange();
    return open;
  }

  return {
    setOpen,
    toggle: () => setOpen(!open),
    isOpen: () => open,
    syncUi,
    renderTelemetry,
    dispose: () => {
      setOpen(false);
      panel?.remove?.();
      panel = refs = null;
    },
  };
}
