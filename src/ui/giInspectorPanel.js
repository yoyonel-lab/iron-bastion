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

function formatGiTelemetry(stats, deltaE) {
  const modeLbl = stats.bounces === 0 ? 'OFF' : `${stats.bounces}-Bounce`;
  const shLbl = stats.shaderMode || (stats.quality === 1 ? 'vertex' : 'frag');
  const lines = [
    `Sector: S${stats.activeLevel || 1} · Mode: ${modeLbl} · Shader: ${shLbl} · VRAM: ${stats.vramKib} KiB`,
    `Prebaked Load: ${stats.loadMs ?? stats.lastBakeMs} ms · 0 DC/frame · 0 runtime bake`,
    `Probes: ${stats.probeCount} (5×4×32) · Reloc: ${stats.relocatedCount} · BF>25%: ${stats.backfaceBadCount}`,
    `BVH: ${stats.solidTriCount} solid tris · ${stats.emissiveEmitterCount} HDR emitters`,
    `Phase ΔZ: ${stats.scrollZ} m · FloorY: ${stats.floorY} m`,
  ];
  if (deltaE) {
    lines.push(
      `Arwing ΔE @ [${deltaE.canonicalPos.join(', ')}]`,
      `  SMAPE_Y: ${deltaE.smapeYPct}% · SMAPE_C: ${deltaE.smapeCPct}%`,
      `  GPU RGB: (${deltaE.gpuRgb.join(', ')})`,
      `  BVH GT : (${deltaE.gtRgb.join(', ')}) · NEE: ${deltaE.emissiveContrib}`
    );
  } else {
    lines.push('Arwing ΔE: GI inactive or awaiting sample');
  }
  return lines.join('\n');
}

/**
 * Lazy floating GI Inspector HUD (`F7`, `?giInspector=1`, `task play:gi-debug`).
 * Zero DOM allocation until first open; drives GI mode, intensity, shader debug views,
 * 3D probe overlay, and live Arwing BVH Ground-Truth `ΔE` readout.
 */
export function createGiInspectorPanel({
  giInspector,
  precomputedGi,
  settings,
  applySettings = () => {},
  doc = globalThis.document,
}) {
  let open = false;
  let panel = null;
  let refs = null;

  function buildPanel() {
    if (panel) return;
    panel = el(
      doc,
      'div',
      'position:fixed;left:12px;bottom:12px;z-index:260;width:348px;max-width:calc(100vw - 24px);padding:10px 12px;border-radius:10px;background:rgba(7,14,26,0.92);border:1px solid rgba(87,230,255,0.42);box-shadow:0 12px 32px rgba(0,0,0,0.55);color:#dceeff;font:11px/1.35 monospace;backdrop-filter:blur(8px);'
    );
    panel.id = 'gi-inspector-panel';

    const hdr = el(doc, 'div', 'display:flex;justify-content:space-between;align-items:center;margin-bottom:4px;');
    hdr.appendChild(
      el(doc, 'span', 'font:700 11px/1.2 monospace;color:#57e6ff;letter-spacing:0.06em;', 'GI INSPECTOR [F7]')
    );
    hdr.appendChild(mkBtn(doc, '✕', () => setOpen(false)));
    panel.appendChild(hdr);

    panel.appendChild(mkSectionTitle(doc, 'Bake Mode, Quality & Intensity'));
    const modeRow = mkRow(doc);
    const modeBtns = [
      [0, 'Off'],
      [1, '1-Bounce'],
      [2, '2-Bounce'],
    ].map(([m, lbl]) => {
      const b = mkBtn(doc, lbl, () => {
        settings.giMode = m;
        applySettings(false);
        syncUi();
      });
      modeRow.appendChild(b);
      return [m, b];
    });
    const qualBtns = [
      [1, 'Vertex'],
      [2, 'Frag 4F'],
    ].map(([q, lbl]) => {
      const b = mkBtn(doc, lbl, () => {
        settings.giQuality = q;
        applySettings(false);
        syncUi();
      });
      modeRow.appendChild(b);
      return [q, b];
    });
    panel.appendChild(modeRow);

    const intRow = el(doc, 'div', 'display:flex;align-items:center;gap:6px;margin:3px 0;font:10px/1.2 monospace;');
    intRow.appendChild(el(doc, 'span', 'width:68px;color:#b4d6ee;', 'Intensity'));
    const intSlider = doc.createElement('input');
    intSlider.type = 'range';
    intSlider.min = '0';
    intSlider.max = '2.0';
    intSlider.step = '0.05';
    const initInt = Number(settings.giIntensity ?? 1.0);
    intSlider.value = String(initInt);
    intSlider.style.cssText = 'flex:1;accent-color:#57e6ff;cursor:pointer;';
    const intVal = el(doc, 'span', 'width:36px;text-align:right;color:#e6f6ff;', initInt.toFixed(2));
    intSlider.addEventListener('input', () => {
      settings.giIntensity = parseFloat(intSlider.value);
      intVal.textContent = settings.giIntensity.toFixed(2);
      applySettings(false);
      renderTelemetry();
    });
    intRow.appendChild(intSlider);
    intRow.appendChild(intVal);
    panel.appendChild(intRow);

    panel.appendChild(mkSectionTitle(doc, 'Shader Debug View'));
    const dbgRow = mkRow(doc);
    const dbgBtns = [
      [0, 'PBR Final'],
      [1, 'Irradiance'],
      [2, 'GI × AO'],
      [3, 'Slice Grid'],
      [4, 'Δ vs Hemi'],
    ].map(([m, lbl]) => {
      const b = mkBtn(doc, lbl, () => {
        precomputedGi.setDebugMode(m);
        syncUi();
      });
      dbgRow.appendChild(b);
      return [m, b];
    });
    panel.appendChild(dbgRow);

    panel.appendChild(mkSectionTitle(doc, '3D Probe Lattice Overlay'));
    const ovRow = mkRow(doc);
    const ovBtns = [
      [0, 'Hidden'],
      [1, 'Irradiance'],
      [2, 'Roles'],
    ].map(([m, lbl]) => {
      const b = mkBtn(doc, lbl, () => {
        giInspector.setOverlayMode(m);
        syncUi();
      });
      ovRow.appendChild(b);
      return [m, b];
    });
    ovRow.appendChild(
      mkBtn(doc, 'Sample ΔE (64r)', () => {
        giInspector.sampleDeltaENow(64);
        renderTelemetry();
      })
    );
    panel.appendChild(ovRow);

    panel.appendChild(mkSectionTitle(doc, 'BVH & HDR Emitters Overlay'));
    const bvhRow = mkRow(doc);
    const bvhBtns = [
      [0, 'Hidden'],
      [1, 'BVH Leaves'],
      [2, 'BVH + Emitters'],
    ].map(([m, lbl]) => {
      const b = mkBtn(doc, lbl, () => {
        giInspector.setBvhMode(m);
        syncUi();
      });
      bvhRow.appendChild(b);
      return [m, b];
    });
    panel.appendChild(bvhRow);

    panel.appendChild(mkSectionTitle(doc, 'Live Telemetry & BVH ΔE'));
    const pre = el(
      doc,
      'pre',
      'margin:2px 0 0;padding:6px 8px;border-radius:6px;background:rgba(4,9,18,0.85);border:1px solid rgba(87,230,255,0.2);color:#ccebff;font:10px/1.4 monospace;white-space:pre-wrap;'
    );
    panel.appendChild(pre);

    refs = { modeBtns, qualBtns, dbgBtns, ovBtns, bvhBtns, intSlider, intVal, pre };
    doc.body.appendChild(panel);
  }

  function syncUi() {
    if (!refs) return;
    const stats = precomputedGi.getStats();
    const dbg = precomputedGi.getDebugMode();
    const ov = giInspector.getOverlayMode();
    const bvh = giInspector.getBvhMode();
    for (const [m, b] of refs.modeBtns) setBtnActive(b, stats.mode === m);
    for (const [q, b] of refs.qualBtns) setBtnActive(b, (stats.quality ?? 2) === q, '#38bdf8');
    for (const [m, b] of refs.dbgBtns) setBtnActive(b, dbg === m, '#f59e0b');
    for (const [m, b] of refs.ovBtns) setBtnActive(b, ov === m, '#10b981');
    for (const [m, b] of refs.bvhBtns) setBtnActive(b, bvh === m, '#34d399');
    const curInt = Number(settings.giIntensity ?? 1.0);
    refs.intSlider.value = String(curInt);
    refs.intVal.textContent = curInt.toFixed(2);
    renderTelemetry();
  }

  function renderTelemetry() {
    if (!open || !refs) return;
    refs.pre.textContent = formatGiTelemetry(precomputedGi.getStats(), giInspector.getLastDeltaE());
  }

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    giInspector.setOpen(open);
    if (open) {
      buildPanel();
      panel.style.display = 'block';
      syncUi();
    } else if (panel) {
      panel.style.display = 'none';
    }
    return open;
  }

  return {
    isOpen: () => open,
    setOpen,
    toggle: () => setOpen(!open),
    syncUi,
    renderTelemetry,
  };
}
