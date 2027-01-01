// @ts-check
/**
 * Lazy-loaded Sector 04 Réunion Volcanic Island WebGL2 stage (`?demo=s4-island`).
 * Reuses 100% REAL S1 Sky Dome, Golden Sun Optics, Volumetric Clouds, AgX PostFX,
 * AND the LITERAL unmodified S1 `oceanMesh` / `oceanMat` (geometry extended smoothly
 * from `±460 m` to `±6200 m` with exact S1 inner density, restored on `dispose()`).
 * @module graphics/s4IslandStage
 */
import * as THREE from 'three';
import {
  S4_TROPICAL_BIOME_ID,
  buildS4IslandMeta,
  buildS4TropicalBiomeSpec,
  resolveS4IslandScale,
} from '../core/s4IslandDemoLevel.js';
import { getActiveBiomeOverride, registerBiomeSpec, setActiveBiomeOverride } from '../core/biomeRegistry.js';
import {
  CDLOD_LOD_COLORS,
  CDLOD_MAX_INSTANCES,
  CDLOD_PATCH_GRID,
  CDLOD_PATCH_TRIS,
  DEFAULT_S4_TERRAIN_BOUNDS,
  S4_TERRAIN_H_MIN,
  S4_TERRAIN_H_SPAN,
  bakeS4MacroAlbedoPixels,
  buildQuadtreeFromHeightGrid,
  computeS4HeightTexelSpacingM,
  createHeightSampler,
  createQuadtreeStats,
  decodeHeightGridFromRgba,
  resolveCdlodMaxDepth,
  resolveS4ViewRanges,
  selectQuadtreeNodes,
  stampContactAoIntoMask,
} from './s4TerrainQuadtree.js';
import { createS4ClipmapHeightSampler, createS4TerrainClipmap, resolveS4ClipmapSpec } from './s4TerrainClipmap.js';
import { buildBeachEdgeDetails, buildSandMicroDuneTex } from './s4BeachAssets.js';
import { buildS4FoliageSystem } from './s4FoliageAssets.js';
import { S4_FAST_IBL_FRAG_GLSL } from './s4FoliageImpostor.js';
import { createS4SilhouetteOverlay } from './s4SilhouetteDebug.js';
import { createWaterCollarMaterial } from './waterShaders.js';

const HEIGHT_URL = 'assets/studio/textures/s4_island_height.webp';
const NORMAL_URL = 'assets/studio/textures/s4_island_normal.webp';
const MASK_URL = 'assets/studio/textures/s4_island_mask.webp';
const FOLIAGE_ALBEDO_URL = 'assets/studio/textures/s4_foliage_albedo.webp';
const FOLIAGE_NORMAL_URL = 'assets/studio/textures/s4_foliage_normal.webp';
const CANOPY_IMPOSTOR_ALBEDO_URL = 'assets/studio/textures/s4_canopy_impostor_albedo.webp';
const CANOPY_IMPOSTOR_NORMAL_URL = 'assets/studio/textures/s4_canopy_impostor_normal.webp';
const CANOPY_CLUSTER_ALBEDO_URL = 'assets/studio/textures/s4_canopy_cluster_albedo.webp';
const CANOPY_CLUSTER_NORMAL_URL = 'assets/studio/textures/s4_canopy_cluster_normal.webp';
const PALM_IMPOSTOR_ALBEDO_URL = 'assets/studio/textures/s4_palm_impostor_albedo.webp';
const PALM_IMPOSTOR_NORMAL_URL = 'assets/studio/textures/s4_palm_impostor_normal.webp';
const BUSH_IMPOSTOR_ALBEDO_URL = 'assets/studio/textures/s4_bush_impostor_albedo.webp';
const BUSH_IMPOSTOR_NORMAL_URL = 'assets/studio/textures/s4_bush_impostor_normal.webp';

const S4_CAMERA_NEAR = 1.8;
const S4_OCEAN_INNER_SEGS = 104;
const S4_OCEAN_OUTER_RINGS = [620, 860, 1180, 1580, 2050, 2600, 3250, 4050, 5000, 6200];
const S4_FLORA_FADE_FAR = 3850;
const _camFwdWorld = new THREE.Vector3();
const _camFwdLocal = new THREE.Vector3();

// World-anchored Toroidal Convention (A) paired with `s4TerrainClipmap.js`:
// CPU stores `(wxIdx, wzIdx)` at `(posMod(wxIdx, N), posMod(wzIdx, N))`, so GLSL uses
// absolute UV `xz * ring.w + 0.5/N` under RepeatWrapping (NO origin subtraction) while
// `s4ClipCheb` checks window bounds with `BLEND_END=0.98 < 1 - 2/N` (`N >= 512`).
const S4_CLIPMAP_COMMON_GLSL = /* glsl */ `
vec2 s4ClipUv(vec2 xz, vec4 ring) {
  return xz * ring.w + vec2(0.5 / uClipRingSize);
}
float s4ClipCheb(vec2 xz, vec4 ring) {
  vec2 rel = (xz - (ring.xy + ring.z * 0.5)) * (2.0 * ring.w);
  return max(abs(rel.x), abs(rel.y));
}
vec2 s4MacroSliceUv(vec2 xz) {
  vec2 normUv = clamp((xz + uIslandBounds.xy) / uIslandBounds.zw, 0.0, 1.0);
  return (normUv * (uClipRingSize - 1.0) + 0.5) / uClipRingSize;
}`;

const ISLAND_VERT_COMMON = /* glsl */ `
#include <common>
#ifdef S4_USE_CLIPMAP
uniform highp sampler2DArray uClipHeight;
uniform highp vec4 uClipRing0;
uniform highp vec4 uClipRing1;
uniform highp float uClipRingSize;
#else
uniform sampler2D uIslandHeight;
#endif
uniform vec3 uCamLocalPos;
uniform highp vec4 uIslandBounds;
uniform vec2 uHeightRange;
attribute vec2 aGridCoord;
attribute float aSkirt;
attribute vec4 aNodeRect;
attribute vec4 aNodeMorph;
varying vec2 vIslandUv;
varying vec3 vIslandLocalPos;
varying vec3 vIslandWorldPos;
varying vec3 vIslandAxisX;
varying vec3 vIslandAxisZ;
varying float vIslandDist;
varying vec2 vGridCoord;
varying float vNodeLod;
varying float vMorphK;

#ifdef S4_USE_CLIPMAP
${S4_CLIPMAP_COMMON_GLSL}
float sampleS4ClipHeight(vec2 xz) {
  float d0 = s4ClipCheb(xz, uClipRing0);
  if (d0 <= 0.85) return texture(uClipHeight, vec3(s4ClipUv(xz, uClipRing0), 0.0)).r;
  if (d0 < 0.98) {
    float h0 = texture(uClipHeight, vec3(s4ClipUv(xz, uClipRing0), 0.0)).r;
    float h1 = texture(uClipHeight, vec3(s4ClipUv(xz, uClipRing1), 1.0)).r;
    return mix(h0, h1, smoothstep(0.85, 0.98, d0));
  }
  float d1 = s4ClipCheb(xz, uClipRing1);
  if (d1 <= 0.85) return texture(uClipHeight, vec3(s4ClipUv(xz, uClipRing1), 1.0)).r;
  if (d1 < 0.98) {
    float h1 = texture(uClipHeight, vec3(s4ClipUv(xz, uClipRing1), 1.0)).r;
    float h2 = texture(uClipHeight, vec3(s4MacroSliceUv(xz), 2.0)).r;
    return mix(h1, h2, smoothstep(0.85, 0.98, d1));
  }
  return texture(uClipHeight, vec3(s4MacroSliceUv(xz), 2.0)).r;
}
#else
float sampleS4HeightBilinear(vec2 uv) {
  return texture2D(uIslandHeight, clamp(uv, 0.0, 1.0)).r;
}
#endif`;

const ISLAND_VERT_BEGIN = /* glsl */ `
vec2 _g = aGridCoord;
vec2 _rawXZ = aNodeRect.xy + (_g / 16.0) * aNodeRect.zw;
vec2 _rawUv = clamp((_rawXZ + uIslandBounds.xy) / uIslandBounds.zw, 0.0, 1.0);
#ifdef S4_USE_CLIPMAP
float _rawY = sampleS4ClipHeight(_rawXZ);
#else
float _rawY = sampleS4HeightBilinear(_rawUv);
#endif
float _dCam = length(vec3(_rawXZ.x, _rawY, _rawXZ.y) - uCamLocalPos);
float _morphK = clamp((_dCam - aNodeMorph.x) / max(aNodeMorph.y - aNodeMorph.x, 1.0), 0.0, 1.0);
// Exact CDLOD 2:1 vertex morphing: odd grid vertices slide smoothly onto coarse even neighbors!
vec2 _fracPart = mod(_g, 2.0);
vec2 _morphedG = _g - _fracPart * _morphK;
vec2 _worldXZ = aNodeRect.xy + (_morphedG / 16.0) * aNodeRect.zw;
vec2 _uv = clamp((_worldXZ + uIslandBounds.xy) / uIslandBounds.zw, 0.0, 1.0);
#ifdef S4_USE_CLIPMAP
float _y = (_morphK > 0.001 && (_fracPart.x + _fracPart.y) > 0.5) ? sampleS4ClipHeight(_worldXZ) : _rawY;
#else
float _y = (_morphK > 0.001 && (_fracPart.x + _fracPart.y) > 0.5) ? sampleS4HeightBilinear(_uv) : _rawY;
#endif
float _skirtDrop = aSkirt * clamp(max(aNodeRect.z, aNodeRect.w) * 0.025, 2.0, 18.0);
vec3 transformed = vec3(_worldXZ.x, _y - _skirtDrop, _worldXZ.y);
vIslandLocalPos = vec3(_worldXZ.x, _y, _worldXZ.y);
vIslandUv = _uv;
vGridCoord = _morphedG;
vNodeLod = aNodeMorph.z;
vMorphK = _morphK;`;

const ISLAND_VERT_WORLD = /* glsl */ `
#include <worldpos_vertex>
vec4 _iwP = modelMatrix * vec4(transformed, 1.0);
vIslandWorldPos = _iwP.xyz;
vIslandAxisX = normalize((modelMatrix * vec4(1.0, 0.0, 0.0, 0.0)).xyz);
vIslandAxisZ = normalize((modelMatrix * vec4(0.0, 0.0, 1.0, 0.0)).xyz);
vIslandDist = length(cameraPosition - _iwP.xyz);`;

const ISLAND_FRAG_COMMON = /* glsl */ `
#include <common>
#ifdef S4_USE_CLIPMAP
uniform highp sampler2DArray uClipNormal;
uniform highp sampler2DArray uClipAo;
uniform highp vec4 uClipRing0;
uniform highp vec4 uClipRing1;
uniform highp float uClipRingSize;
uniform highp vec4 uIslandBounds;
#else
uniform sampler2D uIslandNormal;
#endif
uniform sampler2D uIslandMacroAlbedo;
uniform sampler2D uIslandMask;
uniform sampler2D uDetailNoise;
uniform sampler2D uSandDuneTex;
uniform float uTime;
uniform float uQuadtreeDebug;
uniform float uFogNear;
uniform float uFogFar;
uniform vec3 uS4FogColor;
uniform vec3 uSunDir;
varying vec2 vIslandUv;
varying vec3 vIslandLocalPos;
varying vec3 vIslandWorldPos;
varying vec3 vIslandAxisX;
varying vec3 vIslandAxisZ;
varying float vIslandDist;
varying vec2 vGridCoord;
varying float vNodeLod;
varying float vMorphK;

vec4 _s4Mask;
vec3 _s4NLocal;
vec3 _s4NWorld;
vec4 _s4DetA;
vec4 _s4DetB;
vec4 _s4SandA;
vec4 _s4SandB;
float _s4ForestMask;
float _s4BermTurf;
float _s4WetZone;
float _s4DrySandMask;

#ifdef S4_USE_CLIPMAP
${S4_CLIPMAP_COMMON_GLSL}
vec3 unpackClipNorm(vec2 rg) {
  vec2 xz = rg * 2.0 - 1.0;
  return vec3(xz.x, sqrt(max(1e-4, 1.0 - dot(xz, xz))), xz.y);
}
vec3 sampleS4ClipNormal(vec2 xz) {
  float d0 = s4ClipCheb(xz, uClipRing0);
  if (d0 <= 0.85) return normalize(unpackClipNorm(texture(uClipNormal, vec3(s4ClipUv(xz, uClipRing0), 0.0)).rg));
  if (d0 < 0.98) {
    vec3 n0 = unpackClipNorm(texture(uClipNormal, vec3(s4ClipUv(xz, uClipRing0), 0.0)).rg);
    vec3 n1 = unpackClipNorm(texture(uClipNormal, vec3(s4ClipUv(xz, uClipRing1), 1.0)).rg);
    return normalize(mix(n0, n1, smoothstep(0.85, 0.98, d0)));
  }
  float d1 = s4ClipCheb(xz, uClipRing1);
  if (d1 <= 0.85) return normalize(unpackClipNorm(texture(uClipNormal, vec3(s4ClipUv(xz, uClipRing1), 1.0)).rg));
  if (d1 < 0.98) {
    vec3 n1 = unpackClipNorm(texture(uClipNormal, vec3(s4ClipUv(xz, uClipRing1), 1.0)).rg);
    vec3 n2 = unpackClipNorm(texture(uClipNormal, vec3(s4MacroSliceUv(xz), 2.0)).rg);
    return normalize(mix(n1, n2, smoothstep(0.85, 0.98, d1)));
  }
  return normalize(unpackClipNorm(texture(uClipNormal, vec3(s4MacroSliceUv(xz), 2.0)).rg));
}
#endif`;

const ISLAND_FRAG_MAP = /* glsl */ `
// Distant fast path (>= 1050 m): 2 texture taps total (baked 512² macro albedo + normal), 0 mask/noise/sand/ALU!
#ifdef S4_USE_CLIPMAP
vec3 _nMap = sampleS4ClipNormal(vIslandLocalPos.xz);
#else
vec3 _nMap = normalize(texture2D(uIslandNormal, vIslandUv).xyz * 2.0 - 1.0);
#endif
// Uniform CDLOD grid + lossless 1024² heightfield normal: zero decimated vertex sawtooth!
_s4NLocal = _nMap;
_s4SandA = vec4(0.5, 0.5, 0.5, 0.0);
_s4SandB = vec4(0.5, 0.5, 0.5, 0.0);
_s4DetA = vec4(0.5);
_s4DetB = vec4(0.5);
_s4WetZone = 0.0;
_s4DrySandMask = 0.0;
_s4BermTurf = 0.0;
_s4ForestMask = 0.0;
if (vIslandDist >= 1050.0) {
  _s4Mask = vec4(0.0);
  diffuseColor.rgb = texture2D(uIslandMacroAlbedo, vIslandUv).rgb;
} else {
  _s4Mask = texture2D(uIslandMask, vIslandUv);
#ifdef S4_USE_CLIPMAP
  float _aoD0 = s4ClipCheb(vIslandLocalPos.xz, uClipRing0);
  if (_aoD0 < 0.98) {
    float _clipAo = texture(uClipAo, vec3(s4ClipUv(vIslandLocalPos.xz, uClipRing0), 0.0)).r;
    _s4Mask.a = mix(_clipAo, _s4Mask.a, smoothstep(0.85, 0.98, _aoD0));
  }
#endif
  float _trueSlopeUp = clamp(_nMap.y, 0.0, 1.0);
  float _steepMask = smoothstep(0.42, 0.78, _trueSlopeUp);

  float elev = vIslandLocalPos.y;
  float slopeUp = _trueSlopeUp;
  float mAo = mix(0.48, 1.0, _s4Mask.a);

  // Two rotated isotropic hardware-filtered noise taps (0 ALU loops, 0 periodic stripes!)
  // Uses oblique 3D projection on cliffs so vertical rock faces NEVER stretch!
  vec2 _cliffUv = vec2(vIslandLocalPos.x * 0.72 + vIslandLocalPos.z * 0.69, vIslandLocalPos.y * 0.92 + vIslandLocalPos.x * 0.35);
  vec2 _uvBase = mix(_cliffUv, vIslandLocalPos.xz, _steepMask);
  vec4 _detARaw = texture2D(uDetailNoise, _uvBase * 0.0022);
  float _detAFade = 1.0 - smoothstep(700.0, 1020.0, vIslandDist);
  _s4DetA = mix(vec4(0.5), _detARaw, _detAFade);
  if (vIslandDist < 750.0) {
    vec4 _detBRaw = texture2D(uDetailNoise, _uvBase * 0.0175 + vec2(_detARaw.r * 0.14, -_detARaw.g * 0.14));
    float _detBFade = 1.0 - smoothstep(520.0, 750.0, vIslandDist);
    _s4DetB = mix(vec4(0.5), _detBRaw, _detBFade);
  }

  float nMacro = _s4DetA.r;
  float nMid = _s4DetA.g * 0.55 + _s4DetB.r * 0.45;
  float nFine = _s4DetB.g;
  float nGrain = _s4DetB.b;

  // Pure 3D slope-driven rainforest mask (ZERO green sawtooth teeth dripping down vertical cliffs!)
  float mBeach = _s4Mask.g * smoothstep(0.72, 0.88, slopeUp);
  float mWetShelf = _s4Mask.b;
  float elevVeg = smoothstep(7.5, 15.0, elev + (nMid - 0.5) * 4.5) * (1.0 - smoothstep(375.0, 505.0, elev + (nMacro - 0.5) * 85.0));
  float slopeVeg = smoothstep(0.64, 0.84, slopeUp + (nMid - 0.5) * 0.12);
  _s4ForestMask = clamp(elevVeg * slopeVeg * (1.0 - mBeach), 0.0, 1.0);

  // 1. Fractured Réunion volcanic basalt cliffs (pure isotropic 3D breakup — ZERO canyon horizontal stripes!)
  vec3 cliffCol = vec3(0.0);
  if (_s4ForestMask < 0.995 && mBeach < 0.995) {
    vec3 basaltDark = vec3(0.022, 0.023, 0.026);
    vec3 basaltMid = vec3(0.056, 0.052, 0.048);
    vec3 basaltWarm = vec3(0.095, 0.076, 0.060);
    cliffCol = mix(basaltDark, basaltMid, smoothstep(0.18, 0.80, nMacro * 0.55 + nMid * 0.45));
    cliffCol = mix(cliffCol, basaltWarm, smoothstep(0.55, 0.90, _s4DetA.b * 0.6 + nFine * 0.4) * 0.52);
    cliffCol *= mix(0.74, 1.18, nFine);
    // Subtle moss clinging to damp ledges
    float cliffMoss = smoothstep(0.45, 0.70, slopeUp) * (1.0 - smoothstep(260.0, 410.0, elev)) * smoothstep(0.52, 0.82, nMid);
    cliffCol = mix(cliffCol, vec3(0.026, 0.064, 0.018), cliffMoss * 0.42);
    // High volcanic scoria/ash peaks above ~400 m
    float peakAsh = smoothstep(385.0, 525.0, elev + (nMacro - 0.5) * 70.0);
    cliffCol = mix(cliffCol, vec3(0.052, 0.047, 0.044) * (0.82 + 0.34 * nFine), peakAsh * 0.60);
  }

  // 2. Lush Réunion tropical rainforest canopy (deep natural emerald/olive — zero flat cartoon green)
  vec3 forestCol = vec3(0.0);
  if (_s4ForestMask > 0.005 && mBeach < 0.995) {
    vec3 canopyDark = vec3(0.014, 0.040, 0.012);
    vec3 canopyMid = vec3(0.036, 0.098, 0.024);
    vec3 canopySun = vec3(0.084, 0.148, 0.034);
    float fPatch = clamp(nMid * 0.55 + nFine * 0.45, 0.0, 1.0);
    forestCol = mix(canopyDark, canopyMid, smoothstep(0.20, 0.72, fPatch));
    forestCol = mix(forestCol, canopySun, smoothstep(0.55, 0.88, nMacro * 0.5 + nFine * 0.5) * 0.58);
    forestCol *= mix(0.84, 1.20, smoothstep(0.30, 0.85, _s4Mask.a));
  }

  vec3 surfCol = mix(cliffCol, forestCol, _s4ForestMask);

  // 3. Far Cry 6 sunlit tropical beach, domain-warped sand micro-dunes & mirror-wet swash (skipped on non-beach cliffs/forest!)
  float _mBeachBlend = 0.0;
  if (mBeach > 0.005) {
    float _sandHeight = 0.5;
    if (vIslandDist < 960.0) {
      vec2 _sUvA = mat2(0.9135, -0.4067, 0.4067, 0.9135) * (vIslandLocalPos.xz * 0.0667) + _s4DetA.rg * 0.09;
      _s4SandA = texture2D(uSandDuneTex, _sUvA);
      if (vIslandDist < 360.0) {
        vec2 _sUvB = mat2(0.5898, 0.8076, -0.8076, 0.5898) * (vIslandLocalPos.xz * 0.3333);
        _s4SandB = texture2D(uSandDuneTex, _sUvB);
      }
      float _duneDistFade = 1.0 - smoothstep(130.0, 340.0, vIslandDist);
      _sandHeight = mix(0.5, _s4SandA.r * 0.62 + _s4SandB.r * 0.38, _duneDistFade);
    }

    vec3 sandTrough = vec3(0.19, 0.14, 0.085);
    vec3 sandWarm = vec3(0.39, 0.30, 0.185);
    vec3 sandCrest = vec3(0.49, 0.39, 0.245);
    float _duneShade = smoothstep(0.18, 0.80, _sandHeight);
    vec3 drySand = mix(sandTrough, sandWarm, smoothstep(0.08, 0.60, _duneShade * 0.82 + nMacro * 0.18));
    drySand = mix(drySand, sandCrest, smoothstep(0.48, 0.90, _duneShade * 0.84 + nFine * 0.16) * 0.92);
    float grainFade = 1.0 - smoothstep(260.0, 960.0, vIslandDist);
    drySand *= 1.0 + (nGrain - 0.5) * 0.20 * grainFade;
    float headlandGrit = smoothstep(265.0, 420.0, abs(vIslandLocalPos.x)) * (0.45 + 0.55 * nFine);
    drySand = mix(drySand, vec3(0.085, 0.072, 0.060), clamp(headlandGrit * 0.52, 0.0, 0.52));

    float _bermNoise = nMacro * 0.42 + nMid * 0.36 + _s4SandA.r * 0.22;
    float _bermBand = smoothstep(3.2, 6.2, elev + (_bermNoise - 0.5) * 3.8) * (1.0 - smoothstep(9.8, 12.2, elev + (nMacro - 0.5) * 2.0));
    _s4BermTurf = clamp(_bermBand * smoothstep(0.30, 0.68, _bermNoise) * mBeach, 0.0, 1.0);
    vec3 _turfCol = mix(vec3(0.11, 0.17, 0.045), vec3(0.16, 0.115, 0.068), smoothstep(0.26, 0.74, nMid * 0.58 + nFine * 0.42));
    drySand = mix(drySand, _turfCol, _s4BermTurf * 0.90);

    float tideWarp = (nMacro - 0.5) * 0.95 + (nMid - 0.5) * 0.40 + (_s4SandA.r - 0.5) * 0.28;
    float swashRunup = sin(uTime * 0.72 + vIslandLocalPos.x * 0.011 + tideWarp * 1.6) * 0.20;
    float wetElev = elev + tideWarp * 0.42;
    float wetMaskRaw = (1.0 - smoothstep(0.55 + swashRunup * 0.35, 1.25, wetElev)) * smoothstep(-0.6, 0.04, elev);
    _s4WetZone = clamp(max(mWetShelf * (1.0 - smoothstep(0.75, 1.35, wetElev)), wetMaskRaw) * mBeach, 0.0, 1.0);
    _s4DrySandMask = clamp(mBeach * (1.0 - _s4WetZone), 0.0, 1.0);

    float _puddle = smoothstep(0.26, 0.78, _s4SandA.r * 0.55 + nFine * 0.45);
    vec3 wetSand = mix(vec3(0.068, 0.052, 0.038), vec3(0.092, 0.072, 0.052), _puddle * 0.55 + nGrain * 0.45);
    vec3 beachCol = mix(drySand, wetSand, _s4WetZone * 0.92);

    _mBeachBlend = clamp(mBeach * (1.0 - smoothstep(8.2, 11.2, elev + (_bermNoise - 0.5) * 3.8) * _s4ForestMask), 0.0, 1.0);
    surfCol = mix(surfCol, beachCol, _mBeachBlend);
  }

  // Universal volcanic shoreline wet-surf luminance bridge
  if (elev < 3.5) {
    float _shoreW = elev + (nMid - 0.5) * 1.15 + (nFine - 0.5) * 0.45;
    float _rockSurf = (1.0 - smoothstep(-0.2, 2.2, _shoreW)) * smoothstep(-1.4, 0.2, elev) * (1.0 - _mBeachBlend);
    vec3 _surfTint = mix(vec3(0.09, 0.14, 0.16), vec3(0.24, 0.30, 0.32), smoothstep(0.35, 0.80, nFine * 0.6 + nMid * 0.4));
    surfCol = mix(surfCol, _surfTint, clamp(_rockSurf * 0.72, 0.0, 0.72));
  }

  vec3 _closeAlb = surfCol * mAo;
  if (vIslandDist >= 760.0) {
    vec3 _macroAlb = texture2D(uIslandMacroAlbedo, vIslandUv).rgb;
    float _macroMix = smoothstep(760.0, 1050.0, vIslandDist);
    diffuseColor.rgb = mix(_closeAlb, _macroAlb, _macroMix);
  } else {
    diffuseColor.rgb = _closeAlb;
  }
}`;

const ISLAND_FRAG_NORM = /* glsl */ `
// Rock/forest micro-normal breakup + strong rotated domain-warped sand micro-dune relief
vec3 _nLocalDet = _s4NLocal;
if (vIslandDist < 750.0) {
  float _b1 = (_s4DetB.g - 0.5);
  float _b2 = (_s4DetB.b - 0.5);
  float _normDetFade = 1.0 - smoothstep(520.0, 750.0, vIslandDist);
  float _landAmp = mix(0.30, 0.18, _s4ForestMask) * _normDetFade;
  _nLocalDet += vec3(_b1, _b2 * 0.25, -_b2) * _landAmp;
}
if (_s4Mask.g > 0.005) {
  vec2 _gA = _s4SandA.gb - 0.5;
  vec2 _gB = _s4SandB.gb - 0.5;
  // Exact inverse rotation back to local XZ space
  vec2 _gWA = vec2(0.9135 * _gA.x + 0.4067 * _gA.y, -0.4067 * _gA.x + 0.9135 * _gA.y);
  vec2 _gWB = vec2(0.5898 * _gB.x - 0.8076 * _gB.y, 0.8076 * _gB.x + 0.5898 * _gB.y);
  float _sandDistFade = 1.0 - smoothstep(200.0, 950.0, vIslandDist) * 0.82;
  float _sandAmp = mix(0.64, 0.045, _s4WetZone) * _sandDistFade * (1.0 - _s4BermTurf * 0.45);
  vec2 _duneGrad = (_gWA * 0.62 + _gWB * 0.48) * _sandAmp;
  vec3 _nSand = _s4NLocal + vec3(-_duneGrad.x, 0.0, -_duneGrad.y);
  _nLocalDet = mix(_nLocalDet, _nSand, _s4Mask.g);
}
_nLocalDet = normalize(_nLocalDet);
vec3 _nW = normalize(vIslandAxisX * _nLocalDet.x + vec3(0.0, _nLocalDet.y, 0.0) + vIslandAxisZ * _nLocalDet.z);
_s4NWorld = _nW;
normal = normalize((viewMatrix * vec4(_nW, 0.0)).xyz);`;

const ISLAND_FRAG_LIGHTS_END = /* glsl */ `
#include <lights_fragment_end>
{
  float _wetRefl = _s4WetZone;
  float _dryWarm = _s4DrySandMask * (1.0 - _s4BermTurf * 0.85) * (1.0 - smoothstep(220.0, 950.0, vIslandDist));
  if (_wetRefl > 0.005 || _dryWarm > 0.01) {
    vec3 _s4V = normalize(cameraPosition - vIslandWorldPos);
    vec3 _s4L = normalize(uSunDir);
    vec3 _s4H = normalize(_s4L + _s4V);
    float _s4NdotV = max(dot(_s4NWorld, _s4V), 0.0);
    float _s4NdotL = max(dot(_s4NWorld, _s4L), 0.0);

    // Subtle natural damp swash sand sheen strictly inside wet zone (Lambert: zero GGX/PMREM!)
    if (_wetRefl > 0.005) {
      float _fres = 0.02 + 0.98 * pow(1.0 - _s4NdotV, 4.5);
      vec3 _R = reflect(-_s4V, _s4NWorld);
      vec3 _skyR = mix(vec3(0.14, 0.20, 0.26), vec3(0.05, 0.12, 0.24), smoothstep(0.0, 0.55, max(_R.y, 0.0)));
      float _nh = max(dot(_s4NWorld, _s4H), 0.0);
      float _sunGlint = pow(_nh, 120.0) * 0.25 + pow(_nh, 22.0) * 0.04;
      reflectedLight.directDiffuse += (_skyR * _fres * 0.06 + vec3(1.0, 0.90, 0.72) * _sunGlint * _s4NdotL) * _wetRefl;
    }

    // Raking-sun warm sand ridge sculpting (counteracts cool blue sky fill on backlit beach slopes)
    if (_dryWarm > 0.01) {
      float _ridgeDot = clamp(dot(_s4NWorld, _s4L) * 0.65 + 0.35, 0.0, 1.0);
      reflectedLight.indirectDiffuse *= mix(1.0, 0.72 + 0.58 * _ridgeDot, _dryWarm * 0.80);
    }
  }
}`;

const ISLAND_FRAG_FOG = /* glsl */ `
#include <fog_fragment>
// Far Cry 6 luminous height-stratified aerial perspective + subtle warm golden Mie forward-scattering wash
float _hDist = smoothstep(uFogFar * 0.2410714, uFogFar, vIslandDist);
float _hAlt = exp(-max(vIslandLocalPos.y, 0.0) / 265.0);
float _hAmt = clamp(_hDist * (0.18 + 0.82 * _hAlt), 0.0, 0.66);
vec3 _hDir = normalize(vIslandWorldPos - cameraPosition);
float _hm = max(dot(_hDir, normalize(uSunDir)), 0.0);
float _hm2 = _hm * _hm;
float _hMie = _hm2 * _hm2 * 0.35;
vec3 _hFogCol = mix(uS4FogColor, vec3(1.0, 0.799, 0.462), _hMie);
float _linOceanFog = clamp((vIslandDist - uFogNear) / max(uFogFar - uFogNear, 1.0), 0.0, 1.0);
float _shoreAaBand = 1.0 - smoothstep(-0.5, mix(1.6, 5.2, smoothstep(500.0, 3200.0, vIslandDist)), vIslandLocalPos.y);
float _hAmtShore = mix(_hAmt, max(_hAmt, mix(0.28, 0.96, _linOceanFog)), _shoreAaBand * smoothstep(320.0, 1100.0, vIslandDist));
gl_FragColor.rgb = mix(gl_FragColor.rgb, _hFogCol, _hAmtShore);

// Live CDLOD Quadtree Debug View (toggled via F8 or ?quadtreeDebug=1)
if (uQuadtreeDebug > 0.5) {
  vec3 _lodCol = vec3(0.34, 0.37, 0.81);
  if (vNodeLod < 0.5) _lodCol = vec3(1.0, 0.22, 0.22);
  else if (vNodeLod < 1.5) _lodCol = vec3(1.0, 0.62, 0.10);
  else if (vNodeLod < 2.5) _lodCol = vec3(1.0, 0.83, 0.16);
  else if (vNodeLod < 3.5) _lodCol = vec3(0.04, 0.91, 0.51);
  else if (vNodeLod < 4.5) _lodCol = vec3(0.0, 0.85, 0.84);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, _lodCol, 0.48);
  vec2 _fw = max(fwidth(vGridCoord), vec2(1e-4));
  vec2 _gf = abs(fract(vGridCoord - 0.5) - 0.5) / _fw;
  float _gridLine = 1.0 - min(min(_gf.x, _gf.y), 1.0);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.05, 0.09, 0.14), _gridLine * 0.45);
  float _inMorph = smoothstep(0.02, 0.15, vMorphK) * (1.0 - smoothstep(0.85, 0.98, vMorphK));
  gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0), _inMorph * 0.30);
  vec2 _edgeD = min(vGridCoord, 16.0 - vGridCoord) / _fw;
  float _border = 1.0 - min(min(_edgeD.x, _edgeD.y) * 0.42, 1.0);
  gl_FragColor.rgb = mix(gl_FragColor.rgb, _lodCol * 1.45 + vec3(0.32), _border * 0.94);
}`;

/**
 * Generates a tiny 128×128 tileable isotropic multi-octave RGBA noise DataTexture (64 KB VRAM, <1 ms CPU).
 * Replaces 240 ALU sin() calls + stratified canyon rock maps with 2 hardware bilinear taps and zero stripes.
 */
function buildIsotropicNoiseTex() {
  const N = 128;
  const data = new Uint8Array(N * N * 4);
  const hash2 = (x, y, p, s) => {
    const xi = ((x % p) + p) % p;
    const yi = ((y % p) + p) % p;
    let h = Math.imul(xi, 374761393) + Math.imul(yi, 668265263) + Math.imul(s, 1442695041);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const sampleSmooth = (u, v, freq, seed) => {
    const fx = u * freq;
    const fy = v * freq;
    const ix = Math.floor(fx);
    const iy = Math.floor(fy);
    const tx = fx - ix;
    const ty = fy - iy;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = hash2(ix, iy, freq, seed);
    const b = hash2(ix + 1, iy, freq, seed);
    const c = hash2(ix, iy + 1, freq, seed);
    const d = hash2(ix + 1, iy + 1, freq, seed);
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
  };
  for (let y = 0; y < N; y++) {
    const v = y / N;
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const r = sampleSmooth(u, v, 6, 11) * 0.65 + sampleSmooth(u, v, 12, 23) * 0.35;
      const g = sampleSmooth(u, v, 16, 37) * 0.6 + sampleSmooth(u, v, 32, 53) * 0.4;
      const b = sampleSmooth(u, v, 32, 71) * 0.55 + sampleSmooth(u, v, 64, 97) * 0.45;
      const a = hash2(x, y, N, 131);
      const idx = (y * N + x) * 4;
      data[idx] = Math.round(r * 255);
      data[idx + 1] = Math.round(g * 255);
      data[idx + 2] = Math.round(b * 255);
      data[idx + 3] = Math.round(a * 255);
    }
  }
  const tex = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.colorSpace = THREE.NoColorSpace;
  tex.needsUpdate = true;
  return { tex, data, size: N };
}

/**
 * Deterministic PRNG for zero-variance coastal placement.
 * @param {number} seed
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Loads `s4_island_height.webp` once and extracts both the Three.js image and a compact
 * Float32 elevation grid for O(1) CPU height sampling & exact Quadtree AABBs.
 * @param {string} url
 * @param {number} [dstSize=256]
 * @param {boolean} [createGpuTex=true]
 */
async function loadS4HeightAsset(url, dstSize = 256, createGpuTex = true) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error(`Failed to load S4 heightmap: ${url}`));
    img.src = url;
  });
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx2d) throw new Error('2D canvas unavailable for S4 heightmap decode');
  ctx2d.drawImage(img, 0, 0);
  const rgba = ctx2d.getImageData(0, 0, img.naturalWidth, img.naturalHeight).data;
  const { grid, size } = decodeHeightGridFromRgba(rgba, img.naturalWidth, img.naturalHeight, dstSize);
  if (!createGpuTex) return { heightTex: null, grid, size };
  const halfData = new Uint16Array(size * size);
  for (let i = 0; i < halfData.length; i++) halfData[i] = THREE.DataUtils.toHalfFloat(grid[i]);
  const heightTex = new THREE.DataTexture(halfData, size, size, THREE.RedFormat, THREE.HalfFloatType);
  heightTex.flipY = false;
  heightTex.colorSpace = THREE.NoColorSpace;
  heightTex.wrapS = heightTex.wrapT = THREE.ClampToEdgeWrapping;
  heightTex.minFilter = THREE.LinearFilter;
  heightTex.magFilter = THREE.LinearFilter;
  heightTex.generateMipmaps = false;
  heightTex.needsUpdate = true;
  return { heightTex, grid, size };
}

/**
 * Loads `s4_island_mask.webp` into a mutable RGBA `Uint8Array` DataTexture so contact AO
 * can be stamped directly into `uIslandMask.a` (zero decals, zero transparent overdraw).
 * @param {string} url
 * @param {number} [targetSize=0] Optional downsampled power-of-two dimension (disables mipmaps for VRAM headroom).
 */
async function loadS4MaskAsset(url, targetSize = 0) {
  const img = new Image();
  img.crossOrigin = 'anonymous';
  await new Promise((resolve, reject) => {
    img.onload = resolve;
    img.onerror = () => reject(new Error(`Failed to load S4 mask: ${url}`));
    img.src = url;
  });
  const compact = targetSize > 0 && targetSize < Math.max(img.naturalWidth, img.naturalHeight);
  const width = compact ? targetSize : img.naturalWidth;
  const height = compact ? targetSize : img.naturalHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx2d) throw new Error('2D canvas unavailable for S4 mask decode');
  ctx2d.drawImage(img, 0, 0, width, height);
  const data = new Uint8Array(ctx2d.getImageData(0, 0, width, height).data);
  const maskTex = new THREE.DataTexture(data, width, height, THREE.RGBAFormat);
  maskTex.flipY = false;
  maskTex.colorSpace = THREE.NoColorSpace;
  maskTex.wrapS = maskTex.wrapT = THREE.ClampToEdgeWrapping;
  maskTex.minFilter = compact ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
  maskTex.magFilter = THREE.LinearFilter;
  maskTex.generateMipmaps = !compact;
  maskTex.anisotropy = 1;
  maskTex.needsUpdate = true;
  return { maskTex, data, width, height };
}

/**
 * Shared CDLOD `16×16` patch geometry with 4-sided watertight downward border skirts
 * (`357` verts, `640` tris) and `aGridCoord` in `[0..16]`, `aSkirt` in `{0, 1}`.
 * @param {number} n
 */
function buildCdlodPatchGeometry(n = CDLOD_PATCH_GRID) {
  const stride = n + 1;
  const surfaceVerts = stride * stride;
  const vertCount = surfaceVerts + stride * 4;
  const positions = new Float32Array(vertCount * 3);
  const normals = new Float32Array(vertCount * 3);
  const gridCoords = new Float32Array(vertCount * 2);
  const skirts = new Float32Array(vertCount);
  let p = 0;
  let g = 0;
  for (let iz = 0; iz <= n; iz++) {
    for (let ix = 0; ix <= n; ix++) {
      positions[p] = ix / n;
      positions[p + 1] = 0;
      positions[p + 2] = iz / n;
      normals[p] = 0;
      normals[p + 1] = 1;
      normals[p + 2] = 0;
      p += 3;
      gridCoords[g++] = ix;
      gridCoords[g++] = iz;
    }
  }
  const indices = new Uint16Array(n * n * 6 + n * 4 * 6);
  let k = 0;
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const a = iz * stride + ix;
      const b = (iz + 1) * stride + ix;
      const c = (iz + 1) * stride + (ix + 1);
      const d = iz * stride + (ix + 1);
      indices[k++] = a;
      indices[k++] = b;
      indices[k++] = c;
      indices[k++] = a;
      indices[k++] = c;
      indices[k++] = d;
    }
  }
  let vIdx = surfaceVerts;
  const addSkirtEdge = (getGx, getGz, flipWinding) => {
    const startIdx = vIdx;
    for (let i = 0; i <= n; i++) {
      const gx = getGx(i);
      const gz = getGz(i);
      positions[vIdx * 3] = gx / n;
      positions[vIdx * 3 + 1] = 0;
      positions[vIdx * 3 + 2] = gz / n;
      normals[vIdx * 3] = 0;
      normals[vIdx * 3 + 1] = 1;
      normals[vIdx * 3 + 2] = 0;
      gridCoords[vIdx * 2] = gx;
      gridCoords[vIdx * 2 + 1] = gz;
      skirts[vIdx] = 1.0;
      vIdx++;
    }
    for (let i = 0; i < n; i++) {
      const top0 = getGz(i) * stride + getGx(i);
      const top1 = getGz(i + 1) * stride + getGx(i + 1);
      const bot0 = startIdx + i;
      const bot1 = startIdx + i + 1;
      if (flipWinding) {
        indices[k++] = top0;
        indices[k++] = bot0;
        indices[k++] = top1;
        indices[k++] = top1;
        indices[k++] = bot0;
        indices[k++] = bot1;
      } else {
        indices[k++] = top0;
        indices[k++] = top1;
        indices[k++] = bot0;
        indices[k++] = top1;
        indices[k++] = bot1;
        indices[k++] = bot0;
      }
    }
  };
  // Outward-facing FrontSide winding for all 4 border skirts:
  addSkirtEdge(
    (i) => i,
    () => 0,
    false
  ); // North (-Z)
  addSkirtEdge(
    (i) => i,
    () => n,
    true
  ); // South (+Z)
  addSkirtEdge(
    () => 0,
    (i) => i,
    true
  ); // West (-X)
  addSkirtEdge(
    () => n,
    (i) => i,
    false
  ); // East (+X)

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('aGridCoord', new THREE.BufferAttribute(gridCoords, 2));
  geo.setAttribute('aSkirt', new THREE.BufferAttribute(skirts, 1));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  return geo;
}

const _AABB_EDGES = [
  0,
  1,
  1,
  2,
  2,
  3,
  3,
  0, // bottom
  4,
  5,
  5,
  6,
  6,
  7,
  7,
  4, // top
  0,
  4,
  1,
  5,
  2,
  6,
  3,
  7, // verticals
];

/**
 * Writes exact 3D AABB wireframe vertices & LOD colors for all active Quadtree nodes (zero-GC).
 * @param {Array<{minX:number,minZ:number,sizeX:number,sizeZ:number,minY:number,maxY:number,lod:number}>} activeNodes
 * @param {number} count
 * @param {Float32Array} posArr
 * @param {Float32Array} colArr
 */
function writeQuadtreeAabbLines(activeNodes, count, posArr, colArr) {
  let off = 0;
  for (let i = 0; i < count; i++) {
    const n = activeNodes[i];
    const x0 = n.minX;
    const x1 = n.minX + n.sizeX;
    const y0 = n.minY;
    const y1 = n.maxY;
    const z0 = n.minZ;
    const z1 = n.minZ + n.sizeZ;
    const c = CDLOD_LOD_COLORS[n.lod] || CDLOD_LOD_COLORS[CDLOD_LOD_COLORS.length - 1];
    const cx = [x0, x1, x1, x0, x0, x1, x1, x0];
    const cy = [y0, y0, y0, y0, y1, y1, y1, y1];
    const cz = [z0, z0, z1, z1, z0, z0, z1, z1];
    for (let e = 0; e < 24; e++) {
      const vi = _AABB_EDGES[e];
      posArr[off] = cx[vi];
      posArr[off + 1] = cy[vi];
      posArr[off + 2] = cz[vi];
      colArr[off] = c[0];
      colArr[off + 1] = c[1];
      colArr[off + 2] = c[2];
      off += 3;
    }
  }
}

/**
 * Creates the compact glassmorphic bottom-left HUD pill shown when `quadtreeDebug` is ON.
 */
function createQuadtreeHud() {
  const el = document.createElement('div');
  el.id = 's4-quadtree-hud';
  el.style.cssText = [
    'position:fixed',
    'left:16px',
    'bottom:64px',
    'z-index:9999',
    'padding:8px 12px',
    'border-radius:8px',
    'background:rgba(8,18,28,0.82)',
    'border:1px solid rgba(0,216,214,0.45)',
    'backdrop-filter:blur(8px)',
    'color:#e6f9ff',
    'font:600 12px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace',
    'letter-spacing:0.02em',
    'box-shadow:0 6px 22px rgba(0,0,0,0.45)',
    'pointer-events:none',
    'display:none',
    'white-space:pre',
  ].join(';');
  document.body.appendChild(el);
  return el;
}

/**
 * Builds an extended S1 ocean geometry in the exact local coordinate frame of `buildOceanSurfaceGeometry()`
 * (XY plane, `+Z` normal, expecting `oceanMesh.rotation.x = -Math.PI / 2` and `position = (0, 0, -60)`).
 * Preserves high-density S1 inner spacing inside `[-460, +460]` (zero Nyquist vertex aliasing!) and
 * appends calm outer cartesian rings out to `±6200 m` so S4 blends seamlessly into `scene.fog`.
 * @param {number} [innerSeg=S4_OCEAN_INNER_SEGS]
 * @param {readonly number[]} [outerRings=S4_OCEAN_OUTER_RINGS]
 */
function buildExtendedS1OceanGeometry(innerSeg = S4_OCEAN_INNER_SEGS, outerRings = S4_OCEAN_OUTER_RINGS) {
  const outerCount = outerRings.length;
  const innerCount = innerSeg + 1;
  const cols = innerCount + outerCount * 2;
  const rows = innerCount + outerCount * 2;
  const xs = new Float32Array(cols);
  const ys = new Float32Array(rows);
  for (let i = 0; i < outerCount; i++) {
    const rNeg = -outerRings[outerCount - 1 - i];
    xs[i] = rNeg;
    ys[i] = rNeg;
  }
  for (let i = 0; i < innerCount; i++) {
    const u = (i / innerSeg) * 2 - 1;
    const au = Math.abs(u);
    xs[outerCount + i] = 460 * Math.sign(u) * (0.14 * au + 0.86 * Math.pow(au, 2.6));
    ys[outerCount + i] = -20 + (u < 0 ? 440 : 480) * Math.sign(u) * (0.16 * au + 0.84 * Math.pow(au, 2.5));
  }
  for (let i = 0; i < outerCount; i++) {
    const rPos = outerRings[i];
    xs[outerCount + innerCount + i] = rPos;
    ys[outerCount + innerCount + i] = rPos;
  }
  const nVert = cols * rows;
  const pos = new Float32Array(nVert * 3);
  const norm = new Float32Array(nVert * 3);
  const uvs = new Float32Array(nVert * 2);
  for (let iz = 0, vi = 0; iz < rows; iz++) {
    const py = ys[iz];
    const vUv = (py + 460) / 920;
    for (let ix = 0; ix < cols; ix++, vi++) {
      pos[vi * 3] = xs[ix];
      pos[vi * 3 + 1] = py;
      norm[vi * 3 + 2] = 1;
      uvs[vi * 2] = (xs[ix] + 460) / 920;
      uvs[vi * 2 + 1] = vUv;
    }
  }
  const segX = cols - 1;
  const segY = rows - 1;
  const indices = nVert > 65535 ? new Uint32Array(segX * segY * 6) : new Uint16Array(segX * segY * 6);
  for (let iz = 0, ii = 0; iz < segY; iz++) {
    const rA = iz * cols;
    const rB = rA + cols;
    for (let ix = 0; ix < segX; ix++) {
      const a = rA + ix;
      const c = rB + ix;
      indices[ii++] = a;
      indices[ii++] = a + 1;
      indices[ii++] = c;
      indices[ii++] = a + 1;
      indices[ii++] = c + 1;
      indices[ii++] = c;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Binary-searches the `h = 0` shoreline contour Z for a given X sample.
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {number} x
 * @param {number} fallbackZ
 */
function findShorelineZ(sampleHeight, x, fallbackZ, zLoInit = 460, zHiInit = 920, step = 4) {
  let zLo = zLoInit;
  let zHi = zHiInit;
  let found = false;
  let prevY = sampleHeight(x, zLo)?.y ?? 1;
  for (let z = zLo + step; z <= zHi; z += step) {
    const y = sampleHeight(x, z)?.y ?? -5;
    if (prevY > 0 && y <= 0) {
      zLo = z - step;
      zHi = z;
      found = true;
      break;
    }
    prevY = y;
  }
  if (!found) return fallbackZ;
  for (let b = 0; b < 6; b++) {
    const mid = (zLo + zHi) * 0.5;
    if ((sampleHeight(x, mid)?.y ?? -1) > 0) zLo = mid;
    else zHi = mid;
  }
  return (zLo + zHi) * 0.5;
}

/**
 * Smooths interior polyline Z samples in-place with a 3-tap kernel.
 * @param {Float32Array} zs
 * @param {number} passes
 */
function smoothShorelineZ(zs, passes) {
  const segs = zs.length - 1;
  const tmp = new Float32Array(zs.length);
  for (let pass = 0; pass < passes; pass++) {
    tmp[0] = zs[0];
    tmp[segs] = zs[segs];
    for (let i = 1; i < segs; i++) tmp[i] = zs[i - 1] * 0.2 + zs[i] * 0.6 + zs[i + 1] * 0.2;
    zs.set(tmp);
  }
}

/**
 * Returns draped shoreline collar vertex elevation for ring index `r`.
 * @param {number} r
 * @param {number} hSand
 */
function collarRingElevation(r, hSand) {
  if (r < 2) return Math.max(hSand + 0.08, 0.08);
  if (r === 2) return Math.max(hSand + 0.05, -0.5);
  return -1.0;
}

/**
 * Builds indexed grid triangles for the shoreline collar strip.
 * @param {number} segs
 * @param {number} rings
 * @param {number} stride
 */
function buildCollarIndices(segs, rings, stride) {
  const idx = new Uint16Array(segs * (rings - 1) * 6);
  for (let r = 0, ii = 0; r < rings - 1; r++) {
    const rA = r * stride;
    const rB = rA + stride;
    for (let i = 0; i < segs; i++) {
      const a = rA + i;
      const c = rB + i;
      idx[ii++] = a;
      idx[ii++] = c;
      idx[ii++] = a + 1;
      idx[ii++] = a + 1;
      idx[ii++] = c;
      idx[ii++] = c + 1;
    }
  }
  return idx;
}

/**
 * Extracts the exact `h = 0` beach bay shoreline contour from `sampleHeight` and builds a lean
 * 2-strip S1 `waterCollar` ribbon (`384` tris, `1 DC`, rides `evalWaterSwellHeight + 0.11`).
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {{ sizeX: number }} [bounds]
 * @returns {THREE.BufferGeometry}
 */
function buildBeachCollarGeometry(sampleHeight, bounds = DEFAULT_S4_TERRAIN_BOUNDS) {
  const s = bounds.sizeX / DEFAULT_S4_TERRAIN_BOUNDS.sizeX;
  const segs = 96;
  const xMin = -620 * s;
  const xMax = 620 * s;
  const zLo = 460 * s;
  const zHi = 920 * s;
  const zStep = 4 * s;
  const xs = new Float32Array(segs + 1);
  const zs = new Float32Array(segs + 1);
  for (let i = 0; i <= segs; i++) {
    const x = xMin + (xMax - xMin) * (i / segs);
    xs[i] = x;
    zs[i] = findShorelineZ(sampleHeight, x, i > 0 ? zs[i - 1] : 695 * s, zLo, zHi, zStep);
  }
  smoothShorelineZ(zs, 2);

  const offsets = [-4.2, 0.2, 4.0, 12.5];
  const vCoords = [0.0, 0.28, 0.52, 1.0];
  const rings = offsets.length;
  const stride = segs + 1;
  const pos = new Float32Array(stride * rings * 3);
  const norm = new Float32Array(stride * rings * 3);
  const uvs = new Float32Array(stride * rings * 2);
  let arc = 0;
  for (let i = 0; i <= segs; i++) {
    if (i > 0) arc += Math.hypot(xs[i] - xs[i - 1], zs[i] - zs[i - 1]);
    const dx = xs[Math.min(segs, i + 1)] - xs[Math.max(0, i - 1)];
    const dz = zs[Math.min(segs, i + 1)] - zs[Math.max(0, i - 1)];
    let nx = -dz;
    let nz = dx;
    const len = Math.hypot(nx, nz) || 1;
    nx /= len;
    nz /= len;
    if (nz < 0) {
      nx = -nx;
      nz = -nz;
    }
    const u = arc / 9.5;
    for (let r = 0; r < rings; r++) {
      const vi = r * stride + i;
      const px = xs[i] + nx * offsets[r];
      const pz = zs[i] + nz * offsets[r];
      const hSand = sampleHeight(px, pz)?.y ?? 0;
      pos[vi * 3] = px;
      pos[vi * 3 + 1] = collarRingElevation(r, hSand);
      pos[vi * 3 + 2] = pz;
      norm[vi * 3 + 1] = 1;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = vCoords[r];
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(buildCollarIndices(segs, rings, stride), 1));
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Populates Lot 3 beach coastal rock outcrops + Lot 4 real 3D Far Cry 6 foliage
 * and merges all ground contact AO targets for baking directly into `uIslandMask.a`.
 * @param {THREE.Group} parent
 * @param {(x: number, z: number) => ({ y: number, ny: number } | null)} sampleHeight
 * @param {{ value: THREE.Color }} fogColorUniform
 * @param {{ value: THREE.Vector3 }} sunDirUniform
 * @param {{
 *   albedoTex: THREE.Texture,
 *   normalTex: THREE.Texture,
 *   canopyImpostorAlbedoTex: THREE.Texture,
 *   canopyImpostorNormalTex: THREE.Texture,
 *   canopyClusterAlbedoTex: THREE.Texture,
 *   canopyClusterNormalTex: THREE.Texture,
 *   palmImpostorAlbedoTex: THREE.Texture,
 *   palmImpostorNormalTex: THREE.Texture,
 *   bushImpostorAlbedoTex: THREE.Texture,
 *   bushImpostorNormalTex: THREE.Texture,
 * }} foliageTexs
 * @param {{ value: THREE.Vector3 }} camLocalPosUniform
 * @param {{ halfX: number, halfZ: number, sizeX: number, sizeZ: number }} bounds
 * @param {{ value: number }} fogFarUniform
 * @param {number} clusterStreamMax
 */
function buildCoastalComposition(
  parent,
  sampleHeight,
  fogColorUniform,
  sunDirUniform,
  foliageTexs,
  camLocalPosUniform,
  bounds,
  fogFarUniform,
  clusterStreamMax
) {
  const rng = mulberry32(20260417);
  const beachDetails = buildBeachEdgeDetails(parent, sampleHeight, rng, fogColorUniform, bounds);
  /** @type {Array<{x:number,y:number,z:number,r:number}>} */
  const contactAoCollector = [];
  const foliage = buildS4FoliageSystem(parent, sampleHeight, {
    ...foliageTexs,
    camLocalPosUniform,
    fogColorUniform,
    fogFarUniform,
    clusterStreamMax,
    sunDirUniform,
    contactAoCollector,
    rockAnchors: beachDetails.rockAnchors,
    bounds,
    rng,
  });
  beachDetails.finalizeContactAo(contactAoCollector);
  return {
    ...beachDetails,
    foliage,
  };
}

function resolveSkyHorizonUniform(skyDome, skyUniforms) {
  if (skyUniforms?.uHorizonTex) return skyUniforms.uHorizonTex;
  if (skyDome?.material && 'uniforms' in skyDome.material) {
    return /** @type {THREE.RawShaderMaterial} */ (skyDome.material).uniforms?.uHorizonTex ?? null;
  }
  return null;
}

function setFogRange(scene, near, far) {
  if (scene.fog && 'near' in scene.fog) {
    const fog = /** @type {THREE.Fog} */ (scene.fog);
    fog.near = near;
    fog.far = far;
  }
}

function setObjectsVisibility(list, visible) {
  if (!list) return;
  for (let i = 0; i < list.length; i++) {
    const obj = list[i];
    if (obj && obj.visible !== visible) obj.visible = visible;
  }
}

function restoreObjectsVisibility(list, visList) {
  if (!list) return;
  for (let i = 0; i < list.length; i++) {
    if (list[i]) list[i].visible = visList[i];
  }
}

function configureS4Textures(normalTex, maskTex, srgbTexs, linearTexs) {
  for (const tex of [normalTex, maskTex]) {
    if (!tex) continue;
    tex.flipY = false;
    tex.colorSpace = THREE.NoColorSpace;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  if (normalTex) normalTex.anisotropy = 4;
  maskTex.anisotropy = 1;
  for (const tex of srgbTexs) {
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  for (const tex of linearTexs) {
    tex.flipY = false;
    tex.colorSpace = THREE.NoColorSpace;
  }
  for (let i = 0; i < srgbTexs.length; i++) {
    const tex = srgbTexs[i];
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    // Index 0 is oblique 3D foliage atlas; indices >= 1 are camera-facing billboards (aniso=1).
    tex.anisotropy = i === 0 ? 2 : 1;
  }
  for (let i = 0; i < linearTexs.length; i++) {
    const tex = linearTexs[i];
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.anisotropy = i === 0 ? 2 : 1;
  }
}

function hideSceneryEntries(sceneryList) {
  if (!sceneryList) return;
  for (let i = 0; i < sceneryList.length; i++) {
    const s = sceneryList[i];
    if (!s) continue;
    if (s.mesh?.visible) s.mesh.visible = false;
    if (s.mesh) s.mesh.position.z = -9999;
    if (s.currPos) s.currPos.z = -9999;
    if (s.prevPos) s.prevPos.z = -9999;
    if (s.inScreen) s.inScreen = false;
  }
  const instMeshes = /** @type {any} */ (sceneryList).instancedMeshes;
  if (instMeshes) setObjectsVisibility(instMeshes, false);
}

function restoreSceneryEntries(sceneryList) {
  if (!sceneryList) return;
  for (const s of sceneryList) {
    if (s?.basePos && s.currPos) {
      s.currPos.copy(s.basePos);
      s.prevPos?.copy(s.basePos);
      s.mesh?.position?.copy(s.basePos);
    }
  }
}

function precompileStageMeshes(renderer, stageRoot, camera, scene, aabbLines) {
  if (!renderer?.compile) return;
  const savedCompile = [];
  stageRoot.traverse((obj) => {
    if (obj === aabbLines || !(obj instanceof THREE.Mesh)) return;
    const isInst = obj instanceof THREE.InstancedMesh;
    savedCompile.push({ obj, visible: obj.visible, isInst, count: isInst ? obj.count : 0 });
    obj.visible = true;
    if (isInst && obj.count < 1) obj.count = 1;
  });
  try {
    renderer.compile(stageRoot, camera, scene);
  } catch {
    // Headless unit tests may omit a live WebGL context.
  }
  for (const s of savedCompile) {
    s.obj.visible = s.visible;
    if (s.isInst) s.obj.count = s.count;
  }
}

function projectIslandToRailFrame(islandGroup, railFrame, anchorX, anchorZ) {
  if (!railFrame) return;
  const h0Len = Math.hypot(railFrame.tx, railFrame.tz);
  const h0Tx = h0Len > 1e-8 ? railFrame.tx / h0Len : 0;
  const h0Tz = h0Len > 1e-8 ? railFrame.tz / h0Len : -1;
  const h0Rx = -h0Tz;
  const h0Rz = h0Tx;
  const dx = anchorX - railFrame.px;
  const dz = anchorZ - railFrame.pz;
  islandGroup.position.set(dx * h0Rx + dz * h0Rz, 0, -(dx * h0Tx + dz * h0Tz));
  islandGroup.rotation.y = Math.atan2(h0Rz, -h0Tz);
}

function disposeAll(items) {
  for (const item of items) item?.dispose?.();
}

/**
 * Extends literal S1 `oceanMesh` geometry smoothly from ±460 m to scale-invariant outer rings.
 * Keeps Desktop/HIGH locked at `S4_OCEAN_INNER_SEGS = 104` while honoring `MOBILE` tier (`56`).
 * @param {THREE.Object3D | null | undefined} oceanMesh
 * @param {readonly number[]} outerRings
 */
function attachExtendedS4Ocean(oceanMesh, outerRings) {
  const savedOceanGeo = /** @type {THREE.Mesh | null} */ (oceanMesh)?.geometry ?? null;
  if (!oceanMesh || !savedOceanGeo) return { savedOceanGeo, extOceanGeo: null };
  const innerSegs = savedOceanGeo.userData?.swellTier === 'MOBILE' ? 56 : S4_OCEAN_INNER_SEGS;
  const extOceanGeo = buildExtendedS1OceanGeometry(innerSegs, outerRings);
  extOceanGeo.userData.swellTier = savedOceanGeo.userData?.swellTier;
  extOceanGeo.userData.lockedByStage = 's4-island';
  /** @type {THREE.Mesh} */ (oceanMesh).geometry = extOceanGeo;
  oceanMesh.visible = true;
  return { savedOceanGeo, extOceanGeo };
}

/**
 * Loads the Réunion island height/normal/mask WebPs and mounts them inside `scene`
 * while keeping the literal unmodified S1 `oceanMesh` / `oceanMat` active (extended to `±6200 m`).
 *
/**
 * Loads all Sector 04 texture & heightmap assets in parallel.
 * Skips legacy `NORMAL_URL` & GPU `heightTex` allocation when `useClipmap` is enabled (-7.33 MB VRAM).
 * @param {boolean} useClipmap
 */
async function loadS4StageAssets(useClipmap, maskTargetSize = 0) {
  const texLoader = new THREE.TextureLoader();
  const [
    heightAsset,
    normalTex,
    maskAsset,
    foliageAlbedoTex,
    foliageNormalTex,
    canopyImpostorAlbedoTex,
    canopyImpostorNormalTex,
    canopyClusterAlbedoTex,
    canopyClusterNormalTex,
    palmImpostorAlbedoTex,
    palmImpostorNormalTex,
    bushImpostorAlbedoTex,
    bushImpostorNormalTex,
  ] = await Promise.all([
    loadS4HeightAsset(HEIGHT_URL, 1024, !useClipmap),
    useClipmap ? Promise.resolve(null) : texLoader.loadAsync(NORMAL_URL),
    loadS4MaskAsset(MASK_URL, maskTargetSize),
    texLoader.loadAsync(FOLIAGE_ALBEDO_URL),
    texLoader.loadAsync(FOLIAGE_NORMAL_URL),
    texLoader.loadAsync(CANOPY_IMPOSTOR_ALBEDO_URL),
    texLoader.loadAsync(CANOPY_IMPOSTOR_NORMAL_URL),
    texLoader.loadAsync(CANOPY_CLUSTER_ALBEDO_URL),
    texLoader.loadAsync(CANOPY_CLUSTER_NORMAL_URL),
    texLoader.loadAsync(PALM_IMPOSTOR_ALBEDO_URL),
    texLoader.loadAsync(PALM_IMPOSTOR_NORMAL_URL),
    texLoader.loadAsync(BUSH_IMPOSTOR_ALBEDO_URL),
    texLoader.loadAsync(BUSH_IMPOSTOR_NORMAL_URL),
  ]);
  const foliageTexs = {
    albedoTex: foliageAlbedoTex,
    normalTex: foliageNormalTex,
    canopyImpostorAlbedoTex,
    canopyImpostorNormalTex,
    canopyClusterAlbedoTex,
    canopyClusterNormalTex,
    palmImpostorAlbedoTex,
    palmImpostorNormalTex,
    bushImpostorAlbedoTex,
    bushImpostorNormalTex,
  };
  configureS4Textures(
    normalTex,
    maskAsset.maskTex,
    [
      foliageAlbedoTex,
      canopyImpostorAlbedoTex,
      canopyClusterAlbedoTex,
      palmImpostorAlbedoTex,
      bushImpostorAlbedoTex,
    ],
    [
      foliageNormalTex,
      canopyImpostorNormalTex,
      canopyClusterNormalTex,
      palmImpostorNormalTex,
      bushImpostorNormalTex,
    ]
  );
  return { heightAsset, normalTex, maskAsset, foliageTexs };
}

/**
 * Builds the `MeshLambertMaterial` for the Sector 04 CDLOD terrain.
 * Uses the exact untouched `s4-reunion-island-v12-lambert` program at 1x scale,
 * and enables `#define S4_USE_CLIPMAP 1` (`v13-clipmap`) only when `useClipmap` is true.
 * @param {Record<string, { value: any }>} islandUniforms
 * @param {boolean} useClipmap
 */
function createS4IslandMaterial(islandUniforms, useClipmap) {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    fog: false,
    side: THREE.FrontSide,
  });
  mat.userData.auditUniforms = islandUniforms;
  const prefix = useClipmap ? '#define S4_USE_CLIPMAP 1\n' : '';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, islandUniforms);
    shader.vertexShader =
      prefix +
      shader.vertexShader
        .replace('#include <common>', ISLAND_VERT_COMMON)
        .replace('#include <begin_vertex>', ISLAND_VERT_BEGIN)
        .replace('#include <worldpos_vertex>', ISLAND_VERT_WORLD);
    shader.fragmentShader =
      prefix +
      shader.fragmentShader
        .replace('#include <common>', ISLAND_FRAG_COMMON)
        .replace('#include <map_fragment>', ISLAND_FRAG_MAP)
        .replace('#include <normal_fragment_maps>', ISLAND_FRAG_NORM)
        .replace('#include <lights_fragment_maps>', S4_FAST_IBL_FRAG_GLSL)
        .replace('#include <envmap_fragment>', '')
        .replace('#include <lights_fragment_end>', ISLAND_FRAG_LIGHTS_END)
        .replace('#include <fog_fragment>', ISLAND_FRAG_FOG);
  };
  mat.customProgramCacheKey = () =>
    useClipmap ? 's4-reunion-island-v13-clipmap' : 's4-reunion-island-v12-lambert';
  return mat;
}

function resolveClipmapTextureSizing(useClipmap, clipSpec) {
  const isCompact = useClipmap && clipSpec.ringSize <= 512;
  return {
    maskTargetSize: !useClipmap ? 0 : isCompact ? 256 : 512,
    macroAlbedoSize: isCompact ? 256 : 512,
  };
}

function attachStageClipmap(opts) {
  if (!opts.useClipmap) return null;
  const clipmap = createS4TerrainClipmap({
    heightGrid: opts.heightGrid,
    gridSize: opts.heightGridSize,
    maskData: new Uint8Array(opts.maskData),
    maskWidth: opts.maskWidth,
    maskHeight: opts.maskHeight,
    aoEntries: opts.aoEntries,
    bounds: opts.terrainBounds,
    preset: opts.preset,
    gpuProfile: opts.gpuProfile,
  });
  Object.assign(opts.islandUniforms, clipmap.uniforms, {
    uClipHeight: { value: clipmap.heightTex },
    uClipNormal: { value: clipmap.normalTex },
    uClipAo: { value: clipmap.aoTex },
  });
  return clipmap;
}

function createStageIslandUniforms(opts) {
  const base = opts.useClipmap
    ? {}
    : { uIslandHeight: { value: opts.heightTex }, uIslandNormal: { value: opts.normalTex } };
  return {
    ...base,
    uIslandMacroAlbedo: { value: /** @type {THREE.DataTexture | null} */ (null) },
    uIslandMask: { value: opts.maskTex },
    uDetailNoise: { value: opts.detailNoiseTex },
    uSandDuneTex: { value: opts.sandDuneTex },
    uTime: { value: 0 },
    uQuadtreeDebug: { value: opts.quadtreeDebug ? 1.0 : 0.0 },
    uCamLocalPos: { value: new THREE.Vector3() },
    uIslandBounds: {
      value: new THREE.Vector4(
        opts.terrainBounds.halfX,
        opts.terrainBounds.halfZ,
        opts.terrainBounds.sizeX,
        opts.terrainBounds.sizeZ
      ),
    },
    uHeightRange: { value: new THREE.Vector2(S4_TERRAIN_H_MIN, S4_TERRAIN_H_SPAN) },
    uFogNear: { value: opts.viewRanges.fogNear },
    uFogFar: { value: opts.viewRanges.fogFar },
    uS4FogColor: { value: opts.fogColorVec.clone() },
    uSunDir: { value: opts.sunDirRef.clone() },
  };
}

/**
 * @param {{
 *   renderer?: THREE.WebGLRenderer | null,
 *   scene: THREE.Scene,
 *   camera: THREE.PerspectiveCamera,
 *   skyDome?: THREE.Mesh | null,
 *   vistaRings?: Array<THREE.Object3D | null> | null,
 *   oceanMesh?: THREE.Object3D | null,
 *   oceanUniforms?: Record<string, { value: any }> | null,
 *   skyUniforms?: Record<string, { value: any }> | null,
 *   textures?: Record<string, any> | null,
 *   sceneryList?: Array<Record<string, any>> | null,
 *   waterReflections?: { isSuspended?: () => boolean, setSuspended?: (next: boolean) => void } | null,
 *   markStaticSubtreeDirty?: (obj: THREE.Object3D) => void,
 *   refreshActiveBiome?: (opts?: { reBakePmrem?: boolean, spec?: any }) => any,
 *   terrainScale?: number,
 *   preset?: string,
 *   gpuProfile?: { id?: string } | null,
 * }} ctx
 */
export async function createS4IslandStage(ctx) {
  const {
    renderer,
    scene,
    camera,
    skyDome,
    vistaRings,
    oceanMesh,
    oceanUniforms,
    skyUniforms,
    textures,
    sceneryList,
    markStaticSubtreeDirty,
    refreshActiveBiome,
    terrainScale = 1,
    preset = 'HIGH',
    gpuProfile = null,
  } = ctx;
  const scale = resolveS4IslandScale(terrainScale);
  const meta = buildS4IslandMeta(scale);
  const anchor = meta.anchorWorld;
  const anchorX = anchor[0];
  const anchorZ = anchor[2];

  // Snapshot pre-S4 state for 100% clean restore on dispose()
  const skyHorizUniform = resolveSkyHorizonUniform(skyDome, skyUniforms);
  const blankHorizonTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, THREE.RGBAFormat);
  blankHorizonTex.needsUpdate = true;

  const saved = {
    camNear: camera.near,
    camFar: camera.far,
    skyScale: skyDome ? skyDome.scale.clone() : null,
    horizonTex: skyHorizUniform ? skyHorizUniform.value : null,
    oceanVis: oceanMesh ? oceanMesh.visible : true,
    vistaVis: (vistaRings || []).map((r) => Boolean(r?.visible)),
    fogNear: scene.fog && 'near' in scene.fog ? /** @type {THREE.Fog} */ (scene.fog).near : 95,
    fogFar: scene.fog && 'far' in scene.fog ? /** @type {THREE.Fog} */ (scene.fog).far : 315,
    biomeOverride: getActiveBiomeOverride(),
  };

  const terrainBounds = {
    halfX: Math.round(DEFAULT_S4_TERRAIN_BOUNDS.halfX * scale),
    halfZ: Math.round(DEFAULT_S4_TERRAIN_BOUNDS.halfZ * scale),
    sizeX: Math.round(DEFAULT_S4_TERRAIN_BOUNDS.sizeX * scale),
    sizeZ: Math.round(DEFAULT_S4_TERRAIN_BOUNDS.sizeZ * scale),
  };
  const clipSpec = resolveS4ClipmapSpec(terrainBounds, preset, gpuProfile);
  const useClipmap = Boolean(clipSpec.enabled);
  const cdlodMaxDepth = resolveCdlodMaxDepth(terrainBounds.sizeX, terrainBounds.sizeZ);
  const viewRanges = resolveS4ViewRanges(terrainBounds);

  // Extend literal S1 `oceanMesh` geometry smoothly from ±460 m to scale-invariant outer rings (restored on dispose!).
  const { savedOceanGeo, extOceanGeo } = attachExtendedS4Ocean(oceanMesh, viewRanges.oceanOuterRings);

  // Register & activate S4-only Far Cry 6 tropical daylight biome (0 impact on S1-S3!)
  // Pass registered spec explicitly so bakeAndActivatePmrem preserves custom sky/Mie/cloud uniforms!
  const tropicalSpec = registerBiomeSpec(buildS4TropicalBiomeSpec());
  setActiveBiomeOverride(S4_TROPICAL_BIOME_ID);
  refreshActiveBiome?.({ reBakePmrem: true, spec: tropicalSpec });

  // Remove ghost S1 bastion rectangles on horizon cleanly (restored on dispose!)
  if (skyHorizUniform) skyHorizUniform.value = blankHorizonTex;

  // Option C horizon extension (S4-only, scale-invariant!)
  camera.near = S4_CAMERA_NEAR;
  camera.far = viewRanges.cameraFar;
  camera.updateProjectionMatrix();
  if (skyDome) {
    skyDome.scale.setScalar(viewRanges.skyScale);
    skyDome.updateMatrix();
    markStaticSubtreeDirty?.(skyDome);
  }
  setObjectsVisibility(vistaRings, false);
  setFogRange(scene, viewRanges.fogNear, viewRanges.fogFar);

  const stageRoot = new THREE.Group();
  stageRoot.name = 'S4_Island_Stage_Root';
  scene.add(stageRoot);

  const islandGroup = new THREE.Group();
  islandGroup.name = 'S4_Reunion_Island_Group';
  islandGroup.position.set(anchorX, 0, anchorZ);
  stageRoot.add(islandGroup);

  const fogColorVec = new THREE.Color(0xbce9f2);
  if (scene.fog?.color) fogColorVec.copy(scene.fog.color);
  const sunDirRef =
    oceanUniforms?.uSunDir?.value || skyUniforms?.uSunDir?.value || new THREE.Vector3(0.64206, 0.5618, -0.52167);

  // Lazy load lossless 1024² height + mask (+ normal only at 1x) + Lot 4 foliage atlas & impostor WebPs
  const { maskTargetSize, macroAlbedoSize } = resolveClipmapTextureSizing(useClipmap, clipSpec);
  const { heightAsset, normalTex, maskAsset, foliageTexs } = await loadS4StageAssets(useClipmap, maskTargetSize);
  const { heightTex, grid: heightGrid, size: heightGridSize } = heightAsset;
  const { maskTex, data: maskData, width: maskWidth, height: maskHeight } = maskAsset;

  // Build hierarchical CDLOD Quadtree & O(1) CPU height sampler from decoded 16-bit heightmap (1024² exact 1:1)
  const quadtree = buildQuadtreeFromHeightGrid(heightGrid, heightGridSize, cdlodMaxDepth, terrainBounds);
  const sampleHeight = useClipmap
    ? createS4ClipmapHeightSampler(heightGrid, heightGridSize, terrainBounds).sampleHeight
    : createHeightSampler(heightGrid, heightGridSize, terrainBounds);
  const qtStats = createQuadtreeStats(cdlodMaxDepth);
  /** @type {Array<{cx:number,cz:number,minX:number,minZ:number,sizeX:number,sizeZ:number,minY:number,maxY:number,lod:number,morphStart:number,morphEnd:number}>} */
  const qtActiveNodes = [];
  const invIslandMat = new THREE.Matrix4();
  const localMvp = new THREE.Matrix4();
  const localFrustum = new THREE.Frustum();
  const camLocalPos = new THREE.Vector3();

  const initFoamTex = textures?.oceanFoamMap || textures?.oceanNormalMap || null;
  const shoreCollarGeo = buildBeachCollarGeometry(sampleHeight, terrainBounds);
  const shoreCollarMat = createWaterCollarMaterial({
    foamTex: initFoamTex,
    surgeSpeed: 1.9,
    currentStretch: 0.12,
    shallowStrength: 0.72,
    opacity: 0.88,
  });
  // Drape smoothly over sloped beach sand (zero Z-buffer cut) and fade alpha 0 -> 1 -> 0 across sand & sea.
  shoreCollarMat.vertexShader = shoreCollarMat.vertexShader.replace(
    'wp.y=wY+(wY<7.0?evalWaterSwellHeight(wp.x,wp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight):0.0)+0.11;',
    'wp.y=max(wp.y,wY+(wY<7.0?evalWaterSwellHeight(wp.x,wp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight):0.0)+0.11);'
  );
  shoreCollarMat.fragmentShader = shoreCollarMat.fragmentShader.replace(
    '(0.38+0.62*smoothstep(0.0,0.16,vUv.y))',
    'smoothstep(0.0,0.34,vUv.y)'
  );
  shoreCollarMat.customProgramCacheKey = () => 's4-beach-collar-draped-v1';
  const shoreCollarMesh = new THREE.Mesh(shoreCollarGeo, shoreCollarMat);
  shoreCollarMesh.name = 'S4_Shoreline_WaterCollar';
  shoreCollarMesh.renderOrder = 11;
  shoreCollarMesh.frustumCulled = true;
  islandGroup.add(shoreCollarMesh);

  const detailNoiseAsset = buildIsotropicNoiseTex();
  const detailNoiseTex = detailNoiseAsset.tex;
  const sandDuneTex = buildSandMicroDuneTex();
  const urlParams = new URLSearchParams(window.location.search);
  let quadtreeDebug = urlParams.get('quadtreeDebug') === '1';
  const silhouetteDebugInit = urlParams.get('silhouetteDebug') === '1';

  const islandUniforms = createStageIslandUniforms({
    useClipmap,
    heightTex,
    normalTex,
    maskTex,
    detailNoiseTex,
    sandDuneTex,
    quadtreeDebug,
    terrainBounds,
    viewRanges,
    fogColorVec,
    sunDirRef,
  });

  const islandMat = createS4IslandMaterial(islandUniforms, useClipmap);

  // Single InstancedMesh CDLOD Terrain (1 Draw Call for the entire island!)
  const patchGeo = buildCdlodPatchGeometry(CDLOD_PATCH_GRID);
  const nodeRectArr = new Float32Array(CDLOD_MAX_INSTANCES * 4);
  const nodeMorphArr = new Float32Array(CDLOD_MAX_INSTANCES * 4);
  const nodeRectAttr = new THREE.InstancedBufferAttribute(nodeRectArr, 4);
  const nodeMorphAttr = new THREE.InstancedBufferAttribute(nodeMorphArr, 4);
  nodeRectAttr.setUsage(THREE.DynamicDrawUsage);
  nodeMorphAttr.setUsage(THREE.DynamicDrawUsage);
  patchGeo.setAttribute('aNodeRect', nodeRectAttr);
  patchGeo.setAttribute('aNodeMorph', nodeMorphAttr);

  const terrainMesh = new THREE.InstancedMesh(patchGeo, islandMat, CDLOD_MAX_INSTANCES);
  terrainMesh.name = 'S4_CDLOD_Terrain';
  terrainMesh.castShadow = false;
  terrainMesh.receiveShadow = false;
  terrainMesh.renderOrder = 5;
  terrainMesh.frustumCulled = false; // Exact hierarchical CPU Quadtree frustum culling!
  const identityMat = new THREE.Matrix4();
  for (let i = 0; i < CDLOD_MAX_INSTANCES; i++) {
    terrainMesh.setMatrixAt(i, identityMat);
  }
  terrainMesh.instanceMatrix.needsUpdate = true;
  islandGroup.add(terrainMesh);

  // Preallocated zero-GC 3D AABB wireframe buffer for live Quadtree Debug View
  const aabbPosArr = new Float32Array(CDLOD_MAX_INSTANCES * 24 * 3);
  const aabbColArr = new Float32Array(CDLOD_MAX_INSTANCES * 24 * 3);
  const aabbGeo = new THREE.BufferGeometry();
  const aabbPosAttr = new THREE.BufferAttribute(aabbPosArr, 3);
  const aabbColAttr = new THREE.BufferAttribute(aabbColArr, 3);
  aabbPosAttr.setUsage(THREE.DynamicDrawUsage);
  aabbColAttr.setUsage(THREE.DynamicDrawUsage);
  aabbGeo.setAttribute('position', aabbPosAttr);
  aabbGeo.setAttribute('color', aabbColAttr);
  aabbGeo.setDrawRange(0, 0);
  const aabbMat = new THREE.LineBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0.78,
    depthTest: true,
    fog: false,
  });
  const aabbLines = new THREE.LineSegments(aabbGeo, aabbMat);
  aabbLines.name = 'S4_CDLOD_AABB_Debug';
  aabbLines.frustumCulled = false;
  aabbLines.renderOrder = 12;
  aabbLines.visible = quadtreeDebug;
  islandGroup.add(aabbLines);

  const comp = buildCoastalComposition(
    islandGroup,
    sampleHeight,
    islandUniforms.uS4FogColor,
    islandUniforms.uSunDir,
    foliageTexs,
    islandUniforms.uCamLocalPos,
    terrainBounds,
    islandUniforms.uFogFar,
    viewRanges.clusterStreamMax
  );
  const clipmap = attachStageClipmap({
    useClipmap,
    heightGrid,
    heightGridSize,
    maskData,
    maskWidth,
    maskHeight,
    aoEntries: comp.aoEntries,
    terrainBounds,
    preset,
    gpuProfile,
    islandUniforms,
  });
  stampContactAoIntoMask(maskData, maskWidth, maskHeight, comp.aoEntries, terrainBounds);
  maskTex.needsUpdate = true;
  const macroAlbedoData = bakeS4MacroAlbedoPixels(
    heightGrid,
    heightGridSize,
    maskData,
    maskWidth,
    maskHeight,
    detailNoiseAsset.data,
    detailNoiseAsset.size,
    terrainBounds,
    macroAlbedoSize
  );
  const macroAlbedoTex = new THREE.DataTexture(
    macroAlbedoData,
    macroAlbedoSize,
    macroAlbedoSize,
    THREE.RGBAFormat
  );
  macroAlbedoTex.colorSpace = THREE.SRGBColorSpace;
  macroAlbedoTex.flipY = false;
  macroAlbedoTex.wrapS = macroAlbedoTex.wrapT = THREE.ClampToEdgeWrapping;
  macroAlbedoTex.minFilter = THREE.LinearMipmapLinearFilter;
  macroAlbedoTex.magFilter = THREE.LinearFilter;
  macroAlbedoTex.generateMipmaps = true;
  macroAlbedoTex.anisotropy = 2;
  macroAlbedoTex.needsUpdate = true;
  islandUniforms.uIslandMacroAlbedo.value = macroAlbedoTex;
  const foliageStats = comp.foliage.stats;
  islandGroup.userData.treeCount = foliageStats.palmCount + foliageStats.canopyCount;
  islandGroup.userData.boulderCount = comp.boulderCount;
  islandGroup.userData.grassCount = foliageStats.grassCount;
  islandGroup.userData.aoCount = comp.aoCount;
  islandGroup.userData.foliageStats = foliageStats;
  islandGroup.userData.lodMode = 'CDLOD_QUADTREE';
  islandGroup.userData.totalChunks = quadtree.totalNodes;

  // Compact live HUD pill + F8/F9 hotkey toggles + dev/probe inspection hook
  const silhouetteOverlay = createS4SilhouetteOverlay(stageRoot, islandGroup, silhouetteDebugInit);
  const qtHudEl = createQuadtreeHud();
  let lastHudText = '';
  let lastShaderTime = 0;
  let lastHideFarProps = true;
  const syncQuadtreeHud = () => {
    const silOn = silhouetteOverlay.isEnabled();
    qtHudEl.style.display = quadtreeDebug || silOn ? 'block' : 'none';
    if (!quadtreeDebug && !silOn) return;
    const lines = [];
    if (quadtreeDebug) {
      const b = qtStats.byLod;
      const f = comp.foliage.getQuadtreeStats();
      const triDelta = f.savedPct >= 0 ? `-${f.savedPct}%` : `+${-f.savedPct}%`;
      lines.push(
        `QUADTREE CDLOD [F8] · Active: ${qtStats.activeCount} nodes (1 DC, ${qtStats.tris} tris) · Culled: ${qtStats.culledSubtrees} subtrees · L0:${b[0]} L1:${b[1]} L2:${b[2]} L3:${b[3]} L4:${b[4]} L5:${b[5]}`,
        `FLORA QT · Cells: ${f.visibleCells}/${f.totalNonEmptyCells} vis · Palms L0:${f.activePalmL0} L1:${f.activePalmL1} L2:${f.activePalmL2}/${f.totalPalms} · Bush:${f.activeBushes}/${f.totalBushes} · Grass:${f.activeGrass}/${f.totalGrass} · Canopy:${f.activeCanopyL0}+${f.activeCanopyL1}+${f.activeCanopyCluster}cl/${f.totalCanopy} · Tris: ${(f.activeTris / 1000).toFixed(1)}k / ${(f.totalFoliageTris / 1000).toFixed(1)}k (${triDelta})`
      );
    }
    if (silOn) lines.push('SILHOUETTE [F9] · ON (#ff9900 Blender contour: Terrain + Flora)');
    const text = lines.join('\n');
    if (text !== lastHudText) {
      qtHudEl.textContent = text;
      lastHudText = text;
    }
  };

  let prevQtActive = -1;
  let prevCamX = Infinity;
  let prevCamY = Infinity;
  let prevCamZ = Infinity;
  let prevQtDebug = !quadtreeDebug;

  function runQuadtreeSelection() {
    islandGroup.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    invIslandMat.copy(islandGroup.matrixWorld).invert();
    camLocalPos.copy(camera.position).applyMatrix4(invIslandMat);
    islandUniforms.uCamLocalPos.value.copy(camLocalPos);
    if (clipmap?.spec.enabled) {
      camera.getWorldDirection(_camFwdWorld);
      _camFwdLocal.copy(_camFwdWorld).transformDirection(invIslandMat);
      clipmap.update(camLocalPos.x, camLocalPos.z, renderer, _camFwdLocal.x, _camFwdLocal.z);
    }

    localMvp
      .multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
      .multiply(islandGroup.matrixWorld);
    localFrustum.setFromProjectionMatrix(localMvp);

    const active = selectQuadtreeNodes(
      quadtree,
      camLocalPos.x,
      camLocalPos.y,
      camLocalPos.z,
      localFrustum,
      qtActiveNodes,
      qtStats,
      CDLOD_MAX_INSTANCES,
      -2.5
    );
    const qtUnchanged =
      active === prevQtActive &&
      Math.abs(camLocalPos.x - prevCamX) < 0.01 &&
      Math.abs(camLocalPos.y - prevCamY) < 0.01 &&
      Math.abs(camLocalPos.z - prevCamZ) < 0.01 &&
      quadtreeDebug === prevQtDebug;
    if (!qtUnchanged) {
      for (let i = 0; i < active; i++) {
        const n = qtActiveNodes[i];
        const o = i * 4;
        nodeRectArr[o] = n.minX;
        nodeRectArr[o + 1] = n.minZ;
        nodeRectArr[o + 2] = n.sizeX;
        nodeRectArr[o + 3] = n.sizeZ;
        nodeMorphArr[o] = n.morphStart;
        nodeMorphArr[o + 1] = n.morphEnd;
        nodeMorphArr[o + 2] = n.lod;
        nodeMorphArr[o + 3] = 0;
      }
      terrainMesh.count = active;
      nodeRectAttr.needsUpdate = true;
      nodeMorphAttr.needsUpdate = true;

      if (quadtreeDebug) {
        writeQuadtreeAabbLines(qtActiveNodes, active, aabbPosArr, aabbColArr);
        aabbGeo.setDrawRange(0, active * 24);
        aabbPosAttr.needsUpdate = true;
        aabbColAttr.needsUpdate = true;
      }
      prevQtActive = active;
      prevCamX = camLocalPos.x;
      prevCamY = camLocalPos.y;
      prevCamZ = camLocalPos.z;
      prevQtDebug = quadtreeDebug;
    }
    islandGroup.userData.activeNodes = active;
    islandGroup.userData.culledSubtrees = qtStats.culledSubtrees;
    islandGroup.userData.culledNodes = qtStats.culledNodes;
    islandGroup.userData.terrainTris = qtStats.tris;
    comp.foliage.update(lastShaderTime, camLocalPos, localFrustum, lastHideFarProps);
    syncQuadtreeHud();
  }

  /** @param {boolean} enabled */
  function setQuadtreeDebug(enabled) {
    quadtreeDebug = Boolean(enabled);
    islandUniforms.uQuadtreeDebug.value = quadtreeDebug ? 1.0 : 0.0;
    aabbLines.visible = quadtreeDebug;
    islandGroup.userData.quadtreeDebug = quadtreeDebug;
    runQuadtreeSelection();
  }
  function toggleQuadtreeDebug() {
    setQuadtreeDebug(!quadtreeDebug);
    return quadtreeDebug;
  }
  /** @param {boolean} enabled */
  function setSilhouetteDebug(enabled) {
    const next = silhouetteOverlay.setEnabled(enabled);
    islandGroup.userData.silhouetteDebug = next;
    syncQuadtreeHud();
    if (next) silhouetteOverlay.update(renderer, scene, camera);
    return next;
  }
  function toggleSilhouetteDebug() {
    return setSilhouetteDebug(!silhouetteOverlay.isEnabled());
  }
  function getSilhouetteDebug() {
    return silhouetteOverlay.isEnabled();
  }
  function getQuadtreeStats() {
    return {
      quadtreeDebug,
      silhouetteDebug: silhouetteOverlay.isEnabled(),
      activeCount: qtStats.activeCount,
      totalNodes: qtStats.totalNodes,
      culledSubtrees: qtStats.culledSubtrees,
      culledNodes: qtStats.culledNodes,
      tris: qtStats.tris,
      drawCalls: 1,
      patchTris: CDLOD_PATCH_TRIS,
      byLod: Array.from(qtStats.byLod),
    };
  }
  /** @param {KeyboardEvent} ev */
  const onKeyDown = (ev) => {
    if (ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = /** @type {HTMLElement | null} */ (ev.target)?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.code === 'F8' || ev.key === 'F8') {
      ev.preventDefault();
      toggleQuadtreeDebug();
    } else if (ev.code === 'F9' || ev.key === 'F9') {
      ev.preventDefault();
      toggleSilhouetteDebug();
    }
  };
  window.addEventListener('keydown', onKeyDown);
  function getBeachStats() {
    return {
      boulderCount: comp.boulderCount,
      grassCount: foliageStats.grassCount,
      aoCount: comp.aoCount,
      treeCount: foliageStats.palmCount + foliageStats.canopyCount,
      s1OceanActive: Boolean(oceanMesh?.visible),
      foliageStats,
    };
  }
  /** @type {any} */ (window).__IRON_BASTION_S4__ = {
    toggleQuadtreeDebug,
    setQuadtreeDebug,
    getQuadtreeStats,
    setSilhouetteDebug,
    toggleSilhouetteDebug,
    getSilhouetteDebug,
    getFoliageQuadtreeStats: () => comp.foliage.getQuadtreeStats(),
    getBeachStats,
    getFoliageStats: () => foliageStats,
    getClipmapStats: () => (clipmap ? clipmap.getStats() : null),
    getClipmapSpec: () => clipSpec,
    getTerrainSpacing: () => computeS4HeightTexelSpacingM(terrainBounds, heightGridSize, cdlodMaxDepth, clipSpec),
    islandGroup,
  };

  // Precompile ALL S4 shaders upfront (terrain, ocean, boulders, AO & all 11 foliage programs)
  // while every mesh is temporarily visible with count >= 1 to eliminate mid-flight compile stutters.
  precompileStageMeshes(renderer, stageRoot, camera, scene, aabbLines);
  runQuadtreeSelection();

  /** Hides S1 oil rigs, sea stacks, flare flames, vistaRings & ghost horizon bastions while keeping literal S1 `oceanMesh` active. */
  const worldPropsGroup = sceneryList?.[0]?.mesh?.parent || null;
  const savedWorldPropsVis = worldPropsGroup ? worldPropsGroup.visible : true;
  function hideS1Scenery() {
    if (oceanMesh && !oceanMesh.visible) oceanMesh.visible = true;
    if (skyHorizUniform && skyHorizUniform.value !== blankHorizonTex) {
      skyHorizUniform.value = blankHorizonTex;
    }
    setObjectsVisibility(vistaRings, false);
    if (worldPropsGroup?.visible) worldPropsGroup.visible = false;
    hideSceneryEntries(sceneryList);
  }
  hideS1Scenery();

  /** Zero-GC per-frame rail projection matching `projectRailLocalToCameraFrame` exactly. */
  function update(state, shaderTime = 0, _scrollZ = 0) {
    hideS1Scenery();
    setFogRange(scene, viewRanges.fogNear, viewRanges.fogFar);
    if (scene.fog?.color) fogColorVec.copy(scene.fog.color);
    if (camera.far !== viewRanges.cameraFar) {
      camera.far = viewRanges.cameraFar;
      camera.updateProjectionMatrix();
    }

    projectIslandToRailFrame(islandGroup, state?.v2Rail?.frame, anchorX, anchorZ);

    const distToIsland = Math.hypot(islandGroup.position.x, islandGroup.position.z);
    const hideFarProps = distToIsland > S4_FLORA_FADE_FAR * viewRanges.scale;
    comp.boulderInst.visible = !hideFarProps;
    if (comp.aoInst) comp.aoInst.visible = !hideFarProps;
    lastShaderTime = shaderTime;
    lastHideFarProps = hideFarProps;
    islandGroup.userData.distToIsland = distToIsland;
    runQuadtreeSelection();

    const liveSun = skyUniforms?.uSunDir?.value || oceanUniforms?.uSunDir?.value;
    if (liveSun) {
      islandUniforms.uSunDir.value.copy(liveSun);
      camera.userData.s4SunDir = liveSun;
    }

    islandUniforms.uTime.value = shaderTime;
    islandUniforms.uS4FogColor.value.copy(fogColorVec);
    if (oceanUniforms?.uSunDir?.value) islandUniforms.uSunDir.value.copy(oceanUniforms.uSunDir.value);
    if (!shoreCollarMat.uniforms.uFoamTex.value && textures?.oceanFoamMap) {
      shoreCollarMat.uniforms.uFoamTex.value = textures.oceanFoamMap;
    }
    shoreCollarMesh.visible = !hideFarProps;
    silhouetteOverlay.update(renderer, scene, camera);
  }

  function dispose() {
    window.removeEventListener('keydown', onKeyDown);
    delete (/** @type {any} */ (window).__IRON_BASTION_S4__);
    qtHudEl.remove();
    silhouetteOverlay.dispose();
    scene.remove(stageRoot);
    if (oceanMesh) {
      if (savedOceanGeo) /** @type {THREE.Mesh} */ (oceanMesh).geometry = savedOceanGeo;
      oceanMesh.visible = saved.oceanVis;
    }
    if (skyHorizUniform && saved.horizonTex) skyHorizUniform.value = saved.horizonTex;
    if (worldPropsGroup) worldPropsGroup.visible = savedWorldPropsVis;
    restoreSceneryEntries(sceneryList);
    delete camera.userData.s4SunDir;
    camera.near = saved.camNear;
    camera.far = saved.camFar;
    camera.updateProjectionMatrix();
    if (skyDome && saved.skyScale) {
      skyDome.scale.copy(saved.skyScale);
      skyDome.updateMatrix();
      markStaticSubtreeDirty?.(skyDome);
    }
    restoreObjectsVisibility(vistaRings, saved.vistaVis);
    setFogRange(scene, saved.fogNear, saved.fogFar);
    setActiveBiomeOverride(saved.biomeOverride);
    refreshActiveBiome?.({ reBakePmrem: false });
    disposeAll([
      extOceanGeo,
      blankHorizonTex,
      detailNoiseTex,
      sandDuneTex,
      shoreCollarGeo,
      shoreCollarMat,
      islandMat,
      clipmap,
      heightTex,
      normalTex,
      macroAlbedoTex,
      maskTex,
      patchGeo,
      terrainMesh,
      aabbGeo,
      aabbMat,
      comp.foliage,
      foliageTexs.albedoTex,
      foliageTexs.normalTex,
      foliageTexs.canopyImpostorAlbedoTex,
      foliageTexs.canopyImpostorNormalTex,
      foliageTexs.canopyClusterAlbedoTex,
      foliageTexs.canopyClusterNormalTex,
      foliageTexs.palmImpostorAlbedoTex,
      foliageTexs.palmImpostorNormalTex,
      foliageTexs.bushImpostorAlbedoTex,
      foliageTexs.bushImpostorNormalTex,
      comp.boulderInst,
      comp.boulderGeo,
      comp.boulderMat,
    ]);
  }

  return {
    stageRoot,
    islandGroup,
    update,
    dispose,
    setQuadtreeDebug,
    toggleQuadtreeDebug,
    getQuadtreeStats,
    setSilhouetteDebug,
    toggleSilhouetteDebug,
    getSilhouetteDebug,
    foliageStats,
    meta,
  };
}
