/** Pure, injectable device capability probes (touch-first detection, no global side effects). */

export function isCoarsePointer(win = globalThis.window) {
  const mq = win?.matchMedia?.('(pointer: coarse)');
  return Boolean(mq && mq.matches);
}

export function hasTouchOverride(win = globalThis.window) {
  const search = win?.location?.search ?? '';
  return /(?:^|[?&])touch=1(?:&|$)/.test(search);
}

export function isTouchPreferred(win = globalThis.window) {
  return isCoarsePointer(win) || hasTouchOverride(win);
}

export function isPortrait(win = globalThis.window) {
  return Boolean(win) && win.innerHeight > win.innerWidth;
}

export function isGeckoEngine(win = globalThis.window) {
  const ua = win?.navigator?.userAgent ?? '';
  return /Gecko\/\d/i.test(ua) && !/KHTML|like Gecko/i.test(ua);
}
