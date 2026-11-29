/**
 * Exclusive DOM owner for Photo Mode overlay chrome (`#photo-banner`, `#photo-subject`,
 * `#telemetry-badge.paused`, `#tel-sim`, `body.photo-mode`, and `#hud.chrome-hidden`).
 */
export function createPhotoOverlay({ doc = typeof document !== 'undefined' ? document : null } = {}) {
  function setSubject(label) {
    const el = doc?.getElementById?.('photo-subject');
    if (el) el.textContent = label;
  }

  function setChromeHidden(hidden) {
    doc?.getElementById?.('hud')?.classList?.toggle('chrome-hidden', Boolean(hidden));
  }

  function setActive(active) {
    if (!doc) return;
    const on = Boolean(active);
    doc.body?.classList?.toggle('photo-mode', on);
    doc.getElementById('photo-banner')?.classList?.toggle('active', on);
    doc.getElementById('telemetry-badge')?.classList?.toggle('paused', on);
    const telSim = doc.getElementById('tel-sim');
    if (telSim) telSim.textContent = on ? 'PAUSED // PHOTO' : 'SIM 60Hz';
    if (!on) setChromeHidden(false);
  }

  return {
    setActive,
    setSubject,
    setChromeHidden,
  };
}
