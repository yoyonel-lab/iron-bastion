// @ts-check
import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { CORRIDOR_MIN_Z, CORRIDOR_MAX_Z, CORRIDOR_SPAN } from '../core/worldSpecs.js';
import {
  INACTIVE_TRANSITION_Z,
  createAltitudeFrame,
  resolveAltitudeFrame,
  syncAltitudeFrame,
} from '../core/altitudeContract.js';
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
const ARENA_FSM_STATES = new Set(['BOSS_REVEAL', 'BOSS_COMBAT', 'BOSS_DEFEATED']);
const GI_VOLUME_3D_DEPTH = GI_FACE_COUNT * (GI_GRID_NZ + 1);
const GI_VOLUME_3D_U16 = GI_GRID_NX * GI_GRID_NY * GI_VOLUME_3D_DEPTH * 4;
const GI_SLICE_LUT_LIN_WIDTH = GI_SLICE_LUT_SIZE + 2;
const { toHalfFloat: toHalf, fromHalfFloat: fromHalf } = THREE.DataUtils;

/**
 * Resolves the active GI shader evaluation mode (`'off' | 'debug' | 'frag' | 'vertex'`).
 * @param {number} [mode=2] - GI mode (`0` off, `1` 1-bounce, `2` 2-bounce).
 * @param {number} [quality=2] - GI quality (`1` vertex, `2` fragment).
 * @param {number} [debugMode=0] - F7 GI debug mode (`> 0` forces `'debug'`).
 * @returns {'off' | 'debug' | 'frag' | 'vertex'} Resolved shader mode.
 */
export const resolveGiShaderMode = (mode = 2, quality = 2, debugMode = 0) =>
  mode <= 0 ? 'off' : debugMode > 0 ? 'debug' : quality >= 2 ? 'frag' : 'vertex';

/**
 * Copies a 6-face half-float GI volume (`32` Z-slices/face) into a padded `Data3DTexture` buffer (`33` Z-slices/face)
 * by repeating slice `0` as slice `32` on each face for seamless hardware periodic linear filtering.
 * @param {Uint16Array} volHalf - Source half-float volume (`GI_VOLUME_U16`).
 * @param {Uint16Array} [out] - Optional reusable destination buffer (`GI_VOLUME_3D_U16`).
 * @returns {Uint16Array} Padded 3D texture half-float buffer.
 */
export function packGiVolume3dWithWrap(volHalf, out = new Uint16Array(GI_VOLUME_3D_U16)) {
  const [slice, srcFace, dstFace] = [
    GI_GRID_NX * GI_GRID_NY * 4,
    GI_GRID_NZ * GI_GRID_NX * GI_GRID_NY * 4,
    (GI_GRID_NZ + 1) * GI_GRID_NX * GI_GRID_NY * 4,
  ];
  for (let f = 0; f < GI_FACE_COUNT; f++) {
    out.set(volHalf.subarray(f * srcFace, (f + 1) * srcFace), f * dstFace);
    out.set(volHalf.subarray(f * srcFace, f * srcFace + slice), f * dstFace + srcFace);
  }
  return out;
}
/**
 * Unwraps periodic `uZ` coordinates across `[0, 1)` and pads 1-texel wrap borders at index `0` and `N+1`
 * (`258` texels total) for artifact-free hardware bilinear sampling of the slice LUT.
 * @param {Uint16Array} lutHalf - Source half-float slice LUT (`GI_SLICE_LUT_U16`).
 * @param {Uint16Array} [out] - Optional reusable destination buffer (`(GI_SLICE_LUT_SIZE + 2) * 4`).
 * @returns {Uint16Array} Padded half-float slice LUT buffer.
 */
export function packLinearSliceLutHalf(lutHalf, out = new Uint16Array(GI_SLICE_LUT_LIN_WIDTH * 4)) {
  const n = GI_SLICE_LUT_SIZE;
  const u = new Float32Array(n);
  u[0] = fromHalf(lutHalf[0]);
  for (let i = 1; i < n; i++) {
    const d = fromHalf(lutHalf[i * 4]) - fromHalf(lutHalf[(i - 1) * 4]);
    u[i] = u[i - 1] + (d < -0.5 ? d + 1 : d > 0.5 ? d - 1 : d);
  }
  const put = (d, s, v) => {
    out[d] = toHalf(v);
    out.set(lutHalf.subarray(s + 1, s + 4), d + 1);
  };
  for (let i = 0; i < n; i++) put((i + 1) * 4, i * 4, u[i]);
  put(0, (n - 1) * 4, u[n - 1] - 1);
  put((n + 1) * 4, 0, u[0] + 1);
  return out;
}
const initHalfTex = (tex, name, is3d = false) => {
  const [lin, cl] = [THREE.LinearFilter, THREE.ClampToEdgeWrapping];
  Object.assign(tex, {
    name,
    format: THREE.RGBAFormat,
    type: THREE.HalfFloatType,
    minFilter: lin,
    magFilter: lin,
  });
  Object.assign(tex, {
    wrapS: cl,
    wrapT: cl,
    ...(is3d ? { wrapR: cl } : {}),
    generateMipmaps: false,
    needsUpdate: true,
  });
  return tex;
};
const _dummyVolData = Uint16Array.from({ length: GI_VOLUME_3D_DEPTH * 4 }, (_, i) =>
  toHalf(i % 4 === 3 ? 1 : 0.45)
);
const DUMMY_GI_VOLUME = initHalfTex(
  /* @__PURE__ */ new THREE.Data3DTexture(_dummyVolData, 1, 1, GI_VOLUME_3D_DEPTH),
  'gi_volume_dummy',
  true
);
const _dummyLutData = new Uint16Array([0, 0, 14, 22].map(toHalf));
const DUMMY_GI_SLICE_LUT = initHalfTex(
  /* @__PURE__ */ new THREE.DataTexture(_dummyLutData, 1, 1, THREE.RGBAFormat, THREE.HalfFloatType),
  'gi_slice_lut_dummy'
);

/**
 * Shared global uniforms for the active precomputed 3D GI volume, slice LUT, profile parameters, scroll Z, and debug mode.
 * @type {{
 *   uGiVolume: { value: THREE.Data3DTexture },
 *   uGiSliceLut: { value: THREE.DataTexture },
 *   uGiParams: { value: THREE.Vector4 },
 *   uGiYParams: { value: THREE.Vector4 },
 *   uGiAltProfile: { value: THREE.Vector4 },
 *   uGiScrollZ: { value: number },
 *   uGiDebug: { value: number },
 * }}
 */
export const SHARED_GI_UNIFORMS = {
  uGiVolume: { value: DUMMY_GI_VOLUME },
  uGiSliceLut: { value: DUMMY_GI_SLICE_LUT },
  uGiParams: { value: /* @__PURE__ */ new THREE.Vector4(1, GI_DEFAULT_MIX, 0, 0) },
  uGiYParams: { value: /* @__PURE__ */ new THREE.Vector4(4.5, 0.58, 1.4, 20.5) },
  uGiAltProfile: { value: /* @__PURE__ */ new THREE.Vector4(0, 0, INACTIVE_TRANSITION_Z, 0) },
  uGiScrollZ: { value: 0 },
  uGiDebug: { value: 0 },
};
const U = SHARED_GI_UNIFORMS;
const _localGiAltFrame = /* @__PURE__ */ createAltitudeFrame();

/**
 * Aliases `SHARED_GI_UNIFORMS` onto a target shader `uniforms` dictionary.
 * @param {Record<string, { value: any }>} uniforms - Target shader uniforms map.
 * @returns {Record<string, { value: any }>} The mutated uniforms map.
 */
export const bindGiUniforms = (uniforms) => Object.assign(uniforms, U);

/**
 * GLSL snippet declaring `uGiVolume`/`uGiSliceLut` samplers and `evalPrecomputedGi(worldPos, worldNormal)`.
 * @type {string}
 */
export const PRECOMPUTED_GI_SAMPLE_PARS = /* glsl */ `
uniform highp sampler3D uGiVolume; uniform highp sampler2D uGiSliceLut;
uniform vec4 uGiParams; uniform vec4 uGiYParams; uniform vec4 uGiAltProfile; uniform float uGiScrollZ;
vec4 _giSliceCoord( vec3 wp ) {
  float sCanon = fract( ( wp.z - uGiScrollZ + 310.0 ) * ( 1.0 / 355.0 ) );
  vec4 sl = textureLod( uGiSliceLut, vec2( ( sCanon * 256.0 + 1.0 ) * ( 1.0 / 258.0 ), 0.5 ), 0.0 );
  float uZ = fract( sl.r ), xNorm = clamp( ( wp.x - ( sl.g - sl.a ) ) / max( 2.0 * sl.a, 1.0 ), 0.0, 1.0 );
  float giFloorY = uGiAltProfile.w > 0.0 ? mix( uGiAltProfile.y, uGiAltProfile.x, smoothstep( uGiAltProfile.z - uGiAltProfile.w, uGiAltProfile.z, wp.z ) ) : uGiParams.z;
  float yRel = wp.y - giFloorY, y0 = uGiYParams.x, y1 = sl.b * uGiYParams.y, y2 = max( y1 + 1.5, sl.b - uGiYParams.z );
  float yIdx = clamp( ( yRel - y0 ) / max( y1 - y0, 0.01 ), 0.0, 1.0 ) + clamp( ( yRel - y1 ) / max( y2 - y1, 0.01 ), 0.0, 1.0 ) + clamp( ( yRel - y2 ) / max( uGiYParams.w - y2, 0.01 ), 0.0, 1.0 );
  return vec4( xNorm, yIdx, uZ, mod( uZ * 32.0 + 31.5, 32.0 ) );
}
vec3 evalPrecomputedGi( vec3 worldPos, vec3 worldNormal ) {
  vec4 sc = _giSliceCoord( worldPos ); float uX = sc.x * 0.8 + 0.1, uY = sc.y * 0.25 + 0.125, izF = sc.w;
  vec3 n = normalize( worldNormal ), n2 = n * n; const float INV_D = 1.0 / 198.0;
  return textureLod( uGiVolume, vec3( uX, uY, ( ( n.x >= 0.0 ? 0.5 : 33.5 ) + izF ) * INV_D ), 0.0 ).rgb * n2.x
       + textureLod( uGiVolume, vec3( uX, uY, ( ( n.y >= 0.0 ? 66.5 : 99.5 ) + izF ) * INV_D ), 0.0 ).rgb * n2.y
       + textureLod( uGiVolume, vec3( uX, uY, ( ( n.z >= 0.0 ? 132.5 : 165.5 ) + izF ) * INV_D ), 0.0 ).rgb * n2.z;
}`;
/**
 * GLSL snippet declaring `uGiDebug` and `evalGiDebugColor(...)` for F7 GI inspection modes (`1..4`).
 * @type {string}
 */
export const PRECOMPUTED_GI_DEBUG_PARS = /* glsl */ `
uniform float uGiDebug;
vec3 evalGiDebugColor( vec3 worldPos, vec3 giIrrad, float aoVal, vec3 flatIndirect, vec3 diffuseAlbedo ) {
  if ( uGiDebug < 1.5 ) return giIrrad; if ( uGiDebug < 2.5 ) return giIrrad * aoVal;
  if ( uGiDebug < 3.5 ) {
    vec4 sc = _giSliceCoord( worldPos );
    float zL = smoothstep( 0.08, 0.0, abs( fract( sc.w + 0.5 ) - 0.5 ) ), xL = smoothstep( 0.06, 0.0, abs( fract( sc.x * 4.0 + 0.5 ) - 0.5 ) ), yL = smoothstep( 0.07, 0.0, abs( fract( sc.y + 0.5 ) - 0.5 ) );
    return vec3( sc.z, sc.x * 0.7 + 0.15, clamp( sc.y / 3.0, 0.0, 1.0 ) ) * 0.45 + giIrrad * 0.4 + vec3( 0.15, 0.9, 1.0 ) * zL * 0.65 + vec3( 1.0, 0.7, 0.2 ) * ( xL + yL ) * 0.35;
  }
  return abs( giIrrad * diffuseAlbedo - flatIndirect ) * 2.5;
}`;
/**
 * Combined GLSL GI sampling + debug visualization chunk.
 * @type {string}
 */
export const PRECOMPUTED_GI_FRAG_PARS = `${PRECOMPUTED_GI_SAMPLE_PARS}\n${PRECOMPUTED_GI_DEBUG_PARS}`;

const slotBaseZ = (s) => (s.currPos ? s.currPos.z : s.mesh.position.z);

/**
 * Selects a maximally separated primary/secondary scenery anchor pair from `sceneryList`
 * so GI scroll tracking remains continuous when the primary anchor wraps across `CORRIDOR_MIN_Z`.
 * @param {any[]} sceneryList - Registered sector scenery slots.
 * @returns {[any, any]} Primary and antipodal backup anchor slots (`[null, null]` if empty).
 */
export function pickGiPhaseAnchorPair(sceneryList) {
  const [outer, any] = [[], []];
  for (const s of sceneryList) {
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    any.push(s);
    if (Math.abs(s.baseX ?? s.currPos.x) >= ARENA_CLEAR_HALF_X) outer.push(s);
  }
  const cands = outer.length ? outer : any;
  if (!cands.length) return [null, null];
  const [primary, pZ] = [cands[0], slotBaseZ(cands[0])];
  let [secondary, bestSep] = [primary, -1];
  for (let i = 1; i < cands.length; i++) {
    const raw = Math.abs(slotBaseZ(cands[i]) - pZ);
    const sep = Math.min(raw, CORRIDOR_SPAN - raw);
    if (sep > bestSep) [bestSep, secondary] = [sep, cands[i]];
  }
  return [primary, secondary];
}
const isSafeAnchor = (s) => {
  if (!s.currPos || s.approachCleared) return false;
  const z = s.currPos.z;
  const wrapped = s.wrappedThisTick || (s.prevPos && Math.abs(z - s.prevPos.z) > CORRIDOR_SPAN * 0.5);
  return z > CORRIDOR_MIN_Z + 12 && z < CORRIDOR_MAX_Z - 12 && !wrapped;
};
/**
 * Determines whether the current simulation state should sample `'corridor'` or `'arena'` GI volumes.
 * During `BOSS_APPROACH`, stays in `'corridor'` while uncleared portal landmarks remain ahead (`z < 10 m`).
 * @param {any} state - Current simulation state.
 * @param {any[] | null} [sceneryList=null] - Active sector scenery slots.
 * @returns {'corridor' | 'arena'} Resolved GI regime.
 */
export function resolveGiRegime(state, sceneryList = null) {
  if (!state) return 'corridor';
  const cur = state.fsm?.current || '';
  if ((state.fsm?.activePhase ?? state.phase ?? 1) === 2 || ARENA_FSM_STATES.has(cur)) return 'arena';
  if (cur === 'BOSS_APPROACH' || state.bossApproachActive) {
    const ok =
      Array.isArray(sceneryList) &&
      sceneryList.some((s) => s && !s.approachCleared && PORTAL_KINDS.has(s.kind) && slotBaseZ(s) < 10);
    return ok ? 'corridor' : 'arena';
  }
  return 'corridor';
}
function computeAnchorDeltaZ(reg, entry, alpha) {
  if (!reg?.anchorSlot || !entry) return 0;
  const useP = isSafeAnchor(reg.anchorSlot) || !reg.anchorSlotAlt;
  const slot = useP ? reg.anchorSlot : reg.anchorSlotAlt;
  const rz = slot.prevPos && slot.currPos ? lerp(slot.prevPos.z, slot.currPos.z, alpha) : slotBaseZ(slot);
  return rz - (useP ? entry.bakedAnchorZ : entry.bakedAnchorAltZ);
}
async function fetchDefaultPrebakedBuffer() {
  try {
    if (
      /** @type {import('../core/types.js').WindowExtended | undefined} */ (globalThis.window)
        ?.__GI_PREBAKED_PROMISE__
    )
      return await /** @type {import('../core/types.js').WindowExtended} */ (globalThis.window)
        .__GI_PREBAKED_PROMISE__;
    if (typeof fetch !== 'function') return null;
    const res = await fetch(GI_PREBAKED_URL);
    return res.ok ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/**
 * Creates the precomputed curvilinear 3D GI system (`0` draw calls/frame, `~74 KiB` resident VRAM per active sector).
 * Reuses preallocated `volScratch`/`lutScratch` buffers across sector/regime/bounce swaps for zero-GC updates.
 * @param {{
 *   settings?: import('../core/types.js').Settings | null,
 *   gpuManager?: any,
 *   autoLoad?: boolean,
 *   prebakedBuffer?: ArrayBuffer | ArrayBufferView | null,
 *   onShaderModeChange?: ((mode: string) => void) | null,
 * }} [cfg={}] - System configuration.
 * @returns {{
 *   readyPromise: Promise<boolean>,
 *   loadPrebakedBuffer: (buf: ArrayBuffer | ArrayBufferView) => boolean,
 *   registerSector: (args: { level: number, sceneryList: any[], floorY?: number }) => void,
 *   getRegisteredSector: (level: number) => any,
 *   activateSector: (level: number, regime?: string) => any,
 *   syncSettings: (c: import('../core/types.js').Settings) => void,
 *   setDebugMode: (nextMode: any) => void,
 *   getDebugMode: () => number,
 *   getShaderMode: () => 'off' | 'debug' | 'frag' | 'vertex',
 *   update: (opts?: { state?: import('../core/types.js').SimState, alpha?: number }) => void,
 *   getActiveSectorData: () => any,
 *   evalCpuAt: (wp: readonly number[], wn: readonly number[]) => number[],
 *   getStats: () => Record<string, any>,
 *   dispose: () => void,
 * }} Precomputed GI controller.
 */
export function createPrecomputedGiSystem(cfg = {}) {
  const {
    settings = null,
    gpuManager = null,
    autoLoad = true,
    prebakedBuffer = null,
    onShaderModeChange = null,
  } = cfg;
  const [registeredSectors, prebakedSectors, prebakedVariants] = [new Map(), new Map(), new Map()];
  const [volScratch, lutScratch] = [
    new Uint16Array(GI_VOLUME_3D_U16),
    new Uint16Array(GI_SLICE_LUT_LIN_WIDTH * 4),
  ];
  const s = {
    mode: settings?.giMode ?? 2,
    quality: settings?.giQuality ?? 2,
    intensity: settings?.giIntensity ?? 1,
  };
  Object.assign(s, { debugMode: 0, level: 0, regime: 'corridor', bounces: 0, volTex: null, lutTex: null });
  Object.assign(s, { upLevel: 0, upRegime: '', upBounces: 0, loaded: false, loadMs: 0, sourceHash: 0 });
  s.lastShader = resolveGiShaderMode(s.mode, s.quality, 0);

  const resolveVariant = (lvl, reg = 'corridor') =>
    prebakedVariants.get(giRegimeKey(lvl, reg)) || prebakedSectors.get(lvl) || null;
  const isSamplingNeeded = () => s.mode > 0 && (s.intensity > 0.001 || s.debugMode > 0);
  const getShaderMode = () => resolveGiShaderMode(s.mode, s.quality, s.debugMode);
  const getActiveSectorData = () => (s.loaded && s.level > 0 ? resolveVariant(s.level, s.regime) : null);

  function applyUniforms(entry) {
    const floorY = U.uGiParams.value.z;
    if (!entry || !s.volTex || !s.lutTex || !isSamplingNeeded()) {
      [U.uGiVolume.value, U.uGiSliceLut.value] = [DUMMY_GI_VOLUME, DUMMY_GI_SLICE_LUT];
      U.uGiParams.value.set(s.mode > 0 ? s.intensity : 0, GI_DEFAULT_MIX, floorY, 0);
      return;
    }
    const p = entry.profile;
    [U.uGiVolume.value, U.uGiSliceLut.value] = [s.volTex, s.lutTex];
    U.uGiParams.value.set(s.intensity, GI_DEFAULT_MIX, floorY, 1);
    U.uGiYParams.value.set(p.y0, p.y1Frac, p.underDeckMargin, p.yTop);
  }
  function syncTextures(entry, bounces) {
    const [volHalf, reg] = [bounces >= 2 ? entry.vol2bHalf : entry.vol1bHalf, entry.regime || 'corridor'];
    if (!s.volTex) {
      packGiVolume3dWithWrap(volHalf, volScratch);
      packLinearSliceLutHalf(entry.sliceLutHalf, lutScratch);
      const vTex = new THREE.Data3DTexture(volScratch, GI_GRID_NX, GI_GRID_NY, GI_VOLUME_3D_DEPTH);
      const lTex = new THREE.DataTexture(
        lutScratch,
        GI_SLICE_LUT_LIN_WIDTH,
        1,
        THREE.RGBAFormat,
        THREE.HalfFloatType
      );
      s.volTex = initHalfTex(vTex, `gi_volume_s${entry.level}_${bounces}b`, true);
      s.lutTex = initHalfTex(lTex, `gi_slice_lut_s${entry.level}`);
      gpuManager?.tagResource?.(s.volTex, { owner: 'precomputedGi', scope: 'active-sector' });
      gpuManager?.tagResource?.(s.lutTex, { owner: 'precomputedGi', scope: 'active-sector' });
      [s.upLevel, s.upRegime, s.upBounces] = [entry.level, reg, bounces];
      return;
    }
    const changed = s.upLevel !== entry.level || s.upRegime !== reg;
    if (changed || s.upBounces !== bounces) {
      packGiVolume3dWithWrap(volHalf, volScratch);
      Object.assign(s.volTex, {
        name: `gi_volume_s${entry.level}_${reg}_${bounces}b`,
        needsUpdate: true,
      }).image.data = volScratch;
      s.upBounces = bounces;
    }
    if (changed) {
      packLinearSliceLutHalf(entry.sliceLutHalf, lutScratch);
      Object.assign(s.lutTex, { name: `gi_slice_lut_s${entry.level}_${reg}`, needsUpdate: true }).image.data =
        lutScratch;
      [s.upLevel, s.upRegime] = [entry.level, reg];
    }
  }
  function activateSector(level, regime = s.regime) {
    [s.level, s.regime] = [level, regime === 'arena' ? 'arena' : 'corridor'];
    const entry = s.loaded && isSamplingNeeded() ? resolveVariant(level, s.regime) : null;
    if (!entry) {
      s.bounces = 0;
      applyUniforms(null);
      return null;
    }
    s.bounces = s.mode >= 2 ? 2 : 1;
    syncTextures(entry, s.bounces);
    applyUniforms(entry);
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
      [s.loaded, s.sourceHash] = [false, 0];
      applyUniforms(null);
      return false;
    }
    prebakedSectors.clear();
    prebakedVariants.clear();
    for (const [k, v] of parsed.sectors.entries()) prebakedSectors.set(k, v);
    for (const [k, v] of (parsed.variants || new Map()).entries()) prebakedVariants.set(k, v);
    Object.assign(s, {
      sourceHash: parsed.sourceHash,
      loaded: true,
      loadMs: +(performance.now() - t0).toFixed(2),
    });
    if (s.level > 0) activateSector(s.level, s.regime);
    return true;
  }
  const readyPromise = prebakedBuffer
    ? Promise.resolve(loadPrebakedBuffer(prebakedBuffer))
    : autoLoad
      ? fetchDefaultPrebakedBuffer().then(loadPrebakedBuffer)
      : Promise.resolve(false);
  const notifyShaderMode = () => {
    const next = getShaderMode();
    if (next !== s.lastShader) {
      s.lastShader = next;
      onShaderModeChange?.(next);
    }
  };
  function syncSettings(c) {
    if (!c) return;
    s.mode = clamp(parseInt(c.giMode ?? 2, 10) || 0, 0, 2);
    const qRaw = parseInt(c.giQuality, 10);
    if (Number.isFinite(qRaw)) s.quality = clamp(qRaw, 1, 2);
    s.intensity = clamp(Number(c.giIntensity ?? 1), 0, 2);
    if (s.level > 0) activateSector(s.level);
    else applyUniforms(null);
    notifyShaderMode();
  }
  syncSettings(settings || { giMode: 2, giIntensity: 1 });

  return {
    readyPromise,
    loadPrebakedBuffer,
    registerSector({ level, sceneryList, floorY = 0 }) {
      if (!level || !sceneryList) return;
      const [anchorSlot, anchorSlotAlt] = pickGiPhaseAnchorPair(sceneryList);
      const canonicalPosMap = new Map();
      for (const sc of sceneryList) {
        const p = sc && sc.kind !== 'waterfall' ? sc.currPos || sc.mesh?.position : null;
        if (p) canonicalPosMap.set(sc, { x: p.x, y: p.y, z: p.z });
      }
      registeredSectors.set(level, { level, sceneryList, floorY, anchorSlot, anchorSlotAlt, canonicalPosMap });
    },
    getRegisteredSector: (level) => registeredSectors.get(level) || null,
    activateSector,
    syncSettings,
    setDebugMode(nextMode) {
      const n = typeof nextMode === 'boolean' ? (nextMode ? 1 : 0) : parseInt(nextMode, 10) || 0;
      s.debugMode = U.uGiDebug.value = clamp(n, 0, 4);
      if (s.level > 0 && s.loaded) activateSector(s.level);
      notifyShaderMode();
    },
    getDebugMode: () => s.debugMode,
    getShaderMode,
    /** @param {{ state?: import('../core/types.js').SimState, altitudeFrame?: import('../core/altitudeContract.js').AltitudeFrame, alpha?: number }} [opts] */
    update({ state, altitudeFrame = null, alpha = 1 } = {}) {
      if (!state) return;
      const lvl = state.level || 1;
      const reg = registeredSectors.get(lvl);
      const nextRegime = resolveGiRegime(state, reg?.sceneryList);
      const frame =
        altitudeFrame || state.altitudeFrame
          ? resolveAltitudeFrame(altitudeFrame || state, alpha)
          : syncAltitudeFrame(_localGiAltFrame, state, reg?.sceneryList, alpha);
      U.uGiParams.value.z = frame.renderFloorY;
      U.uGiAltProfile.value.set(
        frame.upperFloorY,
        frame.lowerFloorY,
        frame.transitionZWorld,
        frame.isDualTierActive ? frame.transitionSpanM : 0
      );
      const entry = resolveVariant(lvl, nextRegime);
      if (!s.loaded || !isSamplingNeeded()) {
        if (U.uGiParams.value.w > 0.5) applyUniforms(null);
        Object.assign(s, { level: lvl, regime: nextRegime, bounces: 0 });
        U.uGiScrollZ.value = s.loaded ? computeAnchorDeltaZ(reg, entry, alpha) : 0;
        return;
      }
      const b = s.mode >= 2 ? 2 : 1;
      if (s.level !== lvl || s.regime !== nextRegime || s.bounces !== b || U.uGiParams.value.w < 0.5)
        activateSector(lvl, nextRegime);
      U.uGiScrollZ.value = computeAnchorDeltaZ(reg, entry, alpha);
    },
    getActiveSectorData,
    evalCpuAt: (wp, wn) => {
      const p = U.uGiAltProfile.value;
      const wz = Array.isArray(wp) ? wp[2] : /** @type {any} */ (wp)?.z;
      const fY =
        p.w > 0 && Number.isFinite(wz)
          ? (() => {
              const t = clamp((wz - (p.z - p.w)) / p.w, 0, 1);
              return lerp(p.y, p.x, t * t * (3 - 2 * t));
            })()
          : U.uGiParams.value.z;
      return evalCpuCurvilinearGiHalf(getActiveSectorData(), s.mode >= 2 ? 2 : 1, wp, wn, U.uGiScrollZ.value, fY);
    },
    getStats() {
      const st = getActiveSectorData()?.stats;
      const out = {
        mode: s.mode,
        quality: s.quality,
        shaderMode: getShaderMode(),
        bounces: s.mode >= 2 ? 2 : s.mode === 1 ? 1 : 0,
      };
      Object.assign(out, {
        intensity: +s.intensity.toFixed(2),
        debugMode: s.debugMode,
        activeLevel: s.level,
        regime: s.regime,
      });
      Object.assign(out, {
        loaded: s.loaded,
        active: U.uGiParams.value.w > 0.5,
        prebaked: true,
        loadMs: s.loadMs,
        sourceHash: s.sourceHash,
      });
      Object.assign(out, {
        bakesTotal: 0,
        lastBakeMs: s.loadMs,
        cachedVariants: s.volTex ? 1 : 0,
        vramKib: st?.vramKib ?? 0,
      });
      Object.assign(out, {
        probeCount: st?.probeCount ?? 0,
        relocatedCount: st?.relocatedCount ?? 0,
        backfaceBadCount: st?.backfaceBadCount ?? 0,
      });
      Object.assign(out, {
        solidTriCount: st?.solidTriCount ?? 0,
        emissiveEmitterCount: st?.emissiveEmitterCount ?? 0,
      });
      return Object.assign(out, {
        scrollZ: +U.uGiScrollZ.value.toFixed(2),
        floorY: +U.uGiParams.value.z.toFixed(2),
        drawCallsPerFrame: 0,
      });
    },
    dispose() {
      s.volTex?.dispose?.();
      s.lutTex?.dispose?.();
      prebakedSectors.clear();
      prebakedVariants.clear();
      Object.assign(s, {
        volTex: null,
        lutTex: null,
        loaded: false,
        sourceHash: 0,
        upLevel: 0,
        upRegime: '',
        upBounces: 0,
      });
      Object.assign(s, { level: 0, regime: 'corridor', bounces: 0 });
      applyUniforms(null);
    },
  };
}
