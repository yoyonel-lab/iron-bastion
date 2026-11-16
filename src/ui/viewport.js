/**
 * Viewport helpers: the WebGL canvas must always fill the whole screen
 * (rotation, URL-bar collapse, DevTools / window resize, fullscreen enter / exit).
 */

/** Drops any stale pixel-size inline style and lets CSS (`position: fixed; inset: 0`) own the box. */
export function fitCanvasToViewport(canvas) {
  canvas.style.width = '100%';
  canvas.style.height = '100%';
}

/**
 * Re-measures on every event that can change the visible area. Orientation / fullscreen changes
 * report their final size late on mobile browsers, so a second settled measurement is scheduled.
 */
export function bindViewportEvents({ win = globalThis.window, onResize, settleMs = 200 }) {
  const settled = () => {
    onResize();
    win.setTimeout(onResize, settleMs);
  };
  win.addEventListener('resize', onResize);
  win.addEventListener('orientationchange', settled);
  win.document.addEventListener('fullscreenchange', settled);
  if (win.visualViewport) win.visualViewport.addEventListener('resize', onResize);
}
