// @ts-check
/**
 * Indexed runtime Biome Registry (0-alloc hot-path lookup & lazy dynamic S4+ loader).
 * @module core/biomeRegistry
 */
import { BUILTIN_BIOMES } from './biomesBuiltin.js';

/** @type {Promise<typeof import('./biomeSchema.js')> | null} */
let schemaMod = null;
/** Lazily imports `biomeSchema.js` (`isDynamicEntry: true`, `0 B` static boot). */
export const loadBiomeSchema = () => (schemaMod ||= import('./biomeSchema.js'));

const clone = (v) => structuredClone(v);
const biomeList = BUILTIN_BIOMES.map(clone);
/** @type {Map<string, any>} */
const biomeByKey = new Map();
let regVer = 1;
/** @type {string | null} */
let overrideKey = null;
/** @type {Promise<number> | null} */
let dynPromise = null;

function rebuild() {
  biomeByKey.clear();
  for (let i = 0; i < biomeList.length; i++) if (biomeList[i]) biomeByKey.set(biomeList[i].key, biomeList[i]);
  const a = biomeByKey.get('amazon');
  if (a) biomeByKey.set('jungle', a);
}
rebuild();

/** Normalizes sector index, alias (`s1..s3`, `jungle`), or key to canonical biome key. */
export function normalizeBiomeKey(k) {
  if (k === 0 || k === 1 || k === 's1') return 'ocean';
  if (k === 2 || k === 's2') return 'canyon';
  if (k === 3 || k === 's3' || k === 'jungle') return 'amazon';
  const s = typeof k === 'string' ? k.trim().toLowerCase() : '';
  return s === 'jungle' ? 'amazon' : s || 'ocean';
}

/** Returns the monotonic biome registry version counter. */
export const getBiomeRegistryVersion = () => regVer;
/** Increments and returns the biome registry version counter. */
export const bumpBiomeRegistryVersion = () => ++regVer;
/** Returns the active Studio biome override key (`null` if none). */
export const getActiveBiomeOverride = () => overrideKey;
/** Lists all registered biome specs in index order. */
export const listBiomeSpecs = () => biomeList.filter(Boolean);
/** Returns `true` if a biome key (or alias) is registered. */
export const hasBiomeSpec = (k) =>
  typeof k === 'string' && (biomeByKey.has(k) || biomeByKey.has(normalizeBiomeKey(k)));
/** Resolves a biome spec by numeric index or key (`ocean` fallback). */
export const getBiomeSpec = (k) =>
  typeof k === 'number'
    ? biomeList[k] || biomeList[0]
    : (typeof k === 'string' && (biomeByKey.get(k) || biomeByKey.get(normalizeBiomeKey(k)))) || biomeList[0];

/** Registers or replaces a validated biome spec and bumps registry version. */
export function registerBiomeSpec(spec) {
  const c = clone(spec);
  const ex = biomeByKey.get(c.key);
  c.index = ex ? ex.index : Number.isInteger(c.index) ? c.index : biomeList.length;
  biomeList[c.index] = c;
  rebuild();
  regVer += 1;
  return c;
}

/** Restores builtin S1–S3 biomes and clears overrides and dynamic cache. */
export function resetBiomeRegistry() {
  biomeList.length = 0;
  for (let i = 0; i < BUILTIN_BIOMES.length; i++) biomeList.push(clone(BUILTIN_BIOMES[i]));
  overrideKey = dynPromise = null;
  rebuild();
  regVer += 1;
}

/** Sets or clears (`null`) the live Studio biome override key. */
export function setActiveBiomeOverride(k) {
  overrideKey = k ? normalizeBiomeKey(k) : null;
  regVer += 1;
}

/** Lazily loads `builtin: false` biomes declared in `assets/studio/biomes/index.json`. */
export async function loadDynamicBiomes(fetchFn = globalThis.fetch, baseUrl = 'assets/studio/biomes') {
  if (dynPromise) return dynPromise;
  if (typeof fetchFn !== 'function') return 0;
  dynPromise = (async () => {
    try {
      const r = await fetchFn(`${baseUrl}/index.json`);
      if (!r?.ok) return 0;
      const entries = (await r.json())?.biomes?.filter((e) => e && e.builtin === false && e.file) || [];
      if (!entries.length) return 0;
      const { validateBiomeDefinition } = await loadBiomeSchema();
      let n = 0;
      for (const e of entries) {
        const resp = await fetchFn(`${baseUrl}/${e.file}`);
        if (!resp?.ok) continue;
        const res = validateBiomeDefinition(await resp.json());
        if (res.ok && res.value) (registerBiomeSpec(res.value), (n += 1));
      }
      return n;
    } catch {
      return 0;
    }
  })();
  return dynPromise;
}
