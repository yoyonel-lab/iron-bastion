import * as THREE from 'three';
import { clamp, lerp } from '../core/math.js';
import {
  GI_GRID_SPEC,
  GI_Y_LEVELS,
  float32ToHalf,
  bakeGiProbeVolume,
  buildCanonicalBossExtraBoxes,
  sampleGiAmbientCubeCpu,
  evaluateAmbientCube,
  wrapPeriodicZ,
} from '../core/giProbeBaker.js';
import { GI_ZLUT_SIZE, buildIdentityZLayout, dequantizeProbeOffset } from '../core/giProbeAdaptive.js';
import { decodeGiProbeBundle, decodeHalfVolumeToFloat32, makeGiVolumeKey } from '../core/giProbeBinary.js';

const { nx: GI_NX, ny: GI_NY, nz: GI_NZ, faces: GI_FACES } = GI_GRID_SPEC;
const GI_DEPTH = GI_NY * GI_FACES;

function createArwingCubeUniforms() {
  const arr = [];
  for (let i = 0; i < 6; i++) arr.push(new THREE.Vector4(0.35, 0.45, 0.58, 1.0));
  return arr;
}

/**
 * Shared runtime uniforms for Precomputed Ambient-Cube 3D GI + Analytic Biome Bounce
 * across all MeshStandardMaterials / MeshPhysicalMaterials (`+0` extra GLSL programs, O(1) toggle).
 */
export const SHARED_GI_UNIFORMS = {
  uGiVolume: { value: null },
  uGiZLut: { value: null },
  uGiParams: { value: new THREE.Vector4(1.0, 1.0, 2.0, 0.0) }, // x=activeMix, y=intensity, z=mode(0/1/2), w=arenaBossBoost
  uGiGridBounds: { value: new THREE.Vector4(0.0, 0.0, GI_GRID_SPEC.corridorMinZ, GI_GRID_SPEC.corridorSpanZ) }, // x=scrollZ, y=waterY, z=zMin, w=zSpan
  uGiGridFlags: { value: new THREE.Vector4(1.0, 0.0, 0.0, 0.0) }, // x=periodic, y=debugMode(0/1/2), z=canyonMix, w=jungleMix
  uGiArwingCube: { value: createArwingCubeUniforms() },
};

/** Attaches shared GI uniform references to a Three.js PBR shader uniforms object. */
export function bindGiUniforms(uniforms) {
  uniforms.uGiVolume = SHARED_GI_UNIFORMS.uGiVolume;
  uniforms.uGiZLut = SHARED_GI_UNIFORMS.uGiZLut;
  uniforms.uGiParams = SHARED_GI_UNIFORMS.uGiParams;
  uniforms.uGiGridBounds = SHARED_GI_UNIFORMS.uGiGridBounds;
  uniforms.uGiGridFlags = SHARED_GI_UNIFORMS.uGiGridFlags;
  uniforms.uGiArwingCube = SHARED_GI_UNIFORMS.uGiArwingCube;
}

/**
 * Portable WebGL2 GLSL ES 3.00 fragment helpers for:
 * - Single-sampler3D hardware-trilinear Ambient Cube lookup (`3` fetches + 1 L1 `512 B` R16F adaptive Z-LUT fetch)
 * - Zero-fetch CPU Ambient Cube uniform evaluation for Arwing on `MOBILE`/`PERFORMANCE`
 * - Zero-fetch analytic biome bounce (water/cliff/canopy + shadow-coupled fill) for static scenery
 */
export const GI_FRAG_PARS = `
uniform highp sampler3D uGiVolume;
uniform highp sampler2D uGiZLut;
uniform vec4 uGiParams;
uniform vec4 uGiGridBounds;
uniform vec4 uGiGridFlags;
uniform vec4 uGiArwingCube[6];
uniform float uGiRole;

vec4 sampleGiProbeVolume(vec3 worldPos, vec3 worldN) {
  float zLin = uGiGridFlags.x > 0.5
    ? fract((worldPos.z - uGiGridBounds.x - uGiGridBounds.z) / max(uGiGridBounds.w, 1.0))
    : clamp((worldPos.z - uGiGridBounds.z) / max(uGiGridBounds.w, 1.0), 0.0, 1.0);
  float uZ = texture(uGiZLut, vec2((0.5 + zLin * 255.0) / 256.0, 0.5)).r;
  float xNorm = clamp((worldPos.x + 22.0) / 44.0, 0.0, 1.0);
  float vX = (0.5 + xNorm * 3.0) / 4.0;
  float yRel = worldPos.y - uGiGridBounds.y;
  float yIdx = yRel <= 9.5
    ? clamp((yRel - 2.6) / 6.9, 0.0, 1.0)
    : 1.0 + clamp((yRel - 9.5) / 10.0, 0.0, 1.0);

  float fX = worldN.x >= 0.0 ? 0.0 : 1.0;
  float fY = worldN.y >= 0.0 ? 2.0 : 3.0;
  float fZ = worldN.z >= 0.0 ? 4.0 : 5.0;

  vec4 cX = texture(uGiVolume, vec3(uZ, vX, (fX * 3.0 + 0.5 + yIdx) / 18.0));
  vec4 cY = texture(uGiVolume, vec3(uZ, vX, (fY * 3.0 + 0.5 + yIdx) / 18.0));
  vec4 cZ = texture(uGiVolume, vec3(uZ, vX, (fZ * 3.0 + 0.5 + yIdx) / 18.0));
  vec3 n2 = worldN * worldN;
  return cX * n2.x + cY * n2.y + cZ * n2.z;
}

vec4 evalGiCpuCube(vec3 worldN) {
  vec4 cX = worldN.x >= 0.0 ? uGiArwingCube[0] : uGiArwingCube[1];
  vec4 cY = worldN.y >= 0.0 ? uGiArwingCube[2] : uGiArwingCube[3];
  vec4 cZ = worldN.z >= 0.0 ? uGiArwingCube[4] : uGiArwingCube[5];
  vec3 n2 = worldN * worldN;
  return cX * n2.x + cY * n2.y + cZ * n2.z;
}

vec4 evalGiAnalyticBiome(vec3 worldPos, vec3 worldN, float staticShadow) {
  float cMix = uGiGridFlags.z;
  float jMix = uGiGridFlags.w;
  float yRel = max(0.0, worldPos.y - uGiGridBounds.y);
  float waterProx = exp(-yRel * 0.085);

  vec3 skyCol = mix(vec3(0.38, 0.62, 0.90), vec3(0.46, 0.60, 0.86), cMix);
  skyCol = mix(skyCol, vec3(0.30, 0.68, 0.96), jMix);

  vec3 sideCol = mix(vec3(0.28, 0.44, 0.58), vec3(0.76, 0.32, 0.13), cMix);
  sideCol = mix(sideCol, vec3(0.22, 0.56, 0.19), jMix);

  vec3 bounceCol = mix(vec3(0.14, 0.46, 0.64), vec3(0.62, 0.30, 0.13), cMix);
  bounceCol = mix(bounceCol, vec3(0.16, 0.54, 0.28), jMix);

  float upW = max(worldN.y, 0.0);
  float downW = max(-worldN.y, 0.0);
  float sideW = clamp(1.0 - abs(worldN.y), 0.0, 1.0);

  // Undersides near water receive strong directional water/ground bounce; shadows keep warm/green fill
  float shadowBounceBoost = mix(1.22, 1.0, staticShadow);
  vec3 waterTerm = bounceCol * (0.45 + 0.95 * waterProx) * shadowBounceBoost;
  vec3 irrad = skyCol * (upW * upW * 0.95 + 0.08)
    + sideCol * (sideW * sideW * 0.72)
    + waterTerm * (downW * downW * 1.15);

  float skyVis = clamp(0.35 + 0.65 * (upW * 0.75 + sideW * 0.25) * mix(0.65, 1.0, staticShadow), 0.22, 1.0);
  return vec4(irrad, skyVis);
}

vec4 evalPrecomputedGi(vec3 worldPos, vec3 worldN, float staticShadow) {
  float mode = uGiParams.z;
  if (uGiRole > 0.5 && uGiRole < 1.5) {
    return mode > 1.5 ? sampleGiProbeVolume(worldPos, worldN) : evalGiCpuCube(worldN);
  }
  if (uGiRole > 1.5) {
    return mode > 1.5 ? sampleGiProbeVolume(worldPos, worldN) : evalGiAnalyticBiome(worldPos, worldN, staticShadow);
  }
  if (mode > 1.5 && uGiParams.w > 0.5 && abs(worldPos.x) < 25.0 && worldPos.z > -94.0 && worldPos.z < -24.0) {
    return sampleGiProbeVolume(worldPos + worldN * 1.4, worldN);
  }
  return vec4(-1.0);
}
`;

/** Resolves effective GI mode (0=Off, 1=Analytic+CPU Arwing, 2=Full 3D Probes) and continuous blend/gain from settings. */
export function resolveGiSpec(settings) {
  const rawMode = settings?.giMode;
  const fallback = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE' ? 1 : 2;
  const mode = Number.isFinite(Number(rawMode)) ? clamp(Number.parseInt(rawMode, 10), 0, 2) : fallback;
  const intensity = Number.isFinite(Number(settings?.giIntensity))
    ? clamp(Number(settings.giIntensity), 0, 1.5)
    : 1.0;
  const enabled = mode > 0 && intensity > 0.001;
  // Continuous [0..1] blend from classic Hemi+IBL -> GI (zero dark pop at 0.05), with [1..1.5] bounce boost
  const mix = enabled ? clamp(intensity, 0, 1) : 0.0;
  const gain = Math.max(1.0, intensity);
  return { mode, intensity, mix, gain, enabled };
}

/** Synchronizes global GI uniforms from settings & debug flag with O(1) cost and 0 recompile. */
export function syncGiUniforms(settings, giDebug = null) {
  const spec = resolveGiSpec(settings);
  SHARED_GI_UNIFORMS.uGiParams.value.x = spec.mix;
  SHARED_GI_UNIFORMS.uGiParams.value.y = spec.gain;
  SHARED_GI_UNIFORMS.uGiParams.value.z = spec.mode;
  if (giDebug !== null) {
    SHARED_GI_UNIFORMS.uGiGridFlags.value.y = clamp(Number(giDebug) || 0, 0, 2);
  }
  return spec;
}

function createGiVolumeTexture(halfData) {
  const tex = new THREE.Data3DTexture(halfData, GI_NZ, GI_NX, GI_DEPTH);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.HalfFloatType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.wrapR = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function createGiZLutTexture(zLutHalf) {
  const tex = new THREE.DataTexture(zLutHalf, GI_ZLUT_SIZE, 1, THREE.RedFormat, THREE.HalfFloatType);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  return tex;
}

function createProbeDebugLattice(scene) {
  const count = GI_NX * GI_NY * GI_NZ;
  const geo = new THREE.SphereGeometry(0.62, 10, 8);
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uGiVolume: SHARED_GI_UNIFORMS.uGiVolume,
      uGiZLut: SHARED_GI_UNIFORMS.uGiZLut,
      uGiGridBounds: SHARED_GI_UNIFORMS.uGiGridBounds,
      uGiGridFlags: SHARED_GI_UNIFORMS.uGiGridFlags,
    },
    vertexShader: `
      varying vec3 vProbeWorldPos;
      varying vec3 vProbeWorldNorm;
      void main() {
        vec4 wp = vec4(position, 1.0);
        vec3 wn = normal;
        #ifdef USE_INSTANCING
          wp = instanceMatrix * wp;
          wn = mat3(instanceMatrix) * wn;
        #endif
        wp = modelMatrix * wp;
        vProbeWorldPos = wp.xyz;
        vProbeWorldNorm = normalize(mat3(modelMatrix) * wn);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform highp sampler3D uGiVolume;
      uniform highp sampler2D uGiZLut;
      uniform vec4 uGiGridBounds;
      uniform vec4 uGiGridFlags;
      varying vec3 vProbeWorldPos;
      varying vec3 vProbeWorldNorm;
      void main() {
        vec3 N = normalize(vProbeWorldNorm);
        float zLin = uGiGridFlags.x > 0.5
          ? fract((vProbeWorldPos.z - uGiGridBounds.x - uGiGridBounds.z) / max(uGiGridBounds.w, 1.0))
          : clamp((vProbeWorldPos.z - uGiGridBounds.z) / max(uGiGridBounds.w, 1.0), 0.0, 1.0);
        float uZ = texture(uGiZLut, vec2((0.5 + zLin * 255.0) / 256.0, 0.5)).r;
        float xNorm = clamp((vProbeWorldPos.x + 22.0) / 44.0, 0.0, 1.0);
        float vX = (0.5 + xNorm * 3.0) / 4.0;
        float yRel = vProbeWorldPos.y - uGiGridBounds.y;
        float yIdx = yRel <= 9.5
          ? clamp((yRel - 2.6) / 6.9, 0.0, 1.0)
          : 1.0 + clamp((yRel - 9.5) / 10.0, 0.0, 1.0);
        float fX = N.x >= 0.0 ? 0.0 : 1.0;
        float fY = N.y >= 0.0 ? 2.0 : 3.0;
        float fZ = N.z >= 0.0 ? 4.0 : 5.0;
        vec4 cX = texture(uGiVolume, vec3(uZ, vX, (fX * 3.0 + 0.5 + yIdx) / 18.0));
        vec4 cY = texture(uGiVolume, vec3(uZ, vX, (fY * 3.0 + 0.5 + yIdx) / 18.0));
        vec4 cZ = texture(uGiVolume, vec3(uZ, vX, (fZ * 3.0 + 0.5 + yIdx) / 18.0));
        vec3 n2 = N * N;
        vec3 irrad = cX.rgb * n2.x + cY.rgb * n2.y + cZ.rgb * n2.z;
        gl_FragColor = vec4(irrad, 1.0);
      }
    `,
    toneMapped: true,
  });
  mat.customProgramCacheKey = () => 'gi-probe-lattice-dbg-v2';

  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 40;
  scene.add(mesh);
  return { mesh, geo, mat };
}

function extractSlotDescriptors(sceneryList) {
  if (!Array.isArray(sceneryList)) return [];
  const out = [];
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s?.mesh) continue;
    const pos = s.currPos || s.mesh.position;
    const ud = s.mesh.userData || {};
    out.push({
      kind: s.kind,
      x: pos.x,
      y: pos.y,
      z: pos.z,
      scale: s.mesh.scale?.x || 1,
      height: ud.height,
      radius: ud.radius,
      approachCleared: Boolean(s.approachCleared),
    });
  }
  return out;
}

const _dbgMat4 = new THREE.Matrix4();

function resolveAnalyticBiomeMix(state, level) {
  const hasExplicitMix = state.biomeMix !== undefined || state.jungleMix !== undefined;
  let canyonMix = state.biomeMix || 0;
  let jungleMix = state.jungleMix || 0;
  if (!hasExplicitMix || (level === 2 && canyonMix === 0 && jungleMix === 0) || (level === 3 && jungleMix === 0)) {
    canyonMix = level === 2 ? 1.0 : 0.0;
    jungleMix = level === 3 ? 1.0 : 0.0;
  }
  return { canyonMix, jungleMix };
}

/**
 * Autonomous Precomputed GI Probe Volume System:
 * - Loads offline high-quality `assets/gi/probes.v1.bin` (64 Fibonacci rays/face x 2 bounces, 7 volumes)
 *   for instant `< 0.1ms` zero-bake sector switching (`18.0 KiB` active `Data3DTexture` VRAM)
 * - Falls back to cached CPU runtime bake if binary asset is absent
 * - Zero draw calls in normal gameplay (1 DC only when `giDebug === 2` Probe Lattice is enabled)
 * - Syncs `uGiArwingCube[6]` on CPU each frame for zero-fetch `MOBILE`/`PERFORMANCE` Arwing GI
 */
export function createGiProbeSystem(scene, settings) {
  const totalTexels = GI_NZ * GI_NX * GI_DEPTH;
  const floatData = new Float32Array(totalTexels * 4);
  const halfData = new Uint16Array(totalTexels * 4);
  const volumeTex = createGiVolumeTexture(halfData);
  SHARED_GI_UNIFORMS.uGiVolume.value = volumeTex;

  const initLayout = buildIdentityZLayout(
    GI_NZ,
    GI_GRID_SPEC.corridorMinZ,
    GI_GRID_SPEC.corridorSpanZ,
    true,
    float32ToHalf
  );
  const zLutHalf = new Uint16Array(initLayout.zLutHalf);
  const zLutFloat = new Float32Array(initLayout.zLutFloat);
  const zCenters = new Float32Array(initLayout.zCenters);
  const probeOffsets = new Int8Array(GI_NX * GI_NY * GI_NZ * 3);
  const zLutTex = createGiZLutTexture(zLutHalf);
  SHARED_GI_UNIFORMS.uGiZLut.value = zLutTex;

  const debugLattice = createProbeDebugLattice(scene);
  const sectorScenery = new Map();
  const prebakedEntries = new Map();
  const runtimeCache = new Map();
  const inFlightSectorLoads = new Map();
  const cpuCubeScratch = new Float32Array(24);
  let sectorBundleLoader = null;

  let activeSpec = syncGiUniforms(settings, 0);
  let debugMode = 0;
  let bakedKey = null;
  let bakedPeriodic = true;
  let bakedWorldScrollZ = 0;
  let bakedWaterY = 0;
  let activeSource = 'none';
  let lastAuthoritativeScrollZ = null;

  const stats = {
    enabled: activeSpec.enabled,
    mode: activeSpec.mode,
    intensity: activeSpec.intensity,
    debugMode: 0,
    probeCount: GI_NX * GI_NY * GI_NZ,
    vramBytes: halfData.byteLength + zLutHalf.byteLength,
    source: 'none',
    adaptiveZ: false,
    bundleLoaded: false,
    bundleVersion: 0,
    bundleHash: 0,
    bundleEntries: 0,
    bundleRaysPerFace: 0,
    bundleBounces: 0,
    bundleBytes: 0,
    prebakedSwaps: 0,
    bakesTotal: 0,
    lastBakeMs: 0,
    lastSwitchMs: 0,
    lastBoxCount: 0,
    lastEmissiveCount: 0,
    activeLevel: 0,
    activePhase: 0,
    periodic: true,
    waterY: 0,
    scrollDeltaZ: 0,
  };

  function registerSectorScenery(level, sceneryList) {
    sectorScenery.set(level, { sceneryList });
  }

  function applyActivatedVolume({
    level,
    periodic,
    adaptiveZ = false,
    waterY,
    zMin,
    zSpan,
    boxCount,
    emissiveCount,
    currentScrollZ,
    source,
    switchMs,
    bakeMs,
  }) {
    volumeTex.wrapS = periodic ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
    volumeTex.needsUpdate = true;
    zLutTex.needsUpdate = true;

    bakedPeriodic = periodic;
    bakedWaterY = waterY;
    activeSource = source;
    bakedWorldScrollZ = currentScrollZ;

    SHARED_GI_UNIFORMS.uGiGridBounds.value.set(0.0, waterY, zMin, zSpan);
    SHARED_GI_UNIFORMS.uGiGridFlags.value.x = periodic ? 1.0 : 0.0;
    SHARED_GI_UNIFORMS.uGiParams.value.w = !periodic && level < 3 ? 1.0 : 0.0;

    stats.source = source;
    stats.adaptiveZ = Boolean(adaptiveZ);
    stats.lastSwitchMs = Math.round(switchMs * 1000) / 1000;
    stats.lastBakeMs = Math.round(bakeMs * 100) / 100;
    stats.lastBoxCount = boxCount;
    stats.lastEmissiveCount = emissiveCount;
    stats.activeLevel = level;
    stats.periodic = periodic;
    stats.waterY = waterY;
    stats.scrollDeltaZ = 0;
  }

  function activatePrebakedEntry(entry, currentScrollZ) {
    const t0 = performance.now();
    halfData.set(entry.halfData);
    if (!entry.floatData) {
      entry.floatData = decodeHalfVolumeToFloat32(entry.halfData);
    }
    floatData.set(entry.floatData);
    zLutHalf.set(entry.zLutHalf);
    zLutFloat.set(entry.zLutFloat);
    zCenters.set(entry.zCenters);
    probeOffsets.set(entry.probeOffsets);
    const switchMs = performance.now() - t0;
    stats.prebakedSwaps++;
    applyActivatedVolume({
      level: entry.level,
      periodic: entry.periodic,
      adaptiveZ: entry.adaptiveZ,
      waterY: entry.waterY,
      zMin: entry.zMin,
      zSpan: entry.zSpan,
      boxCount: entry.boxCount,
      emissiveCount: entry.emissiveCount,
      currentScrollZ,
      source: 'prebaked',
      switchMs,
      bakeMs: 0,
    });
  }

  function activateRuntimeVolume(key, level, periodic, waterY, currentScrollZ) {
    const cached = runtimeCache.get(key);
    if (cached) {
      const t0 = performance.now();
      halfData.set(cached.halfData);
      floatData.set(cached.floatData);
      zLutHalf.set(cached.zLutHalf);
      zLutFloat.set(cached.zLutFloat);
      zCenters.set(cached.zCenters);
      probeOffsets.set(cached.probeOffsets);
      applyActivatedVolume({
        level,
        periodic,
        adaptiveZ: cached.adaptiveZ,
        waterY,
        zMin: cached.zMin,
        zSpan: cached.zSpan,
        boxCount: cached.boxCount,
        emissiveCount: cached.emissiveCount,
        currentScrollZ,
        anchorDelta: null,
        source: 'runtime-cache',
        switchMs: performance.now() - t0,
        bakeMs: 0,
      });
      return;
    }

    const rec = sectorScenery.get(level);
    const slots = extractSlotDescriptors(rec?.sceneryList);
    const extraBoxes = !periodic ? buildCanonicalBossExtraBoxes(level) : [];
    const t0 = performance.now();
    const res = bakeGiProbeVolume({
      level,
      periodic,
      waterY,
      slots,
      extraBoxes,
      floatData,
      halfData,
    });
    const bakeMs = performance.now() - t0;
    zLutHalf.set(res.zLutHalf);
    zLutFloat.set(res.zLutFloat);
    zCenters.set(res.zCenters);
    probeOffsets.set(res.probeOffsets);
    runtimeCache.set(key, {
      halfData: new Uint16Array(halfData),
      floatData: new Float32Array(floatData),
      zLutHalf: new Uint16Array(zLutHalf),
      zLutFloat: new Float32Array(zLutFloat),
      zCenters: new Float32Array(zCenters),
      probeOffsets: new Int8Array(probeOffsets),
      adaptiveZ: Boolean(res.adaptiveZ),
      zMin: res.zMin,
      zSpan: res.zSpan,
      boxCount: res.boxCount,
      emissiveCount: res.emissiveCount,
    });
    stats.bakesTotal++;
    applyActivatedVolume({
      level,
      periodic,
      adaptiveZ: res.adaptiveZ,
      waterY,
      zMin: res.zMin,
      zSpan: res.zSpan,
      boxCount: res.boxCount,
      emissiveCount: res.emissiveCount,
      currentScrollZ,
      anchorDelta: null,
      source: 'runtime',
      switchMs: bakeMs,
      bakeMs,
    });
  }

  function loadPrecomputedBundle(buffer, { merge = false } = {}) {
    if (!buffer) return null;
    const bundle = decodeGiProbeBundle(buffer, { eagerFloatDecode: true });
    if (!merge) prebakedEntries.clear();
    for (const [k, entry] of bundle.entries) {
      prebakedEntries.set(k, entry);
    }
    stats.bundleLoaded = true;
    stats.bundleVersion = bundle.version;
    stats.bundleHash = bundle.sceneryHash;
    stats.bundleEntries = prebakedEntries.size;
    stats.bundleRaysPerFace = bundle.raysPerFace;
    stats.bundleBounces = bundle.bounces;
    stats.bundleBytes = merge ? stats.bundleBytes + bundle.byteLength : bundle.byteLength;
    if (bakedKey && prebakedEntries.has(bakedKey)) {
      const entry = prebakedEntries.get(bakedKey);
      activatePrebakedEntry(entry, bakedWorldScrollZ);
    }
    return bundle;
  }

  function isSectorReady(level) {
    for (const entry of prebakedEntries.values()) {
      if (entry.level === level) return true;
    }
    return false;
  }

  function setSectorBundleLoader(loaderFn) {
    sectorBundleLoader = typeof loaderFn === 'function' ? loaderFn : null;
  }

  /**
   * Sector readiness barrier (scales O(1) from 3 to 100+ sectors):
   * - Instant resolved Promise when sector `level` is already in RAM (`probes.v1.bin` today)
   * - Deduplicated async chunk fetch via `sectorBundleLoader(level)` when streaming per-sector chunks
   */
  function ensureSectorReady(level) {
    if (isSectorReady(level)) return Promise.resolve(true);
    if (!sectorBundleLoader) return Promise.resolve(false);
    if (inFlightSectorLoads.has(level)) return inFlightSectorLoads.get(level);
    const p = Promise.resolve()
      .then(() => sectorBundleLoader(level))
      .then((buf) => {
        if (!buf) return false;
        loadPrecomputedBundle(buf, { merge: true });
        return isSectorReady(level);
      })
      .catch(() => false)
      .finally(() => {
        inFlightSectorLoads.delete(level);
      });
    inFlightSectorLoads.set(level, p);
    return p;
  }

  function updateDebugLatticeTransforms(scrollDeltaZ, waterY, periodic) {
    const show = debugMode === 2;
    debugLattice.mesh.visible = show;
    if (!show) return;
    const { minX, maxX, corridorMinZ, corridorSpanZ } = GI_GRID_SPEC;
    let idx = 0;
    for (let iz = 0; iz < GI_NZ; iz++) {
      const zBase = zCenters[iz];
      for (let ix = 0; ix < GI_NX; ix++) {
        const xBase = minX + (ix / (GI_NX - 1)) * (maxX - minX);
        for (let iy = 0; iy < GI_NY; iy++) {
          const p3 = (iy * GI_NX * GI_NZ + ix * GI_NZ + iz) * 3;
          const wx = xBase + dequantizeProbeOffset(probeOffsets[p3]);
          const wy = waterY + GI_Y_LEVELS[iy] + dequantizeProbeOffset(probeOffsets[p3 + 1]);
          const zReloc = zBase + dequantizeProbeOffset(probeOffsets[p3 + 2]);
          const wz = periodic ? wrapPeriodicZ(zReloc + scrollDeltaZ, corridorMinZ, corridorSpanZ) : zReloc;
          _dbgMat4.makeTranslation(wx, wy, wz);
          debugLattice.mesh.setMatrixAt(idx++, _dbgMat4);
        }
      }
    }
    debugLattice.mesh.instanceMatrix.needsUpdate = true;
  }

  function update({ state, arwing = null, alpha = 1.0 }) {
    if (!state) return;
    const level = state.level || 1;
    const phase = state.fsm?.activePhase ?? 1;
    const liveWaterY = state.plateauY || 0;
    const volumeWaterY = liveWaterY >= 7 ? 14.0 : 0.0;
    // Stay periodic & locked to monotonic worldScrollZ during boss approach & reveal braking;
    // only switch to static Boss Arena once scrolling has actually stopped in Phase 2.
    const periodic = phase === 1 || Boolean(state.bossApproachActive);
    const renderScrollZ = lerp(state.prevWorldScrollZ ?? state.worldScrollZ ?? 0, state.worldScrollZ ?? 0, alpha);
    const { canyonMix, jungleMix } = resolveAnalyticBiomeMix(state, level);

    SHARED_GI_UNIFORMS.uGiGridFlags.value.z = canyonMix;
    SHARED_GI_UNIFORMS.uGiGridFlags.value.w = jungleMix;

    const key = makeGiVolumeKey(level, periodic, volumeWaterY);
    if (key !== bakedKey) {
      bakedKey = key;
      const prebaked = prebakedEntries.get(key);
      if (prebaked) {
        activatePrebakedEntry(prebaked, renderScrollZ);
      } else {
        activateRuntimeVolume(key, level, periodic, volumeWaterY, renderScrollZ);
      }
    }

    // Authoritative scroll phase from `sector.js` (`list.scrollPhaseZ`) eliminates all anchor-slot
    // heuristics and `approachCleared` sawtooth artifacts across 1..N sectors & boss reveals.
    const list = sectorScenery.get(level)?.sceneryList;
    const hasAuthoritativePhase = Boolean(list && Number.isFinite(list.scrollPhaseZ));
    lastAuthoritativeScrollZ = hasAuthoritativePhase
      ? lerp(list.prevScrollPhaseZ ?? list.scrollPhaseZ, list.scrollPhaseZ, alpha)
      : null;
    const scrollDeltaZ = !bakedPeriodic
      ? 0
      : activeSource === 'prebaked' && lastAuthoritativeScrollZ !== null
        ? lastAuthoritativeScrollZ
        : renderScrollZ - bakedWorldScrollZ;
    bakedWaterY = liveWaterY;
    SHARED_GI_UNIFORMS.uGiGridBounds.value.x = scrollDeltaZ;
    SHARED_GI_UNIFORMS.uGiGridBounds.value.y = liveWaterY;
    stats.activePhase = phase;
    stats.waterY = liveWaterY;
    stats.scrollDeltaZ = Math.round(scrollDeltaZ * 100) / 100;

    // Update CPU-interpolated Ambient Cube for Arwing (~50ns, 0 alloc -> 0-fetch MOBILE path + telemetry)
    const shipPos = arwing?.shipRoot?.position;
    if (shipPos) {
      sampleGiAmbientCubeCpu(
        floatData,
        shipPos.x,
        shipPos.y,
        shipPos.z,
        { scrollZ: scrollDeltaZ, waterY: liveWaterY, periodic: bakedPeriodic, zLutFloat },
        cpuCubeScratch
      );
      const uArr = SHARED_GI_UNIFORMS.uGiArwingCube.value;
      for (let f = 0; f < 6; f++) {
        const o = f * 4;
        uArr[f].set(cpuCubeScratch[o], cpuCubeScratch[o + 1], cpuCubeScratch[o + 2], cpuCubeScratch[o + 3]);
      }
    }

    updateDebugLatticeTransforms(scrollDeltaZ, liveWaterY, bakedPeriodic);
  }

  function sampleWorldPoint(x, y, z, nx = 0, ny = 1, nz = 0) {
    const cube = sampleGiAmbientCubeCpu(floatData, x, y, z, {
      scrollZ: SHARED_GI_UNIFORMS.uGiGridBounds.value.x,
      waterY: bakedWaterY,
      periodic: bakedPeriodic,
      zLutFloat,
    });
    const rgbv = evaluateAmbientCube(cube, nx, ny, nz);
    return {
      r: Math.round(rgbv[0] * 1000) / 1000,
      g: Math.round(rgbv[1] * 1000) / 1000,
      b: Math.round(rgbv[2] * 1000) / 1000,
      skyVis: Math.round(rgbv[3] * 1000) / 1000,
    };
  }

  function syncSettings(nextSettings) {
    activeSpec = syncGiUniforms(nextSettings, null);
    stats.enabled = activeSpec.enabled;
    stats.mode = activeSpec.mode;
    stats.intensity = activeSpec.intensity;
    return activeSpec;
  }

  function setDebugMode(mode) {
    debugMode = clamp(Number.parseInt(mode ?? 0, 10) || 0, 0, 2);
    SHARED_GI_UNIFORMS.uGiGridFlags.value.y = debugMode;
    stats.debugMode = debugMode;
    if (debugMode !== 2) debugLattice.mesh.visible = false;
  }

  function resetState() {
    bakedKey = null;
    runtimeCache.clear();
  }

  return {
    volumeTex,
    zLutTex,
    debugLattice: debugLattice.mesh,
    registerSectorScenery,
    loadPrecomputedBundle,
    hasPrecomputedBundle: () => prebakedEntries.size > 0,
    isSectorReady,
    setSectorBundleLoader,
    ensureSectorReady,
    update,
    syncSettings,
    setDebugMode,
    resetState,
    sampleWorldPoint,
    getDebugMode: () => debugMode,
    getAuthoritativeScrollPhaseZ: () => lastAuthoritativeScrollZ,
    getStats: () => ({ ...stats }),
  };
}
