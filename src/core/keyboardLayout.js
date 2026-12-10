export const isAzertyLocale = (nav = globalThis.navigator) =>
  Boolean(nav?.language?.toLowerCase?.().startsWith('fr'));

export function detectAzertyLayout(nav = globalThis.navigator, onDetected = () => {}) {
  const kbd = nav?.keyboard;
  if (typeof kbd?.getLayoutMap === 'function') {
    return kbd
      .getLayoutMap()
      .then((m) => {
        const az = m?.get?.('KeyW') === 'z' || m?.get?.('KeyQ') === 'a';
        onDetected(az);
        return az;
      })
      .catch(() => {
        const fb = isAzertyLocale(nav);
        onDetected(fb);
        return fb;
      });
  }
  const fb = isAzertyLocale(nav);
  if (fb) onDetected(true);
  return Promise.resolve(fb);
}
