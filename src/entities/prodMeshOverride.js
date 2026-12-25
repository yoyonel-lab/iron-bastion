// @ts-check
/**
 * Opt-in production GLB mesh override applicator (Phase 1.5B).
 * Loaded lazily ONLY when `assets/studio/meshes/manifest.json` publishes >= 1 override.
 * Swaps BufferGeometries in-place (`+0` draw calls, `+0` shader recompile).
 */
import { STUDIO_ENTITY_SPECS, isAllowedStudioEntityId } from '../core/studioContracts.js';

async function applySingleProdOverride(api, entry, baseUrl, loadAndApplyGlbOverride, collectEntityMeshTargets) {
  const eid = entry?.entityId;
  const file = typeof entry?.file === 'string' ? entry.file.replace(/^\/+/, '') : '';
  if (!isAllowedStudioEntityId(eid) || !/^[a-z0-9_]+\.glb$/i.test(file)) {
    return { status: 'skipped', id: String(eid || 'unknown'), swapped: 0 };
  }
  const targets = collectEntityMeshTargets(api, eid);
  if (targets.size === 0) return { status: 'skipped', id: eid, swapped: 0 };
  try {
    const res = await loadAndApplyGlbOverride(`${baseUrl}${file}`, targets);
    return res.swapped > 0
      ? { status: 'applied', id: eid, swapped: res.swapped }
      : { status: 'skipped', id: eid, swapped: 0 };
  } catch {
    return { status: 'skipped', id: eid, swapped: 0 };
  }
}

/**
 * Applies published GLB mesh overrides listed in `manifest` onto live scene entities.
 * When `sector` is provided, only entities belonging to that sector are applied (used on lazy hydration).
 * @param {Record<string, any>} api Scene entity handles (`arwing`, `boss`, `arenas`, `sceneryList`, ...).
 * @param {{ overrides?: Array<{ entityId: string, file: string, sha256?: string }> } | null} manifest
 * @param {{ baseUrl?: string, sector?: number | null }} [opts]
 * @returns {Promise<{ applied: string[], skipped: string[], totalSwapped: number }>}
 */
export async function applyProdMeshOverrides(
  api,
  manifest,
  { baseUrl = 'assets/studio/meshes/', sector = null } = {}
) {
  const list = Array.isArray(manifest?.overrides) ? manifest.overrides : [];
  if (list.length === 0 || !api) return { applied: [], skipped: [], totalSwapped: 0 };

  const { collectEntityMeshTargets, loadAndApplyGlbOverride } = await import('./meshOverrideLoader.js');
  const applied = [];
  const skipped = [];
  let totalSwapped = 0;

  for (const entry of list) {
    const eid = entry?.entityId;
    if (sector != null && isAllowedStudioEntityId(eid) && STUDIO_ENTITY_SPECS[eid]?.sector !== sector) {
      continue;
    }
    const r = await applySingleProdOverride(
      api,
      entry,
      baseUrl,
      loadAndApplyGlbOverride,
      collectEntityMeshTargets
    );
    if (r.status === 'applied') {
      applied.push(r.id);
      totalSwapped += r.swapped;
    } else {
      skipped.push(r.id);
    }
  }
  return { applied, skipped, totalSwapped };
}
