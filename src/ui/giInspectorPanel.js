// @ts-check
import { el, mkBtn, mkBtnGroup, mkSlider, setBtnActive, mkSectionTitle, mkRow } from './inspectorDom.js';

/** @type {ReadonlyArray<[number, string, string?]>} */
const MODE_SPECS = [
  [0, 'Off'],
  [1, '1-Bounce'],
  [2, '2-Bounce'],
];
/** @type {ReadonlyArray<[number, string, string?]>} */
const QUAL_SPECS = [
  [1, 'Vertex'],
  [2, 'Frag 4F'],
];
/** @type {ReadonlyArray<[number, string, string?]>} */
const DBG_SPECS = [
  [0, 'PBR Final'],
  [1, 'Irradiance'],
  [2, 'GI × AO'],
  [3, 'Slice Grid'],
  [4, 'Δ vs Hemi'],
];
/** @type {ReadonlyArray<[number, string, string?]>} */
const OV_SPECS = [
  [0, 'Hidden'],
  [1, 'Irradiance'],
  [2, 'Roles'],
];
/** @type {ReadonlyArray<[number, string, string?]>} */
const BVH_SPECS = [
  [0, 'Hidden'],
  [1, 'BVH Auto'],
  [2, 'BVH + Emit'],
  [3, 'All Leaves'],
];
const DELTA_E_SAMPLE_RAYS = 64;

/**
 * @typedef {object} GiInspectorPanelController
 * @property {() => boolean} isOpen Returns whether the GI inspector dock is visible.
 * @property {(nextOpen: boolean) => boolean} setOpen Shows or hides the GI inspector dock (building DOM lazily on first open).
 * @property {() => boolean} toggle Toggles inspector open state.
 * @property {() => void} syncUi Syncs button active states, intensity slider, and telemetry readout.
 * @property {() => void} renderTelemetry Updates the live telemetry `<pre>` block when open.
 */

function formatGiTelemetry(stats, deltaE) {
  const lines = [
    `Sector: S${stats.activeLevel || 1} [${(stats.regime || 'corridor').toUpperCase()}] · Mode: ${stats.bounces === 0 ? 'OFF' : `${stats.bounces}-Bounce`} · Shader: ${stats.shaderMode || (stats.quality === 1 ? 'vertex' : 'frag')} · VRAM: ${stats.vramKib} KiB`,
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
      `  BVH GT (${deltaE.gtBounces ? `${deltaE.gtBounces}B` : '1B'}): (${deltaE.gtRgb.join(', ')}) · NEE: ${deltaE.emissiveContrib}`
    );
  } else lines.push('Arwing ΔE: GI inactive or awaiting sample');
  return lines.join('\n');
}

/**
 * Lazy floating GI Inspector HUD (`F7`, `?giInspector=1`). Zero DOM until first open.
 * @param {object} opts Panel dependencies.
 * @param {any} opts.giInspector 3D GI inspector helper.
 * @param {any} opts.precomputedGi Precomputed GI runtime controller.
 * @param {Record<string, any>} opts.settings Mutable settings object fallback when `settingsStore` is absent.
 * @param {any} [opts.settingsStore=null] Reactive settings store.
 * @param {(rebuild?: boolean) => void} [opts.applySettings] Fallback settings applier.
 * @param {() => void} [opts.onVisualChange] Callback invoked when debug visual modes change.
 * @param {Document} [opts.doc=globalThis.document] DOM document.
 * @returns {GiInspectorPanelController}
 */
export function createGiInspectorPanel({
  giInspector,
  precomputedGi,
  settings,
  settingsStore = null,
  applySettings = () => {},
  onVisualChange = () => {},
  doc = globalThis.document,
}) {
  let open = false,
    panel = null,
    refs = null;

  const patchGi = (partial) => {
    if (settingsStore) settingsStore.patch(partial);
    else {
      Object.assign(settings, partial);
      applySettings(false);
    }
  };

  function buildPanel() {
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
    const modeBtns = mkBtnGroup(doc, modeRow, MODE_SPECS, (m) => {
      patchGi({ giMode: m });
      syncUi();
    });
    const qualBtns = mkBtnGroup(doc, modeRow, QUAL_SPECS, (q) => {
      patchGi({ giQuality: q });
      syncUi();
    });
    panel.appendChild(modeRow);

    const intCtrl = mkSlider(
      doc,
      'Intensity',
      0,
      2.0,
      0.05,
      Number(settings.giIntensity ?? 1.0),
      (v) => v.toFixed(2),
      (v) => {
        patchGi({ giIntensity: v });
        renderTelemetry();
      },
      68,
      36
    );
    panel.appendChild(intCtrl.wrap);

    const addSection = (title, specs, onPick) => {
      panel.appendChild(mkSectionTitle(doc, title));
      const row = mkRow(doc);
      const btns = mkBtnGroup(doc, row, specs, (m) => {
        onPick(m);
        syncUi();
        onVisualChange();
      });
      panel.appendChild(row);
      return { row, btns };
    };
    const dbg = addSection('Shader Debug View', DBG_SPECS, (m) => precomputedGi.setDebugMode(m));
    const ov = addSection('3D Probe Lattice Overlay', OV_SPECS, (m) => giInspector.setOverlayMode(m));
    ov.row.appendChild(
      mkBtn(doc, `Sample ΔE (${DELTA_E_SAMPLE_RAYS}r)`, () => {
        giInspector.sampleDeltaENow(DELTA_E_SAMPLE_RAYS);
        renderTelemetry();
      })
    );
    const bvh = addSection('BVH & HDR Emitters Overlay', BVH_SPECS, (m) => giInspector.setBvhMode(m));

    panel.appendChild(mkSectionTitle(doc, 'Live Telemetry & BVH ΔE'));
    const pre = el(
      doc,
      'pre',
      'margin:2px 0 0;padding:6px 8px;border-radius:6px;background:rgba(4,9,18,0.85);border:1px solid rgba(87,230,255,0.2);color:#ccebff;font:10px/1.4 monospace;white-space:pre-wrap;'
    );
    panel.appendChild(pre);
    refs = { modeBtns, qualBtns, dbgBtns: dbg.btns, ovBtns: ov.btns, bvhBtns: bvh.btns, intCtrl, pre };
    doc.body.appendChild(panel);
  }

  function syncUi() {
    if (!refs) return;
    const stats = precomputedGi.getStats();
    const dbg = precomputedGi.getDebugMode(),
      ov = giInspector.getOverlayMode(),
      bvh = giInspector.getBvhMode();
    refs.modeBtns.forEach(({ id, btn }) => setBtnActive(btn, stats.mode === id));
    refs.qualBtns.forEach(({ id, btn }) => setBtnActive(btn, (stats.quality ?? 2) === id, '#38bdf8'));
    refs.dbgBtns.forEach(({ id, btn }) => setBtnActive(btn, dbg === id, '#f59e0b'));
    refs.ovBtns.forEach(({ id, btn }) => setBtnActive(btn, ov === id, '#10b981'));
    refs.bvhBtns.forEach(({ id, btn }) => setBtnActive(btn, bvh === id, '#34d399'));
    refs.intCtrl.setValue(Number(settings.giIntensity ?? 1.0));
    renderTelemetry();
  }

  function renderTelemetry() {
    if (open && refs)
      refs.pre.textContent = formatGiTelemetry(precomputedGi.getStats(), giInspector.getLastDeltaE());
  }

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    giInspector.setOpen(open);
    if (open) {
      if (!panel) buildPanel();
      panel.style.display = 'block';
      syncUi();
    } else if (panel) panel.style.display = 'none';
    onVisualChange();
    return open;
  }

  return { isOpen: () => open, setOpen, toggle: () => setOpen(!open), syncUi, renderTelemetry };
}
