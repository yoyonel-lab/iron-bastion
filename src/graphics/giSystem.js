import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import {
  GI_GRID_NX,
  GI_GRID_NY,
  GI_VOLUME_LAYERS,
  GI_SLICE_LUT_SIZE,
  GI_PREBAKED_URL,
  parsePrebakedGiBinary,
  evalCpuCurvilinearGiHalf,
} from './giBinary.js';

const GI_DEFAULT_MIX = 0.78;
const ARENA_CLEAR_HALF_X = 36;

function createDummyVolumeTexture() {
  const half = THREE.DataUtils.toHalfFloat(0.45);
  const one = THREE.DataUtils.toHalfFloat(1.0);
  const data = new Uint16Array(GI_VOLUME_LAYERS * 4);
  for (let i = 0; i < GI_VOLUME_LAYERS; i++) {
    const o = i * 4;
    data[o] = half;
    data[o + 1] = half;
    data[o + 2] = half;
    data[o + 3] = one;
  }
  const tex = new THREE.DataArrayTexture(data, 1, 1, GI_VOLUME_LAYERS);
  tex.name = 'gi_volume_dummy';
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.HalfFloatType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createDummySliceLutTexture() {
  const data = new Uint16Array(4);
  data[0] = THREE.DataUtils.toHalfFloat(0.0);
  data[1] = THREE.DataUtils.toHalfFloat(0.0);
  data[2] = THREE.DataUtils.toHalfFloat(14.0);
  data[3] = THREE.DataUtils.toHalfFloat(22.0);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.name = 'gi_slice_lut_dummy';
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

const DUMMY_GI_VOLUME = createDummyVolumeTexture();
const DUMMY_GI_SLICE_LUT = createDummySliceLutTexture();

/**
 * Shared live GI uniforms bound across all PBR materials (`src/graphics/materials.js`)
 * with 0 shader variants, 0 extra draw calls/frame, 0-ms runtime bake, and `32.0 KiB` GPU footprint.
 */
export const SHARED_GI_UNIFORMS = {
  uGiVolume: { value: DUMMY_GI_VOLUME },
  uGiSliceLut: { value: DUMMY_GI_SLICE_LUT },
  // x: intensity, y: indirectDiffuse blend ratio, z: floorY (plateauY), w: active (0/1)
  uGiParams: { value: new THREE.Vector4(1.0, GI_DEFAULT_MIX, 0.0, 0.0) },
  // x: y0, y: y1Frac, z: underDeckMargin, w: yTop
  uGiYParams: { value: new THREE.Vector4(4.5, 0.58, 1.4, 20.5) },
  uGiScrollZ: { value: 0.0 },
  // 0=off, 1=irradiance RGB, 2=irradiance*AO, 3=curvilinear slice grid, 4=delta vs flat hemi
  uGiDebug: { value: 0.0 },
};

/** Binds all shared GI uniforms onto a Three.js `onBeforeCompile` shader uniform map. */
export function bindGiUniforms(uniforms) {
  uniforms.uGiVolume = SHARED_GI_UNIFORMS.uGiVolume;
  uniforms.uGiSliceLut = SHARED_GI_UNIFORMS.uGiSliceLut;
  uniforms.uGiParams = SHARED_GI_UNIFORMS.uGiParams;
  uniforms.uGiYParams = SHARED_GI_UNIFORMS.uGiYParams;
  uniforms.uGiScrollZ = SHARED_GI_UNIFORMS.uGiScrollZ;
  uniforms.uGiDebug = SHARED_GI_UNIFORMS.uGiDebug;
}

/**
 * WebGL2 GLSL 300 es fragment helpers for curvilinear Ω-anchored `5×4×32` Ambient Cube GI
 * using wrap-safe `texelFetch` on `uGiSliceLut` (`256×1 RGBA16F`, `2.0 KiB`) and hardware-bilinear
 * `sampler2DArray uGiVolume` (`5×4×192 RGBA16F`, `30.0 KiB`).
 */
export const PRECOMPUTED_GI_FRAG_PARS = /* glsl */ `
uniform highp sampler2DArray uGiVolume;
uniform highp sampler2D uGiSliceLut;
uniform vec4 uGiParams;
uniform vec4 uGiYParams;
uniform float uGiScrollZ;
uniform float uGiDebug;

struct GiSampleCoords {
  float uX;
  float uY;
  float uZ;
  float izF;
  float xNorm;
  float yIdx;
};

GiSampleCoords evalGiCurvilinearCoords( vec3 worldPos ) {
  float zCanon = mod( worldPos.z - uGiScrollZ + 310.0, 355.0 ) - 310.0;
  float fBin = clamp( ( zCanon + 310.0 ) / 355.0, 0.0, 0.99999 ) * 256.0 - 0.5;
  int i0 = int( floor( fBin ) );
  float bFrac = fract( fBin );
  int i0w = ( i0 + 256 ) & 255;
  int i1w = ( i0 + 257 ) & 255;
  vec4 s0 = texelFetch( uGiSliceLut, ivec2( i0w, 0 ), 0 );
  vec4 s1 = texelFetch( uGiSliceLut, ivec2( i1w, 0 ), 0 );
  float duZ = s1.r - s0.r;
  if ( duZ < -0.5 ) duZ += 1.0;
  else if ( duZ > 0.5 ) duZ -= 1.0;
  float uZ = fract( s0.r + duZ * bFrac );
  vec3 sl = mix( s0.gba, s1.gba, bFrac );

  float xNorm = clamp( ( worldPos.x - ( sl.x - sl.z ) ) / max( 2.0 * sl.z, 1.0 ), 0.0, 1.0 );
  float uX = ( xNorm * 4.0 + 0.5 ) / 5.0;

  float yRel = worldPos.y - uGiParams.z;
  float y0 = uGiYParams.x;
  float y1 = sl.y * uGiYParams.y;
  float y2 = max( y1 + 1.5, sl.y - uGiYParams.z );
  float y3 = uGiYParams.w;
  float yIdx = 0.0;
  if ( yRel <= y0 ) yIdx = 0.0;
  else if ( yRel <= y1 ) yIdx = ( yRel - y0 ) / max( y1 - y0, 0.01 );
  else if ( yRel <= y2 ) yIdx = 1.0 + ( yRel - y1 ) / max( y2 - y1, 0.01 );
  else if ( yRel <= y3 ) yIdx = 2.0 + ( yRel - y2 ) / max( y3 - y2, 0.01 );
  else yIdx = 3.0;
  float uY = ( yIdx + 0.5 ) / 4.0;
  float izF = mod( uZ * 32.0 - 0.5 + 32.0, 32.0 );
  return GiSampleCoords( uX, uY, uZ, izF, xNorm, yIdx );
}

vec3 evalPrecomputedGi( vec3 worldPos, vec3 worldNormal ) {
  GiSampleCoords c = evalGiCurvilinearCoords( worldPos );
  int iz0 = int( floor( c.izF ) ) & 31;
  int iz1 = ( iz0 + 1 ) & 31;
  float fz = fract( c.izF );
  vec3 n = normalize( worldNormal );
  vec3 n2 = n * n;
  float fx = n.x >= 0.0 ? 0.0 : 32.0;
  float fy = n.y >= 0.0 ? 64.0 : 96.0;
  float fzOff = n.z >= 0.0 ? 128.0 : 160.0;
  float z0 = float( iz0 );
  float z1 = float( iz1 );
  vec3 cX = mix( texture( uGiVolume, vec3( c.uX, c.uY, fx + z0 ) ).rgb, texture( uGiVolume, vec3( c.uX, c.uY, fx + z1 ) ).rgb, fz );
  vec3 cY = mix( texture( uGiVolume, vec3( c.uX, c.uY, fy + z0 ) ).rgb, texture( uGiVolume, vec3( c.uX, c.uY, fy + z1 ) ).rgb, fz );
  vec3 cZ = mix( texture( uGiVolume, vec3( c.uX, c.uY, fzOff + z0 ) ).rgb, texture( uGiVolume, vec3( c.uX, c.uY, fzOff + z1 ) ).rgb, fz );
  return cX * n2.x + cY * n2.y + cZ * n2.z;
}

vec3 evalGiDebugColor( vec3 worldPos, vec3 giIrrad, float aoVal, vec3 flatIndirect, vec3 diffuseAlbedo ) {
  if ( uGiDebug < 1.5 ) return giIrrad;
  if ( uGiDebug < 2.5 ) return giIrrad * aoVal;
  if ( uGiDebug < 3.5 ) {
    GiSampleCoords c = evalGiCurvilinearCoords( worldPos );
    float zLine = smoothstep( 0.08, 0.0, abs( fract( c.izF + 0.5 ) - 0.5 ) );
    float xLine = smoothstep( 0.06, 0.0, abs( fract( c.xNorm * 4.0 + 0.5 ) - 0.5 ) );
    float yLine = smoothstep( 0.07, 0.0, abs( fract( c.yIdx + 0.5 ) - 0.5 ) );
    vec3 base = vec3( c.uZ, c.xNorm * 0.7 + 0.15, clamp( c.yIdx / 3.0, 0.0, 1.0 ) ) * 0.45 + giIrrad * 0.4;
    return base + vec3( 0.15, 0.9, 1.0 ) * zLine * 0.65 + vec3( 1.0, 0.7, 0.2 ) * ( xLine + yLine ) * 0.35;
  }
  vec3 delta = abs( giIrrad * diffuseAlbedo - flatIndirect );
  return delta * 2.5;
}
`;

function slotBaseZ(slot) {
  return slot.currPos ? slot.currPos.z : slot.mesh.position.z;
}

/**
 * SSOT dual-anchor selector shared between offline baker (`scripts/bake_gi_assets.mjs`)
 * and runtime phase tracker (`src/graphics/giSystem.js`) for 0.000 m drift across sectors.
 */
export function pickGiPhaseAnchorPair(sceneryList) {
  const outer = [];
  const any = [];
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    any.push(s);
    const laneX = Math.abs(s.baseX ?? s.currPos.x);
    if (laneX >= ARENA_CLEAR_HALF_X) outer.push(s);
  }
  const candidates = outer.length > 0 ? outer : any;
  if (candidates.length === 0) return [null, null];
  const primary = candidates[0];
  let secondary = primary;
  let bestSep = -1;
  const pZ = slotBaseZ(primary);
  for (let i = 1; i < candidates.length; i++) {
    const rawDiff = Math.abs(slotBaseZ(candidates[i]) - pZ);
    const sep = Math.min(rawDiff, CORRIDOR_SPAN - rawDiff);
    if (sep > bestSep) {
      bestSep = sep;
      secondary = candidates[i];
    }
  }
  return [primary, secondary];
}

function readGiSlotRenderZ(slot, alpha) {
  if (slot.prevPos && slot.currPos) return lerp(slot.prevPos.z, slot.currPos.z, alpha);
  return slotBaseZ(slot);
}

function isGiAnchorInSafeInterior(slot) {
  if (!slot.currPos || slot.approachCleared) return false;
  const z = slot.currPos.z;
  const wrappedJustNow = Boolean(slot.prevPos && Math.abs(slot.currPos.z - slot.prevPos.z) < 1e-6);
  return z > CORRIDOR_MIN_Z + 12 && z < CORRIDOR_MAX_Z - 12 && !wrappedJustNow;
}

function computeGiAnchorDeltaZ(reg, entry, alpha) {
  if (!reg?.anchorSlot || !entry) return 0.0;
  const usePrimary = isGiAnchorInSafeInterior(reg.anchorSlot) || !reg.anchorSlotAlt;
  const slot = usePrimary ? reg.anchorSlot : reg.anchorSlotAlt;
  const bakedZ = usePrimary ? entry.bakedAnchorZ : entry.bakedAnchorAltZ;
  return readGiSlotRenderZ(slot, alpha) - bakedZ;
}

function createVolumeTexFromHalf(halfData, level, bounces) {
  const tex = new THREE.DataArrayTexture(halfData, GI_GRID_NX, GI_GRID_NY, GI_VOLUME_LAYERS);
  tex.name = `gi_volume_s${level}_${bounces}b`;
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.HalfFloatType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createSliceLutTexFromHalf(halfData, level) {
  const tex = new THREE.DataTexture(halfData, GI_SLICE_LUT_SIZE, 1, THREE.RGBAFormat, THREE.HalfFloatType);
  tex.name = `gi_slice_lut_s${level}`;
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

async function fetchDefaultPrebakedBuffer() {
  try {
    if (globalThis.window?.__GI_PREBAKED_PROMISE__) {
      return await globalThis.window.__GI_PREBAKED_PROMISE__;
    }
    if (typeof fetch !== 'function') return null;
    const res = await fetch(GI_PREBAKED_URL);
    return res.ok ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/**
 * Zero-bake runtime WebGL2 Precomputed GI manager (`IBGI` v1 binary asset).
 * Loads offline-baked `5×4×192 RGBA16F` Ambient Cubes + `256×1` `uGiSliceLut` (`32.0 KiB`/sector)
 * asynchronously in `< 1 ms` with ZERO BVH build or CPU raytracing at boot or sector transitions.
 */
export function createPrecomputedGiSystem({
  settings = null,
  gpuManager = null,
  autoLoad = true,
  prebakedBuffer = null,
} = {}) {
  const registeredSectors = new Map(); // level -> { sceneryList, floorY, anchorSlot, anchorSlotAlt }
  const prebakedSectors = new Map(); // level -> parsed binary sector entry

  let mode = settings?.giMode ?? 2; // 0=Off, 1=1-bounce, 2=2-bounce
  let intensity = settings?.giIntensity ?? 1.0;
  let debugMode = 0;
  let activeLevel = 0;
  let activeBounces = 0;
  let activeVolumeTex = null;
  let activeSliceLutTex = null;
  let uploadedLevel = 0;
  let uploadedBounces = 0;
  let loaded = false;
  let loadMs = 0;
  let sourceHash = 0;

  function isGiSamplingNeeded() {
    return mode > 0 && (intensity > 0.001 || debugMode > 0);
  }

  function applyUniformsForActive(entry) {
    const floorY = SHARED_GI_UNIFORMS.uGiParams.value.z;
    if (!entry || !activeVolumeTex || !activeSliceLutTex || !isGiSamplingNeeded()) {
      SHARED_GI_UNIFORMS.uGiVolume.value = DUMMY_GI_VOLUME;
      SHARED_GI_UNIFORMS.uGiSliceLut.value = DUMMY_GI_SLICE_LUT;
      SHARED_GI_UNIFORMS.uGiParams.value.set(mode > 0 ? intensity : 0, GI_DEFAULT_MIX, floorY, 0);
      return;
    }
    const p = entry.profile;
    SHARED_GI_UNIFORMS.uGiVolume.value = activeVolumeTex;
    SHARED_GI_UNIFORMS.uGiSliceLut.value = activeSliceLutTex;
    SHARED_GI_UNIFORMS.uGiParams.value.set(intensity, GI_DEFAULT_MIX, floorY, 1.0);
    SHARED_GI_UNIFORMS.uGiYParams.value.set(p.y0, p.y1Frac, p.underDeckMargin, p.yTop);
  }

  function syncActiveGpuTextures(entry, bounces) {
    const volHalf = bounces >= 2 ? entry.vol2bHalf : entry.vol1bHalf;
    if (!activeVolumeTex) {
      activeVolumeTex = createVolumeTexFromHalf(volHalf, entry.level, bounces);
      activeSliceLutTex = createSliceLutTexFromHalf(entry.sliceLutHalf, entry.level);
      gpuManager?.tagResource?.(activeVolumeTex, { owner: 'precomputedGi', scope: 'active-sector' });
      gpuManager?.tagResource?.(activeSliceLutTex, { owner: 'precomputedGi', scope: 'active-sector' });
      uploadedLevel = entry.level;
      uploadedBounces = bounces;
      return;
    }
    if (uploadedLevel !== entry.level || uploadedBounces !== bounces) {
      activeVolumeTex.image.data = volHalf;
      activeVolumeTex.name = `gi_volume_s${entry.level}_${bounces}b`;
      activeVolumeTex.needsUpdate = true;
      uploadedBounces = bounces;
    }
    if (uploadedLevel !== entry.level) {
      activeSliceLutTex.image.data = entry.sliceLutHalf;
      activeSliceLutTex.name = `gi_slice_lut_s${entry.level}`;
      activeSliceLutTex.needsUpdate = true;
      uploadedLevel = entry.level;
    }
  }

  function activateSector(level) {
    activeLevel = level;
    if (!loaded || !isGiSamplingNeeded()) {
      activeBounces = 0;
      applyUniformsForActive(null);
      return null;
    }
    const entry = prebakedSectors.get(level);
    if (!entry) {
      activeBounces = 0;
      applyUniformsForActive(null);
      return null;
    }
    const bounces = mode >= 2 ? 2 : 1;
    syncActiveGpuTextures(entry, bounces);
    activeBounces = bounces;
    applyUniformsForActive(entry);
    return entry;
  }

  function loadPrebakedBuffer(buf) {
    if (!buf) return false;
    const t0 = performance.now();
    let parsed;
    try {
      parsed = parsePrebakedGiBinary(buf);
    } catch (err) {
      console.warn('[precomputedGi] Failed to parse IBGI binary, falling back to GI off:', err?.message || err);
      prebakedSectors.clear();
      loaded = false;
      sourceHash = 0;
      applyUniformsForActive(null);
      return false;
    }
    prebakedSectors.clear();
    for (const [lvl, sec] of parsed.sectors.entries()) prebakedSectors.set(lvl, sec);
    sourceHash = parsed.sourceHash;
    loaded = true;
    loadMs = +(performance.now() - t0).toFixed(2);
    if (activeLevel > 0) activateSector(activeLevel);
    return true;
  }

  let readyPromise = Promise.resolve(false);
  if (prebakedBuffer) {
    readyPromise = Promise.resolve(loadPrebakedBuffer(prebakedBuffer));
  } else if (autoLoad) {
    readyPromise = fetchDefaultPrebakedBuffer().then((buf) => loadPrebakedBuffer(buf));
  }

  function registerSector({ level, sceneryList, floorY = 0 }) {
    if (!level || !sceneryList) return;
    const [anchorSlot, anchorSlotAlt] = pickGiPhaseAnchorPair(sceneryList);
    registeredSectors.set(level, { level, sceneryList, floorY, anchorSlot, anchorSlotAlt });
  }

  function syncSettings(cfg) {
    if (!cfg) return;
    mode = Math.max(0, Math.min(2, parseInt(cfg.giMode ?? 2, 10) || 0));
    intensity = clamp(Number(cfg.giIntensity ?? 1.0), 0, 2.0);
    if (activeLevel > 0) activateSector(activeLevel);
    else applyUniformsForActive(null);
  }

  function setDebugMode(nextMode) {
    const num = typeof nextMode === 'boolean' ? (nextMode ? 1 : 0) : parseInt(nextMode, 10) || 0;
    debugMode = clamp(num, 0, 4);
    SHARED_GI_UNIFORMS.uGiDebug.value = debugMode;
    if (activeLevel > 0 && loaded) activateSector(activeLevel);
  }

  function update({ state, alpha = 1.0 } = {}) {
    if (!state) return;
    const lvl = state.level || 1;
    SHARED_GI_UNIFORMS.uGiParams.value.z = state.plateauY || 0;
    if (!loaded || !isGiSamplingNeeded()) {
      if (SHARED_GI_UNIFORMS.uGiParams.value.w > 0.5) applyUniformsForActive(null);
      activeLevel = lvl;
      activeBounces = 0;
      SHARED_GI_UNIFORMS.uGiScrollZ.value = 0.0;
      return;
    }
    const bounces = mode >= 2 ? 2 : 1;
    if (activeLevel !== lvl || activeBounces !== bounces || SHARED_GI_UNIFORMS.uGiParams.value.w < 0.5) {
      activateSector(lvl);
    }
    const entry = prebakedSectors.get(lvl);
    const reg = registeredSectors.get(lvl);
    SHARED_GI_UNIFORMS.uGiScrollZ.value = computeGiAnchorDeltaZ(reg, entry, alpha);
  }

  function getActiveSectorData() {
    if (!loaded || activeLevel <= 0) return null;
    return prebakedSectors.get(activeLevel) || null;
  }

  function getStats() {
    const active = getActiveSectorData();
    const bounces = mode >= 2 ? 2 : mode === 1 ? 1 : 0;
    return {
      mode,
      bounces,
      intensity: +intensity.toFixed(2),
      debugMode,
      activeLevel,
      loaded,
      active: SHARED_GI_UNIFORMS.uGiParams.value.w > 0.5,
      prebaked: true,
      loadMs,
      sourceHash,
      bakesTotal: 0,
      lastBakeMs: loadMs,
      cachedVariants: activeVolumeTex ? 1 : 0,
      vramKib: active ? active.stats.vramKib : 0,
      probeCount: active ? active.stats.probeCount : 0,
      relocatedCount: active ? active.stats.relocatedCount : 0,
      backfaceBadCount: active ? active.stats.backfaceBadCount : 0,
      solidTriCount: active ? active.stats.solidTriCount : 0,
      emissiveEmitterCount: active ? active.stats.emissiveEmitterCount : 0,
      scrollZ: +SHARED_GI_UNIFORMS.uGiScrollZ.value.toFixed(2),
      floorY: +SHARED_GI_UNIFORMS.uGiParams.value.z.toFixed(2),
      drawCallsPerFrame: 0,
    };
  }

  function dispose() {
    activeVolumeTex?.dispose?.();
    activeSliceLutTex?.dispose?.();
    activeVolumeTex = null;
    activeSliceLutTex = null;
    prebakedSectors.clear();
    loaded = false;
    sourceHash = 0;
    uploadedLevel = 0;
    uploadedBounces = 0;
    activeLevel = 0;
    activeBounces = 0;
    applyUniformsForActive(null);
  }

  syncSettings(settings || { giMode: 2, giIntensity: 1.0 });

  return {
    readyPromise,
    loadPrebakedBuffer,
    registerSector,
    getRegisteredSector: (level) => registeredSectors.get(level) || null,
    activateSector,
    syncSettings,
    setDebugMode,
    getDebugMode: () => debugMode,
    update,
    getActiveSectorData,
    evalCpuAt: (worldPos, worldNormal) => {
      const active = getActiveSectorData();
      const bounces = mode >= 2 ? 2 : 1;
      return evalCpuCurvilinearGiHalf(
        active,
        bounces,
        worldPos,
        worldNormal,
        SHARED_GI_UNIFORMS.uGiScrollZ.value,
        SHARED_GI_UNIFORMS.uGiParams.value.z
      );
    },
    getStats,
    dispose,
  };
}
