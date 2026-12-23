// @ts-check
/**
 * GPU VRAM, render-target, geometry VBO, pass attribute, and compiled GLSL shader duplicate auditor.
 * Inspects scene, render targets, shadow/reflection pass scenes, and `renderer.info.programs`.
 *
 * @module graphics/vramAudit
 */

import * as THREE from 'three';
import { GPU_SHADER_BUDGET } from '../core/gpuBudgets.js';
import { inspectBasicMaterialAttrWaste } from './gpuResourceManager.js';

const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1048576;
const BASIC_ATTR_WASTE_THRESHOLD_BYTES = 2048;
const TOP_RESOURCES_LIMIT = 10;

const toKB = (b) => Math.round(b / BYTES_PER_KB);
const toMB = (b) => +(b / BYTES_PER_MB).toFixed(2);
const warn = (ws, code, name, message, wastedKB = 0, severity = 'error') =>
  ws.push({ code, severity, name, wastedKB, message });

function bytesPerChannel(type) {
  if (type === THREE.FloatType || type === THREE.UnsignedIntType || type === THREE.IntType) return 4;
  return type === THREE.HalfFloatType || type === THREE.UnsignedShortType || type === THREE.ShortType ? 2 : 1;
}

function channelCount(format) {
  if (format === THREE.RedFormat || format === THREE.AlphaFormat || format === THREE.DepthFormat) return 1;
  if (format === THREE.RGFormat || format === THREE.DepthStencilFormat) return 2;
  return format === THREE.RGBFormat ? 3 : 4;
}

function sumManualMipPixels(mipmaps, defaultDepth) {
  if (!Array.isArray(mipmaps) || mipmaps.length === 0) return 0;
  let total = 0;
  for (const m of mipmaps) {
    const [mw, mh] = [m?.width || 0, m?.height || 0];
    if (mw > 0 && mh > 0) total += mw * mh * Math.max(1, m?.depth || defaultDepth);
  }
  return total;
}

/**
 * Estimates GPU texture memory footprint (`bytes`) accounting for pixel format, channel type,
 * manual mip storage vs `generateMipmaps` 4/3 factor, 3D depth, and cubemap 6 faces.
 *
 * @param {(THREE.Texture & Record<string, any>) | null | undefined} tex - Three.js texture.
 * @returns {number} Estimated VRAM size in bytes (`bytes`).
 */
export function estimateTextureBytes(tex) {
  if (!tex) return 0;
  const img = tex.image;
  const w = img?.width || img?.videoWidth || (Array.isArray(img) ? img[0]?.width : 0) || 0;
  const h = img?.height || img?.videoHeight || (Array.isArray(img) ? img[0]?.height : 0) || 0;
  if (w <= 0 || h <= 0) return 0;
  const bpp =
    tex.format === THREE.DepthFormat
      ? tex.type === THREE.UnsignedShortType
        ? 2
        : 4
      : channelCount(tex.format) * bytesPerChannel(tex.type);
  const depth = Math.max(1, img?.depth || 1);
  const faces = tex.isCubeTexture ? 6 : 1;
  const hasManualMipStorage = (tex.isDataTexture || tex.isCompressedTexture) && !tex.generateMipmaps;
  const mipPx = hasManualMipStorage ? sumManualMipPixels(tex.mipmaps, depth) : 0;
  if (mipPx > 0) return Math.round(mipPx * bpp * faces);
  return Math.round(w * h * depth * bpp * faces * (tex.generateMipmaps ? 4 / 3 : 1));
}

/**
 * Estimates GPU render-target memory footprint (`bytes`) across color, MSAA resolve, mipmaps, and depth buffers.
 *
 * @param {(THREE.WebGLRenderTarget & Record<string, any>) | null | undefined} rt - Three.js render target (2D or cubemap).
 * @returns {{ total: number, color: number, depth: number }} Byte breakdown (`bytes`).
 */
export function estimateRenderTargetBytes(rt) {
  if (!rt || rt.width <= 0 || rt.height <= 0) return { total: 0, color: 0, depth: 0 };
  const px = rt.width * rt.height * (rt.isWebGLCubeRenderTarget ? 6 : 1);
  const msaa = Math.max(1, rt.samples || 0);
  const tex = rt.texture;
  const color = Math.round(
    px *
      (tex ? channelCount(tex.format) * bytesPerChannel(tex.type) : 0) *
      (msaa > 1 ? msaa + 1 : 1) *
      (tex?.generateMipmaps ? 4 / 3 : 1)
  );
  const dBpp = rt.depthTexture
    ? rt.depthTexture.type === THREE.UnsignedShortType
      ? 2
      : 4
    : rt.depthBuffer
      ? 4
      : 0;
  const depth = Math.round(px * dBpp * msaa);
  return { total: color + depth, color, depth };
}

/**
 * Sums vertex attribute and index typed-array byte lengths (`bytes`) for a `BufferGeometry`.
 *
 * @param {THREE.BufferGeometry | null | undefined} geo - Geometry to measure.
 * @returns {number} Total VBO + IBO size in bytes (`bytes`).
 */
export function estimateGeometryBytes(geo) {
  if (!geo?.attributes) return 0;
  let bytes = geo.index?.array?.byteLength || 0;
  for (const key in geo.attributes) bytes += geo.attributes[key]?.array?.byteLength || 0;
  return bytes;
}

const countGeoTris = (geo) =>
  !geo ? 0 : Math.round((geo.index ? geo.index.count : geo.attributes?.position?.count || 0) / 3);

function resolveOwner(obj, fallback = 'scene') {
  for (let cur = obj; cur; cur = cur.parent) if (cur.userData?.gpuOwner) return cur.userData.gpuOwner;
  return fallback;
}

const addOwner = (byOwner, owner, bucket, bytes) => {
  (byOwner[owner || 'scene'] ||= { rtBytes: 0, texBytes: 0, geoBytes: 0 })[bucket] += bytes;
};

function trackTex(val, name, owner, seen, out, byOwner) {
  if (!val?.isTexture || seen.has(val)) return;
  seen.add(val);
  const bytes = estimateTextureBytes(val);
  const texOwner = val.userData?.gpuOwner || owner;
  out.push({ name: val.name || name, owner: texOwner, bytes, tex: val });
  addOwner(byOwner, texOwner, 'texBytes', bytes);
}

function collectMatTex(mat, owner, seen, out, byOwner) {
  if (!mat) return;
  for (const k in mat) trackTex(mat[k], `${mat.name || mat.type}.${k}`, owner, seen, out, byOwner);
  if (mat.uniforms)
    for (const k in mat.uniforms) trackTex(mat.uniforms[k]?.value, `uniform.${k}`, owner, seen, out, byOwner);
  trackTex(
    mat.userData?.reliefHeightUniform?.value,
    `${mat.name || mat.type}.reliefHeightMap`,
    owner,
    seen,
    out,
    byOwner
  );
  trackTex(
    mat.userData?.bakedAoUniforms?.uBakedAoMap?.value,
    `${mat.name || mat.type}.bakedAoMap`,
    owner,
    seen,
    out,
    byOwner
  );
}

function auditBasicAttrWaste(scene, ws) {
  if (!scene?.traverse) return;
  let bytes = 0;
  let n = 0;
  for (const w of inspectBasicMaterialAttrWaste(scene)) {
    const b = w.normalBytes + w.uvBytes;
    if (b > 0) {
      bytes += b;
      n++;
    }
  }
  const kb = toKB(bytes);
  if (bytes >= BASIC_ATTR_WASTE_THRESHOLD_BYTES)
    warn(
      ws,
      'BASIC_MAT_UNUSED_ATTRS',
      'scene.basicMaterials',
      `${n} unlit MeshBasicMaterial geometry(ies) carry ${kb} KB of dead normal/uv VBOs`,
      kb
    );
}

function collectScene(scene, seenGeo, seenTex, geos, texs, byOwner) {
  if (!scene?.traverse) return;
  trackTex(scene.environment, 'scene.environment', 'environment', seenTex, texs, byOwner);
  scene.traverse((obj) => {
    const owner = resolveOwner(obj, 'scene');
    if (obj.geometry && !seenGeo.has(obj.geometry)) {
      seenGeo.add(obj.geometry);
      const bytes = estimateGeometryBytes(obj.geometry);
      geos.push({ name: obj.geometry.name || obj.name || obj.type || 'geo', owner, bytes, geo: obj.geometry });
      addOwner(byOwner, owner, 'geoBytes', bytes);
    }
    for (const m of Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [])
      collectMatTex(m, owner, seenTex, texs, byOwner);
  });
}

function checkRtWaste(entry, bytes, ws) {
  const { name: n, rt, role } = entry;
  if (!rt) return;
  const px = rt.width * rt.height;
  const ch = rt.texture ? channelCount(rt.texture.format) : 0;
  const bpc = rt.texture ? bytesPerChannel(rt.texture.type) : 0;
  if (role === 'depth_only' && rt.texture && rt.texture.format !== THREE.RedFormat)
    warn(
      ws,
      'DEPTH_ONLY_RT_RGBA',
      n,
      `${n}: depth-only RT uses format=${rt.texture.format} instead of RedFormat`,
      toKB(px * Math.max(0, ch - 1) * bpc)
    );
  if ((role === 'postfx_2d' || role === 'minmax_2d') && rt.depthBuffer)
    warn(ws, 'UNUSED_RT_DEPTH_BUFFER', n, `${n}: 2D RT allocates an unused depth buffer`, toKB(px * 4));
  if (role === 'minmax_2d' && ch > 2)
    warn(
      ws,
      'OVERPROVISIONED_RT_CHANNELS',
      n,
      `${n}: 2-channel Min/Max RT uses ${ch} channels instead of RGFormat`,
      toKB(px * (ch - 2) * bpc)
    );
  if (rt.stencilBuffer && !entry.usesStencil)
    warn(ws, 'UNUSED_RT_STENCIL_BUFFER', n, `${n}: RT allocates an unused stencil buffer`, toKB(px));
  if (bytes.total === 0) warn(ws, 'ZERO_SIZE_RT', n, `${n}: empty RT`, 0, 'warn');
}

function checkPassAttrs(obj, tag, allowedSet, ws) {
  if (!allowedSet) return;
  const attrs = obj.geometry.attributes || {};
  const extra = Object.keys(attrs).filter((k) => !allowedSet.has(k));
  if (!extra.length) return;
  const kb = toKB(extra.reduce((s, k) => s + (attrs[k]?.array?.byteLength || 0), 0));
  warn(
    ws,
    tag.startsWith('shadow') ? 'SHADOW_GEO_EXTRA_ATTRS' : 'PASS_GEO_EXTRA_ATTRS',
    `${tag}:${obj.name || 'caster'}`,
    `${tag} mesh carries disallowed attributes: ${extra.join(', ')}`,
    kb
  );
}

function auditPassEntry(entry, seenGeo, geos, byOwner, ws) {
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
      addOwner(byOwner, owner, 'geoBytes', bytes);
    }
    checkPassAttrs(obj, id, allowedSet, ws);
    if (obj.visible) {
      drawCalls++;
      tris += countGeoTris(geo) * (obj.isInstancedMesh ? obj.count : 1);
    }
  });
  const overBudget = Boolean(maxTris && tris > maxTris);
  if (overBudget)
    warn(ws, 'PASS_TRIS_OVER_BUDGET', id, `${id}: ${tris} visible tris exceeds pass budget ${maxTris}`);
  return { id, owner, drawCalls, tris, maxTris, overBudget };
}

function gatherPassScenes(gpuManager, staticShadows) {
  if (gpuManager?.collectPassScenes) return gpuManager.collectPassScenes();
  const dbg = staticShadows?.getDebugState?.();
  return [
    dbg?.shadowScene && {
      id: 'shadowStatic',
      owner: 'staticShadows',
      scene: dbg.shadowScene,
      allowedAttrs: ['position'],
    },
    dbg?.boss?.bossScene && {
      id: 'shadowBoss',
      owner: 'staticShadows',
      scene: dbg.boss.bossScene,
      allowedAttrs: ['position'],
    },
  ].filter(Boolean);
}

function gatherTrackedRts(gpuManager, postfx, staticShadows, shadowDebugger, waterReflections) {
  if (gpuManager?.collectRenderTargets) return gpuManager.collectRenderTargets();
  const list = [];
  for (const [owner, src] of [
    ['postfx', postfx],
    ['waterReflections', waterReflections],
    ['shadowDebugger', shadowDebugger],
  ]) {
    if (src?.getRenderTargets) for (const rt of src.getRenderTargets()) list.push({ owner, ...rt });
  }
  const sDbg = staticShadows?.getDebugState?.();
  if (sDbg?.renderTarget)
    list.push({ name: 'shadow_static', owner: 'staticShadows', rt: sDbg.renderTarget, role: 'depth_only' });
  if (sDbg?.boss?.renderTarget)
    list.push({ name: 'shadow_boss', owner: 'staticShadows', rt: sDbg.boss.renderTarget, role: 'depth_only' });
  return list;
}

function auditTrackedRts(trackedRts, seenTex, rtEntries, byOwner, ws) {
  const seenRt = new Set();
  let rtBytes = 0;
  for (const entry of trackedRts) {
    if (!entry?.rt || seenRt.has(entry.rt)) continue;
    seenRt.add(entry.rt);
    if (entry.rt.texture) seenTex.add(entry.rt.texture);
    if (entry.rt.depthTexture) seenTex.add(entry.rt.depthTexture);
    const est = estimateRenderTargetBytes(entry.rt);
    const owner = entry.owner || 'renderTarget';
    rtBytes += est.total;
    addOwner(byOwner, owner, 'rtBytes', est.total);
    checkRtWaste(entry, est, ws);
    rtEntries.push({
      name: entry.name,
      owner,
      role: entry.role,
      size: `${entry.rt.width}x${entry.rt.height}`,
      samples: entry.rt.samples || 0,
      totalKB: toKB(est.total),
      colorKB: toKB(est.color),
      depthKB: toKB(est.depth),
    });
  }
  return rtBytes;
}

function readProgSig(renderer, p) {
  if (typeof p?.vertexShader === 'string' && typeof p?.fragmentShader === 'string')
    return `${p.vertexShader}\n---\n${p.fragmentShader}`;
  const gl = renderer?.getContext?.();
  if (gl && p?.vertexShader && p?.fragmentShader && typeof gl.getShaderSource === 'function') {
    const vs = gl.getShaderSource(p.vertexShader) || '';
    const fs = gl.getShaderSource(p.fragmentShader) || '';
    if (vs && fs) return `${vs}\n---\n${fs}`;
  }
  return null;
}

function findUnkeyedShaders(scene) {
  const unkeyed = [];
  if (!scene?.traverse) return unkeyed;
  const seen = new Set();
  scene.traverse((obj) => {
    for (const m of Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : []) {
      if (!m || seen.has(m)) continue;
      seen.add(m);
      if (
        (m.isShaderMaterial || m.isRawShaderMaterial) &&
        !Object.prototype.hasOwnProperty.call(m, 'customProgramCacheKey')
      ) {
        unkeyed.push({ name: m.name || obj.name || m.type, owner: resolveOwner(obj, 'scene') });
      }
    }
  });
  return unkeyed;
}

function warnShaderBudgets(ws, total, dupCount, unkeyed) {
  if (dupCount > GPU_SHADER_BUDGET.maxDuplicatePrograms)
    warn(
      ws,
      'DUPLICATE_SHADER_GLSL',
      'renderer.programs',
      `${dupCount} duplicate compiled WebGL2 shader programs detected`
    );
  if (unkeyed.length > 0)
    warn(
      ws,
      'UNKEYED_CUSTOM_SHADER',
      unkeyed[0].name,
      `${unkeyed.length} custom ShaderMaterial(s) missing customProgramCacheKey`
    );
  if (total > GPU_SHADER_BUDGET.maxPrograms)
    warn(
      ws,
      'SHADER_PROGRAM_OVER_BUDGET',
      'renderer.programs',
      `${total} compiled programs exceeds budget ${GPU_SHADER_BUDGET.maxPrograms}`
    );
}

function auditShaders(renderer, scene, ws, enforce) {
  const progs = renderer?.info?.programs || [];
  const sigMap = new Map();
  let duplicateCount = 0;
  const duplicates = [];
  for (const p of progs) {
    const sig = readProgSig(renderer, p);
    if (!sig) continue;
    const prev = sigMap.get(sig);
    if (prev) {
      duplicateCount++;
      if (duplicates.length < 12)
        duplicates.push({ firstId: prev.id, dupId: p.id, cacheKey: String(p.cacheKey || '').slice(0, 96) });
    } else sigMap.set(sig, p);
  }
  const unkeyed = findUnkeyedShaders(scene);
  if (enforce) warnShaderBudgets(ws, progs.length, duplicateCount, unkeyed);
  return {
    total: progs.length,
    budget: GPU_SHADER_BUDGET.maxPrograms,
    duplicateCount,
    duplicates,
    unkeyedCount: unkeyed.length,
    unkeyed: unkeyed.slice(0, 10),
  };
}

const topRes = (entries) =>
  entries
    .map((e) => ({ name: e.name, owner: e.owner, kb: toKB(e.bytes) }))
    .sort((a, b) => b.kb - a.kb)
    .slice(0, TOP_RESOURCES_LIMIT);

/**
 * Runs a full VRAM, render-target waste, pass-attribute, and shader-program audit across the engine.
 *
 * @param {{
 *   scene?: THREE.Scene | null,
 *   renderer?: any,
 *   gpuManager?: any,
 *   postfx?: any,
 *   staticShadows?: any,
 *   shadowDebugger?: any,
 *   waterReflections?: any,
 *   enforceShaderBudgets?: boolean,
 * }} [opts={}] - Engine subsystems to inspect.
 * @returns {{
 *   totalKB: number,
 *   totalMB: number,
 *   rtKB: number,
 *   rtMB: number,
 *   texKB: number,
 *   texMB: number,
 *   geoKB: number,
 *   geoMB: number,
 *   wastedKB: number,
 *   ok: boolean,
 *   warnings: Array<{ code: string, severity: string, name: string, wastedKB: number, message: string }>,
 *   shaders: Record<string, any>,
 *   passes: Array<Record<string, any>>,
 *   byOwner: Record<string, { rtKB: number, texKB: number, geoKB: number, totalKB: number }>,
 *   counts: Record<string, number>,
 *   registry: any,
 *   renderTargets: Array<Record<string, any>>,
 *   topTextures: Array<{ name: string, owner: string, kb: number }>,
 *   topGeometries: Array<{ name: string, owner: string, kb: number }>,
 * }} Structured VRAM & shader audit report.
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
  const [seenTex, seenGeo] = [new Set(), new Set()];
  const [rtEntries, texEntries, geoEntries] = [[], [], []];
  const byOwner = {};
  if (shadowDebugger && !shadowDebugger.isEnabled?.() && shadowDebugger.isAllocated?.()) {
    warn(warnings, 'EAGER_DEBUG_ALLOC', 'shadowDebugger', 'shadowDebugger is allocated while disabled');
  }
  const rtBytes = auditTrackedRts(
    gatherTrackedRts(gpuManager, postfx, staticShadows, shadowDebugger, waterReflections),
    seenTex,
    rtEntries,
    byOwner,
    warnings
  );
  collectScene(scene, seenGeo, seenTex, geoEntries, texEntries, byOwner);
  auditBasicAttrWaste(scene, warnings);
  const passes = gatherPassScenes(gpuManager, staticShadows).map((e) =>
    auditPassEntry(e, seenGeo, geoEntries, byOwner, warnings)
  );
  const shaders = auditShaders(renderer, scene, warnings, enforceShaderBudgets);
  const texBytes = texEntries.reduce((s, t) => s + t.bytes, 0);
  const geoBytes = geoEntries.reduce((s, g) => s + g.bytes, 0);
  const totalBytes = rtBytes + texBytes + geoBytes;
  const mem = renderer?.info?.memory || { geometries: 0, textures: 0 };
  const ownerSummary = Object.fromEntries(
    Object.entries(byOwner).map(([k, b]) => [
      k,
      {
        rtKB: toKB(b.rtBytes),
        texKB: toKB(b.texBytes),
        geoKB: toKB(b.geoBytes),
        totalKB: toKB(b.rtBytes + b.texBytes + b.geoBytes),
      },
    ])
  );
  return {
    totalKB: toKB(totalBytes),
    totalMB: toMB(totalBytes),
    rtKB: toKB(rtBytes),
    rtMB: toMB(rtBytes),
    texKB: toKB(texBytes),
    texMB: toMB(texBytes),
    geoKB: toKB(geoBytes),
    geoMB: toMB(geoBytes),
    wastedKB: warnings.reduce((sum, w) => sum + (w.wastedKB || 0), 0),
    ok: warnings.every((w) => w.severity !== 'error'),
    warnings,
    shaders,
    passes,
    byOwner: ownerSummary,
    counts: {
      rts: rtEntries.length,
      textures: texEntries.length,
      geometries: geoEntries.length,
      programs: shaders.total,
      rendererTextures: mem.textures || 0,
      rendererGeometries: mem.geometries || 0,
    },
    registry: gpuManager?.getSnapshot?.() || null,
    renderTargets: rtEntries.sort((a, b) => b.totalKB - a.totalKB),
    topTextures: topRes(texEntries),
    topGeometries: topRes(geoEntries),
  };
}
