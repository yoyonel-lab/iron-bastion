import * as THREE from 'three';
import { GPU_SHADER_BUDGET } from '../core/gpuBudgets.js';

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
  const d = tex.isData3DTexture ? Math.max(1, img?.depth || 1) : 1;
  if (w <= 0 || h <= 0) return 0;
  const faces = tex.isCubeTexture ? 6 : 1;
  const bpp =
    tex.format === THREE.DepthFormat
      ? tex.type === THREE.UnsignedShortType
        ? 2
        : 4
      : channelCount(tex.format) * bytesPerChannel(tex.type);
  const mipMul = tex.generateMipmaps ? 4 / 3 : 1;
  return Math.round(w * h * d * bpp * faces * mipMul);
}

/** Estimates exact GPU memory bytes for a WebGLRenderTarget (color + depth + MSAA backing). */
export function estimateRenderTargetBytes(rt) {
  if (!rt || rt.width <= 0 || rt.height <= 0) return { total: 0, color: 0, depth: 0 };
  const px = rt.width * rt.height;
  const msaa = Math.max(1, rt.samples || 0);
  const tex = rt.texture;
  const colorBpp = tex ? channelCount(tex.format) * bytesPerChannel(tex.type) : 0;
  const mipMul = tex?.generateMipmaps ? 4 / 3 : 1;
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

function countGeoTriangles(geo) {
  if (!geo) return 0;
  if (geo.index) return Math.round(geo.index.count / 3);
  const pos = geo.attributes?.position;
  return pos ? Math.round(pos.count / 3) : 0;
}

function resolveOwner(obj, fallback = 'scene') {
  let cur = obj;
  while (cur) {
    if (cur.userData?.gpuOwner) return cur.userData.gpuOwner;
    cur = cur.parent;
  }
  return fallback;
}

function addOwnerBytes(byOwner, owner, bucket, bytes) {
  const key = owner || 'scene';
  if (!byOwner[key]) byOwner[key] = { rtBytes: 0, texBytes: 0, geoBytes: 0 };
  byOwner[key][bucket] += bytes;
}

function collectMaterialTextures(mat, owner, seenTex, out, byOwner) {
  if (!mat) return;
  for (const key in mat) {
    const val = mat[key];
    if (val?.isTexture && !seenTex.has(val)) {
      seenTex.add(val);
      const bytes = estimateTextureBytes(val);
      const texOwner = val.userData?.gpuOwner || owner;
      out.push({ name: val.name || `${mat.name || mat.type}.${key}`, owner: texOwner, bytes, tex: val });
      addOwnerBytes(byOwner, texOwner, 'texBytes', bytes);
    }
  }
  if (mat.uniforms) {
    for (const uKey in mat.uniforms) {
      const val = mat.uniforms[uKey]?.value;
      if (val?.isTexture && !seenTex.has(val)) {
        seenTex.add(val);
        const bytes = estimateTextureBytes(val);
        const texOwner = val.userData?.gpuOwner || owner;
        out.push({ name: val.name || `uniform.${uKey}`, owner: texOwner, bytes, tex: val });
        addOwnerBytes(byOwner, texOwner, 'texBytes', bytes);
      }
    }
  }
}

function auditBasicMaterialAttrWaste(scene, warnings) {
  if (!scene?.traverse) return 0;
  const geoMats = new Map();
  scene.traverse((obj) => {
    const geo = obj.geometry;
    if (!geo?.attributes || !obj.material) return;
    let entry = geoMats.get(geo);
    if (!entry) {
      entry = { mats: new Set(), name: obj.name || geo.name || geo.type || 'geo' };
      geoMats.set(geo, entry);
    }
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      if (mats[i]) entry.mats.add(mats[i]);
    }
  });
  let totalWasteBytes = 0;
  let count = 0;
  for (const [geo, info] of geoMats.entries()) {
    const mats = [...info.mats];
    if (mats.length === 0 || !mats.every((m) => m.isMeshBasicMaterial)) continue;
    const needsNormal = mats.some((m) => Boolean(m.envMap));
    const needsUv = mats.some((m) => Boolean(m.map || m.alphaMap || m.aoMap || m.lightMap || m.specularMap));
    const normB = !needsNormal ? geo.attributes.normal?.array?.byteLength || 0 : 0;
    const uvB = !needsUv ? geo.attributes.uv?.array?.byteLength || 0 : 0;
    if (normB + uvB > 0) {
      totalWasteBytes += normB + uvB;
      count++;
    }
  }
  if (totalWasteBytes >= 2048) {
    const wastedKB = Math.round(totalWasteBytes / 1024);
    warnings.push({
      code: 'BASIC_MAT_UNUSED_ATTRS',
      severity: 'error',
      name: 'scene.basicMaterials',
      wastedKB,
      message: `${count} unlit MeshBasicMaterial geometry(ies) carry ${wastedKB} KB of dead normal/uv VBOs`,
    });
  }
  return Math.round(totalWasteBytes / 1024);
}

function collectSceneResources(scene, seenGeo, seenTex, geos, texs, byOwner) {
  if (!scene?.traverse) return;
  if (scene.environment?.isTexture && !seenTex.has(scene.environment)) {
    seenTex.add(scene.environment);
    const bytes = estimateTextureBytes(scene.environment);
    const envOwner = scene.environment.userData?.gpuOwner || 'environment';
    texs.push({ name: 'scene.environment', owner: envOwner, bytes, tex: scene.environment });
    addOwnerBytes(byOwner, envOwner, 'texBytes', bytes);
  }
  scene.traverse((obj) => {
    const owner = resolveOwner(obj, 'scene');
    if (obj.geometry && !seenGeo.has(obj.geometry)) {
      seenGeo.add(obj.geometry);
      const bytes = estimateGeometryBytes(obj.geometry);
      geos.push({ name: obj.geometry.name || obj.name || obj.type || 'geo', owner, bytes, geo: obj.geometry });
      addOwnerBytes(byOwner, owner, 'geoBytes', bytes);
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (let i = 0; i < mats.length; i++) collectMaterialTextures(mats[i], owner, seenTex, texs, byOwner);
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

function checkPassObjectAttrs(obj, tag, allowedSet, warnings) {
  if (!allowedSet) return;
  const geo = obj.geometry;
  const extraAttrs = Object.keys(geo.attributes || {}).filter((k) => !allowedSet.has(k));
  if (extraAttrs.length === 0) return;
  let extraBytes = 0;
  for (let i = 0; i < extraAttrs.length; i++) {
    extraBytes += geo.attributes[extraAttrs[i]]?.array?.byteLength || 0;
  }
  const code = tag.startsWith('shadow') ? 'SHADOW_GEO_EXTRA_ATTRS' : 'PASS_GEO_EXTRA_ATTRS';
  warnings.push({
    code,
    severity: 'error',
    name: `${tag}:${obj.name || 'caster'}`,
    wastedKB: Math.round(extraBytes / 1024),
    message: `${tag} mesh carries disallowed attributes: ${extraAttrs.join(', ')}`,
  });
}

function auditPassSceneEntry(entry, seenGeo, geos, byOwner, warnings) {
  const { id, owner, scene, allowedAttrs, maxTris } = entry;
  if (!scene?.traverse) return { id, owner, drawCalls: 0, tris: 0, maxTris, overBudget: false };
  const allowedSet = Array.isArray(allowedAttrs) ? new Set(allowedAttrs) : null;
  let drawCalls = 0;
  let tris = 0;
  scene.traverse((obj) => {
    const geo = obj.geometry;
    if (!geo) return;
    if (!seenGeo.has(geo)) {
      seenGeo.add(geo);
      const bytes = estimateGeometryBytes(geo);
      geos.push({ name: `${id}:${obj.name || obj.type}`, owner, bytes, geo });
      addOwnerBytes(byOwner, owner, 'geoBytes', bytes);
    }
    checkPassObjectAttrs(obj, id, allowedSet, warnings);
    if (obj.visible) {
      drawCalls++;
      tris += countGeoTriangles(geo) * (obj.isInstancedMesh ? obj.count : 1);
    }
  });
  const overBudget = Boolean(maxTris && tris > maxTris);
  if (overBudget) {
    warnings.push({
      code: 'PASS_TRIS_OVER_BUDGET',
      severity: 'error',
      name: id,
      wastedKB: 0,
      message: `${id}: ${tris} visible tris exceeds pass budget ${maxTris}`,
    });
  }
  return { id, owner, drawCalls, tris, maxTris, overBudget };
}

function gatherPassScenes(gpuManager, staticShadows) {
  if (gpuManager?.collectPassScenes) return gpuManager.collectPassScenes();
  const list = [];
  const dbg = staticShadows?.getDebugState?.();
  if (dbg?.shadowScene) {
    list.push({ id: 'shadowStatic', owner: 'staticShadows', scene: dbg.shadowScene, allowedAttrs: ['position'] });
  }
  if (dbg?.boss?.bossScene) {
    list.push({ id: 'shadowBoss', owner: 'staticShadows', scene: dbg.boss.bossScene, allowedAttrs: ['position'] });
  }
  return list;
}

function gatherTrackedRenderTargets(gpuManager, postfx, staticShadows, shadowDebugger, waterReflections) {
  if (gpuManager?.collectRenderTargets) return gpuManager.collectRenderTargets();
  const list = [];
  if (postfx?.getRenderTargets) {
    for (const rt of postfx.getRenderTargets()) list.push({ owner: 'postfx', ...rt });
  }
  if (waterReflections?.getRenderTargets) {
    for (const rt of waterReflections.getRenderTargets()) list.push({ owner: 'waterReflections', ...rt });
  }
  const sDbg = staticShadows?.getDebugState?.();
  if (sDbg?.renderTarget) {
    list.push({ name: 'shadow_static', owner: 'staticShadows', rt: sDbg.renderTarget, role: 'depth_only' });
  }
  if (sDbg?.boss?.renderTarget) {
    list.push({ name: 'shadow_boss', owner: 'staticShadows', rt: sDbg.boss.renderTarget, role: 'depth_only' });
  }
  if (shadowDebugger?.getRenderTargets) {
    for (const rt of shadowDebugger.getRenderTargets()) list.push({ owner: 'shadowDebugger', ...rt });
  }
  return list;
}

function readProgramGlslSignature(renderer, prog) {
  if (typeof prog?.vertexShader === 'string' && typeof prog?.fragmentShader === 'string') {
    return `${prog.vertexShader}\n---\n${prog.fragmentShader}`;
  }
  const gl = renderer?.getContext?.();
  if (gl && prog?.vertexShader && prog?.fragmentShader && typeof gl.getShaderSource === 'function') {
    const vs = gl.getShaderSource(prog.vertexShader) || '';
    const fs = gl.getShaderSource(prog.fragmentShader) || '';
    if (vs && fs) return `${vs}\n---\n${fs}`;
  }
  return null;
}

function findUnkeyedSceneShaders(scene) {
  const unkeyed = [];
  if (!scene?.traverse) return unkeyed;
  const seen = new Set();
  scene.traverse((obj) => {
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m || seen.has(m)) continue;
      seen.add(m);
      const isCustom = Boolean(m.isShaderMaterial || m.isRawShaderMaterial);
      const hasExplicitKey = Object.prototype.hasOwnProperty.call(m, 'customProgramCacheKey');
      if (isCustom && !hasExplicitKey) {
        unkeyed.push({ name: m.name || obj.name || m.type, owner: resolveOwner(obj, 'scene') });
      }
    }
  });
  return unkeyed;
}

function pushShaderBudgetWarnings(warnings, total, duplicateCount, unkeyed) {
  if (duplicateCount > GPU_SHADER_BUDGET.maxDuplicatePrograms) {
    warnings.push({
      code: 'DUPLICATE_SHADER_GLSL',
      severity: 'error',
      name: 'renderer.programs',
      wastedKB: 0,
      message: `${duplicateCount} duplicate compiled WebGL2 shader programs detected`,
    });
  }
  if (unkeyed.length > 0) {
    warnings.push({
      code: 'UNKEYED_CUSTOM_SHADER',
      severity: 'error',
      name: unkeyed[0].name,
      wastedKB: 0,
      message: `${unkeyed.length} custom ShaderMaterial(s) missing customProgramCacheKey`,
    });
  }
  if (total > GPU_SHADER_BUDGET.maxPrograms) {
    warnings.push({
      code: 'SHADER_PROGRAM_OVER_BUDGET',
      severity: 'error',
      name: 'renderer.programs',
      wastedKB: 0,
      message: `${total} compiled programs exceeds budget ${GPU_SHADER_BUDGET.maxPrograms}`,
    });
  }
}

function auditCompiledShaders(renderer, scene, warnings, enforceShaderBudgets) {
  const progs = renderer?.info?.programs || [];
  const sigMap = new Map();
  let duplicateCount = 0;
  const duplicates = [];

  for (let i = 0; i < progs.length; i++) {
    const p = progs[i];
    const sig = readProgramGlslSignature(renderer, p);
    if (!sig) continue;
    const prev = sigMap.get(sig);
    if (prev) {
      duplicateCount++;
      if (duplicates.length < 12) {
        duplicates.push({
          firstId: prev.id,
          dupId: p.id,
          cacheKey: String(p.cacheKey || '').slice(0, 96),
        });
      }
    } else {
      sigMap.set(sig, p);
    }
  }

  const unkeyed = findUnkeyedSceneShaders(scene);
  if (enforceShaderBudgets) pushShaderBudgetWarnings(warnings, progs.length, duplicateCount, unkeyed);

  return {
    total: progs.length,
    budget: GPU_SHADER_BUDGET.maxPrograms,
    duplicateCount,
    duplicates,
    unkeyedCount: unkeyed.length,
    unkeyed: unkeyed.slice(0, 10),
  };
}

function formatOwnerBreakdown(byOwner) {
  const out = {};
  for (const [owner, b] of Object.entries(byOwner)) {
    const total = b.rtBytes + b.texBytes + b.geoBytes;
    out[owner] = {
      rtKB: Math.round(b.rtBytes / 1024),
      texKB: Math.round(b.texBytes / 1024),
      geoKB: Math.round(b.geoBytes / 1024),
      totalKB: Math.round(total / 1024),
    };
  }
  return out;
}

/**
 * Full GPU / VRAM / Shader / Pass resource auditor & waste detector (zero runtime cost
 * unless explicitly called by `[F2]` Hardware Profiler, `auditVram()`, or CI `task audit:gpu`).
 */
export function auditGpuResources({
  scene = null,
  renderer = null,
  gpuManager = null,
  postfx = null,
  staticShadows = null,
  shadowDebugger = null,
  waterReflections = null,
  enforceShaderBudgets = false,
} = {}) {
  const warnings = [];
  const seenRt = new Set();
  const seenTex = new Set();
  const seenGeo = new Set();
  const rtEntries = [];
  const texEntries = [];
  const geoEntries = [];
  const byOwner = {};

  if (shadowDebugger && !shadowDebugger.isEnabled?.() && shadowDebugger.isAllocated?.()) {
    warnings.push({
      code: 'EAGER_DEBUG_ALLOC',
      severity: 'error',
      name: 'shadowDebugger',
      wastedKB: 0,
      message: 'shadowDebugger is allocated while disabled',
    });
  }

  const trackedRts = gatherTrackedRenderTargets(
    gpuManager,
    postfx,
    staticShadows,
    shadowDebugger,
    waterReflections
  );
  let rtBytes = 0;
  for (let i = 0; i < trackedRts.length; i++) {
    const entry = trackedRts[i];
    if (!entry?.rt || seenRt.has(entry.rt)) continue;
    seenRt.add(entry.rt);
    if (entry.rt.texture) seenTex.add(entry.rt.texture);
    if (entry.rt.depthTexture) seenTex.add(entry.rt.depthTexture);
    const est = estimateRenderTargetBytes(entry.rt);
    rtBytes += est.total;
    addOwnerBytes(byOwner, entry.owner || 'renderTarget', 'rtBytes', est.total);
    checkRenderTargetWaste(entry, est, warnings);
    rtEntries.push({
      name: entry.name,
      owner: entry.owner || 'renderTarget',
      role: entry.role,
      size: `${entry.rt.width}x${entry.rt.height}`,
      samples: entry.rt.samples || 0,
      totalKB: Math.round(est.total / 1024),
      colorKB: Math.round(est.color / 1024),
      depthKB: Math.round(est.depth / 1024),
    });
  }

  collectSceneResources(scene, seenGeo, seenTex, geoEntries, texEntries, byOwner);
  auditBasicMaterialAttrWaste(scene, warnings);
  const passEntries = gatherPassScenes(gpuManager, staticShadows);
  const passes = passEntries.map((entry) => auditPassSceneEntry(entry, seenGeo, geoEntries, byOwner, warnings));
  const shaders = auditCompiledShaders(renderer, scene, warnings, enforceShaderBudgets);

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
      programs: shaders.total,
      rendererTextures: mem.textures || 0,
      rendererGeometries: mem.geometries || 0,
    },
    shaders,
    passes,
    byOwner: formatOwnerBreakdown(byOwner),
    registry: gpuManager?.getSnapshot?.() || null,
    renderTargets: rtEntries.sort((a, b) => b.totalKB - a.totalKB),
    topTextures: texEntries
      .map((t) => ({ name: t.name, owner: t.owner, kb: Math.round(t.bytes / 1024) }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, 10),
    topGeometries: geoEntries
      .map((g) => ({ name: g.name, owner: g.owner, kb: Math.round(g.bytes / 1024) }))
      .sort((a, b) => b.kb - a.kb)
      .slice(0, 10),
  };
}
