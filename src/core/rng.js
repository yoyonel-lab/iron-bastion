/**
 * Pure foundational deterministic PRNG helpers (Mulberry32).
 * Zero allocation per draw; opt-in via `state.rng` / `state.vfxRng` so normal play keeps native `Math.random()`.
 */

export function createPrng(seed = 0xc0ffee) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let z = s;
    z = Math.imul(z ^ (z >>> 15), z | 1);
    z ^= z + Math.imul(z ^ (z >>> 7), z | 61);
    return ((z ^ (z >>> 14)) >>> 0) / 4294967296;
  };
}

export function nextGameplayRandom(state) {
  return state?.rng ? state.rng() : Math.random();
}

export function nextVfxRandom(state) {
  return state?.vfxRng ? state.vfxRng() : Math.random();
}

export function installDeterministicRng(state, seed = 0xc0ffee) {
  const norm = seed >>> 0;
  state.rng = createPrng(norm);
  state.vfxRng = createPrng((norm ^ 0x9e3779b9) >>> 0);
  return norm;
}

export function clearDeterministicRng(state) {
  state.rng = null;
  state.vfxRng = null;
}
