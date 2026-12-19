// @ts-check
function safeDispose(resource) {
  if (!resource) return false;
  resource.depthTexture?.dispose?.();
  if (typeof resource.dispose !== 'function') return false;
  resource.dispose();
  return true;
}

export function tagGpuResource(resource, { owner = 'unknown', scope = 'global', label = null } = {}) {
  if (!resource || typeof resource !== 'object') return resource;
  if (!resource.userData || typeof resource.userData !== 'object') resource.userData = {};
  resource.userData.gpuOwner = owner;
  resource.userData.gpuScope = scope;
  if (label && !resource.name) resource.name = label;
  return resource;
}

export function collectGeometryMaterialMap(root) {
  const geoMats = new Map();
  root?.traverse?.((obj) => {
    if (!obj.geometry?.attributes || !obj.material) return;
    let entry = geoMats.get(obj.geometry);
    if (!entry) geoMats.set(obj.geometry, (entry = new Set()));
    for (const m of Array.isArray(obj.material) ? obj.material : [obj.material]) if (m) entry.add(m);
  });
  return geoMats;
}

export const materialNeedsUv = (mat) =>
  Boolean(mat.map || mat.alphaMap || mat.aoMap || mat.lightMap || mat.specularMap);

export function inspectBasicMaterialAttrWaste(root) {
  const items = [];
  for (const [geo, matSet] of collectGeometryMaterialMap(root).entries()) {
    const mats = [...matSet];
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
      if (id && typeof getEntries === 'function') rtProviders.set(id, { id, owner, scope, getEntries });
    },
    registerPassScene: (
      id,
      sceneOrGetter,
      { owner = id, scope = 'global', maxTris = null, allowedAttrs = null } = {}
    ) => {
      if (!id || !sceneOrGetter) return;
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
      for (const sc of scope === 'all' ? [...scopedDisposables.keys()] : [scope]) count += disposeSingleScope(sc);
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
