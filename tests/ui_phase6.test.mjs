// @ts-check
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  UI_HIGH_CONTRAST_KEYS,
  UI_SCHEMA_VERSION,
  contrastRatio,
  evaluateThemeContrast,
  isSafeCssTokenValue,
  parseCssColor,
  validateHudLayout,
  validateUiPatchPayload,
  validateUiScreens,
  validateUiTheme,
} from '../src/core/uiSchema.js';
import { compileUiTokens, loadAndValidateStudioUi } from '../scripts/compile_ui_tokens.mjs';
import { createUiThemeRuntime } from '../src/ui/uiThemeRuntime.js';
import { createStudioUiOverlay, mountStudioUiOverlayFromUrl } from '../src/ui/studioUiOverlay.js';
import {
  buildSectorBriefingEntry,
  fetchSectorCatalog,
  getSectorCatalog,
  normalizeIndexLevels,
  resetSectorCatalog,
  resolveNextSector,
  resolveSectorEntry,
  resolveSectorShortLabel,
  resolveSectorTitle,
  setSectorCatalog,
  subscribeSectorCatalog,
} from '../src/ui/sectorCatalog.js';
import { createStartScreenController, loadStartProgress } from '../src/ui/startScreen.js';
import { navigateStartGrid } from '../src/ui/menuNav.js';
import { computeMissionReport } from '../src/ui/statusStrings.js';
import { createEndScreenController } from '../src/ui/endScreen.js';
import { createReplayHistoryModal } from '../src/ui/replayHistoryModal.js';
import { CMD } from '../src/core/commandBus.js';
import { createDebugApiMounter } from '../src/app/debugWiring.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const UI_DIR = path.join(ROOT, 'assets', 'studio', 'ui');
const TOKENS_CSS = path.join(ROOT, 'styles', 'tokens.css');

function createFakeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => c && set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      const next = force === undefined ? !set.has(c) : Boolean(force);
      if (next) set.add(c);
      else set.delete(c);
      return next;
    },
    contains: (c) => set.has(c),
    toArray: () => [...set],
  };
}

function createFakeStyle() {
  const map = new Map();
  return {
    setProperty: (k, v) => map.set(k, String(v)),
    removeProperty: (k) => map.delete(k),
    getPropertyValue: (k) => map.get(k) || '',
    dump: () => Object.fromEntries(map.entries()),
  };
}

function createFakeElement(tag, doc, id = '') {
  const listeners = new Map();
  const attrs = new Map();
  const children = [];
  const style = createFakeStyle();
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: '',
    value: '',
    checked: false,
    disabled: false,
    className: '',
    textContent: '',
    dataset: {},
    style,
    children,
    classList: createFakeClassList(),
    parentElement: null,
    get firstChild() {
      return children[0] || null;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'id') {
        el.id = String(v);
        doc._byId.set(el.id, el);
      }
      if (k === 'class') {
        el.className = String(v);
        el.classList = createFakeClassList(String(v).split(/\s+/).filter(Boolean));
      }
      if (k === 'data-sector') el.dataset.sector = String(v);
      if (k === 'data-token') el.dataset.token = String(v);
      if (k === 'data-screen-state') el.dataset.screenState = String(v);
    },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    appendChild(child) {
      if (child && typeof child === 'object') {
        child.parentElement = el;
        children.push(child);
        if (child.id) doc._byId.set(child.id, child);
      }
      return child;
    },
    removeChild(child) {
      const idx = children.indexOf(child);
      if (idx !== -1) children.splice(idx, 1);
    },
    replaceChildren(...nodes) {
      children.length = 0;
      for (const n of nodes) el.appendChild(n);
    },
    remove() {
      if (el.parentElement) el.parentElement.removeChild(el);
      if (el.id) doc._byId.delete(el.id);
    },
    addEventListener(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
    click() {
      el.dispatchEvent({ type: 'click', target: el, preventDefault() {} });
    },
    focus() {
      doc.activeElement = el;
    },
    blur() {
      if (doc.activeElement === el) doc.activeElement = doc.body;
    },
    scrollIntoView() {},
    closest(sel) {
      if (sel === '.is-hidden' && el.classList.contains('is-hidden')) return el;
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const match = (n) => {
        if (!n || typeof n !== 'object' || !n.tagName) return false;
        if (sel === 'button[data-sector]')
          return n.tagName === 'BUTTON' && Boolean(n.dataset?.sector || n.getAttribute?.('data-sector'));
        if (sel === 'button') return n.tagName === 'BUTTON';
        if (sel === 'input') return n.tagName === 'INPUT';
        return n.tagName === sel.toUpperCase();
      };
      const walk = (n) => {
        for (const c of n.children || []) {
          if (match(c)) out.push(c);
          walk(c);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) {
      if (sel.startsWith('#')) return doc._byId.get(sel.slice(1)) || null;
      if (sel.startsWith('.')) {
        const cls = sel.slice(1);
        const walk = (n) => {
          for (const c of n.children || []) {
            if (c.classList?.contains(cls)) return c;
            const hit = walk(c);
            if (hit) return hit;
          }
          return null;
        };
        return walk(el);
      }
      return null;
    },
    getContext() {
      return {
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        save() {},
        restore() {},
        setLineDash() {},
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '',
      };
    },
    toDataURL() {
      return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    },
  };
  if (id) doc._byId.set(id, el);
  return el;
}

function createFakeDom({ prefersContrast = false } = {}) {
  const _byId = new Map();
  const doc = {
    _byId,
    activeElement: null,
    createElement: (tag) => createFakeElement(tag, doc),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    getElementById: (id) => _byId.get(id) || null,
    querySelector: (sel) => {
      if (sel.startsWith('.')) return doc.body.querySelector(sel);
      if (sel.startsWith('#')) return _byId.get(sel.slice(1)) || null;
      return null;
    },
    addEventListener() {},
  };
  doc.documentElement = createFakeElement('html', doc);
  doc.head = createFakeElement('head', doc);
  doc.body = createFakeElement('body', doc);
  doc.activeElement = doc.body;

  const mqListeners = new Set();
  const mq = {
    matches: prefersContrast,
    media: '(prefers-contrast: more)',
    addEventListener: (_ev, fn) => mqListeners.add(fn),
    removeEventListener: (_ev, fn) => mqListeners.delete(fn),
    setMatches(next) {
      mq.matches = Boolean(next);
      for (const fn of mqListeners) fn({ matches: mq.matches });
    },
  };
  const win = {
    matchMedia: () => mq,
    addEventListener() {},
    fetch: null,
  };
  return { doc, win, mq };
}

test('uiSchema validates SSOT docs, rejects CSS injections, and computes exact WCAG 2.1 contrast', () => {
  const theme = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'theme.json'), 'utf8'));
  const hud = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'hud_layout.json'), 'utf8'));
  const screens = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'screens.json'), 'utf8'));

  assert.equal(validateUiTheme(theme).ok, true);
  assert.equal(validateHudLayout(hud).ok, true);
  assert.equal(validateUiScreens(screens).ok, true);

  assert.equal(isSafeCssTokenValue('--cyan', '#38d6ff'), true);
  assert.equal(isSafeCssTokenValue('--hud-bg-alpha', '0.45'), true);
  assert.equal(isSafeCssTokenValue('--cyan', 'red; background:url(x)'), false);
  assert.equal(isSafeCssTokenValue('--cyan', 'url(javascript:alert(1))'), false);
  assert.equal(isSafeCssTokenValue('--cyan', '#fff } body { color: red'), false);
  assert.equal(isSafeCssTokenValue('--unknown-var', '#fff'), false);
  assert.equal(isSafeCssTokenValue('--cut', '1'.repeat(185)), false);

  const black = parseCssColor('#000000');
  const white = parseCssColor('#ffffff');
  assert.equal(Math.round(contrastRatio(white, black) * 100) / 100, 21);

  const wcag = evaluateThemeContrast(theme);
  assert.equal(wcag.passAA, true);
  assert.ok(wcag.worstRatio >= 4.5);

  const badTheme = {
    schemaVersion: UI_SCHEMA_VERSION,
    tokens: { ...theme.tokens, '--cyan': '#111111; color:red' },
  };
  assert.equal(validateUiTheme(badTheme).ok, false);

  assert.equal(validateUiPatchPayload({ scope: 'theme', tokens: { '--cyan': '#00ffcc' } }).ok, true);
  assert.equal(validateUiPatchPayload({ scope: 'theme', tokens: { '--cyan': 'url(x)' } }).ok, false);
  assert.equal(
    validateUiPatchPayload({ scope: 'hud', aspectPreset: '20:9', cssVars: { '--hud-pad-x': '24px' } }).ok,
    true
  );
  assert.equal(validateUiPatchPayload({ scope: 'state', previewState: 'BOSS', mobileViewport: false }).ok, true);
  assert.equal(validateUiPatchPayload({ scope: 'state', previewState: 'BOGUS' }).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'hud_snapshot_request', aspectPreset: '20:9' }).ok, true);
  assert.equal(
    validateUiPatchPayload({
      scope: 'hud_snapshot_ready',
      relPath: '.cache/studio/live/hud_snapshot.png',
      url: '/live/hud_snapshot.png',
      width: 1280,
      height: 720,
    }).ok,
    true
  );
  assert.equal(
    validateUiPatchPayload({ scope: 'hud_snapshot_ready', relPath: '../evil.png', width: 1280, height: 720 }).ok,
    false
  );
  assert.equal(validateUiPatchPayload({ scope: 'reset', targetScope: 'theme' }).ok, true);
  // Test JSON.parse("__proto__") own property (object literal __proto__ mutates prototype instead)
  const protoHud = JSON.parse(
    `{"schemaVersion":1,"cssVars":{},"desktop_16_9":{"__proto__":{"x":0,"y":0,"w":0.1,"h":0.1}},"mobile_20_9":{}}`
  );
  assert.equal(validateHudLayout(protoHud).ok, false);

  const rawScreens = JSON.parse(
    '{"schemaVersion":1,"screens":{"TITLE":{"label":"Start","extra":1}},"__proto__":{"polluted":true},"evil":123,"menus":{"start":{"title":"OK"},"__proto__":{"bad":1}}}'
  );
  const cleanScreensRes = validateUiScreens(rawScreens);
  assert.equal(cleanScreensRes.ok, true);
  assert.equal(Object.hasOwn(cleanScreensRes.value, 'evil'), false);
  assert.equal(Object.hasOwn(cleanScreensRes.value, '__proto__'), false);
  assert.equal(Object.hasOwn(cleanScreensRes.value.menus, '__proto__'), false);
  assert.equal(Object.hasOwn(cleanScreensRes.value.screens.TITLE, 'extra'), false);
  assert.equal(cleanScreensRes.value.screens.TITLE.label, 'Start');
  assert.equal(cleanScreensRes.value.menus.start.title, 'OK');
});

test('compile_ui_tokens.mjs generates deterministic tokens.css matching --check and prefers-contrast', () => {
  const loaded = loadAndValidateStudioUi(UI_DIR);
  assert.equal(loaded.wcag.passAA, true);
  const checkRes = compileUiTokens({ uiDir: UI_DIR, outCssPath: TOKENS_CSS, check: true });
  assert.equal(checkRes.ok, true);
  const css = fs.readFileSync(TOKENS_CSS, 'utf8');
  assert.match(css, /@media \(prefers-contrast: more\)/);
  assert.match(css, /--hud-pad-x:\s*20px;/);
  assert.match(css, /--reticle-opacity:\s*1;/);
  assert.match(css, new RegExp(`theme=${checkRes.hashes.theme}`));
});

test('uiThemeRuntime applies live tokens <20ms and protects prefers-contrast: more', () => {
  const { doc, win, mq } = createFakeDom({ prefersContrast: false });
  const rt = createUiThemeRuntime({ doc, win });

  const r1 = rt.applyThemeTokens({ '--cyan': '#00e5ff', '--hud-bg-alpha': '0.20', '--mut': '#99aabb' });
  assert.equal(r1.applied, 3);
  assert.equal(r1.skippedHighContrast, 0);
  assert.ok(r1.applyMs < 20);
  assert.equal(doc.documentElement.style.getPropertyValue('--hud-bg-alpha'), '0.20');

  mq.setMatches(true);
  assert.equal(rt.isHighContrastActive(), true);
  assert.equal(doc.documentElement.style.getPropertyValue('--hud-bg-alpha'), '');
  assert.equal(doc.documentElement.style.getPropertyValue('--cyan'), '#00e5ff');

  const r2 = rt.applyThemeTokens(
    { '--hud-bg-alpha': '0.05', '--mut': '#556677' },
    { highContrast: { '--mut': '#ffffff' } }
  );
  assert.equal(doc.documentElement.style.getPropertyValue('--hud-bg-alpha'), '');
  assert.equal(doc.documentElement.style.getPropertyValue('--mut'), '#ffffff');
  assert.ok(r2.skippedHighContrast >= 1);
  assert.ok(UI_HIGH_CONTRAST_KEYS.includes('--hud-bg-alpha'));

  rt.resetOverrides();
  assert.deepEqual(rt.getAppliedTokens(), {});
  rt.destroy();
});

test('studioUiOverlay mounts without innerHTML, updates tokens/WCAG/states, and calls save/rollback with token', async () => {
  const { doc, win } = createFakeDom({ prefersContrast: false });
  for (const id of ['start-screen', 'hud', 'boss-panel', 'settings-drawer']) {
    doc.body.appendChild(createFakeElement('div', doc, id));
  }
  const theme = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'theme.json'), 'utf8'));
  const hud = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'hud_layout.json'), 'utf8'));
  const screens = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'screens.json'), 'utf8'));

  const calls = [];
  win.fetch = async (url, opts) => {
    calls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
    if (url.endsWith('/studio/ui/rollback')) {
      return { ok: true, status: 200, json: async () => ({ theme, hudLayout: hud, screens }) };
    }
    return { ok: true, status: 200, json: async () => ({ ok: true }) };
  };

  const sentPatches = [];
  const runtime = createUiThemeRuntime({ doc, win });
  const overlay = createStudioUiOverlay({
    doc,
    win,
    runtime,
    bridgeUrl: 'http://127.0.0.1:4177',
    bridgeToken: 'tok-secret-123',
    sendPatch: (scope, payload) => sentPatches.push({ scope, payload }),
    initialTheme: theme,
    initialHudLayout: hud,
    initialScreens: screens,
  });

  const src = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'studioUiOverlay.js'), 'utf8');
  assert.equal(/\.innerHTML\s*=/.test(src), false);
  assert.ok(doc.getElementById('ib-ui-studio-overlay'));

  const patchRes = overlay.applyRemotePatch({ scope: 'theme', tokens: { '--cyan': '#55ffdd' } });
  assert.equal(patchRes.ok, true);
  assert.equal(doc.documentElement.style.getPropertyValue('--cyan'), '#55ffdd');
  assert.ok(overlay.getMetrics().lastApplyMs < 20);

  overlay.setPreviewState('BOSS');
  assert.equal(doc.getElementById('boss-panel').classList.contains('active'), true);
  assert.equal(doc.getElementById('hud').classList.contains('active'), true);

  overlay.setPreviewState('MOBILE');
  assert.equal(doc.body.classList.contains('ib-studio-mobile-20-9'), true);

  overlay.setAspectPreset('20:9');
  const snapRes = await overlay.captureAndPushHudSnapshot();
  assert.equal(snapRes.ok, true);

  const saveRes = await overlay.saveToDisk();
  assert.equal(saveRes.ok, true);
  const rbRes = await overlay.rollbackDisk();
  assert.equal(rbRes.ok, true);
  assert.equal(doc.documentElement.style.getPropertyValue('--cyan'), '#38d6ff');

  assert.equal(calls.length, 4);
  for (const c of calls) assert.equal(c.headers['X-Studio-Token'], 'tok-secret-123');
  assert.ok(calls[0].url.endsWith('/studio/ui/render'));
  assert.ok(calls[1].url.endsWith('/studio/ui/hud-snapshot'));
  assert.ok(calls[2].url.endsWith('/studio/ui/save'));
  assert.ok(calls[3].url.endsWith('/studio/ui/rollback'));

  overlay.destroy();
  runtime.destroy();
  assert.equal(doc.getElementById('ib-ui-studio-overlay'), null);
});

test('S4+ dynamic discovery renders card, navigates via ArrowRight, launches S4, chains S3→S4, and labels replays', async () => {
  resetSectorCatalog();
  assert.equal(resolveNextSector(3), null);

  const indexDoc = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'assets', 'studio', 'levels', 'index.json'), 'utf8')
  );
  const normalized = normalizeIndexLevels(indexDoc);
  setSectorCatalog(normalized);

  assert.deepEqual(resolveNextSector(3), { level: 4, label: 'NEXT : SECTOR 04' });
  assert.equal(resolveSectorShortLabel(4), 'SEC-04 · BISHOP CANYON FORK');

  const { doc, win } = createFakeDom();
  const row = createFakeElement('div', doc);
  row.classList.add('missions-row');
  doc.body.appendChild(row);
  for (const lvl of [1, 2, 3]) {
    const b = createFakeElement('button', doc, `btn-start-level${lvl}`);
    b.setAttribute('data-sector', String(lvl));
    row.appendChild(b);
  }
  doc.body.appendChild(createFakeElement('h2', doc, 'brief-title'));
  doc.body.appendChild(createFakeElement('div', doc, 'brief-eyebrow'));
  doc.body.appendChild(createFakeElement('p', doc, 'brief-desc'));
  doc.body.appendChild(createFakeElement('div', doc, 'end-screen'));
  doc.body.appendChild(createFakeElement('button', doc, 'btn-next-sector'));

  const dispatched = [];
  const commandBus = {
    hasHandler: () => true,
    dispatch: (cmd, payload) => dispatched.push({ cmd, payload }),
  };
  const ctl = createStartScreenController({
    doc,
    win,
    nav: { language: 'en-US' },
    storage: { getItem: () => null, setItem() {} },
    commandBus,
  });

  const s4Btn = doc.getElementById('btn-start-level4');
  assert.ok(s4Btn, 'S4 button should be dynamically created');
  assert.equal(s4Btn.dataset.sector, '4');
  assert.equal(s4Btn.children.find((c) => c.className === 'tag')?.textContent, 'SECTOR 04');
  assert.equal(buildSectorBriefingEntry({ id: 4, title: 'STUDIO GAUNTLET', biome: 'canyon' }).key, '');

  doc.getElementById('btn-start-level3').focus();
  const next = navigateStartGrid(doc, 'ArrowRight');
  assert.equal(next?.id, 'btn-start-level4');
  ctl.activateGamepad();
  assert.deepEqual(dispatched[0], { cmd: CMD.MISSION_START, payload: { startLevel: 4 } });

  const s3Win = computeMissionReport({ victory: true, level: 3, score: 15000 });
  assert.deepEqual(s3Win.nextSector, { level: 4, label: 'NEXT : SECTOR 04' });
  const endCtl = createEndScreenController({ doc, storage: { getItem: () => null } });
  endCtl.show({ victory: true, showRetry: false, report: s3Win });
  assert.equal(doc.getElementById('btn-next-sector').dataset.nextLevel, '4');

  const listEl = createFakeElement('div', doc, 'my-replays-list');
  const modalEl = createFakeElement('div', doc, 'my-replays-modal');
  doc.body.appendChild(modalEl);
  modalEl.appendChild(listEl);
  const repModal = createReplayHistoryModal({
    doc,
    listReplays: async () => ({
      ok: true,
      replays: [{ id: 9, run_id: 'r9', sector_id: 4, outcome: 'VICTORY', score: 9000, duration_ms: 42000 }],
      pending: [],
    }),
  });
  await repModal.refresh();
  const collectText = (node) =>
    node ? `${node.textContent || ''} ${(node.children || []).map(collectText).join(' ')}` : '';
  assert.match(collectText(listEl), /SEC-04 · BISHOP CANYON FORK/);

  // Regression: persisted S4 progress survives loadStartProgress BEFORE fetchSectorCatalog resolves
  resetSectorCatalog();
  const s4Storage = {
    data: {
      iron_bastion_progress_v1: JSON.stringify({
        lastRun: { outcome: 'victory', level: 4, score: 42000 },
        clearedSectors: [1, 2, 3, 4],
      }),
    },
    getItem(k) {
      return this.data[k] ?? null;
    },
    setItem(k, v) {
      this.data[k] = v;
    },
  };
  const loadedBeforeFetch = loadStartProgress(s4Storage);
  assert.deepEqual(loadedBeforeFetch.clearedSectors, [1, 2, 3, 4]);
  assert.equal(loadedBeforeFetch.lastRun?.level, 4);

  // Regression: initialOpen:false stays open after user expands & remote patch arrives, and exiting MOBILE resets aspect to 16:9
  const { doc: ovDoc } = createFakeDom();
  for (const id of ['start-screen', 'hud', 'boss-panel', 'pause-screen']) {
    ovDoc.body.appendChild(createFakeElement('div', ovDoc, id));
  }
  const rt2 = createUiThemeRuntime({ doc: ovDoc, win: { matchMedia: () => ({ matches: false }) } });
  const ov2 = createStudioUiOverlay({
    doc: ovDoc,
    win: { fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }) },
    runtime: rt2,
    initialOpen: false,
  });
  assert.equal(ov2.getMetrics().open, false);
  ov2.setOpen(true);
  ov2.applyRemotePatch({ scope: 'theme', tokens: { '--cyan': '#38d6ff' } });
  assert.equal(ov2.getMetrics().open, true);
  ov2.setPreviewState('MOBILE');
  assert.equal(ov2.getMetrics().aspectPreset, '20:9');
  ov2.setPreviewState('CORRIDOR');
  assert.equal(ov2.getMetrics().aspectPreset, '16:9');
  ov2.destroy();

  // Regression: HC-only keys removed when prefers-contrast flips true -> false
  const { doc: hcDoc } = createFakeDom();
  let hcCb = null;
  const hcMq = { matches: true, addEventListener: (_e, fn) => (hcCb = fn), removeEventListener: () => {} };
  const rtHc = createUiThemeRuntime({ doc: hcDoc, win: { matchMedia: () => hcMq } });
  rtHc.applyThemeTokens({ '--cyan': '#38d6ff' }, { highContrast: { '--dim': '#ffffff' } });
  assert.equal(hcDoc.documentElement.style.getPropertyValue('--dim'), '#ffffff');
  hcMq.matches = false;
  hcCb?.();
  assert.equal(hcDoc.documentElement.style.getPropertyValue('--dim'), '');
  rtHc.destroy();

  ctl.destroy();
  resetSectorCatalog();
});

test('Phase 6 branch coverage: uiSchema, sectorCatalog, uiThemeRuntime, and studioUiOverlay interactive tabs', async () => {
  // 1. uiSchema edge branches (colors, validators, screens/hud/reset patches)
  assert.ok(parseCssColor('#3af'));
  assert.ok(parseCssColor('rgb(10, 20, 30)'));
  assert.ok(parseCssColor('rgba(10, 20, 30, 0.5)'));
  assert.equal(parseCssColor('not-a-color'), null);
  assert.equal(parseCssColor(''), null);
  assert.equal(isSafeCssTokenValue('--unknown-key', '#fff'), false);
  assert.equal(isSafeCssTokenValue('--cyan', 123), false);
  assert.equal(isSafeCssTokenValue('--cyan', 'x'.repeat(190)), false);
  assert.equal(validateUiTheme(null).ok, false);
  assert.equal(validateUiTheme({ schemaVersion: 2, tokens: {}, highContrast: {} }).ok, false);
  assert.equal(validateUiTheme({ schemaVersion: 1, tokens: null, highContrast: null }).ok, false);
  assert.equal(validateHudLayout(null).ok, false);
  assert.equal(validateHudLayout({ schemaVersion: 2 }).ok, false);
  assert.equal(
    validateHudLayout({
      schemaVersion: 1,
      cssVars: { '--hud-pad-x': 'bad' },
      safeMargins: { actionSafe: 2, titleSafe: 0 },
      desktop_16_9: { bad: { x: -1, y: 0, w: 0, h: 0 } },
      mobile_20_9: null,
    }).ok,
    false
  );
  assert.equal(validateUiScreens(null).ok, false);
  assert.equal(validateUiScreens({ schemaVersion: 2, screens: { BAD: {} }, menus: [] }).ok, false);
  assert.equal(validateUiPatchPayload(null).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'unknown' }).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'hud', aspectPreset: '4:3' }).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'hud_snapshot_request', aspectPreset: '4:3' }).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'screens', screens: null }).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'screens', screens: { BAD: {} } }).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'screens', screens: { TITLE: { label: 123 } } }).ok, false);
  assert.equal(
    validateUiPatchPayload({ scope: 'screens', screens: { TITLE: { description: 'x'.repeat(200) } } }).ok,
    false
  );
  assert.equal(
    validateUiPatchPayload({ scope: 'screens', screens: { TITLE: { label: 'Title', description: 'Desc' } } }).ok,
    true
  );
  assert.equal(validateUiPatchPayload({ scope: 'reset', targetScope: 'nope' }).ok, false);
  assert.equal(validateUiPatchPayload({ scope: 'reset' }).ok, true);

  // 2. sectorCatalog edge branches (fetch ok/fail/offline, invalid rows, subscribe, helpers)
  assert.equal(normalizeIndexLevels(null).length, 3);
  const norm = normalizeIndexLevels({
    levels: [
      { id: 0, name: 'BAD' },
      { id: 1, builtin: true },
      { id: 5, name: 'ORBITAL RING', biome: 'unknown_biome', bossArchetype: 'custom_boss' },
    ],
  });
  assert.equal(norm.length, 4);
  const events = [];
  const unsub = subscribeSectorCatalog((e) => events.push(e.length));
  const noopUnsub = subscribeSectorCatalog(null);
  noopUnsub();
  await fetchSectorCatalog({ fetchImpl: null });
  await fetchSectorCatalog({ fetchImpl: async () => ({ ok: false }) });
  await fetchSectorCatalog({
    fetchImpl: async () => {
      throw new Error('offline');
    },
  });
  await fetchSectorCatalog({
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        levels: [{ id: 4, name: 'SECTOR 04 // NOVA', biome: 'ocean', bossArchetype: 'iron_bastion' }],
      }),
    }),
  });
  assert.ok(events.length >= 1);
  assert.equal(resolveSectorTitle(4), 'NOVA');
  assert.equal(resolveSectorTitle(99), 'SECTOR 99');
  assert.equal(resolveSectorShortLabel(99), 'SEC-99');
  assert.equal(resolveSectorEntry(4)?.id, 4);
  assert.equal(resolveNextSector(1)?.level, 2);
  assert.equal(resolveNextSector(2)?.level, 3);
  assert.equal(resolveNextSector(3)?.level, 4);
  assert.equal(resolveNextSector(4), null);
  const protoCatalog = normalizeIndexLevels({
    levels: [{ id: 4, name: 'PROTO TEST', biome: '__proto__', bossArchetype: 'constructor' }],
  });
  const protoEntry = protoCatalog.find((e) => e.id === 4);
  assert.equal(protoEntry?.bossName, 'CONSTRUCTOR');
  assert.equal(protoEntry?.previewSrc, 'assets/previews/sector-02-canyon.webp');
  assert.equal(protoEntry?.diff, 3);
  assert.equal(buildSectorBriefingEntry({ id: 10, title: 'TEN', biome: 'custom' }).key, '');
  assert.ok(getSectorCatalog().length >= 4);
  unsub();
  resetSectorCatalog();

  // 3. uiThemeRuntime edge branches (null doc, invalid hud vars, forced HC toggle, legacy mq listener)
  const nullRt = createUiThemeRuntime({ doc: null, win: null });
  assert.equal(nullRt.applyThemeTokens({ '--cyan': '#38d6ff' }).applied, 0);
  assert.equal(nullRt.applyHudLayout(null).applied, 0);
  nullRt.resetOverrides();
  nullRt.destroy();

  const { doc: rtDoc } = createFakeDom();
  let legacyCb = null;
  const legacyMq = { matches: false, addListener: (fn) => (legacyCb = fn), removeListener: () => {} };
  const rt = createUiThemeRuntime({ doc: rtDoc, win: { matchMedia: () => legacyMq } });
  rt.applyThemeTokens({ '--cyan': '#38d6ff', '--hud-bg-alpha': '0.3', '--bad': 'url(x)' });
  rt.applyHudLayout({ cssVars: { '--hud-pad-x': '20px', '--bad': '1px' } });
  rt.setForcedHighContrast(true);
  assert.equal(rt.isHighContrastActive(), true);
  assert.equal(rtDoc.documentElement.style.getPropertyValue('--hud-bg-alpha'), '');
  legacyMq.matches = false;
  legacyCb?.();
  rt.setForcedHighContrast(false);
  assert.ok(rt.getAppliedTokens()['--cyan']);
  rt.resetOverrides();
  rt.destroy();

  // 4. studioUiOverlay full UI tabs, sliders, buttons, remote patches & null-doc fallback
  const noopOv = createStudioUiOverlay({ doc: null, win: null });
  assert.equal(noopOv.applyRemotePatch({ scope: 'theme' }).ok, false);
  assert.equal((await noopOv.captureAndPushHudSnapshot()).ok, false);
  assert.equal((await noopOv.saveToDisk()).ok, false);
  assert.equal((await noopOv.rollbackDisk()).ok, false);
  noopOv.setPreviewState('TITLE');
  noopOv.setAspectPreset('16:9');
  noopOv.setOpen(false);
  noopOv.destroy();

  const { doc, win } = createFakeDom();
  for (const id of ['start-screen', 'hud', 'boss-panel', 'pause-screen', 'settings-drawer']) {
    doc.body.appendChild(createFakeElement('div', doc, id));
  }
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const node = origCreate(tag);
    if (tag === 'canvas') {
      node.getContext = () => ({
        clearRect() {},
        fillRect() {},
        strokeRect() {},
        fillText() {},
        save() {},
        restore() {},
        setLineDash() {},
      });
      node.toDataURL = () => 'data:image/png;base64,AAAA';
    }
    return node;
  };
  const theme = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'theme.json'), 'utf8'));
  const hud = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'hud_layout.json'), 'utf8'));
  const screens = JSON.parse(fs.readFileSync(path.join(UI_DIR, 'screens.json'), 'utf8'));
  const rtFull = createUiThemeRuntime({ doc, win: { matchMedia: () => ({ matches: false }) } });
  const sent = [];
  const ov = createStudioUiOverlay({
    doc,
    win: {
      ...win,
      fetch: async (url) => ({
        ok: true,
        status: 200,
        json: async () => (String(url).includes('rollback') ? { theme, hudLayout: hud, screens } : { ok: true }),
      }),
    },
    runtime: rtFull,
    bridgeToken: 'tok',
    sendPatch: (s, p) => sent.push({ s, p }),
    initialTheme: theme,
    initialHudLayout: hud,
    initialScreens: screens,
  });

  const walk = (n, fn) => {
    if (!n) return;
    fn(n);
    for (const c of n.children || []) walk(c, fn);
  };
  const findBtns = (root) => {
    const out = [];
    walk(root, (n) => n.tagName === 'BUTTON' && out.push(n));
    return out;
  };
  const findInputs = (root) => {
    const out = [];
    walk(root, (n) => n.tagName === 'INPUT' && out.push(n));
    return out;
  };
  const overlayEl = doc.getElementById('ib-ui-studio-overlay');

  // TOKENS tab inputs
  for (const inp of findInputs(overlayEl)) {
    inp.value = inp.type === 'color' ? '#52e5ff' : '0.8';
    inp.dispatchEvent({ type: 'input', target: inp });
  }
  // Click HUD tab, interact with sliders + aspect + Safe Zones + Push Snapshot
  findBtns(overlayEl)
    .find((b) => b.textContent === 'HUD')
    ?.click();
  for (const inp of findInputs(overlayEl)) {
    inp.value = '12';
    inp.dispatchEvent({ type: 'input', target: inp });
  }
  findBtns(overlayEl)
    .find((b) => b.textContent === '20:9 Mobile')
    ?.click();
  findBtns(overlayEl)
    .find((b) => b.textContent.includes('Safe Zones'))
    ?.click();
  findBtns(overlayEl)
    .find((b) => b.textContent.includes('Push HUD'))
    ?.click();

  // Click SCREENS tab & switch state
  findBtns(overlayEl)
    .find((b) => b.textContent === 'SCREENS')
    ?.click();
  findBtns(overlayEl)
    .find((b) => b.textContent === 'PAUSE')
    ?.click();

  // Click WCAG tab & toggle prefers-contrast checkbox
  findBtns(overlayEl)
    .find((b) => b.textContent === 'WCAG')
    ?.click();
  const hcInput = findInputs(overlayEl).find((i) => i.id === 'ib-us-sim-hc');
  if (hcInput) {
    hcInput.checked = true;
    hcInput.dispatchEvent({ type: 'change', target: hcInput });
  }

  // Remote patches: hud widgets, screens, reset, hud_snapshot_request, invalid
  assert.equal(ov.applyRemotePatch({ scope: 'bad' }).ok, false);
  assert.equal(
    ov.applyRemotePatch({
      scope: 'hud',
      aspectPreset: '16:9',
      cssVars: { '--hud-pad-x': '18px' },
      widgets: { vitals: { x: 0.02, y: 0.02, w: 0.2, h: 0.12 } },
    }).ok,
    true
  );
  assert.equal(ov.applyRemotePatch({ scope: 'screens', screens: { TITLE: { label: 'New Title' } } }).ok, true);
  assert.equal(ov.applyRemotePatch({ scope: 'hud_snapshot_request', aspectPreset: '16:9' }).ok, true);
  assert.equal(ov.applyRemotePatch({ scope: 'reset', targetScope: 'all' }).ok, true);

  // Footer buttons: Save, Rollback, Reset, Minimize
  findBtns(overlayEl)
    .find((b) => b.textContent === 'Save JSON')
    ?.click();
  findBtns(overlayEl)
    .find((b) => b.textContent === 'Rollback')
    ?.click();
  findBtns(overlayEl)
    .find((b) => b.textContent === 'Reset')
    ?.click();
  findBtns(overlayEl)
    .find((b) => b.textContent === '−')
    ?.click();
  assert.equal(ov.getMetrics().open, false);
  // Branch coverage: invalid state/aspect, failing WCAG pair, failing fetch, no-fetch, throwing fetch
  ov.setPreviewState('INVALID_STATE');
  ov.setAspectPreset('4:3');
  ov.applyRemotePatch({ scope: 'theme', tokens: { '--ink': '#060b14', '--mut': '#5c7288' } });
  findBtns(overlayEl)
    .find((b) => b.textContent === 'WCAG')
    ?.click();
  ov.destroy();

  const ovErr = createStudioUiOverlay({
    doc,
    win: {
      ...win,
      fetch: async () => ({
        ok: false,
        status: 500,
        json: async () => {
          throw new Error('bad');
        },
      }),
    },
    runtime: rtFull,
    bridgeUrl: '',
    initialTheme: null,
    initialHudLayout: null,
    initialScreens: null,
  });
  assert.equal((await ovErr.saveToDisk()).ok, false);
  assert.equal((await ovErr.rollbackDisk()).ok, false);
  assert.equal((await ovErr.captureAndPushHudSnapshot()).ok, false);
  ovErr.destroy();

  const ovNoFetch = createStudioUiOverlay({ doc, win: {} });
  const prevFetch = globalThis.fetch;
  globalThis.fetch = undefined;
  try {
    assert.equal((await ovNoFetch.saveToDisk()).ok, false);
  } finally {
    globalThis.fetch = prevFetch;
  }
  ovNoFetch.destroy();

  // mountStudioUiOverlayFromUrl smoke (ok + throw)
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  try {
    const mounted = await mountStudioUiOverlayFromUrl({
      api: null,
      urlParams: new URLSearchParams('studio=1&uiStudio=1'),
      getBridge: () => ({ sendUiPatch() {} }),
    });
    assert.ok(mounted);
    mounted.destroy();
    globalThis.fetch = async () => {
      throw new Error('net');
    };
    const m2 = await mountStudioUiOverlayFromUrl();
    assert.ok(m2);
    m2.destroy();
  } finally {
    globalThis.fetch = origFetch;
  }

  // debugWiring lazy uiStudio=1 mount & getter
  const prevWin = globalThis.window;
  const fakeWin = { location: { hostname: '127.0.0.1', protocol: 'http:' } };
  globalThis.window = /** @type {any} */ (fakeWin);
  globalThis.fetch = async () => ({ ok: false });
  let mountedCfg = null;
  try {
    const mounter = createDebugApiMounter({
      refs: {
        dbg: { refs: {} },
        ensureReplayRecorder: async () => null,
        telemetry: { ensureLoaded: async () => null },
      },
      gfx: {},
      world: {},
      replayCloud: { ensureLoaded: async () => null },
      audio: {},
      outboxConsumer: { flush() {} },
      splash: { dismissImmediate() {}, mark() {} },
      urlParams: new URLSearchParams('studio=1&uiStudio=1'),
      debugApiMod: Promise.resolve({
        createDebugApi: (cfg) => {
          mountedCfg = cfg;
          return { cfg };
        },
      }),
    });
    await mounter();
    await new Promise((r) => setImmediate(r));
    assert.equal(typeof mountedCfg?.getStudioUiOverlay, 'function');
    mountedCfg.getStudioUiOverlay();
  } finally {
    mountedCfg?.getStudioBridge?.()?.dispose?.();
    mountedCfg?.getStudioUiOverlay?.()?.destroy?.();
    globalThis.window = prevWin;
    globalThis.fetch = origFetch;
  }
});
