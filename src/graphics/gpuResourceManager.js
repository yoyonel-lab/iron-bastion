/**
 * Centralized GPU Resource Manager & Registry (Deep Module, zero per-frame allocations).
 *
 * Tracks RenderTarget providers, secondary pass scenes (shadow / reflection) with attribute &
 * triangle contracts, shared custom material factories (eliminating duplicate ShaderMaterials),
 * resource ownership tags (`owner` / `scope`), and atomic scoped disposal (`disposeScope`).
 *
 * Zero Three.js heavy runtime overhead: `vramAudit.js` remains lazy-loaded and queries this
 * registry only when `[F2]`, `auditVram()`, or CI `task audit:gpu` runs.
 */

function safeDispose(resource) {
  if (!resource) return false;
  if (resource.depthTexture && typeof resource.depthTexture.dispose === 'function') {
    resource.depthTexture.dispose();
  }
  if (typeof resource.dispose === 'function') {
    resource.dispose();
    return true;
  }
  return false;
}

function resolveGetter(valueOrFn) {
  return typeof valueOrFn === 'function' ? valueOrFn() : valueOrFn;
}

/** Tags any Three.js resource (Mesh, Group, Texture, BufferGeometry, Material, RT) with owner/scope metadata. */
export function tagGpuResource(resource, { owner = 'unknown', scope = 'global', label = null } = {}) {
  if (!resource || typeof resource !== 'object') return resource;
  if (!resource.userData || typeof resource.userData !== 'object') {
    resource.userData = {};
  }
  resource.userData.gpuOwner = owner;
  resource.userData.gpuScope = scope;
  if (label && !resource.name) resource.name = label;
  return resource;
}

/** Collects `BufferGeometry -> Set<Material>` map across a Three.js hierarchy. */
export function collectGeometryMaterialMap(root) {
  const geoMats = new Map();
  if (!root?.traverse) return geoMats;
  root.traverse((obj) => {
    const geo = obj.geometry;
    if (!geo?.attributes || !obj.material) return;
    let entry = geoMats.get(geo);
    if (!entry) {
      entry = new Set();
      geoMats.set(geo, entry);
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      if (mats[i]) entry.add(mats[i]);
    }
  });
  return geoMats;
}

/** Returns true if a Three.js material reads vertex UVs. */
export function materialNeedsUv(mat) {
  return Boolean(mat.map || mat.alphaMap || mat.aoMap || mat.lightMap || mat.specularMap);
}

/**
 * Inspects unlit `MeshBasicMaterial`-only geometries for dead `normal` and unused `uv` VBOs.
 * Shared SSOT between `stripUnusedBasicAttributes` and `vramAudit.js`.
 */
export function inspectBasicMaterialAttrWaste(root) {
  const geoMats = collectGeometryMaterialMap(root);
  const items = [];
  for (const [geo, matSet] of geoMats.entries()) {
    const mats = [...matSet];
    if (mats.length === 0 || !mats.every((m) => m.isMeshBasicMaterial)) continue;
    const dropNormal = !mats.some((m) => Boolean(m.envMap)) && Boolean(geo.attributes.normal);
    const dropUv = !mats.some(materialNeedsUv) && Boolean(geo.attributes.uv);
    if (!dropNormal && !dropUv) continue;
    const normalBytes = dropNormal ? geo.attributes.normal.array?.byteLength || 0 : 0;
    const uvBytes = dropUv ? geo.attributes.uv.array?.byteLength || 0 : 0;
    items.push({ geo, dropNormal, dropUv, normalBytes, uvBytes });
  }
  return items;
}

/**
 * Strips dead `normal` and unused `uv` VBO attributes from geometries exclusively rendered
 * with unlit `MeshBasicMaterial` (never touches shared geometries used by lit/custom shaders).
 */
export function stripUnusedBasicAttributes(root) {
  const waste = inspectBasicMaterialAttrWaste(root);
  let strippedGeos = 0;
  let freedBytes = 0;
  for (let i = 0; i < waste.length; i++) {
    const { geo, dropNormal, dropUv, normalBytes, uvBytes } = waste[i];
    if (dropNormal) {
      freedBytes += normalBytes;
      geo.deleteAttribute('normal');
    }
    if (dropUv) {
      freedBytes += uvBytes;
      geo.deleteAttribute('uv');
    }
    strippedGeos++;
  }
  return { strippedGeos, freedBytes };
}

/**
 * Creates a centralized GPU Resource Manager owned by `GraphicEngine`.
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
    if (!list) {
      list = [];
      scopedDisposables.set(scope, list);
    }
    list.push({ resource, owner, kind });
    tagGpuResource(resource, { owner, scope });
    return resource;
  }

  function registerRenderTarget(
    id,
    rt,
    { owner = 'unknown', role = 'scene_3d', scope = 'global', usesStencil = false } = {}
  ) {
    if (!id || !rt) return rt;
    staticRts.set(id, { name: id, rt, owner, role, scope, usesStencil });
    trackDisposable(scope, rt, { owner, kind: 'renderTarget' });
    return rt;
  }

  function unregisterRenderTarget(id) {
    return staticRts.delete(id);
  }

  function registerRenderTargetProvider(id, getEntries, { owner = id, scope = 'global' } = {}) {
    if (!id || typeof getEntries !== 'function') return;
    rtProviders.set(id, { id, owner, scope, getEntries });
  }

  function registerPassScene(
    id,
    sceneOrGetter,
    { owner = id, scope = 'global', maxTris = null, allowedAttrs = null } = {}
  ) {
    if (!id || !sceneOrGetter) return;
    passScenes.set(id, {
      id,
      owner,
      scope,
      maxTris,
      allowedAttrs: Array.isArray(allowedAttrs) ? [...allowedAttrs] : null,
      getScene: () => resolveGetter(sceneOrGetter),
    });
  }

  function getOrCreateMaterial(key, factory, { owner = 'unknown', scope = 'global' } = {}) {
    const existing = sharedMaterials.get(key);
    if (existing) return existing.material;
    const material = factory();
    if (!material) return null;
    sharedMaterials.set(key, { key, material, owner, scope });
    trackDisposable(scope, material, { owner, kind: 'material' });
    return material;
  }

  function collectRenderTargets() {
    const out = [];
    for (const entry of staticRts.values()) {
      out.push(entry);
    }
    for (const prov of rtProviders.values()) {
      const items = prov.getEntries() || [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (!item?.rt) continue;
        out.push({
          ...item,
          owner: item.owner || prov.owner,
          scope: item.scope || prov.scope,
        });
      }
    }
    return out;
  }

  function collectPassScenes() {
    const out = [];
    for (const entry of passScenes.values()) {
      const scene = entry.getScene();
      out.push({
        id: entry.id,
        owner: entry.owner,
        scope: entry.scope,
        maxTris: entry.maxTris,
        allowedAttrs: entry.allowedAttrs,
        scene: scene || null,
      });
    }
    return out;
  }

  function purgeMapByScope(map, scope) {
    for (const [key, entry] of map.entries()) {
      if (entry.scope === scope) map.delete(key);
    }
  }

  function disposeSingleScope(sc) {
    let count = 0;
    const list = scopedDisposables.get(sc);
    if (list) {
      for (let i = 0; i < list.length; i++) {
        if (safeDispose(list[i].resource)) count++;
      }
      scopedDisposables.delete(sc);
    }
    purgeMapByScope(staticRts, sc);
    purgeMapByScope(sharedMaterials, sc);
    disposedScopes.add(sc);
    return count;
  }

  function disposeScope(scope) {
    let disposedCount = 0;
    const targets = scope === 'all' ? [...scopedDisposables.keys()] : [scope];
    for (let t = 0; t < targets.length; t++) {
      disposedCount += disposeSingleScope(targets[t]);
    }
    return disposedCount;
  }

  function getSnapshot() {
    const scopes = {};
    for (const [sc, list] of scopedDisposables.entries()) {
      scopes[sc] = list.length;
    }
    return {
      rtProviders: [...rtProviders.keys()],
      staticRenderTargets: [...staticRts.keys()],
      passScenes: [...passScenes.keys()],
      sharedMaterials: [...sharedMaterials.keys()],
      scopes,
      disposedScopes: [...disposedScopes],
    };
  }

  return {
    tagResource: tagGpuResource,
    trackDisposable,
    registerRenderTarget,
    unregisterRenderTarget,
    registerRenderTargetProvider,
    registerPassScene,
    getOrCreateMaterial,
    collectRenderTargets,
    collectPassScenes,
    disposeScope,
    getSnapshot,
  };
}
