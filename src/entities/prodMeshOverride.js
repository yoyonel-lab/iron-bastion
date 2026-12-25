// @ts-check
/**
 * Opt-in production GLB mesh override applicator (Phase 1.5B).
 * Loaded lazily ONLY when `assets/studio/meshes/manifest.json` publishes >= 1 override.
 * Swaps BufferGeometries in-place (`+0` draw calls, `+0` shader recompile).
 */
import { isAllowedStudioEntityId } from '../core/studioContracts.js';

/**
 * Applies all published GLB mesh overrides listed in `manifest` onto live scene entities.
 * @param {Record<string, any>} api Scene entity handles (`arwing`, `boss`, `arenas`, `sceneryList`, ...).
 * @param {{ overrides?: Array<{ entityId: string, file: string, sha256?: string }> } | null} manifest
 * @param {{ baseUrl?: string }} [opts]
 * @returns {Promise<{ applied: string[], skipped: string[], totalSwapped: number }>}
 */
export async function applyProdMeshOverrides(api, manifest, { baseUrl = 'assets/studio/meshes/' } = {}) {
  const list = Array.isArray(manifest?.overrides) ? manifest.overrides : [];
  if (list.length === 0 || !api) return { applied: [], skipped: [], totalSwapped: 0 };

  const { collectEntityMeshTargets, loadAndApplyGlbOverride } = await import('./meshOverrideLoader.js');
  const applied = [];
  const skipped = [];
  let totalSwapped = 0;

  for (const entry of list) {
    const eid = entry?.entityId;
    const file = typeof entry?.file === 'string' ? entry.file.replace(/^\/+/, '') : '';
    if (!isAllowedStudioEntityId(eid) || !/^[a-z0-9_]+\.glb$/i.test(file)) {
      skipped.push(String(eid || 'unknown'));
      continue;
    }
    const targets = collectEntityMeshTargets(api, eid);
    if (targets.size === 0) {
      skipped.push(eid);
      continue;
    }
    try {
      const res = await loadAndApplyGlbOverride(`${baseUrl}${file}`, targets);
      if (res.swapped > 0) {
        applied.push(eid);
        totalSwapped += res.swapped;
      } else {
        skipped.push(eid);
      }
    } catch {
      skipped.push(eid);
    }
  }
  return { applied, skipped, totalSwapped };
}
