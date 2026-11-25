import * as THREE from 'three';

function bytesPerChannel(type) {
  if (type === THREE.FloatType || type === THREE.UnsignedIntType || type === THREE.IntType) return 4;
  if (type === THREE.HalfFloatType || type === THREE.UnsignedShortType || type === THREE.ShortType) return 2;
  return 1;
}

function channelCount(format) {
  if (format === THREE.RedFormat || format === THREE.AlphaFormat || format === THREE.DepthFormat) return 1;
  if (format === THREE.RGFormat || format === THREE.DepthStencilFormat) return 2;
  if (format === THREE.RGBFormat) return 3;
  return 4;
}

function depthBytesPerPixel(depthTexture, hasDepthBuffer) {
  if (depthTexture) {
    return depthTexture.type === THREE.UnsignedShortType ? 2 : 4;
  }
  return hasDepthBuffer ? 4 : 0;
}

/** Estimates exact GPU memory bytes for a Three.js Texture (2D, Data, Canvas, Depth, Cube). */
export function estimateTextureBytes(tex) {
  if (!tex) return 0;
  const img = tex.image;
  const w = img?.width || img?.videoWidth || (Array.isArray(img) ? img[0]?.width : 0) || 0;
  const h = img?.height || img?.videoHeight || (Array.isArray(img) ? img[0]?.height : 0) || 0;
  if (w <= 0 || h <= 0) return 0;
  const faces = tex.isCubeTexture ? 6 : 1;
  const bpp =
    tex.format === THREE.DepthFormat
      ? tex.type === THREE.UnsignedShortType
        ? 2
        : 4
      : channelCount(tex.format) * bytesPerChannel(tex.type);
  const mipMul = tex.generateMipmaps ? 4 / 3 : 1;
  return Math.round(w * h * bpp * faces * mipMul);
}

/** Estimates exact GPU memory bytes for a WebGLRenderTarget (color + depth + MSAA backing). */
export function estimateRenderTargetBytes(rt) {
  if (!rt || rt.width <= 0 || rt.height <= 0) return { total: 0, color: 0, depth: 0 };
  const px = rt.width * rt.height;
  const msaa = Math.max(1, rt.samples || 0);
  const tex = rt.texture;
  const colorBpp = tex ? channelCount(tex.format) * bytesPerChannel(tex.type) : 0;
  const mipMul = tex?.generateMipmaps ? 4 / 3 : 1;
  // MSAA renderbuffer backing + resolved texture when samples > 1
  const color = Math.round(px * colorBpp * (msaa > 1 ? msaa + 1 : 1) * mipMul);
  const dBpp = depthBytesPerPixel(rt.depthTexture, Boolean(rt.depthBuffer));
  const depth = Math.round(px * dBpp * msaa);
  return { total: color + depth, color, depth };
}

/** Estimates exact VBO + IBO byte footprint for a BufferGeometry. */
export function estimateGeometryBytes(geo) {
  if (!geo?.attributes) return 0;
  let bytes = 0;
  const attrs = geo.attributes;
  for (const key in attrs) {
    const arr = attrs[key]?.array;
    if (arr?.byteLength) bytes += arr.byteLength;
  }
  if (geo.index?.array?.byteLength) bytes += geo.index.array.byteLength;
  return bytes;
}

function collectMaterialTextures(mat, seenTex, out) {
  if (!mat) return;
  for (const key in mat) {
    const val = mat[key];
    if (val?.isTexture && !seenTex.has(val)) {
      seenTex.add(val);
      out.push({ name: val.name || `${mat.name || mat.type}.${key}`, bytes: estimateTextureBytes(val), tex: val });
    }
  }
  if (mat.uniforms) {
    for (const uKey in mat.uniforms) {
      const val = mat.uniforms[uKey]?.value;
      if (val?.isTexture && !seenTex.has(val)) {
        seenTex.add(val);
        out.push({ name: val.name || `uniform.${uKey}`, bytes: estimateTextureBytes(val), tex: val });
      }
    }
  }
}

function collectSceneResources(scene, seenGeo, seenTex, geos, texs) {
  if (!scene?.traverse) return;
  if (scene.environment?.isTexture && !seenTex.has(scene.environment)) {
    seenTex.add(scene.environment);
    texs.push({
      name: 'scene.environment',
      bytes: estimateTextureBytes(scene.environment),
      tex: scene.environment,
    });
  }
  scene.traverse((obj) => {
    if (obj.geometry && !seenGeo.has(obj.geometry)) {
      seenGeo.add(obj.geometry);
      geos.push({
        name: obj.geometry.name || obj.name || obj.type || 'geo',
        bytes: estimateGeometryBytes(obj.geometry),
        geo: obj.geometry,
      });
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (let i = 0; i < mats.length; i++) collectMaterialTextures(mats[i], seenTex, texs);
  });
}

function checkRenderTargetWaste(entry, bytes, warnings) {
  const { name, rt, role } = entry;
  if (!rt) return;
  const px = rt.width * rt.height;
  if (role === 'depth_only' && rt.texture && rt.texture.format !== THREE.RedFormat) {
    const wastedBytes = px * Math.max(0, channelCount(rt.texture.format) - 1) * bytesPerChannel(rt.texture.type);
    warnings.push({
      code: 'DEPTH_ONLY_RT_RGBA',
      severity: 'error',
      name,
      wastedKB: Math.round(wastedBytes / 1024),
      message: `${name}: depth-only RT uses format=${rt.texture.format} instead of RedFormat`,
    });
  }
  if ((role === 'postfx_2d' || role === 'minmax_2d') && rt.depthBuffer) {
    warnings.push({
      code: 'UNUSED_RT_DEPTH_BUFFER',
      severity: 'error',
      name,
      wastedKB: Math.round((px * 4) / 1024),
      message: `${name}: 2D RT allocates an unused depth buffer`,
    });
  }
  if (role === 'minmax_2d' && rt.texture && channelCount(rt.texture.format) > 2) {
    const wastedBytes = px * (channelCount(rt.texture.format) - 2) * bytesPerChannel(rt.texture.type);
    warnings.push({
      code: 'OVERPROVISIONED_RT_CHANNELS',
      severity: 'error',
      name,
      wastedKB: Math.round(wastedBytes / 1024),
      message: `${name}: 2-channel Min/Max RT uses ${channelCount(rt.texture.format)} channels instead of RGFormat`,
    });
  }
  if (rt.stencilBuffer && !entry.usesStencil) {
    warnings.push({
      code: 'UNUSED_RT_STENCIL_BUFFER',
      severity: 'error',
      name,
      wastedKB: Math.round(px / 1024),
      message: `${name}: RT allocates an unused stencil buffer`,
    });
  }
  if (bytes.total === 0) {
    warnings.push({ code: 'ZERO_SIZE_RT', severity: 'warn', name, wastedKB: 0, message: `${name}: empty RT` });
  }
}

function collectShadowSceneAudit(staticShadows, seenGeo, geos, warnings) {
  const dbg = staticShadows?.getDebugState?.();
  if (!dbg) return;
  const checkScene = (sc, tag) => {
    if (!sc?.traverse) return;
    sc.traverse((obj) => {
      const geo = obj.geometry;
      if (!geo) return;
      if (!seenGeo.has(geo)) {
        seenGeo.add(geo);
        geos.push({ name: `${tag}:${obj.name || obj.type}`, bytes: estimateGeometryBytes(geo), geo });
      }
      const extraAttrs = Object.keys(geo.attributes || {}).filter((k) => k !== 'position');
      if (extraAttrs.length > 0) {
        let extraBytes = 0;
        for (let i = 0; i < extraAttrs.length; i++)
          extraBytes += geo.attributes[extraAttrs[i]]?.array?.byteLength || 0;
        warnings.push({
          code: 'SHADOW_GEO_EXTRA_ATTRS',
          severity: 'error',
          name: `${tag}:${obj.name || 'caster'}`,
          wastedKB: Math.round(extraBytes / 1024),
          message: `Shadow caster carries unused attributes: ${extraAttrs.join(', ')}`,
        });
      }
    });
  };
  checkScene(dbg.shadowScene, 'shadowStatic');
  checkScene(dbg.boss?.bossScene, 'shadowBoss');
}

function gatherTrackedRenderTargets(postfx, staticShadows, shadowDebugger, waterReflections) {
  const list = [];
  if (postfx?.getRenderTargets) {
    const pRts = postfx.getRenderTargets();
    for (let i = 0; i < pRts.length; i++) list.push(pRts[i]);
  }
  if (waterReflections?.getRenderTargets) {
    const wRts = waterReflections.getRenderTargets();
    for (let i = 0; i < wRts.length; i++) list.push(wRts[i]);
  }
  const sDbg = staticShadows?.getDebugState?.();
  if (sDbg?.renderTarget) list.push({ name: 'shadow_static', rt: sDbg.renderTarget, role: 'depth_only' });
  if (sDbg?.boss?.renderTarget) list.push({ name: 'shadow_boss', rt: sDbg.boss.renderTarget, role: 'depth_only' });
  if (shadowDebugger?.getRenderTargets) {
    const dRts = shadowDebugger.getRenderTargets();
    for (let i = 0; i < dRts.length; i++) list.push(dRts[i]);
  }
  return list;
}

/**
 * Full GPU / VRAM resource auditor & waste detector (zero runtime cost unless explicitly called
 * by `[F2]` Hardware Profiler, `window.__IRON_BASTION__.auditVram()`, or CI budget locks).
 */
export function auditGpuResources({
  scene = null,
  renderer = null,
  postfx = null,
  staticShadows = null,
  shadowDebugger = null,
  waterReflections = null,
} = {}) {
  const warnings = [];
  const seenRt = new Set();
  const seenTex = new Set();
  const seenGeo = new Set();
  const rtEntries = [];
  const texEntries = [];
  const geoEntries = [];

  if (shadowDebugger && !shadowDebugger.isEnabled?.() && shadowDebugger.isAllocated?.()) {
    warnings.push({
      code: 'EAGER_DEBUG_ALLOC',
      severity: 'error',
      name: 'shadowDebugger',
      wastedKB: 0,
      message: 'shadowDebugger is allocated while disabled',
    });
  }

  const trackedRts = gatherTrackedRenderTargets(postfx, staticShadows, shadowDebugger, waterReflections);
  let rtBytes = 0;
  for (let i = 0; i < trackedRts.length; i++) {
    const entry = trackedRts[i];
    if (!entry?.rt || seenRt.has(entry.rt)) continue;
    seenRt.add(entry.rt);
    if (entry.rt.texture) seenTex.add(entry.rt.texture);
    if (entry.rt.depthTexture) seenTex.add(entry.rt.depthTexture);
    const est = estimateRenderTargetBytes(entry.rt);
    rtBytes += est.total;
    checkRenderTargetWaste(entry, est, warnings);
    rtEntries.push({
      name: entry.name,
      role: entry.role,
      size: `${entry.rt.width}x${entry.rt.height}`,
      samples: entry.rt.samples || 0,
      totalKB: Math.round(est.total / 1024),
      colorKB: Math.round(est.color / 1024),
      depthKB: Math.round(est.depth / 1024),
    });
  }

  collectSceneResources(scene, seenGeo, seenTex, geoEntries, texEntries);
  collectShadowSceneAudit(staticShadows, seenGeo, geoEntries, warnings);

  let texBytes = 0;
  for (let i = 0; i < texEntries.length; i++) texBytes += texEntries[i].bytes;
  let geoBytes = 0;
  for (let i = 0; i < geoEntries.length; i++) geoBytes += geoEntries[i].bytes;

  const totalBytes = rtBytes + texBytes + geoBytes;
  const wastedKB = warnings.reduce((sum, w) => sum + (w.wastedKB || 0), 0);
  const mem = renderer?.info?.memory || { geometries: 0, textures: 0 };

  return {
    totalKB: Math.round(totalBytes / 1024),
    totalMB: +(totalBytes / (1024 * 1024)).toFixed(2),
    rtKB: Math.round(rtBytes / 1024),
    rtMB: +(rtBytes / (1024 * 1024)).toFixed(2),
    texKB: Math.round(texBytes / 1024),
    texMB: +(texBytes / (1024 * 1024)).toFixed(2),
    geoKB: Math.round(geoBytes / 1024),
    geoMB: +(geoBytes / (1024 * 1024)).toFixed(2),
    wastedKB,
    ok: warnings.filter((w) => w.severity === 'error').length === 0,
    warnings,
    counts: {
      rts: rtEntries.length,
      textures: texEntries.length,
      geometries: geoEntries.length,
      rendererTextures: mem.textures || 0,
      rendererGeometries: mem.geometries || 0,
    },
    renderTargets: rtEntries.sort((a, b) => b.totalKB - a.totalKB),
    topTextures: texEntries
      .map((t) => ({ name: t.name, kb: Math.round(t.bytes / 1024) }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, 10),
    topGeometries: geoEntries
      .map((g) => ({ name: g.name, kb: Math.round(g.bytes / 1024) }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, 10),
  };
}
