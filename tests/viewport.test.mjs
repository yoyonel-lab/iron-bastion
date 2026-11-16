import test from 'node:test';
import assert from 'node:assert/strict';
import { fitCanvasToViewport, bindViewportEvents } from '../src/ui/viewport.js';

function makeWin({ withVisualViewport = true } = {}) {
  const handlers = new Map();
  const docHandlers = new Map();
  const vvHandlers = new Map();
  const timeouts = [];
  const win = {
    document: { addEventListener: (t, fn) => docHandlers.set(t, fn) },
    addEventListener: (t, fn) => handlers.set(t, fn),
    setTimeout: (fn, ms) => timeouts.push({ fn, ms }),
  };
  if (withVisualViewport) win.visualViewport = { addEventListener: (t, fn) => vvHandlers.set(t, fn) };
  return { win, handlers, docHandlers, vvHandlers, timeouts };
}

test('fitCanvasToViewport overrides stale pixel sizes with 100% x 100%', () => {
  const canvas = { style: { width: '1671px', height: '1024px' } };
  fitCanvasToViewport(canvas);
  assert.equal(canvas.style.width, '100%');
  assert.equal(canvas.style.height, '100%');
});

test('bindViewportEvents re-measures on resize, orientation, fullscreen and visualViewport changes', () => {
  const { win, handlers, docHandlers, vvHandlers, timeouts } = makeWin();
  let calls = 0;
  const onResize = () => {
    calls++;
  };
  bindViewportEvents({ win, onResize, settleMs: 123 });

  handlers.get('resize')();
  assert.equal(calls, 1);
  vvHandlers.get('resize')();
  assert.equal(calls, 2);

  handlers.get('orientationchange')();
  assert.equal(calls, 3);
  assert.equal(timeouts.length, 1);
  assert.equal(timeouts[0].ms, 123);
  timeouts[0].fn();
  assert.equal(calls, 4);

  docHandlers.get('fullscreenchange')();
  assert.equal(calls, 5);
  assert.equal(timeouts.length, 2);
});

test('bindViewportEvents works without visualViewport support', () => {
  const { win, handlers } = makeWin({ withVisualViewport: false });
  let calls = 0;
  bindViewportEvents({
    win,
    onResize: () => {
      calls++;
    },
  });
  handlers.get('resize')();
  assert.equal(calls, 1);
});
