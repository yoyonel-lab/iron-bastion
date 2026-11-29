/**
 * Single Source of Truth (SSOT) AZERTY keyboard layout detector
 * shared across start screen, flight hints, and settings control labels.
 */
export function isAzertyLocale(nav = globalThis.navigator) {
  return Boolean(nav?.language?.toLowerCase?.().startsWith('fr'));
}

export function detectAzertyLayout(nav = globalThis.navigator, onDetected = () => {}) {
  const kbd = nav?.keyboard;
  if (typeof kbd?.getLayoutMap === 'function') {
    return kbd
      .getLayoutMap()
      .then((map) => {
        const isAz = map?.get?.('KeyW') === 'z' || map?.get?.('KeyQ') === 'a';
        onDetected(Boolean(isAz));
        return Boolean(isAz);
      })
      .catch(() => {
        const fallback = isAzertyLocale(nav);
        onDetected(fallback);
        return fallback;
      });
  }
  const fallback = isAzertyLocale(nav);
  if (fallback) onDetected(true);
  return Promise.resolve(fallback);
}
