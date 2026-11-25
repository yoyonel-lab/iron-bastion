import { DEBUG_CLOCK_SPEEDS, DEBUG_SCENE_PRESETS } from '../app/debugClock.js';

const ROLE_LEGEND_ITEMS = [
  ['#f97316', 'Static SM+Recv'],
  ['#ec4899', 'Boss SM+Recv'],
  ['#a855f7', 'AO L3+Recv'],
  ['#06b6d4', 'Recv Seul'],
  ['#22c55e', 'Cast+Recv (mode Recv)'],
  ['#64748b', 'Hors Ombres'],
];

function fmtK(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n || 0);
}

function formatParticipationLines(rep) {
  if (!rep) return 'Recensement passes indisponible';
  const sm = rep.passes.staticMap;
  const bm = rep.passes.bossMap;
  const ao = rep.passes.contactAo;
  const r = rep.sceneByRole;
  const smList = sm.items.map((x) => `${x.label}×${x.count}`).join(', ') || 'aucun';
  const lines = [
    `[Static SM · ${sm.mode}] ${sm.drawCalls} DC · ${sm.instances} inst (${sm.ghosts} ghost) · ${fmtK(sm.triangles)}t`,
    `  → ${smList}`,
    `[Boss SM] ${bm.active ? `${bm.label} · ${bm.drawCalls} DC · ${fmtK(bm.triangles)}t (${bm.mapSize}px)` : 'Inactif (0 DC)'}`,
    `[Contact AO L3] ${ao.drawCalls} DC · ${ao.slots}/${ao.maxSlots} slots (Arw:${ao.arwing} Enm:${ao.enemies} Boss:${ao.bosses})`,
    `[Scène Visible · ${rep.totals.visibleDrawCalls} DC] Occl:${rep.totals.occluderDrawCalls} · Recv:${rep.totals.receiverDrawCalls} · Hors:${rep.totals.excludedDrawCalls}`,
    `  Static+R:${r.static_caster_recv.drawCalls}dc(${r.static_caster_recv.instances}i) · Boss+R:${r.boss_caster_recv.drawCalls}dc · AO+R:${r.ao_caster_recv.drawCalls}dc`,
    `  RecvSeul:${r.receiver_only.drawCalls}dc (${r.receiver_only.labels.slice(0, 4).join(',') || '-'}) · Hors:${r.none.drawCalls}dc`,
  ];
  return lines.join('\n');
}

function el(doc, tag, css = '', text = '') {
  const node = doc.createElement(tag);
  if (css) node.style.cssText = css;
  if (text) node.textContent = text;
  return node;
}

function mkBtn(doc, label, onClick) {
  const b = el(
    doc,
    'button',
    'background:rgba(16,28,44,0.92);color:#d7eeff;border:1px solid rgba(87,230,255,0.34);border-radius:4px;padding:3px 7px;font:600 10px/1.25 monospace;cursor:pointer;',
    label
  );
  b.type = 'button';
  b.addEventListener('click', () => {
    b.blur?.();
    onClick();
  });
  return b;
}

function setBtnActive(btn, on, accent = '#57e6ff') {
  btn.style.borderColor = on ? accent : 'rgba(87,230,255,0.28)';
  btn.style.background = on ? 'rgba(26,76,102,0.94)' : 'rgba(16,28,44,0.88)';
  btn.style.color = on ? '#ffffff' : '#c6e2f7';
}

function mkSectionTitle(doc, title) {
  return el(
    doc,
    'div',
    'font:700 10px/1.2 monospace;letter-spacing:0.06em;color:#7de3ff;text-transform:uppercase;margin:6px 0 3px;border-top:1px solid rgba(87,230,255,0.18);padding-top:5px;',
    title
  );
}

function mkRow(doc) {
  return el(doc, 'div', 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;margin-bottom:3px;');
}

function mkSlider(doc, label, min, max, step, value, fmt, onChange) {
  const wrap = el(doc, 'div', 'display:flex;align-items:center;gap:6px;margin:2px 0;font:10px/1.2 monospace;');
  const lbl = el(doc, 'span', 'width:76px;color:#b4d6ee;white-space:nowrap;', label);
  const inp = doc.createElement('input');
  inp.type = 'range';
  inp.min = String(min);
  inp.max = String(max);
  inp.step = String(step);
  inp.value = String(value);
  inp.style.cssText = 'flex:1;accent-color:#57e6ff;cursor:pointer;';
  const valEl = el(doc, 'span', 'min-width:86px;text-align:right;color:#e6f6ff;white-space:nowrap;', fmt(value));
  inp.addEventListener('input', () => {
    const v = Number(inp.value);
    valEl.textContent = fmt(v);
    onChange(v);
  });
  wrap.appendChild(lbl);
  wrap.appendChild(inp);
  wrap.appendChild(valEl);
  return {
    wrap,
    setValue: (v) => {
      inp.value = String(v);
      valEl.textContent = fmt(v);
    },
  };
}

/**
 * Floating Shadow Inspector Dock (`F6`, `?shadowInspector=1`, `task play:shadow-debug`).
 * Lazy DOM creation on first open; zero cost in normal gameplay.
 */
export function createShadowInspectorPanel({
  debugClock,
  shadowDebugger,
  staticShadows,
  renderer,
  doc = globalThis.document,
  win = globalThis.window,
}) {
  let open = false;
  let panel = null;
  let refs = null;

  function buildTimelineSection(container) {
    container.appendChild(mkSectionTitle(doc, 'Horloge & Timeline (60 Hz)'));
    const playRow = mkRow(doc);
    const playBtn = mkBtn(doc, 'Pause (Space)', () => {
      debugClock.togglePause();
      syncUi();
    });
    const steps = [
      [-30, '-30f'],
      [-5, '-5f'],
      [-1, '-1f'],
      [1, '+1f'],
      [5, '+5f'],
      [30, '+30f'],
    ];
    playRow.appendChild(playBtn);
    for (const [d, lbl] of steps) {
      playRow.appendChild(
        mkBtn(doc, lbl, () => {
          if (d < 0) debugClock.stepBackward(-d);
          else debugClock.stepForward(d);
          syncUi();
        })
      );
    }
    container.appendChild(playRow);

    const spdRow = mkRow(doc);
    const speedBtns = DEBUG_CLOCK_SPEEDS.map((s) =>
      mkBtn(doc, `${s}x`, () => {
        debugClock.setSpeed(s);
        syncUi();
      })
    );
    for (const b of speedBtns) spdRow.appendChild(b);
    container.appendChild(spdRow);

    const scrubWrap = el(doc, 'div', 'display:flex;align-items:center;gap:6px;margin:3px 0;');
    const scrub = doc.createElement('input');
    scrub.type = 'range';
    scrub.min = '0';
    scrub.max = '360';
    scrub.value = '0';
    scrub.style.cssText = 'flex:1;accent-color:#f59e0b;cursor:pointer;';
    const scrubVal = el(doc, 'span', 'min-width:68px;text-align:right;color:#fcd34d;', '0/360');
    scrub.addEventListener('input', () => {
      debugClock.setPaused(true);
      debugClock.seekToTick(Number(scrub.value));
      syncUi();
    });
    scrubWrap.appendChild(scrub);
    scrubWrap.appendChild(scrubVal);
    container.appendChild(scrubWrap);

    const sceneRow = mkRow(doc);
    const presetBtns = DEBUG_SCENE_PRESETS.map((p) => {
      const btn = mkBtn(doc, p.label, () => {
        debugClock.loadPreset(p.id, { startPaused: true, initialTick: 0 });
        syncUi();
      });
      sceneRow.appendChild(btn);
      return { id: p.id, btn };
    });
    container.appendChild(sceneRow);
    return { playBtn, speedBtns, scrub, scrubVal, presetBtns };
  }

  function buildCameraSection(container) {
    container.appendChild(mkSectionTitle(doc, '3e Caméra & Frustums'));
    const camRow = mkRow(doc);
    const playerBtn = mkBtn(doc, 'Player Cam', () => {
      shadowDebugger.setOption('useThirdCam', false);
      syncUi();
    });
    const thirdBtn = mkBtn(doc, '3rd Cam', () => {
      shadowDebugger.setOption('useThirdCam', true);
      syncUi();
    });
    const pipBtn = mkBtn(doc, 'Player PiP', () => {
      const cur = shadowDebugger.getOptions().showPlayerPip;
      shadowDebugger.setOption('showPlayerPip', !cur);
      syncUi();
    });
    const frustBtn = mkBtn(doc, 'Frustums', () => {
      const cur = shadowDebugger.getOptions().showFrustums;
      shadowDebugger.setOption('showFrustums', !cur);
      syncUi();
    });
    for (const b of [playerBtn, thirdBtn, pipBtn, frustBtn]) camRow.appendChild(b);
    container.appendChild(camRow);

    const viewRow = mkRow(doc);
    const camPresets = [
      ['overview', 'Overview 355m'],
      ['side', 'Side Z/Y'],
      ['light_eye', 'Light Eye'],
      ['boss_focus', 'Boss Focus'],
    ];
    const viewBtns = camPresets.map(([id, lbl]) => {
      const btn = mkBtn(doc, lbl, () => {
        shadowDebugger.setOption('useThirdCam', true);
        shadowDebugger.setOption('camPreset', id);
        syncUi();
      });
      viewRow.appendChild(btn);
      return { id, btn };
    });
    container.appendChild(viewRow);
    return { playerBtn, thirdBtn, pipBtn, frustBtn, viewBtns };
  }

  function buildOverlaySection(container) {
    container.appendChild(mkSectionTitle(doc, 'Depth Map & Micro-Patchs (Fullscreen GPU)'));
    const r1 = mkRow(doc);
    const depthPipBtn = mkBtn(doc, 'Depth PiP', () => {
      shadowDebugger.setOption('showDepthPip', !shadowDebugger.getOptions().showDepthPip);
      syncUi();
    });
    const maskBtn = mkBtn(doc, 'Shadow Mask', () => {
      shadowDebugger.setOption('shadowMaskOnly', !shadowDebugger.getOptions().shadowMaskOnly);
      syncUi();
    });
    const surfOffBtn = mkBtn(doc, 'Mat: Off', () => {
      shadowDebugger.setOption('lixelSurfaceMode', 0);
      syncUi();
    });
    const surfStatBtn = mkBtn(doc, 'Mat: Static 1:1', () => {
      shadowDebugger.setOption('lixelSurfaceMode', 1);
      syncUi();
    });
    const surfBossBtn = mkBtn(doc, 'Mat: Boss 1:1', () => {
      shadowDebugger.setOption('lixelSurfaceMode', 2);
      syncUi();
    });
    for (const b of [depthPipBtn, maskBtn, surfOffBtn, surfStatBtn, surfBossBtn]) r1.appendChild(b);
    container.appendChild(r1);

    const r2 = mkRow(doc);
    const patchOffBtn = mkBtn(doc, 'Patch: Off', () => {
      shadowDebugger.setOption('microPatchMode', 0);
      syncUi();
    });
    const patchSurfBtn = mkBtn(doc, 'Projeté', () => {
      shadowDebugger.setOption('microPatchMode', 1);
      syncUi();
    });
    const patchDdaBtn = mkBtn(doc, 'Micro-Patchs', () => {
      shadowDebugger.setOption('microPatchMode', 2);
      syncUi();
    });
    const patchBothBtn = mkBtn(doc, 'Patchs + Sol', () => {
      shadowDebugger.setOption('microPatchMode', 3);
      syncUi();
    });
    for (const b of [patchOffBtn, patchSurfBtn, patchDdaBtn, patchBothBtn]) r2.appendChild(b);
    container.appendChild(r2);

    const r3 = mkRow(doc);
    const srcBtn = mkBtn(doc, 'Src: Static', () => {
      const next = shadowDebugger.getOptions().lixelSource === 'static' ? 'boss' : 'static';
      shadowDebugger.setOption('lixelSource', next);
      syncUi();
    });
    const gridBtn = mkBtn(doc, 'Grid: 8x', () => {
      const cur = shadowDebugger.getOptions().microPatchGridDiv || 8;
      const next = cur === 16 ? 8 : cur === 8 ? 4 : cur === 4 ? 2 : cur === 2 ? 1 : 16;
      shadowDebugger.setOption('microPatchGridDiv', next);
      syncUi();
    });
    const hideOcclBtn = mkBtn(doc, 'Masquer Occl', () => {
      shadowDebugger.setOption('hideOccluders', !shadowDebugger.getOptions().hideOccluders);
      syncUi();
    });
    const xrayBtn = mkBtn(doc, 'X-Ray', () => {
      shadowDebugger.setOption('microPatchXRay', !shadowDebugger.getOptions().microPatchXRay);
      syncUi();
    });
    for (const b of [srcBtn, gridBtn, hideOcclBtn, xrayBtn]) r3.appendChild(b);
    container.appendChild(r3);
    return {
      depthPipBtn,
      maskBtn,
      surfOffBtn,
      surfStatBtn,
      surfBossBtn,
      patchOffBtn,
      patchSurfBtn,
      patchDdaBtn,
      patchBothBtn,
      srcBtn,
      gridBtn,
      hideOcclBtn,
      xrayBtn,
    };
  }

  function buildRoleCensusSection(container) {
    container.appendChild(mkSectionTitle(doc, 'Rôles Ombres & Recensement Passes'));
    const rRole = mkRow(doc);
    const roleSpecs = [
      ['off', 'Rôles: Off', '#57e6ff'],
      ['all', 'Tous', '#f97316'],
      ['occluders', 'Occluders', '#ec4899'],
      ['receivers', 'Receivers', '#06b6d4'],
    ];
    const roleBtns = roleSpecs.map(([id, lbl, accent]) => {
      const btn = mkBtn(doc, lbl, () => {
        shadowDebugger.setOption('roleViewMode', id);
        syncUi();
      });
      rRole.appendChild(btn);
      return { id, btn, accent };
    });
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
    return { roleBtns, censusEl };
  }

  function buildTuningSection(container) {
    container.appendChild(mkSectionTitle(doc, 'Réglages Live (Sans Rechargement)'));
    const cur = staticShadows?.getTuning?.() || {
      normalOffset: 0.34,
      depthBias: 0.00155,
      pcfRadiusMul: 1.0,
      sunElevationDeg: 26,
    };
    const sNorm = mkSlider(
      doc,
      'Normal Bias',
      0,
      1.2,
      0.02,
      cur.normalOffset,
      (v) => v.toFixed(2),
      (v) => staticShadows?.setTuning?.({ normalOffset: v })
    );
    const sDepth = mkSlider(
      doc,
      'Depth Bias',
      0,
      0.006,
      0.0001,
      cur.depthBias,
      (v) => v.toFixed(4),
      (v) => staticShadows?.setTuning?.({ depthBias: v })
    );
    const sPcf = mkSlider(
      doc,
      'Poisson Rad',
      0.25,
      3.5,
      0.05,
      cur.pcfRadiusMul,
      (v) => `${v.toFixed(2)}x (~${(v * 2.35).toFixed(1)}tx)`,
      (v) => staticShadows?.setTuning?.({ pcfRadiusMul: v })
    );
    const sSun = mkSlider(
      doc,
      'Sun Elev',
      10,
      65,
      1,
      cur.sunElevationDeg,
      (v) => `${Math.round(v)}°`,
      (v) => staticShadows?.setTuning?.({ sunElevationDeg: v })
    );
    for (const s of [sNorm, sDepth, sPcf, sSun]) container.appendChild(s.wrap);

    const resetRow = mkRow(doc);
    resetRow.appendChild(
      mkBtn(doc, 'Reset Tuning', () => {
        staticShadows?.resetTuning?.();
        const t = staticShadows?.getTuning?.();
        if (t) {
          sNorm.setValue(t.normalOffset);
          sDepth.setValue(t.depthBias);
          sPcf.setValue(t.pcfRadiusMul);
          sSun.setValue(t.sunElevationDeg);
        }
      })
    );
    container.appendChild(resetRow);
    return { sNorm, sDepth, sPcf, sSun };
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

    const tl = buildTimelineSection(panel);
    const cam = buildCameraSection(panel);
    const ov = buildOverlaySection(panel);
    const role = buildRoleCensusSection(panel);
    const tun = buildTuningSection(panel);

    refs = { tel, ...tl, ...cam, ...ov, ...role, ...tun };
    doc.body?.appendChild?.(panel);
  }

  function syncUi() {
    if (!panel || !refs) return;
    const clk = debugClock.getStatus();
    const o = shadowDebugger.getOptions();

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
    setBtnActive(refs.surfOffBtn, o.lixelSurfaceMode === 0);
    setBtnActive(refs.surfStatBtn, o.lixelSurfaceMode === 1, '#4ade80');
    setBtnActive(refs.surfBossBtn, o.lixelSurfaceMode === 2, '#ec4899');
    setBtnActive(refs.patchOffBtn, o.microPatchMode === 0);
    setBtnActive(refs.patchSurfBtn, o.microPatchMode === 1, '#38bdf8');
    setBtnActive(refs.patchDdaBtn, o.microPatchMode === 2, '#f59e0b');
    setBtnActive(refs.patchBothBtn, o.microPatchMode === 3, '#4ade80');
    refs.srcBtn.textContent = o.lixelSource === 'boss' ? 'Src: Boss' : 'Src: Static';
    setBtnActive(refs.srcBtn, o.lixelSource === 'boss', '#ec4899');
    refs.gridBtn.textContent = `Grid: ${o.microPatchGridDiv || 8}x`;
    setBtnActive(refs.gridBtn, o.microPatchGridDiv === 1, '#f59e0b');
    setBtnActive(refs.hideOcclBtn, Boolean(o.hideOccluders), '#fb923c');
    setBtnActive(refs.xrayBtn, Boolean(o.microPatchXRay), '#a855f7');
    const curRole = o.roleViewMode || 'off';
    refs.roleBtns.forEach(({ id, btn, accent }) => setBtnActive(btn, curRole === id, accent));
  }

  let lastCensusMs = -1;

  function renderTelemetry() {
    if (!open || !refs) return;
    const clk = debugClock.getStatus();
    const st = staticShadows?.getStats?.() || {};
    const mem = renderer?.info?.memory || { textures: 0, geometries: 0 };
    refs.scrub.value = String(clk.tick);
    refs.scrubVal.textContent = `${clk.tick}/${clk.maxTicks}`;
    refs.tel.textContent =
      `FSM: ${clk.fsm} | revT=${clk.bossRevealT.toFixed(2)} | ${clk.presetLabel}\n` +
      `Static: ${st.lastBakeMode} | bakes=${st.bakesTotal} | dZ=${(st.scrollDeltaZ || 0).toFixed(1)}m | tex=${(st.texelU || 0).toFixed(2)}x${(st.texelV || 0).toFixed(2)}m\n` +
      `Boss: ${st.bossShadowActive ? `ON (${st.bossShadowMapSize}px ${st.bossShadowTriangles}t)` : 'OFF'} | Mem: tex=${mem.textures} geo=${mem.geometries}`;
    const now = typeof performance !== 'undefined' ? performance.now() : 0;
    if (lastCensusMs < 0 || now - lastCensusMs >= 220) {
      lastCensusMs = now;
      refs.censusEl.textContent = formatParticipationLines(shadowDebugger.getParticipationReport?.());
    }
  }

  function onKeyDown(e) {
    if (!open) return;
    if (e.code === 'Space') {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      debugClock.togglePause();
      syncUi();
    } else if (e.code === 'BracketRight' || e.code === 'Period') {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      debugClock.stepForward(e.shiftKey ? 5 : 1);
      syncUi();
    } else if (e.code === 'BracketLeft' || e.code === 'Comma') {
      e.preventDefault();
      e.stopImmediatePropagation?.();
      debugClock.stepBackward(e.shiftKey ? 5 : 1);
      syncUi();
    }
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
    return open;
  }

  function dispose() {
    setOpen(false);
    panel?.remove?.();
    panel = null;
    refs = null;
  }

  return {
    setOpen,
    toggle: () => setOpen(!open),
    isOpen: () => open,
    syncUi,
    renderTelemetry,
    dispose,
  };
}
