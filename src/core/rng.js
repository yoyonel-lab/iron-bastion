// @ts-check
/**
 * Deterministic uint32 PRNG function returning `[0, 1)` floats with state serialization hooks.
 * @typedef {(() => number) & { getState: () => number, setState: (v: number) => number }} Prng
 */

const DEFAULT_SEED = 0xc0ffee;
const VFX_SEED_XOR = 0x9e3779b9;
const _seedScratch = new Uint32Array(1);

/**
 * Generates a non-zero unsigned 32-bit seed (`1..0xffffffff`) using `crypto.getRandomValues` when available,
 * falling back to `Date.now() ^ Math.random()` in constrained environments.
 * @param {Crypto} [cryptoObj=globalThis.crypto]
 * @returns {number}
 */
export function generateRunSeed(cryptoObj = globalThis.crypto) {
  if (typeof cryptoObj?.getRandomValues === 'function') {
    cryptoObj.getRandomValues(_seedScratch);
    return _seedScratch[0] || 1;
  }
  return ((Date.now() >>> 0) ^ ((Math.random() * 0x100000000) >>> 0)) >>> 0 || 1;
}

/**
 * Creates a deterministic Mulberry32 PRNG yielding uniform floats in `[0, 1)`.
 * Attaches `.getState()` and `.setState(v)` for replay checkpointing.
 * @param {number} [seed=0xc0ffee] Initial uint32 seed.
 * @returns {Prng}
 */
export function createPrng(seed = DEFAULT_SEED) {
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

/**
 * Snapshots the internal uint32 states of both gameplay and VFX PRNG streams from `state` (`0` if uninitialized).
 * @param {{ rng?: Prng | null, vfxRng?: Prng | null } | null | undefined} state
 * @returns {{ rngState: number, vfxRngState: number }}
 */
export const getRngStates = (state) => ({
  rngState: typeof state?.rng?.getState === 'function' ? state.rng.getState() : 0,
  vfxRngState: typeof state?.vfxRng?.getState === 'function' ? state.vfxRng.getState() : 0,
});

/**
 * Restores gameplay and VFX PRNG states on `state`, lazily instantiating PRNGs if absent.
 * @param {{ rng?: Prng | null, vfxRng?: Prng | null } | null | undefined} state
 * @param {number} rngState Saved uint32 state for gameplay stream.
 * @param {number} vfxRngState Saved uint32 state for VFX stream.
 * @returns {void}
 */
export function restoreRngStates(state, rngState, vfxRngState) {
  if (!state) return;
  if (typeof state.rng?.setState === 'function') state.rng.setState(rngState >>> 0);
  else state.rng = createPrng(rngState >>> 0);
  if (typeof state.vfxRng?.setState === 'function') state.vfxRng.setState(vfxRngState >>> 0);
  else state.vfxRng = createPrng(vfxRngState >>> 0);
}

/**
 * Samples the deterministic gameplay PRNG `[0, 1)` on `state`, falling back to `Math.random()` if uninstalled.
 * @param {{ rng?: Prng | null } | null | undefined} state
 * @returns {number}
 */
export const nextGameplayRandom = (state) => (state?.rng ? state.rng() : Math.random());

/**
 * Samples the isolated deterministic VFX PRNG `[0, 1)` on `state` so visual jitter cannot desync gameplay RNG.
 * Falls back to `Math.random()` if uninstalled.
 * @param {{ vfxRng?: Prng | null } | null | undefined} state
 * @returns {number}
 */
export const nextVfxRandom = (state) => (state?.vfxRng ? state.vfxRng() : Math.random());

/**
 * Installs paired deterministic gameplay and VFX PRNG streams onto `state` (`vfxRng` seeded via golden-ratio XOR).
 * @param {{ runSeed?: number, rng?: Prng | null, vfxRng?: Prng | null }} state
 * @param {number} [seed=0xc0ffee] Base uint32 run seed.
 * @returns {number} Normalized uint32 seed stored on `state.runSeed`.
 */
export function installDeterministicRng(state, seed = DEFAULT_SEED) {
  const norm = seed >>> 0;
  state.runSeed = norm;
  state.rng = createPrng(norm);
  state.vfxRng = createPrng((norm ^ VFX_SEED_XOR) >>> 0);
  return norm;
}

/**
 * Detaches both deterministic PRNG streams (`null`) from `state`.
 * @param {{ rng?: Prng | null, vfxRng?: Prng | null }} state
 * @returns {void}
 */
export function clearDeterministicRng(state) {
  state.rng = state.vfxRng = null;
}
