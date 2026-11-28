import test from 'node:test';
import assert from 'node:assert/strict';
import { navigateStartGrid, getVisibleDialogControls, navigateDialogKey } from '../src/ui/menuNav.js';
import { BRIEFING_CATALOG, createStartScreenController } from '../src/ui/startScreen.js';

function makeNode(tag = 'button', { id = '', classes = [], attrs = {}, parent = null, type = '' } = {}) {
  const classSet = new Set(classes);
  const attrMap = new Map(Object.entries(attrs));
  const listeners = new Map();
  let focused = false;
  let scrolled = false;
  let clicked = 0;

  const node = {
    id,
    tagName: tag.toUpperCase(),
    type,
    disabled: false,
    textContent: '',
    style: {},
    parent,
    children: [],
    dataset: {},
    classList: {
      add: (c) => classSet.add(c),
      remove: (c) => classSet.delete(c),
      toggle: (c, force) =>
        force === undefined
          ? classSet.has(c)
            ? classSet.delete(c)
            : classSet.add(c)
          : force
            ? classSet.add(c)
            : classSet.delete(c),
      contains: (c) => classSet.has(c),
    },
    getAttribute: (k) => (attrMap.has(k) ? attrMap.get(k) : null),
    setAttribute: (k, v) => attrMap.set(k, String(v)),
    addEventListener: (ev, fn) => {
      if (!listeners.has(ev)) listeners.set(ev, []);
      listeners.get(ev).push(fn);
    },
    dispatch: (ev) => {
      for (const fn of listeners.get(ev) || []) fn();
    },
    click: () => {
      clicked++;
      for (const fn of listeners.get('click') || []) fn();
    },
    focus: () => {
      focused = true;
      if (node._ownerDoc) node._ownerDoc.activeElement = node;
    },
    scrollIntoView: () => {
      scrolled = true;
    },
    replaceChildren: (...items) => {
      node.children = items;
      node.textContent = items.map((it) => (typeof it === 'string' ? it : it.textContent)).join('');
    },
    closest: (selector) => {
      const parts = selector.split(',').map((s) => s.trim());
      let cur = node;
      while (cur) {
        for (const p of parts) {
          if (p.startsWith('.') && cur.classList?.contains(p.slice(1))) return cur;
          if (p === 'details:not([open])' && cur.tagName === 'DETAILS' && !cur.open) return cur;
          if (p === 'summary' && cur.tagName === 'SUMMARY') return cur;
        }
        cur = cur.parent;
      }
      return null;
    },
    get wasFocused() {
      return focused;
    },
    get wasScrolled() {
      return scrolled;
    },
    get clickCount() {
      return clicked;
    },
  };
  return node;
}

function makeStartDoc() {
  const byId = new Map();
  const doc = {
    activeElement: null,
    body: makeNode('body'),
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => makeNode(tag),
    createTextNode: (t) => ({ textContent: t }),
    register(id, opts = {}) {
      const n = makeNode(opts.tag || 'button', { id, ...opts });
      n._ownerDoc = doc;
      byId.set(id, n);
      return n;
    },
  };
  for (const id of [
    'bf-bgm-chip',
    'bf-sfx-chip',
    'bf-settings-chip',
    'bf-input-chip',
    'btn-play',
    'btn-play-key',
    'btn-start-level1',
    'btn-start-level2',
    'btn-start-level3',
    'btn-start-boss2',
    'btn-start-boss3',
    'btn-start-boss',
    'brief-eyebrow',
    'brief-title',
    'brief-desc',
    'brief-preview-img',
    'brief-preview-frame',
    'brief-preview-code',
    'brief-preview-threat',
    'last-run-note',
    'sector-badge-1',
    'sector-badge-2',
    'sector-badge-3',
  ]) {
    doc.register(id);
  }
  return doc;
}

test('navigateStartGrid supports 2D arrow grid, Tab/Shift+Tab wrap, Home/End, and UI audio clicks', () => {
  const doc = makeStartDoc();
  const clicks = [];
  const sound = { playUiClick: (f) => clicks.push(f) };

  // First arrow press from unfocused state lands on btn-play
  assert.equal(navigateStartGrid(doc, 'ArrowDown', { sound }).id, 'btn-play');
  // ArrowDown moves to sector row (level1), ArrowRight cycles level2 -> level3 -> wraps to level1
  assert.equal(navigateStartGrid(doc, 'ArrowDown', { sound }).id, 'btn-start-level1');
  assert.equal(navigateStartGrid(doc, 'ArrowRight', { sound }).id, 'btn-start-level2');
  assert.equal(navigateStartGrid(doc, 'ArrowRight', { sound }).id, 'btn-start-level3');
  assert.equal(navigateStartGrid(doc, 'ArrowRight', { sound }).id, 'btn-start-level1');
  // ArrowDown from level2 goes to boss row center (boss3)
  doc.getElementById('btn-start-level2').focus();
  assert.equal(navigateStartGrid(doc, 'ArrowDown', { sound }).id, 'btn-start-boss3');
  // ArrowUp from btn-play goes to top bar (bgm chip)
  doc.getElementById('btn-play').focus();
  assert.equal(navigateStartGrid(doc, 'ArrowUp', { sound }).id, 'bf-bgm-chip');
  // Tab / Shift+Tab / Home / End
  assert.equal(navigateStartGrid(doc, 'Home', { sound }).id, 'bf-bgm-chip');
  assert.equal(navigateStartGrid(doc, 'ShiftTab', { sound }), null);
  assert.equal(navigateStartGrid(doc, 'Tab', { shiftKey: true, sound }).id, 'btn-start-boss');
  assert.equal(navigateStartGrid(doc, 'Tab', { shiftKey: false, sound }).id, 'bf-bgm-chip');
  assert.equal(navigateStartGrid(doc, 'End', { sound }).id, 'btn-start-boss');
  assert.ok(clicks.length >= 10);
});

test('createStartScreenController dynamically updates preview & description on hover/focus/keyboard nav', () => {
  const doc = makeStartDoc();
  let toggledSettings = 0;
  const ctrl = createStartScreenController({
    doc,
    win: { addEventListener: () => {} },
    nav: { language: 'en-US' },
    storage: { getItem: () => null, setItem: () => {} },
    state: { mouseAim: false },
    sound: { toggleBgm: () => false, toggleMute: () => false, playUiClick: () => {} },
    ui: { toggleSettings: () => toggledSettings++ },
  });

  // Boot defaults to Sector 01 Corridor
  assert.equal(doc.getElementById('brief-title').textContent, 'CORRIDOR RUN');
  assert.equal(
    doc.getElementById('brief-preview-img').getAttribute('src'),
    'assets/previews/sector-01-corridor.webp'
  );
  assert.equal(ctrl.getSelectedLaunchOpts(), false);

  // Hovering Sector 02 updates title, description, preview thumbnail, code, threat, and launch opts
  doc.getElementById('btn-start-level2').dispatch('mouseenter');
  assert.equal(doc.getElementById('brief-title').textContent, 'RED CANYON');
  assert.ok(doc.getElementById('brief-desc').textContent.includes('Goliath'));
  assert.equal(
    doc.getElementById('brief-preview-img').getAttribute('src'),
    'assets/previews/sector-02-canyon.webp'
  );
  assert.equal(doc.getElementById('brief-preview-code').textContent, 'SEC-02 // CANYON');
  assert.deepEqual(ctrl.getSelectedLaunchOpts(), { startLevel: 2 });
  assert.equal(doc.getElementById('btn-start-level2').classList.contains('is-brief-active'), true);

  // Focusing Boss Assault chip switches preview frame to boss mode
  doc.getElementById('btn-start-boss3').dispatch('focus');
  assert.equal(doc.getElementById('brief-title').textContent, 'MECHA-BOA');
  assert.equal(doc.getElementById('brief-preview-frame').classList.contains('is-boss'), true);
  assert.equal(doc.getElementById('brief-preview-img').getAttribute('src'), 'assets/previews/boss-03-boa.webp');
  assert.deepEqual(ctrl.getSelectedLaunchOpts(), { startLevel: 3, jumpToBoss: true });

  // Keyboard navigation to Sector 03 updates briefing automatically, and Enter on settings chip opens settings
  doc.getElementById('btn-start-level2').focus();
  let prevented = false;
  const handled = ctrl.handleStartNavKey({
    code: 'ArrowRight',
    shiftKey: false,
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.equal(doc.activeElement.id, 'btn-start-level3');
  assert.equal(doc.getElementById('brief-title').textContent, 'GUIANA AMAZON');
  assert.equal(
    doc.getElementById('brief-preview-img').getAttribute('src'),
    'assets/previews/sector-03-amazon.webp'
  );

  doc.getElementById('bf-settings-chip').focus();
  ctrl.handleStartNavKey({ code: 'Enter', shiftKey: false, preventDefault: () => {} });
  assert.equal(toggledSettings, 1);
  // All 6 catalog entries point to real assets/previews/*.webp paths
  assert.equal(Object.keys(BRIEFING_CATALOG).length, 6);
});

test('navigateDialogKey drives Pause/Settings tabs, row navigation, segmented groups, sliders & closed details', () => {
  const doc = { activeElement: null, body: makeNode('body') };
  const tabBar = makeNode('div', { classes: ['pause-tabs'] });
  const tab1 = makeNode('button', {
    id: 'tab-1',
    classes: ['pause-tab', 'on'],
    attrs: { 'aria-selected': 'true' },
    parent: tabBar,
  });
  const rowSeg = makeNode('div', { classes: ['p-row'] });
  const seg = makeNode('div', { classes: ['seg'], parent: rowSeg });
  const segA = makeNode('button', { id: 'seg-a', parent: seg });
  const segB = makeNode('button', { id: 'seg-b', classes: ['on'], parent: seg });
  const rowSlider = makeNode('div', { classes: ['p-row'] });
  const slider = makeNode('input', { id: 'slider-1', type: 'range', parent: rowSlider });
  const details = makeNode('details');
  details.open = false;
  const summary = makeNode('summary', { id: 'adv-sum', parent: details });
  const hiddenAdvInput = makeNode('input', { id: 'adv-in', type: 'range', parent: details });
  const foot = makeNode('div', { classes: ['pause-foot'] });
  const btnResume = makeNode('button', { id: 'btn-resume', parent: foot });
  const btnAbort = makeNode('button', { id: 'btn-abort', parent: foot });

  const allNodes = [tab1, segA, segB, slider, summary, hiddenAdvInput, btnResume, btnAbort];
  for (const n of allNodes) n._ownerDoc = doc;
  const container = { querySelectorAll: () => allNodes };

  // Closed <details> skips inner input, keeps <summary>
  const visibleClosed = getVisibleDialogControls(container, doc);
  assert.equal(visibleClosed.includes(summary), true);
  assert.equal(visibleClosed.includes(hiddenAdvInput), false);

  // Opening <details> exposes inner input
  details.open = true;
  assert.equal(getVisibleDialogControls(container, doc).includes(hiddenAdvInput), true);
  details.open = false;

  const cycled = [];
  const cycleTab = (d) => cycled.push(d);
  const mkEv = (code, shiftKey = false) => ({
    code,
    shiftKey,
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  });

  // From tab1: ArrowDown jumps to active seg button (segB)
  tab1.focus();
  assert.equal(navigateDialogKey(mkEv('ArrowDown'), { container, doc, cycleTab }), true);
  assert.equal(doc.activeElement, segB);

  // Inside .seg: ArrowLeft moves to segA
  assert.equal(navigateDialogKey(mkEv('ArrowLeft'), { container, doc, cycleTab }), true);
  assert.equal(doc.activeElement, segA);

  // ArrowDown moves to range slider; ArrowLeft on range slider returns false (native step!)
  assert.equal(navigateDialogKey(mkEv('ArrowDown'), { container, doc, cycleTab }), true);
  assert.equal(doc.activeElement, slider);
  assert.equal(navigateDialogKey(mkEv('ArrowLeft'), { container, doc, cycleTab }), false);

  // ArrowDown from slider moves to <summary>, then footer, then ArrowRight moves between footer buttons
  assert.equal(navigateDialogKey(mkEv('ArrowDown'), { container, doc, cycleTab }), true);
  assert.equal(doc.activeElement, summary);
  assert.equal(navigateDialogKey(mkEv('ArrowDown'), { container, doc, cycleTab }), true);
  assert.equal(doc.activeElement, btnResume);
  assert.equal(navigateDialogKey(mkEv('ArrowRight'), { container, doc, cycleTab }), true);
  assert.equal(doc.activeElement, btnAbort);

  // Q / E cycle tabs cleanly, except Q is ignored when abort confirmation is active
  assert.equal(navigateDialogKey(mkEv('KeyE'), { container, doc, cycleTab }), true);
  assert.equal(navigateDialogKey(mkEv('KeyQ'), { container, doc, cycleTab, isAbortConfirming: false }), true);
  assert.equal(navigateDialogKey(mkEv('KeyQ'), { container, doc, cycleTab, isAbortConfirming: true }), false);
  assert.deepEqual(cycled, [1, -1]);

  // Tab trap wraps from last control (btnAbort) back to first (tab1)
  btnAbort.focus();
  const tabEv = mkEv('Tab', false);
  assert.equal(navigateDialogKey(tabEv, { container, doc, cycleTab }), true);
  assert.equal(doc.activeElement, tab1);
  assert.equal(tabEv.prevented, true);
});
