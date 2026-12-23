// @ts-check
/**
 * Viewport helpers: the WebGL canvas must always fill the whole screen
 * (rotation, URL-bar collapse, DevTools / window resize, fullscreen enter / exit).
 */

/** Default delayed re-measure window (ms) after orientation or fullscreen transitions. */
const DEFAULT_SETTLE_MS = 200;

/**
 * Drops any stale pixel-size inline style and lets CSS (`position: fixed; inset: 0`) own the box.
 * @param {HTMLElement} canvas Target WebGL canvas element.
 * @returns {void}
 */
export function fitCanvasToViewport(canvas) {
  canvas.style.width = '100%';
  canvas.style.height = '100%';
}

/**
 * Re-measures on every event that can change the visible area. Orientation / fullscreen changes
 * report their final size late on mobile browsers, so a second settled measurement is scheduled.
 * @param {object} opts Viewport binding options.
 * @param {Window} [opts.win=globalThis.window] Window host providing resize/orientation/document events.
 * @param {() => void} opts.onResize Callback invoked immediately and after `settleMs`.
 * @param {number} [opts.settleMs=200] Secondary settle delay in milliseconds after orientation/fullscreen events.
 * @returns {void}
 */
export function bindViewportEvents({ win = globalThis.window, onResize, settleMs = DEFAULT_SETTLE_MS }) {
  const settled = () => {
    onResize();
    win.setTimeout(onResize, settleMs);
  };
  win.addEventListener('resize', onResize);
  win.addEventListener('orientationchange', settled);
  win.document.addEventListener('fullscreenchange', settled);
  if (win.visualViewport) win.visualViewport.addEventListener('resize', onResize);
}
