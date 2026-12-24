// @ts-check
/**
 * @typedef {Object} GpuTagOptions
 * @property {string} [owner='unknown']
 * @property {string} [scope='global']
 * @property {string | null} [label=null]
 */

/**
 * @typedef {Object} BasicMaterialAttrWaste
 * @property {import('three').BufferGeometry} geo
 * @property {boolean} dropNormal
 * @property {boolean} dropUv
 * @property {number} normalBytes - Unused normal attribute buffer size in bytes.
 * @property {number} uvBytes - Unused UV attribute buffer size in bytes.
 */

/**
 * Safely disposes a Three.js GPU resource and any attached `depthTexture`.
 * @param {any} resource
 * @returns {boolean} True when `.dispose()` was invoked.
 */
function safeDispose(resource) {
  if (!resource) return false;
  resource.depthTexture?.dispose?.();
  if (typeof resource.dispose !== 'function') return false;
  resource.dispose();
  return true;
}

/**
 * Attaches `gpuOwner`, `gpuScope`, and an optional fallback `.name` to a Three.js GPU resource `userData`.
 * @template T
 * @param {T} resource
 * @param {GpuTagOptions} [opts]
 * @returns {T}
 */
export function tagGpuResource(resource, { owner = 'unknown', scope = 'global', label = null } = {}) {
  if (!resource || typeof resource !== 'object') return resource;
  const r = /** @type {any} */ (resource);
  if (!r.userData || typeof r.userData !== 'object') r.userData = {};
  r.userData.gpuOwner = owner;
  r.userData.gpuScope = scope;
  if (label && !r.name) r.name = label;
  return resource;
}

/**
 * Traverses a Three.js scene graph and maps each `BufferGeometry` to the `Set` of materials bound to it.
 * @param {import('three').Object3D | null | undefined} root
 * @returns {Map<import('three').BufferGeometry, Set<import('three').Material>>}
 */
export function collectGeometryMaterialMap(root) {
  const geoMats = new Map();
  root?.traverse?.((obj) => {
    const o = /** @type {any} */ (obj);
    if (!o.geometry?.attributes || !o.material) return;
    let entry = geoMats.get(o.geometry);
    if (!entry) geoMats.set(o.geometry, (entry = new Set()));
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) if (m) entry.add(m);
  });
  return geoMats;
}

/**
 * Returns `true` when a material binds any UV-sampled texture slot (`map`, `alphaMap`, `aoMap`, `lightMap`, `specularMap`).
 * @param {any} mat
 * @returns {boolean}
 */
export const materialNeedsUv = (mat) =>
  Boolean(mat.map || mat.alphaMap || mat.aoMap || mat.lightMap || mat.specularMap);

/**
 * Inspects a scene graph for `MeshBasicMaterial`-only geometries that carry unused `normal` or `uv` attributes.
 * @param {import('three').Object3D | null | undefined} root
 * @returns {BasicMaterialAttrWaste[]}
 */
export function inspectBasicMaterialAttrWaste(root) {
  const items = [];
  for (const [geo, matSet] of collectGeometryMaterialMap(root).entries()) {
    const mats = /** @type {any[]} */ ([...matSet]);
    if (!mats.length || !mats.every((m) => m.isMeshBasicMaterial)) continue;
    const dropNormal = !mats.some((m) => Boolean(m.envMap)) && Boolean(geo.attributes.normal);
    const dropUv = !mats.some(materialNeedsUv) && Boolean(geo.attributes.uv);
    if (!dropNormal && !dropUv) continue;
    items.push({
      geo,
      dropNormal,
      dropUv,
      normalBytes: dropNormal ? geo.attributes.normal.array?.byteLength || 0 : 0,
      uvBytes: dropUv ? geo.attributes.uv.array?.byteLength || 0 : 0,
    });
  }
  return items;
}

/**
 * Deletes unused `normal` and `uv` vertex attributes on `MeshBasicMaterial`-only geometries under `root`.
 * @param {import('three').Object3D | null | undefined} root
 * @returns {{ strippedGeos: number, freedBytes: number }} Count of trimmed geometries and reclaimed bytes.
 */
export function stripUnusedBasicAttributes(root) {
  const waste = inspectBasicMaterialAttrWaste(root);
  let freedBytes = 0;
  for (const { geo, dropNormal, dropUv, normalBytes, uvBytes } of waste) {
    if (dropNormal) {
      freedBytes += normalBytes;
      geo.deleteAttribute('normal');
    }
    if (dropUv) {
      freedBytes += uvBytes;
      geo.deleteAttribute('uv');
    }
  }
  return { strippedGeos: waste.length, freedBytes };
}

/**
 * Creates a centralized GPU resource registry tracking scoped disposables, render targets, pass scenes,
 * and shared materials for VRAM governance and deterministic scope teardown (`disposeScope('all')`).
 */
export function createGpuResourceManager() {
  const rtProviders = new Map();
  const staticRts = new Map();
  const passScenes = new Map();
  const sharedMaterials = new Map();
  const scopedDisposables = new Map();
  const disposedScopes = new Set();

  function trackDisposable(scope, resource, { owner = 'unknown', kind = 'resource' } = {}) {
    if (!scope || !resource) return resource;
    disposedScopes.delete(scope);
    let list = scopedDisposables.get(scope);
    if (!list) scopedDisposables.set(scope, (list = []));
    list.push({ resource, owner, kind });
    return tagGpuResource(resource, { owner, scope });
  }

  function purgeScope(map, sc) {
    for (const [k, e] of map.entries()) if (e.scope === sc) map.delete(k);
  }

  function disposeSingleScope(sc) {
    let count = 0;
    const list = scopedDisposables.get(sc);
    if (list) {
      for (const item of list) if (safeDispose(item.resource)) count++;
      scopedDisposables.delete(sc);
    }
    purgeScope(staticRts, sc);
    purgeScope(rtProviders, sc);
    purgeScope(passScenes, sc);
    purgeScope(sharedMaterials, sc);
    disposedScopes.add(sc);
    return count;
  }

  return {
    tagResource: tagGpuResource,
    trackDisposable,
    registerRenderTarget: (
      id,
      rt,
      { owner = 'unknown', role = 'scene_3d', scope = 'global', usesStencil = false } = {}
    ) => {
      if (!id || !rt) return rt;
      staticRts.set(id, { name: id, rt, owner, role, scope, usesStencil });
      return trackDisposable(scope, rt, { owner, kind: 'renderTarget' });
    },
    unregisterRenderTarget: (id) => staticRts.delete(id),
    registerRenderTargetProvider: (id, getEntries, { owner = id, scope = 'global' } = {}) => {
      if (id && typeof getEntries === 'function') {
        disposedScopes.delete(scope);
        rtProviders.set(id, { id, owner, scope, getEntries });
      }
    },
    registerPassScene: (
      id,
      sceneOrGetter,
      { owner = id, scope = 'global', maxTris = null, allowedAttrs = null } = {}
    ) => {
      if (!id || !sceneOrGetter) return;
      disposedScopes.delete(scope);
      passScenes.set(id, {
        id,
        owner,
        scope,
        maxTris,
        allowedAttrs: Array.isArray(allowedAttrs) ? [...allowedAttrs] : null,
        getScene: typeof sceneOrGetter === 'function' ? sceneOrGetter : () => sceneOrGetter,
      });
    },
    getOrCreateMaterial: (key, factory, { owner = 'unknown', scope = 'global' } = {}) => {
      const existing = sharedMaterials.get(key);
      if (existing) return existing.material;
      const material = factory();
      if (!material) return null;
      sharedMaterials.set(key, { key, material, owner, scope });
      return trackDisposable(scope, material, { owner, kind: 'material' });
    },
    collectRenderTargets: () => {
      const out = [...staticRts.values()];
      for (const prov of rtProviders.values()) {
        for (const item of prov.getEntries() || []) {
          if (item?.rt) out.push({ ...item, owner: item.owner || prov.owner, scope: item.scope || prov.scope });
        }
      }
      return out;
    },
    collectPassScenes: () =>
      [...passScenes.values()].map((e) => ({
        id: e.id,
        owner: e.owner,
        scope: e.scope,
        maxTris: e.maxTris,
        allowedAttrs: e.allowedAttrs,
        scene: e.getScene() || null,
      })),
    disposeScope: (scope) => {
      let count = 0;
      const targetScopes =
        scope === 'all'
          ? (() => {
              const u = new Set(scopedDisposables.keys());
              for (const e of staticRts.values()) if (e.scope) u.add(e.scope);
              for (const e of sharedMaterials.values()) if (e.scope) u.add(e.scope);
              for (const e of rtProviders.values()) if (e.scope) u.add(e.scope);
              for (const e of passScenes.values()) if (e.scope) u.add(e.scope);
              return [...u];
            })()
          : [scope];
      for (const sc of targetScopes) count += disposeSingleScope(sc);
      return count;
    },
    getSnapshot: () => {
      const scopes = {};
      for (const [sc, list] of scopedDisposables.entries()) scopes[sc] = list.length;
      return {
        rtProviders: [...rtProviders.keys()],
        staticRenderTargets: [...staticRts.keys()],
        passScenes: [...passScenes.keys()],
        sharedMaterials: [...sharedMaterials.keys()],
        scopes,
        disposedScopes: [...disposedScopes],
      };
    },
  };
}
