import test from 'node:test';
import assert from 'node:assert/strict';
import { createMobileShell } from '../src/ui/mobileShell.js';

function makeWin({ fullscreen = true, lock = true, wake = true, fail = false } = {}) {
  const listeners = new Map();
  const buttons = new Map();
  const log = { fullscreen: 0, lock: 0, wake: 0 };
  const makeBtn = () => {
    const l = new Map();
    return {
      addEventListener: (t, fn) => l.set(t, fn),
      click: () => l.get('click')(),
    };
  };
  const wakeSentinel = { released: false };
  const doc = {
    fullscreenElement: null,
    visibilityState: 'visible',
    exitCalls: 0,
    async exitFullscreen() {
      this.exitCalls++;
      if (fail) throw new Error('denied');
    },
    documentElement: fullscreen
      ? {
          requestFullscreen: async () => {
            log.fullscreen++;
            if (fail) throw new Error('denied');
          },
        }
      : {},
    getElementById: (id) => {
      if (!buttons.has(id)) buttons.set(id, makeBtn());
      return buttons.get(id);
    },
    addEventListener: (t, fn) => listeners.set(t, fn),
    fire: (t, e = {}) => listeners.get(t)(e),
  };
  const win = {
    document: doc,
    screen: lock
      ? {
          orientation: {
            lock: async () => {
              log.lock++;
              if (fail) throw new Error('denied');
            },
          },
        }
      : {},
    navigator: wake
      ? {
          wakeLock: {
            request: async () => {
              log.wake++;
              if (fail) throw new Error('denied');
              return wakeSentinel;
            },
          },
        }
      : {},
  };
  return { win, doc, log, wakeSentinel, buttons };
}

test('enterImmersive requests fullscreen, landscape lock and wake lock on touch devices', async () => {
  const { win, log } = makeWin();
  const shell = createMobileShell({ win, isTouchEnabled: () => true });
  const report = await shell.enterImmersive();
  assert.deepEqual(report, { fullscreen: true, orientationLock: true, wakeLock: true });
  assert.deepEqual(log, { fullscreen: 1, lock: 1, wake: 1 });
});

test('enterImmersive is a no-op on non-touch devices', async () => {
  const { win, log } = makeWin();
  const shell = createMobileShell({ win, isTouchEnabled: () => false });
  const report = await shell.enterImmersive();
  assert.deepEqual(report, { fullscreen: false, orientationLock: false, wakeLock: false });
  assert.deepEqual(log, { fullscreen: 0, lock: 0, wake: 0 });
});

test('enterImmersive fails soft when APIs are missing, denied, or already fullscreen', async () => {
  const missing = makeWin({ fullscreen: false, lock: false, wake: false });
  const r1 = await createMobileShell({ win: missing.win, isTouchEnabled: () => true }).enterImmersive();
  assert.deepEqual(r1, { fullscreen: false, orientationLock: false, wakeLock: false });

  const denied = makeWin({ fail: true });
  const r2 = await createMobileShell({ win: denied.win, isTouchEnabled: () => true }).enterImmersive();
  assert.deepEqual(r2, { fullscreen: false, orientationLock: false, wakeLock: false });

  const already = makeWin();
  already.doc.fullscreenElement = {};
  const r3 = await createMobileShell({ win: already.win, isTouchEnabled: () => true }).enterImmersive();
  assert.equal(r3.fullscreen, false);
  assert.equal(already.log.fullscreen, 0);
});

test('bindTriggers wires launch buttons and suppressGestures blocks pinch / double-tap', async () => {
  const { win, doc, log } = makeWin();
  const shell = createMobileShell({ win, isTouchEnabled: () => true });
  shell.bindTriggers(['btn-play', 'btn-replay']);
  doc.getElementById('btn-play').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(log.fullscreen, 1);

  shell.suppressGestures();
  let prevented = 0;
  for (const type of ['gesturestart', 'gesturechange', 'dblclick']) {
    doc.fire(type, { preventDefault: () => prevented++ });
  }
  assert.equal(prevented, 3);
});

test('wake lock is re-acquired when the page becomes visible after release', async () => {
  const { win, doc, log, wakeSentinel } = makeWin();
  const shell = createMobileShell({ win, isTouchEnabled: () => true });
  doc.fire('visibilitychange');
  assert.equal(log.wake, 0);

  await shell.enterImmersive();
  doc.fire('visibilitychange');
  assert.equal(log.wake, 1);

  wakeSentinel.released = true;
  doc.fire('visibilitychange');
  await new Promise((r) => setImmediate(r));
  assert.equal(log.wake, 2);

  doc.visibilityState = 'hidden';
  doc.fire('visibilitychange');
  assert.equal(log.wake, 2);
});

test('toggleFullscreen enters fullscreen (+ landscape lock) then exits on the next call', async () => {
  const { win, doc, log } = makeWin();
  const shell = createMobileShell({ win, isTouchEnabled: () => false });

  assert.equal(await shell.toggleFullscreen(), true);
  assert.deepEqual(log, { fullscreen: 1, lock: 1, wake: 0 });

  doc.fullscreenElement = {};
  assert.equal(await shell.toggleFullscreen(), false);
  assert.equal(doc.exitCalls, 1);
});

test('toggleFullscreen fails soft when fullscreen is denied or exit throws', async () => {
  const denied = makeWin({ fail: true });
  const shell = createMobileShell({ win: denied.win, isTouchEnabled: () => true });
  assert.equal(await shell.toggleFullscreen(), false);
  assert.equal(denied.log.lock, 0);

  denied.doc.fullscreenElement = {};
  assert.equal(await shell.toggleFullscreen(), false);
  assert.equal(denied.doc.exitCalls, 1);
});

test('bindFullscreenButton wires the HUD button to toggleFullscreen', async () => {
  const { win, doc, log } = makeWin();
  const shell = createMobileShell({ win, isTouchEnabled: () => true });
  shell.bindFullscreenButton('btn-fullscreen');
  doc.getElementById('btn-fullscreen').click();
  await new Promise((r) => setImmediate(r));
  assert.equal(log.fullscreen, 1);
});
