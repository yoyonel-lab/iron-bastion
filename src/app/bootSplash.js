export function createBootSplash({
  doc = typeof document !== 'undefined' ? document : null,
  perf = typeof performance !== 'undefined' ? performance : null,
  win = typeof window !== 'undefined' ? window : null,
} = {}) {
  const byId = (id) => doc?.getElementById?.(id) || null;
  const [splashEl, barEl, statusEl, pctEl, startEl] = [
    'splash-screen',
    'splash-bar-fill',
    'splash-status',
    'splash-pct',
    'start-screen',
  ].map(byId);
  const marks = Object.create(null);
  let dismissed = false;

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
      new Promise((r) =>
        typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => r()) : setTimeout(r, 0)
      ),
    isDismissed: () => dismissed,
  };
}
