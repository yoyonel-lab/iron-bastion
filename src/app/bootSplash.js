// @ts-check
/** Ordered DOM element IDs queried for splash progress and start-screen reveal. */
const SPLASH_ELEMENT_IDS = Object.freeze([
  'splash-screen',
  'splash-bar-fill',
  'splash-status',
  'splash-pct',
  'start-screen',
]);

/**
 * @typedef {Object} BootSplashController
 * @property {Record<string, number>} marks Boot timing marks recorded in milliseconds since time origin.
 * @property {(key: string) => number} mark Records a boot timing milestone (ms) into `marks`, Performance API, and `window.__BOOT_METRICS__`.
 * @property {(pct: number, label?: string | null, key?: string | null) => void} setStage Updates progress bar [0..100], status text, and optional timing mark.
 * @property {() => void} revealStartMenu Marks `menuRevealedMs`, activates `#start-screen`, and hides the splash overlay.
 * @property {() => void} dismissImmediate Marks `splashDismissedMs` and hides the splash overlay without transition delay.
 * @property {() => Promise<void>} yieldToPaint Yields until the next animation frame (or macrotask fallback) so DOM updates paint.
 * @property {() => boolean} isDismissed Returns whether the splash screen has already been hidden.
 */

/**
 * Creates the boot splash controller and records the initial `moduleEvalStartMs` timestamp.
 * Idempotent dismissal ensures `hideSplash` runs at most once.
 *
 * @param {Object} [opts] Optional host overrides for headless/unit-test environments.
 * @param {Document | null} [opts.doc] Document used to resolve splash DOM nodes.
 * @param {Performance | null} [opts.perf] Performance timer used for `now()` and `mark()`.
 * @param {any} [opts.win] Window-like target receiving `__BOOT_METRICS__`.
 * @returns {BootSplashController} Boot splash controller API.
 */
export function createBootSplash({
  doc = typeof document !== 'undefined' ? document : null,
  perf = typeof performance !== 'undefined' ? performance : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  const byId = (id) => doc?.getElementById?.(id) || null;
  const [splashEl, barEl, statusEl, pctEl, startEl] = SPLASH_ELEMENT_IDS.map(byId);
  /** @type {Record<string, number>} */
  const marks = Object.create(null);
  let dismissed = false;

  /**
   * Records a rounded millisecond timestamp for `key` and publishes `marks` on `win.__BOOT_METRICS__`.
   *
   * @param {string} key Milestone key name.
   * @returns {number} Recorded timestamp (ms).
   */
  function mark(key) {
    const t = perf ? Number(perf.now().toFixed(1)) : 0;
    marks[key] = t;
    try {
      perf?.mark?.(`ib:${key}`);
    } catch {}
    if (win) win.__BOOT_METRICS__ = marks;
    return t;
  }

  function hideSplash() {
    if (dismissed) return;
    dismissed = true;
    splashEl?.classList.add('hidden');
    splashEl?.setAttribute('aria-hidden', 'true');
  }

  mark('moduleEvalStartMs');
  return {
    marks,
    mark,
    setStage: (pct, label, key = null) => {
      const c = Math.max(0, Math.min(100, pct));
      if (barEl) barEl.style.transform = `scaleX(${(c / 100).toFixed(3)})`;
      if (statusEl && label) statusEl.textContent = label;
      if (pctEl) pctEl.textContent = `${Math.round(c)}%`;
      if (key) mark(key);
    },
    revealStartMenu: () => {
      mark('menuRevealedMs');
      startEl?.classList.add('active');
      hideSplash();
    },
    dismissImmediate: () => {
      mark('splashDismissedMs');
      splashEl?.classList.add('instant');
      hideSplash();
    },
    yieldToPaint: () =>
      // sleep-allow: frame-yield
      new Promise((r) =>
        typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 0)
      ),
    isDismissed: () => dismissed,
  };
}
