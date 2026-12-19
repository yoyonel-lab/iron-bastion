// @ts-check
const _seedScratch = new Uint32Array(1);

export function generateRunSeed(cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.getRandomValues === 'function') {
    cryptoObj.getRandomValues(_seedScratch);
    return _seedScratch[0] || 1;
  }
  return ((Date.now() >>> 0) ^ ((Math.random() * 0x100000000) >>> 0)) >>> 0 || 1;
}

export function createPrng(seed = 0xc0ffee) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let z = Math.imul(s ^ (s >>> 15), s | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
  next.getState = () => s >>> 0;
  next.setState = (v) => (s = v >>> 0);
  return next;
}

export const getRngStates = (state) => ({
  rngState: typeof state?.rng?.getState === 'function' ? state.rng.getState() : 0,
  vfxRngState: typeof state?.vfxRng?.getState === 'function' ? state.vfxRng.getState() : 0,
});

export function restoreRngStates(state, rngState, vfxRngState) {
  if (!state) return;
  if (typeof state.rng?.setState === 'function') state.rng.setState(rngState >>> 0);
  else state.rng = createPrng(rngState >>> 0);
  if (typeof state.vfxRng?.setState === 'function') state.vfxRng.setState(vfxRngState >>> 0);
  else state.vfxRng = createPrng(vfxRngState >>> 0);
}

export const nextGameplayRandom = (state) => (state?.rng ? state.rng() : Math.random());
export const nextVfxRandom = (state) => (state?.vfxRng ? state.vfxRng() : Math.random());

export function installDeterministicRng(state, seed = 0xc0ffee) {
  const norm = seed >>> 0;
  state.runSeed = norm;
  state.rng = createPrng(norm);
  state.vfxRng = createPrng((norm ^ 0x9e3779b9) >>> 0);
  return norm;
}

export function clearDeterministicRng(state) {
  state.rng = state.vfxRng = null;
}
