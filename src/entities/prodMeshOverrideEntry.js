// @ts-check
/**
 * Dev/Prod opt-in bridge entry for published Studio GLB overrides (`assets/studio/meshes/manifest.json`).
 * In production builds (`scripts/build_prod.mjs`), this module is resolved to a `0 B` noop when
 * `manifest.overrides.length === 0`, or to a lazy dynamic import of `prodMeshOverride.js` when non-empty.
 */

/**
 * Fetches `assets/studio/meshes/manifest.json` (dev) and lazily applies any published overrides.
 * @param {Record<string, any>} api
 * @param {typeof fetch} [fetchImpl]
 * @returns {Promise<{ applied: string[], skipped: string[], totalSwapped: number }>}
 */
export async function applyPublishedMeshOverrides(api, fetchImpl = globalThis.fetch) {
  if (!api || typeof fetchImpl !== 'function') return { applied: [], skipped: [], totalSwapped: 0 };
  try {
    const res = await fetchImpl('assets/studio/meshes/manifest.json', { cache: 'no-store' });
    if (!res.ok) return { applied: [], skipped: [], totalSwapped: 0 };
    const manifest = await res.json();
    if (!Array.isArray(manifest?.overrides) || manifest.overrides.length === 0) {
      return { applied: [], skipped: [], totalSwapped: 0 };
    }
    const { applyProdMeshOverrides } = await import('./prodMeshOverride.js');
    return await applyProdMeshOverrides(api, manifest);
  } catch {
    return { applied: [], skipped: [], totalSwapped: 0 };
  }
}
