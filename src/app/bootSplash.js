/**
 * Startup splash screen & boot-milestone telemetry controller.
 * Drives the inline-styled `#splash-screen` progress bar during progressive async boot,
 * records `performance.mark()` / `window.__BOOT_METRICS__` timings, and transitions cleanly
 * to the interactive `#start-screen` once WebGL2 + attract-mode replay are ready.
 */
export function createBootSplash({
  doc = typeof document !== 'undefined' ? document : null,
  perf = typeof performance !== 'undefined' ? performance : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  const splashEl = doc?.getElementById?.('splash-screen') || null;
  const barEl = doc?.getElementById?.('splash-bar-fill') || null;
  const statusEl = doc?.getElementById?.('splash-status') || null;
  const pctEl = doc?.getElementById?.('splash-pct') || null;
  const startEl = doc?.getElementById?.('start-screen') || null;

  const marks = Object.create(null);
  let dismissed = false;

  function nowMs() {
    return perf ? Number(perf.now().toFixed(1)) : 0;
  }

  function mark(key) {
    const t = nowMs();
    marks[key] = t;
    try {
      perf?.mark?.(`ib:${key}`);
    } catch {}
    if (win) win.__BOOT_METRICS__ = marks;
    return t;
  }

  function setStage(pct, label, key = null) {
    const clamped = Math.max(0, Math.min(100, pct));
    if (barEl) barEl.style.transform = `scaleX(${(clamped / 100).toFixed(3)})`;
    if (statusEl && label) statusEl.textContent = label;
    if (pctEl) pctEl.textContent = `${Math.round(clamped)}%`;
    if (key) mark(key);
  }

  function hideSplash() {
    if (dismissed) return;
    dismissed = true;
    if (splashEl) {
      splashEl.classList.add('hidden');
      splashEl.setAttribute('aria-hidden', 'true');
    }
  }

  function revealStartMenu() {
    mark('menuRevealedMs');
    if (startEl) startEl.classList.add('active');
    hideSplash();
  }

  function dismissImmediate() {
    mark('splashDismissedMs');
    if (splashEl) splashEl.classList.add('instant');
    hideSplash();
  }

  function yieldToPaint() {
    return new Promise((resolve) => {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => resolve());
      else setTimeout(resolve, 0);
    });
  }

  mark('moduleEvalStartMs');
  return {
    marks,
    mark,
    setStage,
    revealStartMenu,
    dismissImmediate,
    yieldToPaint,
    isDismissed: () => dismissed,
  };
}
