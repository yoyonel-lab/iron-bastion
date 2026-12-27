// @ts-check
import { UI_SCREEN_STATES, evaluateThemeContrast, validateUiPatchPayload } from '../core/uiSchema.js';
import { createUiThemeRuntime } from './uiThemeRuntime.js';

/** @type {readonly { key: string, label: string, type: 'color'|'range', min?: number, max?: number, step?: number, unit?: string }[]} */
const TOKEN_CONTROLS = Object.freeze([
  Object.freeze({ key: '--bg0', label: 'BG 0', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--bg1', label: 'BG 1', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--ink', label: 'Ink', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--mut', label: 'Muted', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--cyan', label: 'Cyan', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--cyan2', label: 'Cyan 2', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--green', label: 'Green', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--amber', label: 'Amber', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--red', label: 'Red', type: /** @type {'color'} */ ('color') }),
  Object.freeze({ key: '--hostile', label: 'Hostile', type: /** @type {'color'} */ ('color') }),
  Object.freeze({
    key: '--hud-bg-alpha',
    label: 'HUD Alpha',
    type: /** @type {'range'} */ ('range'),
    min: 0,
    max: 1,
    step: 0.01,
  }),
  Object.freeze({
    key: '--hud-blur',
    label: 'HUD Blur',
    type: /** @type {'range'} */ ('range'),
    min: 0,
    max: 20,
    step: 1,
    unit: 'px',
  }),
  Object.freeze({
    key: '--ui-panel-alpha',
    label: 'Panel Alpha',
    type: /** @type {'range'} */ ('range'),
    min: 0.1,
    max: 1,
    step: 0.01,
  }),
  Object.freeze({
    key: '--ui-scale',
    label: 'UI Scale',
    type: /** @type {'range'} */ ('range'),
    min: 0.75,
    max: 1.4,
    step: 0.01,
  }),
  Object.freeze({
    key: '--cut',
    label: 'Cut Corner',
    type: /** @type {'range'} */ ('range'),
    min: 0,
    max: 28,
    step: 1,
    unit: 'px',
  }),
]);

/** @type {readonly { key: string, label: string, min: number, max: number, step: number, unit?: string }[]} */
const HUD_CONTROLS = Object.freeze([
  Object.freeze({ key: '--hud-pad-x', label: 'Pad X', min: 4, max: 64, step: 1, unit: 'px' }),
  Object.freeze({ key: '--hud-pad-y', label: 'Pad Y', min: 4, max: 48, step: 1, unit: 'px' }),
  Object.freeze({ key: '--hud-scale', label: 'HUD Scale', min: 0.7, max: 1.4, step: 0.01 }),
  Object.freeze({ key: '--reticle-scale', label: 'Reticle Scale', min: 0.6, max: 1.6, step: 0.01 }),
  Object.freeze({ key: '--reticle-opacity', label: 'Reticle Alpha', min: 0.1, max: 1, step: 0.02 }),
  Object.freeze({ key: '--airframe-scale', label: 'Airframe Scale', min: 0.6, max: 1.5, step: 0.01 }),
  Object.freeze({ key: '--banner-top', label: 'Banner Top', min: 24, max: 200, step: 2, unit: 'px' }),
]);

const OVERLAY_CSS = `
#ib-ui-studio-overlay{position:fixed;bottom:12px;left:12px;top:auto;right:auto;width:252px;max-height:calc(100vh - 24px);z-index:9000;display:flex;flex-direction:column;background:rgba(6,13,26,0.94);color:#eaf4ff;border:1px solid rgba(140,200,255,0.34);font:11px/1.35 'Share Tech Mono',ui-monospace,monospace;box-shadow:0 12px 36px rgba(0,0,0,0.55);backdrop-filter:blur(10px);overflow:hidden}
#ib-ui-studio-overlay.is-dock-title{top:12px;right:12px;bottom:auto;left:auto}
#ib-ui-studio-overlay.is-dock-mobile{top:10px;left:50%;bottom:auto;right:auto;transform:translateX(-50%)}
#ib-ui-studio-overlay.is-collapsed .ib-us-body,#ib-ui-studio-overlay.is-collapsed .ib-us-tabs,#ib-ui-studio-overlay.is-collapsed .ib-us-foot{display:none}
.ib-us-head{display:flex;align-items:center;justify-content:space-between;padding:7px 9px;background:rgba(11,19,34,0.95);border-bottom:1px solid rgba(140,200,255,0.22)}
.ib-us-title{font-weight:700;letter-spacing:0.08em;color:#8debff;font-size:11px}
.ib-us-badge{font-size:10px;color:#3be8a8;padding:2px 5px;border:1px solid rgba(59,232,168,0.4)}
.ib-us-btn{background:rgba(18,42,66,0.75);color:#eaf4ff;border:1px solid rgba(140,200,255,0.32);padding:4px 6px;font:10px/1.2 inherit;cursor:pointer}
.ib-us-btn:hover,.ib-us-btn.is-active{border-color:#38d6ff;color:#8debff;background:rgba(56,214,255,0.18)}
.ib-us-tabs{display:grid;grid-template-columns:repeat(4,1fr);gap:2px;padding:5px;border-bottom:1px solid rgba(140,200,255,0.18)}
.ib-us-body{padding:7px 9px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;max-height:46vh}
.ib-us-row{display:grid;grid-template-columns:1fr auto auto;gap:5px;align-items:center}
.ib-us-row label{color:#b9c9db;font-size:10px}
.ib-us-row input[type=range]{width:92px}
.ib-us-row input[type=color]{width:30px;height:18px;border:1px solid rgba(140,200,255,0.3);background:transparent;padding:0}
.ib-us-val{min-width:40px;text-align:right;color:#8debff;font-size:10px}
.ib-us-grid{display:grid;grid-template-columns:1fr 1fr;gap:5px}
.ib-us-state-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:4px}
.ib-us-foot{display:grid;grid-template-columns:1fr 1fr 1fr;gap:4px;padding:7px;border-top:1px solid rgba(140,200,255,0.22);background:rgba(4,7,13,0.75)}
.ib-us-wcag-row{display:flex;justify-content:space-between;align-items:center;padding:2px 0;border-bottom:1px solid rgba(140,200,255,0.1);font-size:10px}
.ib-us-pass{color:#3be8a8}.ib-us-warn{color:#ffb020}.ib-us-fail{color:#ff4d5e}
#ib-studio-safezone-frame{position:fixed;inset:0;pointer-events:none;z-index:8900;display:none}
#ib-studio-safezone-frame.is-visible{display:block}
#ib-studio-safezone-frame.is-mobile-20-9{left:0;right:0;top:50%;bottom:auto;height:calc(100vw * 9 / 20);max-height:100vh;transform:translateY(-50%);border:3px solid #ffb020;box-shadow:0 0 0 9999px rgba(4,7,13,0.72)}
.ib-sz-box{position:absolute;border:1.5px dashed rgba(56,214,255,0.85);box-sizing:border-box}
.ib-sz-box span{position:absolute;top:2px;left:4px;font:9px/1 monospace;color:#eaf4ff;background:rgba(4,7,13,0.82);padding:1px 3px}
body.ib-studio-mobile-20-9 :is(#hud, #touch-controls){top:50%!important;bottom:auto!important;height:calc(100vw * 9 / 20)!important;max-height:100vh!important;transform:translateY(-50%)!important}
body.ib-studio-mobile-20-9::after{content:'MOBILE 20:9 SAFE FRAME';position:fixed;left:0;right:0;top:50%;height:calc(100vw * 9 / 20);max-height:100vh;transform:translateY(-50%);border:3px solid #ffb020;box-shadow:0 0 0 9999px rgba(4,7,13,0.68);pointer-events:none;z-index:8890;color:#ffb020;font:700 11px/1 'Share Tech Mono',monospace;padding:4px 10px;text-align:center;box-sizing:border-box}
`;

function el(doc, tag, attrs = {}, children = []) {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k === 'checked') node.checked = Boolean(v);
    else node.setAttribute(k, String(v));
  }
  for (const child of children) {
    if (child) node.appendChild(child);
  }
  return node;
}

function clearEl(node) {
  if (!node) return;
  if (typeof node.replaceChildren === 'function') node.replaceChildren();
  else while (node.firstChild) node.removeChild(node.firstChild);
}

function cloneObj(obj) {
  try {
    return structuredClone(obj);
  } catch {
    return JSON.parse(JSON.stringify(obj || {}));
  }
}

function parseNumeric(val, fallback) {
  const n = Number.parseFloat(String(val ?? ''));
  return Number.isFinite(n) ? n : fallback;
}

function buildHeaders(token) {
  /** @type {Record<string, string>} */
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['X-Studio-Token'] = token;
  return headers;
}

function formatStudioUrl(bridgeUrl, relPath) {
  const base = String(bridgeUrl || 'http://127.0.0.1:4174').replace(/\/+$/, '');
  return `${base}${relPath}`;
}

function encodeSnapshotCanvas(doc, hudDoc, aspectPreset) {
  const isMobile = aspectPreset === '20:9';
  const width = 1280;
  const height = isMobile ? 576 : 720;
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext?.('2d');
  if (!ctx) return { width, height, pngBase64: '' };
  ctx.clearRect(0, 0, width, height);
  const widgets = isMobile ? hudDoc.mobile_20_9 || {} : hudDoc.desktop_16_9 || {};
  const actionSafe = hudDoc.safeMargins?.actionSafe ?? 0.9;
  const titleSafe = hudDoc.safeMargins?.titleSafe ?? 0.8;
  drawSafeMarginRect(ctx, width, height, actionSafe, 'rgba(56,214,255,0.45)', 'ACTION SAFE');
  drawSafeMarginRect(ctx, width, height, titleSafe, 'rgba(255,176,32,0.45)', 'TITLE SAFE');
  for (const [id, rect] of Object.entries(widgets)) {
    if (!rect || rect.visible === false) continue;
    const x = Math.round(rect.x * width);
    const y = Math.round(rect.y * height);
    const w = Math.round(rect.w * width);
    const h = Math.round(rect.h * height);
    ctx.fillStyle = 'rgba(6, 13, 26, 0.72)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = rect.color || '#38d6ff';
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = rect.color || '#eaf4ff';
    ctx.font = 'bold 18px monospace';
    ctx.fillText(rect.label || id, x + 10, y + 26);
  }
  const dataUrl = typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
  const pngBase64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : '';
  return { width, height, pngBase64 };
}

function drawSafeMarginRect(ctx, width, height, ratio, stroke, label) {
  const mX = Math.round(((1 - ratio) / 2) * width);
  const mY = Math.round(((1 - ratio) / 2) * height);
  ctx.save?.();
  ctx.setLineDash?.([8, 6]);
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.strokeRect(mX, mY, width - mX * 2, height - mY * 2);
  ctx.fillStyle = stroke;
  ctx.font = '11px monospace';
  ctx.fillText(label, mX + 6, mY + 13);
  ctx.restore?.();
}

function toggleScreenEl(doc, id, show) {
  const node = doc?.getElementById?.(id);
  if (!node) return;
  if (id === 'hud') {
    node.classList?.toggle?.('visible', show);
    node.classList?.toggle?.('active', show);
    node.classList?.toggle?.('is-hidden', !show);
    node.setAttribute?.('aria-hidden', show ? 'false' : 'true');
    if (node.style) node.style.opacity = show ? '1' : '0';
    return;
  }
  if (id === 'boss-panel') {
    node.classList?.toggle?.('is-hidden', !show);
    node.classList?.toggle?.('active', show);
    node.setAttribute?.('aria-hidden', show ? 'false' : 'true');
    return;
  }
  node.classList?.toggle?.('active', show);
  node.classList?.toggle?.('is-hidden', !show);
  node.setAttribute?.('aria-hidden', show ? 'false' : 'true');
}

/**
 * Lazy dev-only Web Studio UI Overlay (strictly 0 `innerHTML`).
 * @param {object} [opts] Overlay options and bridge hooks.
 */
export function createStudioUiOverlay({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  api = null,
  runtime = null,
  bridgeUrl = 'http://127.0.0.1:4174',
  bridgeToken = '',
  sendPatch = null,
  initialTheme = null,
  initialHudLayout = null,
  initialScreens = null,
  initialOpen = true,
} = {}) {
  if (!doc?.createElement || !doc?.body) {
    return {
      applyRemotePatch: () => ({ ok: false }),
      setPreviewState: () => {},
      setAspectPreset: () => {},
      captureAndPushHudSnapshot: async () => ({ ok: false }),
      saveToDisk: async () => ({ ok: false }),
      rollbackDisk: async () => ({ ok: false }),
      getMetrics: () => ({ lastApplyMs: 0, patchCount: 0, previewState: 'TITLE', aspectPreset: '16:9' }),
      setOpen: () => {},
      destroy: () => {},
    };
  }

  const baseTheme = cloneObj(
    initialTheme || { schemaVersion: 1, name: 'Deep Flight', tokens: {}, highContrast: {} }
  );
  const baseHud = cloneObj(
    initialHudLayout || {
      schemaVersion: 1,
      cssVars: {},
      safeMargins: { actionSafe: 0.9, titleSafe: 0.8 },
      desktop_16_9: {},
      mobile_20_9: {},
    }
  );
  const baseScreens = cloneObj(initialScreens || { schemaVersion: 1, screens: {}, menus: {} });

  const initialTouchMode = Boolean(doc.body?.classList?.contains?.('touch-mode'));
  let theme = cloneObj(baseTheme);
  let hudLayout = cloneObj(baseHud);
  let screens = cloneObj(baseScreens);
  let liveMeasuredWidgets = null;
  let activeTab = 'TOKENS';
  let previewState = 'TITLE';
  let aspectPreset = '16:9';
  let safeZonesVisible = false;
  let simulateHc = false;
  let open = true;
  let lastApplyMs = 0;
  let patchCount = 0;
  let statusText = 'READY';

  const styleEl = el(doc, 'style', { id: 'ib-ui-studio-style', text: OVERLAY_CSS });
  doc.head?.appendChild?.(styleEl);

  const safeZoneEl = el(doc, 'div', { id: 'ib-studio-safezone-frame', 'aria-hidden': 'true' });
  doc.body.appendChild(safeZoneEl);

  const applyBadge = el(doc, 'span', { class: 'ib-us-badge', id: 'ib-us-apply-ms', text: 'Last apply: 0.0 ms' });
  const minBtn = el(doc, 'button', { class: 'ib-us-btn', type: 'button', text: '−' });
  const headEl = el(doc, 'div', { class: 'ib-us-head' }, [
    el(doc, 'span', { class: 'ib-us-title', text: 'UI STUDIO' }),
    applyBadge,
    minBtn,
  ]);

  const tabButtons = {};
  const tabsEl = el(doc, 'div', { class: 'ib-us-tabs' });
  for (const name of ['TOKENS', 'HUD', 'SCREENS', 'WCAG']) {
    const btn = el(doc, 'button', {
      class: `ib-us-btn${name === activeTab ? ' is-active' : ''}`,
      type: 'button',
      text: name,
    });
    btn.addEventListener('click', () => {
      activeTab = name;
      renderBody();
    });
    tabButtons[name] = btn;
    tabsEl.appendChild(btn);
  }

  const bodyEl = el(doc, 'div', { class: 'ib-us-body' });
  const saveBtn = el(doc, 'button', { class: 'ib-us-btn', type: 'button', text: 'Save JSON' });
  const rollbackBtn = el(doc, 'button', { class: 'ib-us-btn', type: 'button', text: 'Rollback' });
  const resetBtn = el(doc, 'button', { class: 'ib-us-btn', type: 'button', text: 'Reset' });
  const statusEl = el(doc, 'div', { class: 'ib-us-val', id: 'ib-us-status', text: statusText });
  const footEl = el(doc, 'div', { class: 'ib-us-foot' }, [saveBtn, rollbackBtn, resetBtn]);

  const rootEl = el(
    doc,
    'aside',
    {
      id: 'ib-ui-studio-overlay',
      class: 'is-dock-title',
      role: 'dialog',
      'aria-label': 'Iron Bastion UI Studio',
    },
    [headEl, tabsEl, bodyEl, footEl, statusEl]
  );
  doc.body.appendChild(rootEl);

  function syncDockClass() {
    const isMob = previewState === 'MOBILE' || aspectPreset === '20:9';
    rootEl.classList?.toggle?.('is-dock-title', !isMob && previewState === 'TITLE');
    rootEl.classList?.toggle?.('is-dock-mobile', isMob);
  }

  function setStatus(msg) {
    statusText = msg;
    statusEl.textContent = msg;
  }

  function recordApply(ms) {
    lastApplyMs = ms;
    patchCount++;
    applyBadge.textContent = `Last apply: ${ms.toFixed(1)} ms`;
  }

  function applyThemeTokenChange(key, value, emit = true) {
    theme.tokens = theme.tokens || {};
    theme.tokens[key] = value;
    const res = runtime?.applyThemeTokens?.(
      { [key]: value },
      { highContrast: theme.highContrast, forceHighContrast: simulateHc }
    );
    recordApply(res?.applyMs ?? 0);
    if (emit && typeof sendPatch === 'function') sendPatch('theme', { tokens: { [key]: value } });
    if (activeTab === 'WCAG') renderWcagTab();
  }

  function applyHudVarChange(key, value, emit = true) {
    hudLayout.cssVars = hudLayout.cssVars || {};
    hudLayout.cssVars[key] = value;
    const res = runtime?.applyHudLayout?.({ [key]: value });
    recordApply(res?.applyMs ?? 0);
    if (emit && typeof sendPatch === 'function') sendPatch('hud', { cssVars: { [key]: value }, aspectPreset });
    if (safeZonesVisible) renderSafeZones();
  }

  function renderSafeZones() {
    clearEl(safeZoneEl);
    safeZoneEl.classList?.toggle?.('is-visible', safeZonesVisible);
    safeZoneEl.classList?.toggle?.('is-mobile-20-9', aspectPreset === '20:9');
    if (!safeZonesVisible) return;
    const fallbackMap = aspectPreset === '20:9' ? hudLayout.mobile_20_9 || {} : hudLayout.desktop_16_9 || {};
    const map =
      liveMeasuredWidgets && Object.keys(liveMeasuredWidgets).length > 0 ? liveMeasuredWidgets : fallbackMap;
    for (const [id, rect] of Object.entries(map)) {
      if (!rect || rect.visible === false) continue;
      const box = el(doc, 'div', { class: 'ib-sz-box' }, [el(doc, 'span', { text: rect.label || id })]);
      box.style.left = `${rect.x * 100}%`;
      box.style.top = `${rect.y * 100}%`;
      box.style.width = `${rect.w * 100}%`;
      box.style.height = `${rect.h * 100}%`;
      box.style.borderColor = rect.color || '#38d6ff';
      safeZoneEl.appendChild(box);
    }
  }

  function renderTokensTab() {
    clearEl(bodyEl);
    for (const spec of TOKEN_CONTROLS) {
      const cur = theme.tokens?.[spec.key] ?? (spec.type === 'color' ? '#38d6ff' : '1');
      const valSpan = el(doc, 'span', { class: 'ib-us-val', text: String(cur) });
      const input =
        spec.type === 'color'
          ? el(doc, 'input', {
              type: 'color',
              value: /^#[0-9a-f]{6}$/i.test(String(cur)) ? cur : '#38d6ff',
              'data-token': spec.key,
            })
          : el(doc, 'input', {
              type: 'range',
              min: spec.min,
              max: spec.max,
              step: spec.step,
              value: parseNumeric(cur, spec.min),
              'data-token': spec.key,
            });
      input.addEventListener('input', () => {
        const nextVal = spec.unit ? `${input.value}${spec.unit}` : String(input.value);
        valSpan.textContent = nextVal;
        applyThemeTokenChange(spec.key, nextVal, true);
      });
      bodyEl.appendChild(
        el(doc, 'div', { class: 'ib-us-row' }, [el(doc, 'label', { text: spec.label }), input, valSpan])
      );
    }
  }

  function makeRangeRow(spec, cur, dataAttr, onChange) {
    const valSpan = el(doc, 'span', { class: 'ib-us-val', text: String(cur) });
    const input = el(doc, 'input', {
      type: 'range',
      min: spec.min,
      max: spec.max,
      step: spec.step,
      value: parseNumeric(cur, spec.min),
      [dataAttr]: spec.key,
    });
    input.addEventListener('input', () => {
      const nextVal = spec.unit ? `${input.value}${spec.unit}` : String(input.value);
      valSpan.textContent = nextVal;
      onChange(nextVal);
    });
    return el(doc, 'div', { class: 'ib-us-row' }, [el(doc, 'label', { text: spec.label }), input, valSpan]);
  }

  function renderHudTab() {
    clearEl(bodyEl);
    const desktopBtn = el(doc, 'button', {
      class: `ib-us-btn${aspectPreset === '16:9' ? ' is-active' : ''}`,
      type: 'button',
      text: '16:9 Desktop',
    });
    const mobileBtn = el(doc, 'button', {
      class: `ib-us-btn${aspectPreset === '20:9' ? ' is-active' : ''}`,
      type: 'button',
      text: '20:9 Mobile',
    });
    desktopBtn.addEventListener('click', () => setAspectPreset('16:9', true));
    mobileBtn.addEventListener('click', () => setAspectPreset('20:9', true));
    bodyEl.appendChild(el(doc, 'div', { class: 'ib-us-grid' }, [desktopBtn, mobileBtn]));

    for (const spec of HUD_CONTROLS) {
      const cur = hudLayout.cssVars?.[spec.key] ?? (spec.unit ? `${spec.min}${spec.unit}` : String(spec.min));
      bodyEl.appendChild(makeRangeRow(spec, cur, 'data-hud-var', (v) => applyHudVarChange(spec.key, v, true)));
    }

    const szBtn = el(doc, 'button', {
      class: `ib-us-btn${safeZonesVisible ? ' is-active' : ''}`,
      type: 'button',
      text: safeZonesVisible ? 'Hide Safe Zones' : 'Show Safe Zones',
    });
    szBtn.addEventListener('click', () => {
      safeZonesVisible = !safeZonesVisible;
      renderSafeZones();
      renderHudTab();
    });
    const pushBtn = el(doc, 'button', { class: 'ib-us-btn', type: 'button', text: 'Push HUD Snapshot → Blender' });
    pushBtn.addEventListener('click', () => {
      captureAndPushHudSnapshot().catch(() => setStatus('SNAPSHOT FAIL'));
    });
    bodyEl.appendChild(el(doc, 'div', { class: 'ib-us-grid' }, [szBtn, pushBtn]));
  }

  function renderScreensTab() {
    clearEl(bodyEl);
    const grid = el(doc, 'div', { class: 'ib-us-state-grid' });
    for (const st of UI_SCREEN_STATES) {
      const btn = el(doc, 'button', {
        class: `ib-us-btn${previewState === st ? ' is-active' : ''}`,
        type: 'button',
        'data-screen-state': st,
        text: st,
      });
      btn.addEventListener('click', () => setPreviewState(st, true));
      grid.appendChild(btn);
    }
    bodyEl.appendChild(grid);
    const meta = screens.screens?.[previewState];
    if (meta) {
      bodyEl.appendChild(
        el(doc, 'div', { class: 'ib-us-val', text: `${meta.label} — ${meta.description || ''}` })
      );
    }
  }

  function wcagTone(pair) {
    if (pair.aaa) return { badge: 'AAA', cls: 'ib-us-pass' };
    return pair.aa ? { badge: 'AA', cls: 'ib-us-warn' } : { badge: 'FAIL', cls: 'ib-us-fail' };
  }

  function renderWcagTab() {
    clearEl(bodyEl);
    const report = evaluateThemeContrast(theme, { useHighContrast: simulateHc });
    const summaryCls = report.passAAA ? 'ib-us-pass' : report.passAA ? 'ib-us-warn' : 'ib-us-fail';
    bodyEl.appendChild(
      el(doc, 'div', {
        class: `ib-us-row ${summaryCls}`,
        id: 'ib-us-wcag-summary',
        text: `Worst: ${report.worstRatio.toFixed(2)}:1 · AA ${report.passAA ? 'PASS' : 'FAIL'} · AAA ${report.passAAA ? 'PASS' : 'FAIL'}`,
      })
    );
    const hcCheck = el(doc, 'input', { type: 'checkbox', id: 'ib-us-sim-hc', checked: simulateHc });
    hcCheck.addEventListener('change', () => {
      simulateHc = Boolean(hcCheck.checked);
      runtime?.applyThemeTokens?.(theme.tokens, {
        highContrast: theme.highContrast,
        forceHighContrast: simulateHc,
      });
      renderWcagTab();
    });
    bodyEl.appendChild(
      el(doc, 'label', { class: 'ib-us-row' }, [
        hcCheck,
        el(doc, 'span', { text: 'Simulate prefers-contrast: more' }),
      ])
    );
    for (const pair of report.pairs) {
      const { badge, cls } = wcagTone(pair);
      bodyEl.appendChild(
        el(doc, 'div', { class: 'ib-us-wcag-row' }, [
          el(doc, 'span', { text: pair.label }),
          el(doc, 'span', { class: cls, text: `${pair.ratio.toFixed(2)}:1 ${badge}` }),
        ])
      );
    }
  }

  function renderBody() {
    for (const [name, btn] of Object.entries(tabButtons)) btn.classList?.toggle?.('is-active', name === activeTab);
    if (activeTab === 'TOKENS') renderTokensTab();
    else if (activeTab === 'HUD') renderHudTab();
    else if (activeTab === 'SCREENS') renderScreensTab();
    else renderWcagTab();
  }

  function setPreviewState(nextState, emit = false) {
    if (!UI_SCREEN_STATES.includes(nextState)) return;
    if (nextState !== previewState) liveMeasuredWidgets = null;
    previewState = nextState;
    const isMobile = nextState === 'MOBILE';
    doc.body.classList?.toggle?.('ib-studio-mobile-20-9', isMobile);
    doc.body.classList?.toggle?.('touch-mode', isMobile || initialTouchMode);
    toggleScreenEl(doc, 'start-screen', nextState === 'TITLE');
    toggleScreenEl(doc, 'hud', nextState === 'CORRIDOR' || nextState === 'BOSS' || isMobile);
    toggleScreenEl(doc, 'boss-panel', nextState === 'BOSS');
    toggleScreenEl(doc, 'pause-screen', nextState === 'PAUSE');
    toggleScreenEl(doc, 'settings-drawer', nextState === 'PAUSE');
    api?.setStudioPreviewState?.(nextState);
    if (isMobile) setAspectPreset('20:9', false);
    else if (aspectPreset === '20:9') setAspectPreset('16:9', false);
    syncDockClass();
    if (emit && typeof sendPatch === 'function')
      sendPatch('state', { previewState: nextState, mobileViewport: isMobile });
    if (activeTab === 'SCREENS') renderScreensTab();
  }

  function setAspectPreset(preset, emit = false) {
    if (preset !== '16:9' && preset !== '20:9') return;
    aspectPreset = preset;
    doc.body.classList?.toggle?.('ib-studio-mobile-20-9', preset === '20:9');
    syncDockClass();
    if (safeZonesVisible) renderSafeZones();
    if (emit && typeof sendPatch === 'function') sendPatch('hud', { aspectPreset });
    if (activeTab === 'HUD') renderHudTab();
  }

  function applyRemoteThemePatch(patch) {
    if (patch.tokens) Object.assign(theme.tokens, patch.tokens);
    if (patch.highContrast) Object.assign(theme.highContrast, patch.highContrast);
    const r = runtime?.applyThemeTokens?.(patch.tokens, {
      highContrast: patch.highContrast || theme.highContrast,
      forceHighContrast: simulateHc,
    });
    recordApply(r?.applyMs ?? 0);
    renderBody();
  }

  function applyRemoteHudPatch(patch) {
    if (patch.cssVars) Object.assign(hudLayout.cssVars, patch.cssVars);
    if (patch.aspectPreset) setAspectPreset(patch.aspectPreset, false);
    if (patch.widgets) liveMeasuredWidgets = { ...patch.widgets };
    const r = runtime?.applyHudLayout?.(patch.cssVars);
    recordApply(r?.applyMs ?? 0);
    renderSafeZones();
    renderBody();
  }

  function applyRemoteScreensPatch(patch) {
    if (patch.screens) {
      screens.screens = screens.screens || {};
      for (const [k, v] of Object.entries(patch.screens)) {
        screens.screens[k] = { ...(screens.screens[k] || {}), ...v };
      }
      renderBody();
    }
  }

  const REMOTE_PATCH_HANDLERS = {
    theme: applyRemoteThemePatch,
    hud: applyRemoteHudPatch,
    screens: applyRemoteScreensPatch,
    state: (patch) => setPreviewState(patch.previewState, false),
    reset: () => resetUnsaved(),
    hud_snapshot_request: (patch) => {
      captureAndPushHudSnapshot(patch.aspectPreset).catch(() => {});
    },
    hud_snapshot_ready: (patch) => {
      if (patch.measuredWidgets) {
        liveMeasuredWidgets = { ...patch.measuredWidgets };
        if (safeZonesVisible) renderSafeZones();
      }
    },
  };

  function applyRemotePatch(payload) {
    const res = validateUiPatchPayload(payload);
    if (!res.ok) return res;
    REMOTE_PATCH_HANDLERS[res.value.scope]?.(res.value);
    return { ok: true, value: res.value };
  }

  function resetUnsaved() {
    theme = cloneObj(baseTheme);
    hudLayout = cloneObj(baseHud);
    screens = cloneObj(baseScreens);
    liveMeasuredWidgets = null;
    simulateHc = false;
    runtime?.setForcedHighContrast?.(false);
    runtime?.resetOverrides?.();
    const r = runtime?.applyThemeTokens?.(theme.tokens, { highContrast: theme.highContrast });
    runtime?.applyHudLayout?.(hudLayout);
    recordApply(r?.applyMs ?? 0);
    setStatus('RESET OK');
    renderBody();
    renderSafeZones();
  }

  async function postJson(relPath, body) {
    const fetchFn = win?.fetch || globalThis.fetch;
    if (typeof fetchFn !== 'function') return { ok: false, error: 'fetch unavailable' };
    const resp = await fetchFn(formatStudioUrl(bridgeUrl, relPath), {
      method: 'POST',
      headers: buildHeaders(bridgeToken),
      body: JSON.stringify(body),
    });
    const data = await resp.json?.().catch(() => ({}));
    return { ok: Boolean(resp.ok), status: resp.status, data };
  }

  async function captureAndPushHudSnapshot(overridePreset = aspectPreset) {
    const renderRes = await postJson('/studio/ui/render', {
      theme,
      hudLayout,
      previewState,
      aspectPreset: overridePreset,
      highContrast: simulateHc,
    });
    if (renderRes.ok && renderRes.data?.bytes) {
      if (renderRes.data.measuredWidgets) {
        liveMeasuredWidgets = { ...renderRes.data.measuredWidgets };
        if (safeZonesVisible) renderSafeZones();
      }
      setStatus(`ISO HUD ${overridePreset}`);
      return renderRes;
    }
    const shot = encodeSnapshotCanvas(doc, hudLayout, overridePreset);
    const res = await postJson('/studio/ui/hud-snapshot', {
      aspectPreset: overridePreset,
      width: shot.width,
      height: shot.height,
      pngBase64: shot.pngBase64,
    });
    setStatus(res.ok ? `SNAPSHOT ${overridePreset}` : 'SNAPSHOT FAIL');
    return res;
  }

  async function saveToDisk() {
    const res = await postJson('/studio/ui/save', { theme, hudLayout, screens });
    setStatus(res.ok ? 'SAVED JSON' : 'SAVE FAIL');
    return res;
  }

  async function rollbackDisk() {
    const res = await postJson('/studio/ui/rollback', {});
    if (res.ok && res.data?.theme) {
      theme = cloneObj(res.data.theme);
      if (res.data.hudLayout) hudLayout = cloneObj(res.data.hudLayout);
      if (res.data.screens) screens = cloneObj(res.data.screens);
      simulateHc = false;
      runtime?.setForcedHighContrast?.(false);
      const r = runtime?.applyThemeTokens?.(theme.tokens, { highContrast: theme.highContrast });
      runtime?.applyHudLayout?.(hudLayout);
      recordApply(r?.applyMs ?? 0);
      renderBody();
      renderSafeZones();
      setStatus('ROLLED BACK');
    } else {
      setStatus('ROLLBACK FAIL');
    }
    return res;
  }

  function setOpen(nextOpen) {
    open = Boolean(nextOpen);
    rootEl.classList?.toggle?.('is-collapsed', !open);
    minBtn.textContent = open ? '−' : '+';
  }

  minBtn.addEventListener('click', () => setOpen(!open));
  saveBtn.addEventListener('click', () => {
    saveToDisk().catch(() => setStatus('SAVE FAIL'));
  });
  rollbackBtn.addEventListener('click', () => {
    rollbackDisk().catch(() => setStatus('ROLLBACK FAIL'));
  });
  resetBtn.addEventListener('click', resetUnsaved);

  renderBody();
  if (!initialOpen) setOpen(false);

  return {
    applyRemotePatch,
    setPreviewState,
    setAspectPreset,
    captureAndPushHudSnapshot,
    saveToDisk,
    rollbackDisk,
    getMetrics: () => ({ lastApplyMs, patchCount, previewState, aspectPreset, open }),
    setOpen,
    destroy() {
      liveMeasuredWidgets = null;
      doc.body?.classList?.remove?.('ib-studio-mobile-20-9');
      doc.body?.classList?.toggle?.('touch-mode', initialTouchMode);
      rootEl.remove?.();
      safeZoneEl.remove?.();
      styleEl.remove?.();
    },
  };
}

/**
 * Dev-only URL bootstrapper called lazily from `debugWiring.js` (stubbed noop in prod).
 * @param {{ api?: any, urlParams?: URLSearchParams|null, getBridge?: () => any }} [opts]
 */
export async function mountStudioUiOverlayFromUrl({ api, urlParams, getBridge } = {}) {
  const port = urlParams?.get?.('studioPort') || '4174';
  const bridgeToken = urlParams?.get?.('studioToken') || '';
  const bridgeUrl = `http://127.0.0.1:${port}`;
  const loadJson = async (p) => {
    try {
      const r = await fetch(p);
      return r.ok ? await r.json() : null;
    } catch {
      return null;
    }
  };
  const [initialTheme, initialHudLayout, initialScreens] = await Promise.all([
    loadJson('assets/studio/ui/theme.json'),
    loadJson('assets/studio/ui/hud_layout.json'),
    loadJson('assets/studio/ui/screens.json'),
  ]);
  const runtime = createUiThemeRuntime();
  return createStudioUiOverlay({
    api,
    runtime,
    bridgeUrl,
    bridgeToken,
    sendPatch: (scope, data) => getBridge?.()?.sendUiPatch?.(scope, data),
    initialTheme,
    initialHudLayout,
    initialScreens,
    initialOpen: urlParams?.get?.('uiStudio') === '1',
  });
}
