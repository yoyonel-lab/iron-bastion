// @ts-check
export const isCoarsePointer = (win = globalThis.window) =>
  Boolean(win?.matchMedia?.('(pointer: coarse)')?.matches);
export const hasTouchOverride = (win = globalThis.window) =>
  /(?:^|[?&])touch=1(?:&|$)/.test(win?.location?.search ?? '');
export const isTouchPreferred = (win = globalThis.window) => isCoarsePointer(win) || hasTouchOverride(win);
export const isPortrait = (win = globalThis.window) => Boolean(win) && win.innerHeight > win.innerWidth;
export const isGeckoEngine = (win = globalThis.window) => {
  const ua = win?.navigator?.userAgent ?? '';
  return /Gecko\/\d/i.test(ua) && !/KHTML|like Gecko/i.test(ua);
};
