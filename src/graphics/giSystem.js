import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../entities/scenery.js';
import {
  GI_GRID_NX,
  GI_GRID_NY,
  GI_GRID_NZ,
  GI_FACE_COUNT,
  GI_SLICE_LUT_SIZE,
  GI_PREBAKED_URL,
  giRegimeKey,
  parsePrebakedGiBinary,
  evalCpuCurvilinearGiHalf,
} from './giBinary.js';

const GI_DEFAULT_MIX = 0.78;
const PORTAL_KINDS = new Set(['oilrig', 'bridge', 'junglearch']);
const GI_VOLUME_3D_SLICES_PER_FACE = GI_GRID_NZ + 1; // 33 (32 slices + 1 periodic wrap guard per face)
const GI_VOLUME_3D_DEPTH = GI_FACE_COUNT * GI_VOLUME_3D_SLICES_PER_FACE; // 198
const GI_VOLUME_3D_U16 = GI_GRID_NX * GI_GRID_NY * GI_VOLUME_3D_DEPTH * 4; // 15840 uint16 (30.94 KiB)
const GI_SLICE_LUT_LIN_WIDTH = GI_SLICE_LUT_SIZE + 2; // 258 (left guard + 256 bins + right guard)
const GI_SLICE_LUT_LIN_U16 = GI_SLICE_LUT_LIN_WIDTH * 4; // 1032 uint16 (2.02 KiB)

/** Resolves active GLSL GI compile tier (`off` | `vertex` | `frag` | `debug`). */
export function resolveGiShaderMode(mode = 2, quality = 2, debugMode = 0) {
  if (mode <= 0) return 'off';
  if (debugMode > 0) return 'debug';
  return quality >= 2 ? 'frag' : 'vertex';
}

/**
 * Repacks `5×4×192` (`6×32`) half-float Ambient Cubes into `5×4×198` (`6×33`) for single-fetch
 * hardware trilinear `Data3DTexture` sampling with zero periodic wrap seam and zero inter-face bleed.
 */
export function packGiVolume3dWithWrap(volHalf, out = new Uint16Array(GI_VOLUME_3D_U16)) {
  const sliceU16 = GI_GRID_NX * GI_GRID_NY * 4;
  const srcFaceU16 = GI_GRID_NZ * sliceU16;
  const dstFaceU16 = GI_VOLUME_3D_SLICES_PER_FACE * sliceU16;
  for (let face = 0; face < GI_FACE_COUNT; face++) {
    const srcOff = face * srcFaceU16;
    const dstOff = face * dstFaceU16;
    out.set(volHalf.subarray(srcOff, srcOff + srcFaceU16), dstOff);
    out.set(volHalf.subarray(srcOff, srcOff + sliceU16), dstOff + srcFaceU16);
  }
  return out;
}

/**
 * Unwraps the periodic `256×1` `uGiSliceLut` `.r` (`uZ`) monotonically and pads left/right wrap
 * guard texels (`258×1`) so hardware linear filtering replaces 2× `texelFetch` + wrap branching.
 */
export function packLinearSliceLutHalf(lutHalf, out = new Uint16Array(GI_SLICE_LUT_LIN_U16)) {
  const n = GI_SLICE_LUT_SIZE;
  const unwrapped = new Float32Array(n);
  unwrapped[0] = THREE.DataUtils.fromHalfFloat(lutHalf[0]);
  for (let i = 1; i < n; i++) {
    const cur = THREE.DataUtils.fromHalfFloat(lutHalf[i * 4]);
    let delta = cur - THREE.DataUtils.fromHalfFloat(lutHalf[(i - 1) * 4]);
    if (delta < -0.5) delta += 1.0;
    else if (delta > 0.5) delta -= 1.0;
    unwrapped[i] = unwrapped[i - 1] + delta;
  }
  for (let i = 0; i < n; i++) {
    const s = i * 4;
    const d = (i + 1) * 4;
    out[d] = THREE.DataUtils.toHalfFloat(unwrapped[i]);
    out[d + 1] = lutHalf[s + 1];
    out[d + 2] = lutHalf[s + 2];
    out[d + 3] = lutHalf[s + 3];
  }
  const lastSrc = (n - 1) * 4;
  out[0] = THREE.DataUtils.toHalfFloat(unwrapped[n - 1] - 1.0);
  out[1] = lutHalf[lastSrc + 1];
  out[2] = lutHalf[lastSrc + 2];
  out[3] = lutHalf[lastSrc + 3];

  const rightDst = (n + 1) * 4;
  out[rightDst] = THREE.DataUtils.toHalfFloat(unwrapped[0] + 1.0);
  out[rightDst + 1] = lutHalf[1];
  out[rightDst + 2] = lutHalf[2];
  out[rightDst + 3] = lutHalf[3];
  return out;
}

function createDummyVolumeTexture() {
  const half = THREE.DataUtils.toHalfFloat(0.45);
  const one = THREE.DataUtils.toHalfFloat(1.0);
  const data = new Uint16Array(GI_VOLUME_3D_DEPTH * 4);
  for (let i = 0; i < GI_VOLUME_3D_DEPTH; i++) {
    const o = i * 4;
    data[o] = half;
    data[o + 1] = half;
    data[o + 2] = half;
    data[o + 3] = one;
  }
  const tex = new THREE.Data3DTexture(data, 1, 1, GI_VOLUME_3D_DEPTH);
  tex.name = 'gi_volume_dummy';
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.HalfFloatType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.wrapR = THREE.ClampToEdgeWrapping;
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
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

const DUMMY_GI_VOLUME = createDummyVolumeTexture();
const DUMMY_GI_SLICE_LUT = createDummySliceLutTexture();

/**
 * Shared live GI uniforms bound across all PBR materials (`src/graphics/materials.js`)
 * with 0 extra draw calls/frame, 0-ms runtime bake, and `~33 KiB` GPU footprint.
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
 * Lean 4-fetch WebGL2 GLSL 300 es GI sampler shared between Vertex GI (`USE_GI_VERTEX`) and
 * Fragment GI (`USE_GI_FRAG`): 1× hardware-linear `uGiSliceLut` (`258×1 RGBA16F`) + 3× hardware
 * trilinear `sampler3D uGiVolume` (`5×4×198 RGBA16F`), zero branches, zero integer wrap math.
 */
export const PRECOMPUTED_GI_SAMPLE_PARS = /* glsl */ `
uniform highp sampler3D uGiVolume;
uniform highp sampler2D uGiSliceLut;
uniform vec4 uGiParams;
uniform vec4 uGiYParams;
uniform float uGiScrollZ;

vec3 evalPrecomputedGi( vec3 worldPos, vec3 worldNormal ) {
  float sCanon = fract( ( worldPos.z - uGiScrollZ + 310.0 ) * ( 1.0 / 355.0 ) );
  vec4 sl = textureLod( uGiSliceLut, vec2( ( sCanon * 256.0 + 1.0 ) * ( 1.0 / 258.0 ), 0.5 ), 0.0 );
  float uZ = fract( sl.r );
  float xNorm = clamp( ( worldPos.x - ( sl.g - sl.a ) ) / max( 2.0 * sl.a, 1.0 ), 0.0, 1.0 );
  float uX = xNorm * 0.8 + 0.1;

  float yRel = worldPos.y - uGiParams.z;
  float y0 = uGiYParams.x;
  float y1 = sl.b * uGiYParams.y;
  float y2 = max( y1 + 1.5, sl.b - uGiYParams.z );
  float y3 = uGiYParams.w;
  float yIdx = clamp( ( yRel - y0 ) / max( y1 - y0, 0.01 ), 0.0, 1.0 )
             + clamp( ( yRel - y1 ) / max( y2 - y1, 0.01 ), 0.0, 1.0 )
             + clamp( ( yRel - y2 ) / max( y3 - y2, 0.01 ), 0.0, 1.0 );
  float uY = yIdx * 0.25 + 0.125;

  float izF = mod( uZ * 32.0 + 31.5, 32.0 );
  vec3 n = normalize( worldNormal );
  vec3 n2 = n * n;
  const float INV_GI_D = 1.0 / 198.0;
  vec3 cX = textureLod( uGiVolume, vec3( uX, uY, ( ( n.x >= 0.0 ? 0.5 : 33.5 ) + izF ) * INV_GI_D ), 0.0 ).rgb;
  vec3 cY = textureLod( uGiVolume, vec3( uX, uY, ( ( n.y >= 0.0 ? 66.5 : 99.5 ) + izF ) * INV_GI_D ), 0.0 ).rgb;
  vec3 cZ = textureLod( uGiVolume, vec3( uX, uY, ( ( n.z >= 0.0 ? 132.5 : 165.5 ) + izF ) * INV_GI_D ), 0.0 ).rgb;
  return cX * n2.x + cY * n2.y + cZ * n2.z;
}
`;

/** Debug visualization GLSL compiled ONLY when `#ifdef USE_GI_DEBUG` (zero gameplay register cost). */
export const PRECOMPUTED_GI_DEBUG_PARS = /* glsl */ `
uniform float uGiDebug;

vec3 evalGiDebugColor( vec3 worldPos, vec3 giIrrad, float aoVal, vec3 flatIndirect, vec3 diffuseAlbedo ) {
  if ( uGiDebug < 1.5 ) return giIrrad;
  if ( uGiDebug < 2.5 ) return giIrrad * aoVal;
  if ( uGiDebug < 3.5 ) {
    float sCanon = fract( ( worldPos.z - uGiScrollZ + 310.0 ) * ( 1.0 / 355.0 ) );
    vec4 sl = textureLod( uGiSliceLut, vec2( ( sCanon * 256.0 + 1.0 ) * ( 1.0 / 258.0 ), 0.5 ), 0.0 );
    float uZ = fract( sl.r );
    float xNorm = clamp( ( worldPos.x - ( sl.g - sl.a ) ) / max( 2.0 * sl.a, 1.0 ), 0.0, 1.0 );
    float yRel = worldPos.y - uGiParams.z;
    float y0 = uGiYParams.x;
    float y1 = sl.b * uGiYParams.y;
    float y2 = max( y1 + 1.5, sl.b - uGiYParams.z );
    float y3 = uGiYParams.w;
    float yIdx = clamp( ( yRel - y0 ) / max( y1 - y0, 0.01 ), 0.0, 1.0 )
               + clamp( ( yRel - y1 ) / max( y2 - y1, 0.01 ), 0.0, 1.0 )
               + clamp( ( yRel - y2 ) / max( y3 - y2, 0.01 ), 0.0, 1.0 );
    float izF = mod( uZ * 32.0 + 31.5, 32.0 );
    float zLine = smoothstep( 0.08, 0.0, abs( fract( izF + 0.5 ) - 0.5 ) );
    float xLine = smoothstep( 0.06, 0.0, abs( fract( xNorm * 4.0 + 0.5 ) - 0.5 ) );
    float yLine = smoothstep( 0.07, 0.0, abs( fract( yIdx + 0.5 ) - 0.5 ) );
    vec3 base = vec3( uZ, xNorm * 0.7 + 0.15, clamp( yIdx / 3.0, 0.0, 1.0 ) ) * 0.45 + giIrrad * 0.4;
    return base + vec3( 0.15, 0.9, 1.0 ) * zLine * 0.65 + vec3( 1.0, 0.7, 0.2 ) * ( xLine + yLine ) * 0.35;
  }
  vec3 delta = abs( giIrrad * diffuseAlbedo - flatIndirect );
  return delta * 2.5;
}
`;

export const PRECOMPUTED_GI_FRAG_PARS = `${PRECOMPUTED_GI_SAMPLE_PARS}\n${PRECOMPUTED_GI_DEBUG_PARS}`;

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
  const wrappedJustNow = Boolean(
    slot.wrappedThisTick || (slot.prevPos && Math.abs(slot.currPos.z - slot.prevPos.z) > CORRIDOR_SPAN * 0.5)
  );
  return z > CORRIDOR_MIN_Z + 12 && z < CORRIDOR_MAX_Z - 12 && !wrappedJustNow;
}

function hasActivePortalAhead(sceneryList) {
  if (!Array.isArray(sceneryList)) return false;
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s || s.approachCleared || !PORTAL_KINDS.has(s.kind)) continue;
    const z = slotBaseZ(s);
    if (z < 10) return true;
  }
  return false;
}

const ARENA_FSM_STATES = new Set(['BOSS_REVEAL', 'BOSS_COMBAT', 'BOSS_DEFEATED']);

/** Resolves the active GI lighting regime (`'corridor'` | `'arena'`) from FSM & cleared portals. */
export function resolveGiRegime(state, sceneryList = null) {
  if (!state) return 'corridor';
  const fsmCur = state.fsm?.current || '';
  const activePhase = state.fsm?.activePhase ?? state.phase ?? 1;
  if (activePhase === 2 || ARENA_FSM_STATES.has(fsmCur)) return 'arena';
  if (fsmCur === 'BOSS_APPROACH' || state.bossApproachActive) {
    return hasActivePortalAhead(sceneryList) ? 'corridor' : 'arena';
  }
  return 'corridor';
}

function captureCanonicalPositions(sceneryList) {
  const map = new Map();
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s || s.kind === 'waterfall') continue;
    const p = s.currPos || s.mesh?.position;
    if (p) map.set(s, { x: p.x, y: p.y, z: p.z });
  }
  return map;
}

function computeGiAnchorDeltaZ(reg, entry, alpha) {
  if (!reg?.anchorSlot || !entry) return 0.0;
  const usePrimary = isGiAnchorInSafeInterior(reg.anchorSlot) || !reg.anchorSlotAlt;
  const slot = usePrimary ? reg.anchorSlot : reg.anchorSlotAlt;
  const bakedZ = usePrimary ? entry.bakedAnchorZ : entry.bakedAnchorAltZ;
  return readGiSlotRenderZ(slot, alpha) - bakedZ;
}

function createVolumeTexFromHalf(half3dData, level, bounces) {
  const tex = new THREE.Data3DTexture(half3dData, GI_GRID_NX, GI_GRID_NY, GI_VOLUME_3D_DEPTH);
  tex.name = `gi_volume_s${level}_${bounces}b`;
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.HalfFloatType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createSliceLutTexFromHalf(linearLutData, level) {
  const tex = new THREE.DataTexture(
    linearLutData,
    GI_SLICE_LUT_LIN_WIDTH,
    1,
    THREE.RGBAFormat,
    THREE.HalfFloatType
  );
  tex.name = `gi_slice_lut_s${level}`;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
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
 * Loads offline-baked `5×4×192 RGBA16F` Ambient Cubes + `256×1` `uGiSliceLut` asynchronously in
 * `< 1 ms`, uploads into `5×4×198 Data3DTexture` + `258×1` linear LUT (`~33 KiB`/sector) with
 * zero-GC scratch buffers and ZERO BVH build or CPU raytracing at boot or sector transitions.
 */
export function createPrecomputedGiSystem({
  settings = null,
  gpuManager = null,
  autoLoad = true,
  prebakedBuffer = null,
  onShaderModeChange = null,
} = {}) {
  const registeredSectors = new Map(); // level -> { sceneryList, floorY, anchorSlot, anchorSlotAlt, canonicalPosMap }
  const prebakedSectors = new Map(); // level -> corridor binary entry
  const prebakedVariants = new Map(); // `${level}:${regime}` -> parsed binary variant entry
  const volume3dScratch = new Uint16Array(GI_VOLUME_3D_U16);
  const sliceLutScratch = new Uint16Array(GI_SLICE_LUT_LIN_U16);

  let mode = settings?.giMode ?? 2; // 0=Off, 1=1-bounce, 2=2-bounce
  let quality = settings?.giQuality ?? 2; // 1=Vertex, 2=Fragment (4-fetch 3D)
  let intensity = settings?.giIntensity ?? 1.0;
  let debugMode = 0;
  let lastNotifiedShaderMode = resolveGiShaderMode(mode, quality, debugMode);
  let activeLevel = 0;
  let activeRegime = 'corridor';
  let activeBounces = 0;
  let activeVolumeTex = null;
  let activeSliceLutTex = null;
  let uploadedLevel = 0;
  let uploadedRegime = '';
  let uploadedBounces = 0;
  let loaded = false;
  let loadMs = 0;
  let sourceHash = 0;

  function resolveVariantEntry(level, regime = 'corridor') {
    return prebakedVariants.get(giRegimeKey(level, regime)) || prebakedSectors.get(level) || null;
  }

  function isGiSamplingNeeded() {
    return mode > 0 && (intensity > 0.001 || debugMode > 0);
  }

  function getShaderMode() {
    return resolveGiShaderMode(mode, quality, debugMode);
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
    const regime = entry.regime || 'corridor';
    if (!activeVolumeTex) {
      packGiVolume3dWithWrap(volHalf, volume3dScratch);
      packLinearSliceLutHalf(entry.sliceLutHalf, sliceLutScratch);
      activeVolumeTex = createVolumeTexFromHalf(volume3dScratch, entry.level, bounces);
      activeSliceLutTex = createSliceLutTexFromHalf(sliceLutScratch, entry.level);
      gpuManager?.tagResource?.(activeVolumeTex, { owner: 'precomputedGi', scope: 'active-sector' });
      gpuManager?.tagResource?.(activeSliceLutTex, { owner: 'precomputedGi', scope: 'active-sector' });
      uploadedLevel = entry.level;
      uploadedRegime = regime;
      uploadedBounces = bounces;
      return;
    }
    const variantChanged = uploadedLevel !== entry.level || uploadedRegime !== regime;
    if (variantChanged || uploadedBounces !== bounces) {
      packGiVolume3dWithWrap(volHalf, volume3dScratch);
      activeVolumeTex.image.data = volume3dScratch;
      activeVolumeTex.name = `gi_volume_s${entry.level}_${regime}_${bounces}b`;
      activeVolumeTex.needsUpdate = true;
      uploadedBounces = bounces;
    }
    if (variantChanged) {
      packLinearSliceLutHalf(entry.sliceLutHalf, sliceLutScratch);
      activeSliceLutTex.image.data = sliceLutScratch;
      activeSliceLutTex.name = `gi_slice_lut_s${entry.level}_${regime}`;
      activeSliceLutTex.needsUpdate = true;
      uploadedLevel = entry.level;
      uploadedRegime = regime;
    }
  }

  function activateSector(level, regime = activeRegime) {
    activeLevel = level;
    activeRegime = regime === 'arena' ? 'arena' : 'corridor';
    if (!loaded || !isGiSamplingNeeded()) {
      activeBounces = 0;
      applyUniformsForActive(null);
      return null;
    }
    const entry = resolveVariantEntry(level, activeRegime);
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
      prebakedVariants.clear();
      loaded = false;
      sourceHash = 0;
      applyUniformsForActive(null);
      return false;
    }
    prebakedSectors.clear();
    prebakedVariants.clear();
    for (const [lvl, sec] of parsed.sectors.entries()) prebakedSectors.set(lvl, sec);
    for (const [key, entry] of (parsed.variants || new Map()).entries()) prebakedVariants.set(key, entry);
    sourceHash = parsed.sourceHash;
    loaded = true;
    loadMs = +(performance.now() - t0).toFixed(2);
    if (activeLevel > 0) activateSector(activeLevel, activeRegime);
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
    const canonicalPosMap = captureCanonicalPositions(sceneryList);
    registeredSectors.set(level, { level, sceneryList, floorY, anchorSlot, anchorSlotAlt, canonicalPosMap });
  }

  function notifyShaderMode() {
    const next = getShaderMode();
    if (next === lastNotifiedShaderMode) return;
    lastNotifiedShaderMode = next;
    onShaderModeChange?.(next);
  }

  function syncSettings(cfg) {
    if (!cfg) return;
    mode = Math.max(0, Math.min(2, parseInt(cfg.giMode ?? 2, 10) || 0));
    const qRaw = parseInt(cfg.giQuality, 10);
    quality = Number.isFinite(qRaw) ? Math.max(1, Math.min(2, qRaw)) : quality;
    intensity = clamp(Number(cfg.giIntensity ?? 1.0), 0, 2.0);
    if (activeLevel > 0) activateSector(activeLevel);
    else applyUniformsForActive(null);
    notifyShaderMode();
  }

  function setDebugMode(nextMode) {
    const num = typeof nextMode === 'boolean' ? (nextMode ? 1 : 0) : parseInt(nextMode, 10) || 0;
    debugMode = clamp(num, 0, 4);
    SHARED_GI_UNIFORMS.uGiDebug.value = debugMode;
    if (activeLevel > 0 && loaded) activateSector(activeLevel);
    notifyShaderMode();
  }

  function update({ state, alpha = 1.0 } = {}) {
    if (!state) return;
    const lvl = state.level || 1;
    const reg = registeredSectors.get(lvl);
    const nextRegime = resolveGiRegime(state, reg?.sceneryList);
    SHARED_GI_UNIFORMS.uGiParams.value.z = state.plateauY || 0;
    const entry = resolveVariantEntry(lvl, nextRegime);
    if (!loaded || !isGiSamplingNeeded()) {
      if (SHARED_GI_UNIFORMS.uGiParams.value.w > 0.5) applyUniformsForActive(null);
      activeLevel = lvl;
      activeRegime = nextRegime;
      activeBounces = 0;
      // Keep corridor phase lock live even at intensity=0 / mode=Off so F7 3D probes, BVH & ΔE never jump to ΔZ=0.
      SHARED_GI_UNIFORMS.uGiScrollZ.value = loaded ? computeGiAnchorDeltaZ(reg, entry, alpha) : 0.0;
      return;
    }
    const bounces = mode >= 2 ? 2 : 1;
    const needsActivate =
      activeLevel !== lvl ||
      activeRegime !== nextRegime ||
      activeBounces !== bounces ||
      SHARED_GI_UNIFORMS.uGiParams.value.w < 0.5;
    if (needsActivate) activateSector(lvl, nextRegime);
    SHARED_GI_UNIFORMS.uGiScrollZ.value = computeGiAnchorDeltaZ(reg, entry, alpha);
  }

  function getActiveSectorData() {
    if (!loaded || activeLevel <= 0) return null;
    return resolveVariantEntry(activeLevel, activeRegime);
  }

  function getStats() {
    const active = getActiveSectorData();
    const bounces = mode >= 2 ? 2 : mode === 1 ? 1 : 0;
    return {
      mode,
      quality,
      shaderMode: getShaderMode(),
      bounces,
      intensity: +intensity.toFixed(2),
      debugMode,
      activeLevel,
      regime: activeRegime,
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
    prebakedVariants.clear();
    loaded = false;
    sourceHash = 0;
    uploadedLevel = 0;
    uploadedRegime = '';
    uploadedBounces = 0;
    activeLevel = 0;
    activeRegime = 'corridor';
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
    getShaderMode,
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
