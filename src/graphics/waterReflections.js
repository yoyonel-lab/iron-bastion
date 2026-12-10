import * as THREE from 'three';
import { SUN_DIR, clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z } from '../entities/sceneryLod.js';
import { SHARED_WATER_UNIFORMS } from './waterShaders.js';
import {
  buildIronBastionShadowProxyGeometry,
  buildGoliathShadowProxyGeometry,
  buildBoaShadowProxyGeometry,
} from './bossShadows.js';

const MAX_ENEMY_REFL_SLOTS = 32;
const MAX_BOA_REFL_SLOTS = 20;

/**
 * Physical terrestrial water optical constants per biome (IOR n ≈ 1.333–1.34 -> F0 ≈ 0.0204):
 * - S1 Ocean (Jerlov II, Beaufort 4 chop): agitated swells scatter specular reflection -> choppy break-up
 * - S2 Red Canyon River (Colorado/Red River Fe-oxide silt rapids): high turbidity + strong backscatter -> low coherence
 * - S3 Guiana Amazon (Rio Negro / Petit-Saut CDOM tannins + clay): dark tea-emerald water -> muted glossy reflection
 */
export const WATER_OPTICS_SPECS = Object.freeze({
  ocean: Object.freeze({
    ior: 1.333,
    f0: 0.0204,
    roughness: 0.42,
    coherence: 0.72,
    distort: 0.068,
    blurTexels: 2.4,
  }),
  canyon: Object.freeze({
    ior: 1.34,
    f0: 0.0211,
    roughness: 0.64,
    coherence: 0.62,
    distort: 0.058,
    blurTexels: 2.0,
  }),
  amazon: Object.freeze({
    ior: 1.338,
    f0: 0.0209,
    roughness: 0.54,
    coherence: 0.68,
    distort: 0.032,
    blurTexels: 1.3,
  }),
});

const _tmpVec = new THREE.Vector3();
const _tmpNorm = new THREE.Vector3();
const _tmpPos = new THREE.Vector3();
const _tmpScale = new THREE.Vector3();
const _tmpQuat = new THREE.Quaternion();
const _tmpMat4 = new THREE.Matrix4();
const _localMat4 = new THREE.Matrix4();
const _normMat3 = new THREE.Matrix3();
const _camX = new THREE.Vector3();
const _camY = new THREE.Vector3();
const _camZ = new THREE.Vector3();
const _reflX = new THREE.Vector3();
const _reflY = new THREE.Vector3();
const _reflZ = new THREE.Vector3();
const _reflBasis = new THREE.Matrix4();
const _zeroMat4 = new THREE.Matrix4().makeScale(0, 0, 0);
const _tmpColor = new THREE.Color();

/**
 * Shared runtime uniforms for physically based planar water reflection sampling,
 * roughness-attenuated Schlick Fresnel, wave-crest SSS, and debug view inside `oceanMat`.
 */
export const SHARED_WATER_REFL_UNIFORMS = {
  uWaterReflMap: { value: null },
  uWaterReflMidMap: { value: null },
  uWaterReflFarMap: { value: null },
  uWaterReflMatrix: { value: new THREE.Matrix4() },
  uWaterReflTexel: { value: new THREE.Vector2(1 / 320, 1 / 180) },
  uWaterReflParams: { value: new THREE.Vector4(1.0, 0.0, 0.068, 0.42) }, // x=globalScale, y=planarActive, z=baseDistort, w=sss
  uWaterReflMeta: { value: new THREE.Vector4(0.0, 0.0, 0.0, 0.0) }, // x=waterY, y=debugView, z/w=unused
};

/** Attaches shared water reflection uniform references to `oceanMat` shader uniforms. */
export function bindWaterReflectionUniforms(uniforms) {
  uniforms.uWaterReflMap = SHARED_WATER_REFL_UNIFORMS.uWaterReflMap;
  uniforms.uWaterReflMidMap = SHARED_WATER_REFL_UNIFORMS.uWaterReflMidMap;
  uniforms.uWaterReflFarMap = SHARED_WATER_REFL_UNIFORMS.uWaterReflFarMap;
  uniforms.uWaterReflMatrix = SHARED_WATER_REFL_UNIFORMS.uWaterReflMatrix;
  uniforms.uWaterReflTexel = SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel;
  uniforms.uWaterReflParams = SHARED_WATER_REFL_UNIFORMS.uWaterReflParams;
  uniforms.uWaterReflMeta = SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta;
}

/** GLSL vertex declaration snippet injected into `oceanMat`. */
export const WATER_REFL_VERT_PARS = `
uniform mat4 uWaterReflMatrix;
varying vec4 vOceanReflClip;
`;

/**
 * Height-encoding SSOT constants for packing object elevation above `waterY` into the
 * free 8-bit Alpha channel of the planar RGBA8 reflection RenderTarget (`+0` extra RT for height):
 * - `[0.00 .. 0.86]`: solid reflected objects (`0 m .. 22 m`, sqrt curve for high precision near contact)
 * - `1.00`: sky dome (`skyMat`, unchanged)
 * Drives the unified 3-level anisotropic height-aware blur pyramid (`Sharp` -> `Mid 1/2` -> `Far 1/4`)
 * across `BALANCED`, `HIGH`, and `ULTRA` (`0 KB` / `0 DC` on `MOBILE` & `PERFORMANCE`).
 */
export const WATER_REFL_HEIGHT_SPEC = Object.freeze({
  maxHeightMeters: 22.0,
  maxObjectAlpha: 0.86,
  minCamHeightMeters: 3.5,
  thalesBlurGain: 1.38,
  minDistortScale: 0.16,
  clarityExponent: 1.25,
});

/**
 * Canonical SSOT water solar-specular occlusion constants shared between `waterReflections.js`
 * GLSL helpers, `environment.js` (`oceanMat`), and unit tests (`0` extra RT / `0` extra DC).
 * Masks phantom sun glints where reflected scenery (`planarRefl.objMask`) physically blocks
 * the low-elevation `eye -> water -> sun` ray despite the steeper `26 deg` static shadow map.
 */
export const WATER_SPECULAR_OCCLUSION_SPEC = Object.freeze({
  objMaskMin: 0.08,
  objMaskMax: 0.55,
  planarObjSunBlock: 1.0,
  shadowIndirectFloor: 0.42,
});

/** Pure JS mirror of GLSL `evalWaterPlanarSunOcclusion`: returns `[0..1]` sun visibility through reflected scenery. */
export function evalWaterPlanarSunOcclusion(objMask, edge = 1.0) {
  const m = clamp(Number.isFinite(objMask) ? objMask : 0.0, 0.0, 1.0);
  const e = clamp(Number.isFinite(edge) ? edge : 0.0, 0.0, 1.0);
  const span = Math.max(WATER_SPECULAR_OCCLUSION_SPEC.objMaskMax - WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin, 1e-4);
  const t = clamp((m - WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin) / span, 0.0, 1.0);
  const smoothObj = t * t * (3.0 - 2.0 * t);
  const occ = clamp(smoothObj * e * WATER_SPECULAR_OCCLUSION_SPEC.planarObjSunBlock, 0.0, 1.0);
  return 1.0 - occ;
}

/** Encodes object height above water (`m`) into RGBA8 planar reflection Alpha `[0..0.86]`. */
export function encodeReflectionHeightAlpha(heightAboveWater) {
  const hNorm = clamp(Math.max(0, heightAboveWater || 0) / WATER_REFL_HEIGHT_SPEC.maxHeightMeters, 0, 1);
  return WATER_REFL_HEIGHT_SPEC.maxObjectAlpha * Math.sqrt(hNorm);
}

/**
 * Decodes RGBA8 planar reflection Alpha + camera height above water (`H_c = camY - waterY`)
 * using exact screen-space Thales projection `h / (h + max(H_c, 3.5))` (invariant to horizontal
 * camera distance: sin(theta) cancels identically between reflected ray length and perspective).
 */
export function decodeReflectionContact(alpha, camHeightAboveWater = 8.8) {
  const a = clamp(Number.isFinite(alpha) ? alpha : 1.0, 0, 1);
  const tObj = clamp((0.99 - a) / (0.99 - 0.86), 0, 1);
  const objMask = tObj * tObj * (3 - 2 * tObj);
  if (objMask <= 0.001) {
    return {
      objMask: 0,
      heightMeters: WATER_REFL_HEIGHT_SPEC.maxHeightMeters,
      contactT: 1,
      distortScale: 1,
      blurLevel: 1,
      clarity: 0,
    };
  }
  const hFrac = clamp(a / WATER_REFL_HEIGHT_SPEC.maxObjectAlpha, 0, 1);
  const heightMeters = WATER_REFL_HEIGHT_SPEC.maxHeightMeters * hFrac * hFrac;
  const effCamH = Math.max(
    Number.isFinite(camHeightAboveWater) ? camHeightAboveWater : 8.8,
    WATER_REFL_HEIGHT_SPEC.minCamHeightMeters
  );
  const contactT = clamp((WATER_REFL_HEIGHT_SPEC.thalesBlurGain * heightMeters) / (heightMeters + effCamH), 0, 1);
  return {
    objMask,
    heightMeters,
    contactT,
    distortScale: WATER_REFL_HEIGHT_SPEC.minDistortScale + (1 - WATER_REFL_HEIGHT_SPEC.minDistortScale) * contactT,
    blurLevel: contactT,
    clarity: Math.pow(1.0 - contactT, WATER_REFL_HEIGHT_SPEC.clarityExponent),
  };
}

/**
 * Physically grounded GLSL fragment helpers for `oceanMat`:
 * - Exact dielectric water Schlick Fresnel (`F0 = 0.0204`, IOR 1.333) attenuated by surface roughness
 * - Global screen-space Thales optical blur via 3-level height-aware anisotropic pyramid
 *   (`h / (h + H_cam)`: invariant to horizontal camera distance, crisp at waterline contact,
 *   genuinely defocused & vertically stretched across all tall reflected geometry)
 * - Camera-basis wave perturbation (360-deg Photo Orbit & banking invariant)
 * - Dual Sky/Object reflection weighting + backlit wave-crest subsurface scattering (SSS)
 */
export const WATER_REFL_FRAG_PARS = `
uniform sampler2D uWaterReflMap;
uniform sampler2D uWaterReflMidMap;
uniform sampler2D uWaterReflFarMap;
uniform vec2 uWaterReflTexel;
uniform vec4 uWaterReflParams;
uniform vec4 uWaterReflMeta;
varying vec4 vOceanReflClip;

struct WaterPlanarSample {
  vec3 rgb;
  float edge;
  float objMask;
  float clarity;
  float waveFacing;
};

float evalWaterFresnel(float ndotv, float roughness) {
  float f0 = 0.0204;
  float maxRefl = max(f0, 1.0 - roughness);
  return f0 + (maxRefl - f0) * pow(clamp(1.0 - ndotv, 0.0, 1.0), 5.0);
}

// Exact screen-space Thales projection ratio: D2 / (D1 + D2) = h / (h + H_cam) (horizontal distance cancels!)
float evalWaterContactT(float encodedA, float camHeightAboveWater) {
  if (encodedA >= 0.94) return 1.0;
  float hFrac = clamp(encodedA / 0.86, 0.0, 1.0);
  float hMeters = 22.0 * hFrac * hFrac;
  float effCamH = max(camHeightAboveWater, 3.5);
  return clamp((1.38 * hMeters) / (hMeters + effCamH), 0.0, 1.0);
}

WaterPlanarSample evalWaterPlanarReflection(vec3 wn, float camHeightAboveWater, float biomeMix, float jungleMix) {
  WaterPlanarSample res;
  res.rgb = vec3(0.0);
  res.edge = 0.0;
  res.objMask = 0.0;
  res.clarity = 0.0;
  res.waveFacing = 0.0;
  if (uWaterReflParams.y < 0.5 || vOceanReflClip.w <= 0.001) return res;

  vec2 rawUv = (vOceanReflClip.xy / max(vOceanReflClip.w, 1e-4)) * 0.5 + 0.5;
  vec2 clampedRaw = clamp(rawUv, vec2(0.006), vec2(0.994));
  // Combine sharp & mid-level height alpha so sky pixels beside a low base stay crisp (zero dark halo bleed)
  // while pixels on or around tall tips smoothly enter the wide anisotropic Far blur level.
  float rawA = texture2D(uWaterReflMap, clampedRaw).a;
  float midA = texture2D(uWaterReflMidMap, clampedRaw).a;
  float rawContactT = evalWaterContactT(min(rawA, midA), camHeightAboveWater);

  // Project horizontal wave normal onto camera screen basis (360-deg Photo Orbit & roll invariant)
  vec2 camRightXZ = vec2(viewMatrix[0][0], viewMatrix[2][0]);
  vec2 camBackXZ = vec2(viewMatrix[0][2], viewMatrix[2][2]);
  float rLen = length(camRightXZ);
  float bLen = length(camBackXZ);
  camRightXZ = rLen > 1e-4 ? camRightXZ / rLen : vec2(1.0, 0.0);
  camBackXZ = bLen > 1e-4 ? camBackXZ / bLen : vec2(0.0, 1.0);
  float slopeU = dot(wn.xz, camRightXZ);
  float slopeV = dot(wn.xz, camBackXZ);
  res.waveFacing = max(slopeV, 0.0);

  // Screen-space UV deflection obeys the exact same Thales ratio h / (h + H_cam) as optical blur
  float baseDist = mix(uWaterReflParams.z, 0.058, biomeMix);
  baseDist = mix(baseDist, 0.032, jungleMix);
  float distAmp = baseDist * mix(0.16, 1.0, rawContactT);
  vec2 uv = rawUv + vec2(slopeU, slopeV * 0.85) * distAmp;
  float edge = smoothstep(0.0, 0.06, uv.x) * smoothstep(0.0, 0.06, 1.0 - uv.x)
    * smoothstep(0.0, 0.06, uv.y) * smoothstep(0.0, 0.06, 1.0 - uv.y);
  if (edge <= 0.001) return res;

  // Biome-calibrated continuous optical blur factor across Sharp -> Mid -> Far pyramid
  float biomeBlurMul = mix(mix(1.0, 1.12, biomeMix), 0.80, jungleMix);
  float blurT = clamp(rawContactT * biomeBlurMul, 0.0, 1.0);
  vec2 cUv = clamp(uv, vec2(0.006), vec2(0.994));

  vec4 cMid = texture2D(uWaterReflMidMap, cUv);
  vec4 blended;
  if (blurT < 0.45) {
    vec4 cSharp = texture2D(uWaterReflMap, cUv);
    blended = mix(cSharp, cMid, smoothstep(0.0, 0.45, blurT));
  } else {
    vec4 cFar = texture2D(uWaterReflFarMap, cUv);
    blended = mix(cMid, cFar, smoothstep(0.45, 1.0, blurT));
  }

  float objMask = 1.0 - smoothstep(0.86, 0.99, blended.a);
  float sampleContactT = evalWaterContactT(min(rawA, blended.a), camHeightAboveWater);
  res.rgb = blended.rgb;
  res.edge = edge;
  res.objMask = objMask;
  res.clarity = pow(clamp(1.0 - sampleContactT, 0.0, 1.0), 1.25);
  return res;
}

float evalWaterPlanarWeight(float physFresnel, float waterCoherence, vec3 wn, float biomeMix, WaterPlanarSample reflSample) {
  float skyW = clamp(physFresnel * waterCoherence * uWaterReflParams.x, 0.0, mix(0.42, 0.24, biomeMix));
  if (reflSample.objMask <= 0.001) return skyW * reflSample.edge;
  // Camera-invariant chop facet modulation keeps reflected objects embedded in waves across 360-deg orbit
  float chopFacet = clamp((1.0 - wn.y) * 3.6 + reflSample.waveFacing * 1.15, 0.0, 1.0);
  float chopMod = 0.78 + 0.32 * chopFacet;
  float oceanObjFloor = mix(0.10, 0.44, reflSample.clarity);
  float canyonObjFloor = mix(0.06, 0.32, reflSample.clarity);
  float objFloor = mix(oceanObjFloor, canyonObjFloor, biomeMix);
  float objCap = mix(0.56, 0.38, biomeMix);
  float objW = clamp(max(physFresnel * mix(1.10, 0.90, biomeMix), objFloor) * chopMod * uWaterReflParams.x, 0.0, objCap);
  return mix(skyW, objW, reflSample.objMask) * reflSample.edge;
}

float evalWaterPlanarSunOcclusion(WaterPlanarSample reflSample) {
  float occ = smoothstep(${WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin.toFixed(2)}, ${WATER_SPECULAR_OCCLUSION_SPEC.objMaskMax.toFixed(2)}, reflSample.objMask)
    * reflSample.edge * ${WATER_SPECULAR_OCCLUSION_SPEC.planarObjSunBlock.toFixed(2)};
  return 1.0 - clamp(occ, 0.0, 1.0);
}

vec3 evalWaterWaveSss(vec3 wn, vec3 viewDir, vec3 sunDir, float biomeMix, float jungleMix, float shadowF) {
  float sssStr = uWaterReflParams.w;
  if (sssStr <= 0.001) return vec3(0.0);
  float backSun = pow(clamp(dot(-viewDir, sunDir), 0.0, 1.0), 3.0);
  float crest = clamp((1.0 - wn.y) * 5.0, 0.0, 1.0);
  float grazing = pow(1.0 - max(dot(wn, viewDir), 0.0), 2.2);
  // Ocean = deep aquamarine translucency; turbid canyon/amazon rivers attenuate SSS strongly
  float clarity = mix(mix(1.0, 0.28, biomeMix), 0.22, jungleMix);
  vec3 tint = mix(vec3(0.02, 0.36, 0.42), vec3(0.14, 0.24, 0.14), biomeMix);
  tint = mix(tint, vec3(0.04, 0.20, 0.13), jungleMix);
  return tint * ((0.20 + 0.80 * backSun) * crest * (0.42 + 0.58 * grazing) * sssStr * clarity * shadowF);
}
`;

/** Resolves preset & user setting into concrete planar RT size and update cadence (0 = Off, 1 = Half-Rate, 2 = Full). */
export function resolveWaterReflectionSpec(settings, gpuProfile = null) {
  const mode = clamp(Number.parseInt(settings?.waterReflectionMode ?? 2, 10) || 0, 0, 2);
  if (mode <= 0) {
    return { mode: 0, planar: false, width: 0, height: 0, interval: 0 };
  }
  if (mode === 1) {
    return { mode: 1, planar: true, width: 256, height: 144, interval: 2 };
  }
  const isUltra = settings?.preset === 'ULTRA';
  const halfRateNonUltra = !isUltra && Boolean(gpuProfile?.policy?.waterReflectionHalfRateNonUltra);
  return {
    mode: 2,
    planar: true,
    width: isUltra ? 384 : 320,
    height: isUltra ? 216 : 180,
    interval: halfRateNonUltra ? 2 : 1,
  };
}

/**
 * Mirrors `mainCamera` across horizontal plane `y = waterY` using a pure right-handed
 * reflection basis (`det = +1`), guaranteeing zero front/back-face winding flip across all
 * 6-DOF poses (banking, barrel roll, and 360-deg Photo Orbit).
 */
export function computePlanarReflectionCamera(mainCamera, reflCamera, waterY = 0, matrixFrameId = 0) {
  if (!mainCamera || !reflCamera) return false;
  if (!(matrixFrameId > 0 && mainCamera.userData?._matrixFrameId === matrixFrameId)) {
    mainCamera.updateMatrixWorld?.();
  }
  if (mainCamera.position.y <= waterY + 0.15) return false;

  mainCamera.matrixWorld.extractBasis(_camX, _camY, _camZ);
  _reflX.set(_camX.x, -_camX.y, _camX.z);
  _reflY.set(-_camY.x, _camY.y, -_camY.z);
  _reflZ.set(_camZ.x, -_camZ.y, _camZ.z);
  _reflBasis.makeBasis(_reflX, _reflY, _reflZ);

  reflCamera.position.set(mainCamera.position.x, 2 * waterY - mainCamera.position.y, mainCamera.position.z);
  reflCamera.quaternion.setFromRotationMatrix(_reflBasis);
  reflCamera.fov = mainCamera.fov;
  reflCamera.aspect = mainCamera.aspect;
  reflCamera.near = mainCamera.near;
  reflCamera.far = mainCamera.far;
  reflCamera.zoom = mainCamera.zoom;
  reflCamera.updateMatrixWorld(true);
  reflCamera.updateProjectionMatrix();
  return true;
}

function extractMaterialLinearRgb(mat, fallbackHex) {
  _tmpColor.setHex(fallbackHex);
  if (mat?.color?.isColor) _tmpColor.copy(mat.color);
  if (mat?.emissive?.isColor) {
    const ei = mat.emissiveIntensity ?? 1.0;
    if (ei > 0.01) {
      _tmpColor.r = clamp(_tmpColor.r + mat.emissive.r * ei * 0.65, 0, 1);
      _tmpColor.g = clamp(_tmpColor.g + mat.emissive.g * ei * 0.65, 0, 1);
      _tmpColor.b = clamp(_tmpColor.b + mat.emissive.b * ei * 0.65, 0, 1);
    }
  }
  return [_tmpColor.r, _tmpColor.g, _tmpColor.b];
}

function packSignedByte(v) {
  return Math.max(-127, Math.min(127, Math.round(v * 127)));
}

function packUnsignedByte(v) {
  return Math.max(0, Math.min(255, Math.round(clamp(v, 0, 1) * 255)));
}

function collectOpaqueReflectionEntries(root, invRoot, skipMaterials, fallbackHex) {
  const entries = [];
  let totalVerts = 0;
  let totalIndices = 0;
  root.traverse((obj) => {
    if (!isOpaqueCasterMaterial(obj, skipMaterials)) return;
    const pos = obj.geometry?.attributes?.position;
    if (!pos || pos.count <= 0) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
    const idx = obj.geometry.index;
    entries.push({
      pos,
      norm: obj.geometry.attributes.normal || null,
      vcol: obj.geometry.attributes.color || null,
      idx,
      relMat,
      rgb: extractMaterialLinearRgb(mat, fallbackHex),
    });
    totalVerts += pos.count;
    totalIndices += idx ? idx.count : pos.count;
  });
  return { entries, totalVerts, totalIndices };
}

function copyReflectionEntryVertices(entry, vOffset, positions, normals, colors) {
  const { pos, norm, vcol, relMat, rgb } = entry;
  _normMat3.getNormalMatrix(relMat);
  for (let i = 0; i < pos.count; i++) {
    const out = (vOffset + i) * 3;
    _tmpVec.fromBufferAttribute(pos, i).applyMatrix4(relMat);
    positions[out] = _tmpVec.x;
    positions[out + 1] = _tmpVec.y;
    positions[out + 2] = _tmpVec.z;

    if (norm) {
      _tmpNorm.fromBufferAttribute(norm, i).applyMatrix3(_normMat3).normalize();
    } else {
      _tmpNorm.set(0, 1, 0);
    }
    normals[out] = packSignedByte(_tmpNorm.x);
    normals[out + 1] = packSignedByte(_tmpNorm.y);
    normals[out + 2] = packSignedByte(_tmpNorm.z);

    const cr = vcol ? rgb[0] * vcol.getX(i) : rgb[0];
    const cg = vcol ? rgb[1] * vcol.getY(i) : rgb[1];
    const cb = vcol ? rgb[2] * vcol.getZ(i) : rgb[2];
    colors[out] = packUnsignedByte(cr);
    colors[out + 1] = packUnsignedByte(cg);
    colors[out + 2] = packUnsignedByte(cb);
  }
}

/**
 * Merges opaque sub-meshes of a hierarchy into a compact 1-draw-call reflection proxy
 * carrying `position` (Float32), normalized `normal` (Int8, 3B/vert), and baked vertex
 * color `aReflColor` (Uint8, 3B/vert). Zero UVs/AO/tangents for minimal VRAM footprint.
 */
export function buildMergedReflectionGeometry(root, { skipMaterials = null, defaultColor = 0x7e8a9a } = {}) {
  if (!root) return null;
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const { entries, totalVerts, totalIndices } = collectOpaqueReflectionEntries(
    root,
    invRoot,
    skipMaterials,
    defaultColor
  );
  if (totalVerts === 0) return null;

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Int8Array(totalVerts * 3);
  const colors = new Uint8Array(totalVerts * 3);
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

  let vOffset = 0;
  let iOffset = 0;
  for (let e = 0; e < entries.length; e++) {
    const entry = entries[e];
    copyReflectionEntryVertices(entry, vOffset, positions, normals, colors);
    if (entry.idx) {
      for (let i = 0; i < entry.idx.count; i++) indices[iOffset++] = entry.idx.getX(i) + vOffset;
    } else {
      for (let i = 0; i < entry.pos.count; i++) indices[iOffset++] = i + vOffset;
    }
    vOffset += entry.pos.count;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
  geo.setAttribute('aReflColor', new THREE.BufferAttribute(colors, 3, true));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}

function decorateLowPolyProxyGeometry(srcGeo, hexColor) {
  srcGeo.computeVertexNormals();
  const pos = srcGeo.attributes.position;
  const srcNorm = srcGeo.attributes.normal;
  const normals = new Int8Array(pos.count * 3);
  const colors = new Uint8Array(pos.count * 3);
  _tmpColor.setHex(hexColor);
  const cr = packUnsignedByte(_tmpColor.r);
  const cg = packUnsignedByte(_tmpColor.g);
  const cb = packUnsignedByte(_tmpColor.b);
  for (let i = 0; i < pos.count; i++) {
    const o = i * 3;
    normals[o] = packSignedByte(srcNorm.getX(i));
    normals[o + 1] = packSignedByte(srcNorm.getY(i));
    normals[o + 2] = packSignedByte(srcNorm.getZ(i));
    colors[o] = cr;
    colors[o + 1] = cg;
    colors[o + 2] = cb;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos.array), 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3, true));
  geo.setAttribute('aReflColor', new THREE.BufferAttribute(colors, 3, true));
  if (srcGeo.index) geo.setIndex(new THREE.BufferAttribute(new Uint16Array(srcGeo.index.array), 1));
  srcGeo.dispose();
  geo.computeBoundingSphere();
  return geo;
}

function buildEnemyDartReflectionGeometry() {
  const geo = new THREE.ConeGeometry(1.15, 3.6, 4, 1);
  geo.rotateX(-Math.PI / 2);
  geo.scale(1.45, 0.42, 1.0);
  return decorateLowPolyProxyGeometry(geo, 0xc8d2de);
}

const REFL_PROXY_VERT = `
  attribute vec3 aReflColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNorm;
  varying vec3 vReflCol;
  varying float vHorizonDist;
  void main() {
    vec4 wp = vec4(position, 1.0);
    vec3 wn = normal;
    #ifdef USE_INSTANCING
      wp = instanceMatrix * wp;
      wn = mat3(instanceMatrix) * wn;
    #endif
    wp = modelMatrix * wp;
    wn = normalize(mat3(modelMatrix) * wn);
    vWorldPos = wp.xyz;
    vWorldNorm = wn;
    vReflCol = aReflColor;
    vec4 mvPos = viewMatrix * wp;
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const REFL_PROXY_FRAG = `
  uniform float uWaterY;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uHemiSky;
  uniform vec3 uHemiGnd;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec3 vWorldPos;
  varying vec3 vWorldNorm;
  varying vec3 vReflCol;
  varying float vHorizonDist;
  void main() {
    if (vWorldPos.y < uWaterY - 0.14) discard;
    if (vHorizonDist > 306.0) discard;
    vec3 N = normalize(vWorldNorm);
    float ndl = max(dot(N, uSunDir), 0.0);
    vec3 hemi = mix(uHemiGnd, uHemiSky, clamp(N.y * 0.5 + 0.5, 0.0, 1.0));
    vec3 lit = vReflCol * (hemi * 0.85 + uSunColor * (ndl * 1.18 + 0.08));
    lit = lit / (vec3(1.0) + lit * 0.35);
    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    float hFade = smoothstep(245.0, 304.0, vHorizonDist);
    lit = mix(lit, uFogColor, clamp(max(fogF, hFade), 0.0, 1.0));
    float hAbove = max(0.0, vWorldPos.y - uWaterY);
    float hNorm = clamp(hAbove / 22.0, 0.0, 1.0);
    float encodedA = 0.86 * sqrt(hNorm);
    gl_FragColor = vec4(clamp(lit, 0.0, 1.0), encodedA);
  }
`;

const REFL_BLUR_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * Shared 1-program height-aware anisotropic Gaussian/Kawase reflection blur (`water-refl-blur-v1`):
 * - Pass 0 (`uBlurAxis = (dx, dy)`): 9-tap anisotropic downsample Sharp -> Mid (2x vertical bias)
 * - Pass 1 (`uBlurAxis = (dx, 0)`): 9-tap horizontal Gaussian Mid -> FarTmp
 * - Pass 2 (`uBlurAxis = (0, dy)`): 9-tap vertical Gaussian FarTmp -> Far (wide vertical water stretch)
 * Low waterline contact bases (`a < 0.28`) are rejected from bleeding dark halos into higher/sky neighbors,
 * while Alpha carries neighborhood height so `oceanMat` stays crisp near bases and melts high/distant tips.
 */
const REFL_BLUR_FRAG = `
  uniform sampler2D uBlurSrc;
  uniform vec2 uBlurAxis;
  uniform float uBlurCross;
  varying vec2 vUv;

  void main() {
    vec4 center = texture2D(uBlurSrc, vUv);
    vec3 colSum = center.rgb * 0.22;
    float colW = 0.22;
    float alphaSum = center.a * 0.22;
    float alphaW = 0.22;

    float centerBase = smoothstep(0.32, 0.14, center.a);
    if (uBlurCross > 0.5) {
      // Anisotropic 9-tap Kawase downsample (stronger vertically than horizontally)
      vec2 offs[8];
      offs[0] = vec2(-uBlurAxis.x, -uBlurAxis.y);
      offs[1] = vec2( uBlurAxis.x, -uBlurAxis.y);
      offs[2] = vec2(-uBlurAxis.x,  uBlurAxis.y);
      offs[3] = vec2( uBlurAxis.x,  uBlurAxis.y);
      offs[4] = vec2(0.0, -uBlurAxis.y * 1.65);
      offs[5] = vec2(0.0,  uBlurAxis.y * 1.65);
      offs[6] = vec2(-uBlurAxis.x * 1.35, 0.0);
      offs[7] = vec2( uBlurAxis.x * 1.35, 0.0);
      for (int i = 0; i < 8; i++) {
        vec4 t = texture2D(uBlurSrc, clamp(vUv + offs[i], vec2(0.004), vec2(0.996)));
        float baseW = i < 4 ? 0.11 : (i < 6 ? 0.12 : 0.06);
        float hGuard = smoothstep(0.10, 0.34, t.a);
        float wRgb = baseW * mix(hGuard, 1.0, centerBase);
        colSum += t.rgb * wRgb;
        colW += wRgb;
        alphaSum += t.a * baseW;
        alphaW += baseW;
      }
    } else {
      // Separable 9-tap Gaussian (weights normalized over [-4..+4])
      float gw[4];
      gw[0] = 0.194;
      gw[1] = 0.121;
      gw[2] = 0.054;
      gw[3] = 0.018;
      for (int i = 0; i < 4; i++) {
        vec2 d = uBlurAxis * float(i + 1);
        vec4 tp = texture2D(uBlurSrc, clamp(vUv + d, vec2(0.004), vec2(0.996)));
        vec4 tn = texture2D(uBlurSrc, clamp(vUv - d, vec2(0.004), vec2(0.996)));
        float wp = gw[i] * mix(smoothstep(0.10, 0.34, tp.a), 1.0, centerBase);
        float wn = gw[i] * mix(smoothstep(0.10, 0.34, tn.a), 1.0, centerBase);
        colSum += tp.rgb * wp + tn.rgb * wn;
        colW += wp + wn;
        alphaSum += (tp.a + tn.a) * gw[i];
        alphaW += 2.0 * gw[i];
      }
    }

    gl_FragColor = vec4(colSum / max(colW, 1e-4), alphaSum / max(alphaW, 1e-4));
  }
`;

function createFallbackReflTexture() {
  const data = new Uint8Array([92, 134, 176, 255]);
  const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function createPlanarRenderTarget(width, height, withDepth = true) {
  const rt = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: withDepth,
    stencilBuffer: false,
    samples: 0,
  });
  rt.texture.generateMipmaps = false;
  return rt;
}

function createBlurPassQuad() {
  const blurScene = new THREE.Scene();
  const blurCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const blurGeo = new THREE.PlaneGeometry(2, 2);
  const blurUniforms = {
    uBlurSrc: { value: null },
    uBlurAxis: { value: new THREE.Vector2(0, 0) },
    uBlurCross: { value: 1.0 },
  };
  const blurMat = new THREE.ShaderMaterial({
    uniforms: blurUniforms,
    vertexShader: REFL_BLUR_VERT,
    fragmentShader: REFL_BLUR_FRAG,
    depthTest: false,
    depthWrite: false,
  });
  blurMat.customProgramCacheKey = () => 'water-refl-blur-v1';
  const blurMesh = new THREE.Mesh(blurGeo, blurMat);
  blurMesh.frustumCulled = false;
  blurScene.add(blurMesh);
  return { blurScene, blurCam, blurGeo, blurMat, blurUniforms };
}

function countGeoTriangles(geo) {
  if (!geo) return 0;
  return Math.round((geo.index ? geo.index.count : geo.attributes?.position?.count || 0) / 3);
}

function isSlotInReflectionRange(slot, phase, scrolling, thirdCam) {
  if (!slot?.mesh || slot.approachCleared || slot.kind === 'waterfall') return false;
  if (slot.kind === 'junglebank' && Math.abs(slot.currPos?.x ?? 0) > 42) return false;
  if (phase === 1 || scrolling) {
    const z = slot.currPos?.z ?? slot.mesh.position.z;
    const maxZ = thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z;
    return z > EXTENDED_SCENERY_MIN_Z && z < maxZ;
  }
  return Boolean(slot.mesh.visible);
}

function syncSectorBatchInstances(batch, phase, scrolling, thirdCam) {
  const { inst, slots, maxCount } = batch;
  let count = 0;
  for (let i = 0; i < slots.length && count < maxCount; i++) {
    const slot = slots[i];
    if (!isSlotInReflectionRange(slot, phase, scrolling, thirdCam)) continue;
    slot.mesh.updateMatrix();
    inst.setMatrixAt(count++, slot.mesh.matrix);
  }
  if (count === 0) inst.setMatrixAt(0, _zeroMat4);
  inst.count = count;
  inst.visible = count > 0;
  if (count > 0) {
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, count * 16);
    inst.instanceMatrix.needsUpdate = true;
  }
  return count;
}

function syncBoaReflInstances(boaBoss, boaInst, waterY) {
  if (!boaBoss?.root?.visible) {
    boaInst.count = 0;
    boaInst.visible = false;
    return 0;
  }
  boaBoss.root.updateWorldMatrix(true, false, true);
  const segs = boaBoss.spineSegments || [];
  let count = 0;
  if (boaBoss.headGroup && count < MAX_BOA_REFL_SLOTS) {
    boaBoss.headGroup.updateWorldMatrix(true, false, true);
    _tmpPos.set(0, 0.2, 1.45);
    _tmpQuat.identity();
    _tmpScale.set(2.55, 1.65, 7.2);
    _localMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
    _tmpMat4.multiplyMatrices(boaBoss.headGroup.matrixWorld, _localMat4);
    boaInst.setMatrixAt(count++, _tmpMat4);
  }
  for (let i = 0; i < segs.length && count < MAX_BOA_REFL_SLOTS; i++) {
    const seg = segs[i];
    if (!seg?.group) continue;
    seg.group.updateWorldMatrix(true, false, true);
    _tmpPos.setFromMatrixPosition(seg.group.matrixWorld);
    if (_tmpPos.y < waterY - 2.5) continue;
    const gRad = Math.max(0.46, seg.girth ?? 0.85);
    _tmpPos.set(0, 0.05, 0);
    _tmpQuat.identity();
    _tmpScale.set(2.05 * gRad, 1.9 * gRad, 5.1);
    _localMat4.compose(_tmpPos, _tmpQuat, _tmpScale);
    _tmpMat4.multiplyMatrices(seg.group.matrixWorld, _localMat4);
    boaInst.setMatrixAt(count++, _tmpMat4);
  }
  boaInst.count = count;
  boaInst.visible = count > 0;
  if (count > 0) {
    boaInst.instanceMatrix.clearUpdateRanges?.();
    boaInst.instanceMatrix.addUpdateRange?.(0, count * 16);
    boaInst.instanceMatrix.needsUpdate = true;
  }
  return count;
}

function syncEnemyReflInstances(arenas, enemyInst, waterY) {
  const pools = arenas?.enemyPoolList;
  if (!pools) {
    enemyInst.count = 0;
    enemyInst.visible = false;
    return 0;
  }
  let count = 0;
  for (let pi = 0; pi < pools.length && count < MAX_ENEMY_REFL_SLOTS; pi++) {
    const pool = pools[pi];
    for (let i = 0; i < pool.activeCount && count < MAX_ENEMY_REFL_SLOTS; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      if (!e?.mesh?.visible) continue;
      const p = e.mesh.position;
      if (p.y < waterY - 0.5 || p.y > waterY + 28 || p.z < -190 || p.z > 28) continue;
      e.mesh.updateMatrix();
      enemyInst.setMatrixAt(count++, e.mesh.matrix);
    }
  }
  enemyInst.count = count;
  enemyInst.visible = count > 0;
  if (count > 0) {
    enemyInst.instanceMatrix.clearUpdateRanges?.();
    enemyInst.instanceMatrix.addUpdateRange?.(0, count * 16);
    enemyInst.instanceMatrix.needsUpdate = true;
  }
  return count;
}

const SHIP_WATER_FLOOR_VERT = `
  varying vec3 vFloorWPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vFloorWPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SHIP_WATER_FLOOR_FRAG = `
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uHemiSky;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  uniform float uTime;
  uniform float uScrollZ;
  varying vec3 vFloorWPos;
  void main() {
    vec3 V = normalize(cameraPosition - vFloorWPos);
    float dist = length(cameraPosition - vFloorWPos);
    float fresnel = 0.02 + 0.98 * pow(1.0 - max(V.y, 0.0), 4.0);
    vec3 s1Deep = vec3(0.06, 0.24, 0.42);
    vec3 s2Deep = vec3(0.36, 0.20, 0.13);
    vec3 s3Deep = vec3(0.05, 0.22, 0.20);
    vec3 baseCol = mix(s1Deep, s2Deep, uBiomeMix);
    baseCol = mix(baseCol, s3Deep, uJungleMix);
    float wz = vFloorWPos.z - uScrollZ;
    float wave = sin(vFloorWPos.x * 0.22 + wz * 0.18 + uTime * 1.4) * 0.5
               + cos(vFloorWPos.x * 0.37 - wz * 0.29 + uTime * 0.9) * 0.5;
    vec3 N = normalize(vec3(wave * 0.08, 1.0, wave * 0.06));
    vec3 H = normalize(uSunDir + V);
    float nh = max(dot(N, H), 0.0);
    float nh2 = nh * nh;
    float nh4 = nh2 * nh2;
    float spec = nh4 * nh4 * nh4 * 1.35;
    vec3 col = mix(baseCol * (0.9 + wave * 0.12), uHemiSky * 0.95, fresnel * 0.72) + uSunColor * spec;
    float fogF = smoothstep(uFogNear, uFogFar, dist);
    col = mix(col, uFogColor, clamp(fogF, 0.0, 1.0));
    gl_FragColor = vec4(col, 1.0);
  }
`;

function createShipWaterFloorMesh(skyMat, proxyUniforms) {
  const geo = new THREE.PlaneGeometry(920, 920);
  geo.rotateX(-Math.PI / 2);
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: proxyUniforms.uSunDir,
      uSunColor: proxyUniforms.uSunColor,
      uHemiSky: proxyUniforms.uHemiSky,
      uFogColor: proxyUniforms.uFogColor,
      uFogNear: proxyUniforms.uFogNear,
      uFogFar: proxyUniforms.uFogFar,
      uBiomeMix: skyMat?.uniforms?.uBiomeMix || { value: 0 },
      uJungleMix: skyMat?.uniforms?.uJungleMix || { value: 0 },
      uTime: SHARED_WATER_UNIFORMS.uTime,
      uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    },
    vertexShader: SHIP_WATER_FLOOR_VERT,
    fragmentShader: SHIP_WATER_FLOOR_FRAG,
    side: THREE.FrontSide,
  });
  mat.customProgramCacheKey = () => 'ship-refl-water-floor-v1';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'shipReflWaterFloor';
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = -5;
  return { mesh, geo, mat };
}

/**
 * Physically Based Planar Water Reflection System for Iron Bastion:
 * - Renders sky dome, merged vertex-color scenery/obstacles, Arwing, Bosses, and nearby enemies
 *   into a lazy low-res RGBA8+D16 RenderTarget (`256x144` half-rate on BALANCED, `320x180` on HIGH,
 *   `384x216` on ULTRA, `0 KB` / `0 DC` on MOBILE & PERFORMANCE).
 * - Samples with exact dielectric water Schlick Fresnel (`F0 = 0.0204`), biome turbidity/roughness
 *   attenuation (S1 choppy ocean vs S2 silt canyon rapids vs S3 dark tannin Amazon), and 3-tap
 *   capillary-wave slope blur. 100% compatible with 360-deg Photo Orbit & ULTRA MSAA 4x.
 */
export function createWaterReflectionSystem({ renderer, skyMat = null, settings = null, gpuProfile = null }) {
  const fallbackTex = createFallbackReflTexture();
  SHARED_WATER_REFL_UNIFORMS.uWaterReflMap.value = fallbackTex;
  SHARED_WATER_REFL_UNIFORMS.uWaterReflMidMap.value = fallbackTex;
  SHARED_WATER_REFL_UNIFORMS.uWaterReflFarMap.value = fallbackTex;

  const reflectionScene = new THREE.Scene();
  const reflCamera = new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 620);
  const blurPass = createBlurPassQuad();

  const proxyUniforms = {
    uWaterY: { value: 0.0 },
    uSunDir: { value: SUN_DIR.clone() },
    uSunColor: { value: new THREE.Color(0xffcf94) },
    uHemiSky: { value: new THREE.Color(0x8bb6e0) },
    uHemiGnd: { value: new THREE.Color(0x223a4e) },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  const proxyMat = new THREE.ShaderMaterial({
    uniforms: proxyUniforms,
    vertexShader: REFL_PROXY_VERT,
    fragmentShader: REFL_PROXY_FRAG,
    side: THREE.FrontSide,
  });
  proxyMat.customProgramCacheKey = () => 'water-refl-proxy-v1';

  let reflSkyMesh = null;
  if (skyMat) {
    const reflSkyGeo = new THREE.SphereGeometry(460, 16, 10);
    reflSkyGeo.deleteAttribute('uv');
    reflSkyGeo.deleteAttribute('normal');
    reflSkyMesh = new THREE.Mesh(reflSkyGeo, skyMat);
    reflSkyMesh.name = 'waterReflSky';
    reflSkyMesh.frustumCulled = false;
    reflSkyMesh.renderOrder = -10;
    reflectionScene.add(reflSkyMesh);
  }

  const waterFloor = createShipWaterFloorMesh(skyMat, proxyUniforms);
  reflectionScene.add(waterFloor.mesh);
  let lastSyncedSimTime = -1;
  let lastSyncedLevel = 0;
  let lastSyncedWaterY = -999;
  let lastSyncedSecCounts = { drawCalls: 0, triangles: 0 };
  let lastSyncedDynCounts = { drawCalls: 0, triangles: 0 };

  const ironGeo = decorateLowPolyProxyGeometry(buildIronBastionShadowProxyGeometry(), 0x5c6876);
  const ironMesh = new THREE.Mesh(ironGeo, proxyMat);
  ironMesh.visible = false;
  ironMesh.frustumCulled = false;
  ironMesh.matrixAutoUpdate = false;
  const ironTris = countGeoTriangles(ironGeo);

  const goliathGeo = decorateLowPolyProxyGeometry(buildGoliathShadowProxyGeometry(), 0x9b4b32);
  const goliathMesh = new THREE.Mesh(goliathGeo, proxyMat);
  goliathMesh.visible = false;
  goliathMesh.frustumCulled = false;
  goliathMesh.matrixAutoUpdate = false;
  const goliathTris = countGeoTriangles(goliathGeo);

  const boaGeo = decorateLowPolyProxyGeometry(buildBoaShadowProxyGeometry(), 0x3b8e4c);
  const boaInst = new THREE.InstancedMesh(boaGeo, proxyMat, MAX_BOA_REFL_SLOTS);
  boaInst.count = 0;
  boaInst.visible = false;
  boaInst.frustumCulled = false;
  const boaSegTris = countGeoTriangles(boaGeo);

  const enemyGeo = buildEnemyDartReflectionGeometry();
  const enemyInst = new THREE.InstancedMesh(enemyGeo, proxyMat, MAX_ENEMY_REFL_SLOTS);
  enemyInst.count = 0;
  enemyInst.visible = false;
  enemyInst.frustumCulled = false;
  const enemyTris = countGeoTriangles(enemyGeo);

  let arwingMesh = null;
  let arwingTris = 0;
  let pendingArwing = null;
  reflectionScene.add(ironMesh, goliathMesh, boaInst, enemyInst);

  const sectorRecords = new Map();
  let activeLevelAttached = 0;
  let activeSpec = resolveWaterReflectionSpec(settings, gpuProfile);
  let renderTarget = null;
  let blurMidRT = null;
  let blurFarTmpRT = null;
  let blurFarRT = null;
  let framesSinceRender = 0;
  let needsInitialRender = true;
  let deferredRenderFrames = 0;
  let lastWaterY = 0;

  const stats = {
    mode: activeSpec.mode,
    width: activeSpec.width,
    height: activeSpec.height,
    interval: activeSpec.interval,
    planarActive: false,
    lastDrawCalls: 0,
    lastTriangles: 0,
    lastPassMs: 0,
    vramKB: 0,
    debug: false,
  };

  function disposeRenderTargets() {
    if (renderTarget) renderTarget.dispose();
    if (blurMidRT) blurMidRT.dispose();
    if (blurFarTmpRT) blurFarTmpRT.dispose();
    if (blurFarRT) blurFarRT.dispose();
    renderTarget = null;
    blurMidRT = null;
    blurFarTmpRT = null;
    blurFarRT = null;
  }

  function bindRenderTargetUniforms() {
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMap.value = renderTarget ? renderTarget.texture : fallbackTex;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMidMap.value = blurMidRT ? blurMidRT.texture : fallbackTex;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflFarMap.value = blurFarRT ? blurFarRT.texture : fallbackTex;
  }

  function ensureRenderTarget(spec) {
    if (!spec.planar) {
      disposeRenderTargets();
      bindRenderTargetUniforms();
      SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 0.0;
      stats.planarActive = false;
      stats.lastDrawCalls = 0;
      stats.lastTriangles = 0;
      stats.lastPassMs = 0;
      stats.vramKB = 0;
      return;
    }
    if (renderTarget && renderTarget.width === spec.width && renderTarget.height === spec.height) {
      bindRenderTargetUniforms();
      SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel.value.set(1 / spec.width, 1 / spec.height);
      return;
    }
    disposeRenderTargets();
    const midW = Math.max(32, spec.width >> 1);
    const midH = Math.max(18, spec.height >> 1);
    const farW = Math.max(16, spec.width >> 2);
    const farH = Math.max(9, spec.height >> 2);
    renderTarget = createPlanarRenderTarget(spec.width, spec.height, true);
    blurMidRT = createPlanarRenderTarget(midW, midH, false);
    blurFarTmpRT = createPlanarRenderTarget(farW, farH, false);
    blurFarRT = createPlanarRenderTarget(farW, farH, false);
    bindRenderTargetUniforms();
    SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel.value.set(1 / spec.width, 1 / spec.height);
    const totalBytes = spec.width * spec.height * 6 + midW * midH * 4 + farW * farH * 8;
    stats.vramKB = Math.round(totalBytes / 1024);
    needsInitialRender = true;
  }

  function syncSettings(nextSettings) {
    activeSpec = resolveWaterReflectionSpec(nextSettings, gpuProfile);
    ensureRenderTarget(activeSpec);
    stats.mode = activeSpec.mode;
    stats.width = activeSpec.width;
    stats.height = activeSpec.height;
    stats.interval = activeSpec.interval;
    return activeSpec;
  }

  syncSettings(settings);

  function setDebug(enabled) {
    stats.debug = Boolean(enabled);
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.y = stats.debug ? 1.0 : 0.0;
  }

  function buildSectorRecord(rec) {
    if (!rec || rec.built) return;
    const rawBatches = rec.sceneryList?.shadowBatches || [];
    for (let i = 0; i < rawBatches.length; i++) {
      const src = rawBatches[i];
      const reflSource = src.reflectionTemplateGroup || src.templateGroup;
      const mergedGeo = buildMergedReflectionGeometry(reflSource, { skipMaterials: rec.skipMaterials });
      if (!mergedGeo) continue;
      const maxCount = Math.max(1, src.slots?.length || src.capacity || 1);
      const inst = new THREE.InstancedMesh(mergedGeo, proxyMat, maxCount);
      inst.count = 0;
      inst.visible = false;
      inst.frustumCulled = false;
      rec.batches.push({ inst, slots: src.slots || [], maxCount, triCount: countGeoTriangles(mergedGeo) });
    }
    for (let i = 0; i < rec.extraStaticMeshes.length; i++) {
      const entry = rec.extraStaticMeshes[i];
      const mergedGeo = buildMergedReflectionGeometry(entry.root, { skipMaterials: rec.skipMaterials });
      if (!mergedGeo) continue;
      const mesh = new THREE.Mesh(mergedGeo, proxyMat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.matrixAutoUpdate = false;
      rec.extras.push({
        mesh,
        root: entry.root,
        sourceVisibility: entry.sourceVisibility || entry.root,
        triCount: countGeoTriangles(mergedGeo),
      });
    }
    rec.built = true;
  }

  function registerSectorProxies({ level, sceneryList, extraStaticMeshes = [], skipMaterials = null }) {
    const rec = { level, sceneryList, extraStaticMeshes, skipMaterials, built: false, batches: [], extras: [] };
    sectorRecords.set(level, rec);
    if (activeLevelAttached === level) activeLevelAttached = 0;
    needsInitialRender = true;
    return { batches: (sceneryList?.shadowBatches || []).length, extras: extraStaticMeshes.length };
  }

  function ensureArwingBuilt() {
    if (arwingMesh || !pendingArwing?.rollSpinPivot) return;
    const geo = buildMergedReflectionGeometry(pendingArwing.rollSpinPivot, { defaultColor: 0xd8e2ec });
    if (!geo) return;
    arwingMesh = new THREE.Mesh(geo, proxyMat);
    arwingMesh.visible = false;
    arwingMesh.frustumCulled = false;
    arwingMesh.matrixAutoUpdate = false;
    arwingTris = countGeoTriangles(geo);
    reflectionScene.add(arwingMesh);
  }

  function registerArwingProxy(arwing) {
    if (!arwing?.rollSpinPivot) return false;
    if (arwingMesh) {
      reflectionScene.remove(arwingMesh);
      arwingMesh.geometry.dispose();
      arwingMesh = null;
      arwingTris = 0;
    }
    pendingArwing = arwing;
    needsInitialRender = true;
    return true;
  }

  function attachSectorToScene(level) {
    if (activeLevelAttached === level) return;
    const prev = sectorRecords.get(activeLevelAttached);
    if (prev?.built) {
      for (let i = 0; i < prev.batches.length; i++) reflectionScene.remove(prev.batches[i].inst);
      for (let i = 0; i < prev.extras.length; i++) reflectionScene.remove(prev.extras[i].mesh);
    }
    const next = sectorRecords.get(level);
    if (next) {
      buildSectorRecord(next);
      for (let i = 0; i < next.batches.length; i++) reflectionScene.add(next.batches[i].inst);
      for (let i = 0; i < next.extras.length; i++) reflectionScene.add(next.extras[i].mesh);
    }
    activeLevelAttached = level;
    needsInitialRender = true;
  }

  function syncArwingProxy(arwing, matrixFrameId) {
    if (!arwingMesh) return false;
    const showArwing = Boolean(arwing?.shipRoot?.visible);
    arwingMesh.visible = showArwing;
    if (!showArwing) return false;
    if (!(matrixFrameId > 0 && arwing.shipRoot?.userData?._matrixFrameId === matrixFrameId)) {
      arwing.rollSpinPivot.updateMatrixWorld(true);
    }
    arwingMesh.matrix.copy(arwing.rollSpinPivot.matrixWorld);
    arwingMesh.matrixWorld.copy(arwing.rollSpinPivot.matrixWorld);
    return true;
  }

  function syncDynamicProxies({ level, arwing, arenas, boss, canyonBoss, boaBoss, waterY, matrixFrameId = 0 }) {
    let drawCalls = reflSkyMesh ? 1 : 0;
    let triangles = reflSkyMesh ? 320 : 0;

    ensureArwingBuilt();
    if (syncArwingProxy(arwing, matrixFrameId)) {
      drawCalls++;
      triangles += arwingTris;
    }

    ironMesh.visible = false;
    goliathMesh.visible = false;
    boaInst.visible = false;

    if (level === 1 && boss?.root?.visible && boss?.carrierHull) {
      boss.carrierHull.updateWorldMatrix(true, false, true);
      ironMesh.matrix.copy(boss.carrierHull.matrixWorld);
      ironMesh.matrixWorld.copy(boss.carrierHull.matrixWorld);
      ironMesh.visible = true;
      drawCalls++;
      triangles += ironTris;
    } else if (level === 2 && canyonBoss?.root?.visible && canyonBoss?.hullRig) {
      canyonBoss.hullRig.updateWorldMatrix(true, false, true);
      goliathMesh.matrix.copy(canyonBoss.hullRig.matrixWorld);
      goliathMesh.matrixWorld.copy(canyonBoss.hullRig.matrixWorld);
      goliathMesh.visible = true;
      drawCalls++;
      triangles += goliathTris;
    } else if (level === 3 && boaBoss?.root?.visible) {
      const nBoa = syncBoaReflInstances(boaBoss, boaInst, waterY);
      if (nBoa > 0) {
        drawCalls++;
        triangles += nBoa * boaSegTris;
      }
    }

    const nEnemies = syncEnemyReflInstances(arenas, enemyInst, waterY);
    if (nEnemies > 0) {
      drawCalls++;
      triangles += nEnemies * enemyTris;
    }
    return { drawCalls, triangles };
  }

  function syncSectorProxies(rec, state) {
    let drawCalls = 0;
    let triangles = 0;
    if (!rec) return { drawCalls, triangles };
    const phase = state?.fsm?.activePhase ?? 1;
    const scrolling = Boolean(state?.bossApproachActive);
    const thirdCam = Boolean(state?.debugThirdCamActive);
    for (let i = 0; i < rec.batches.length; i++) {
      const n = syncSectorBatchInstances(rec.batches[i], phase, scrolling, thirdCam);
      if (n > 0) {
        drawCalls++;
        triangles += n * rec.batches[i].triCount;
      }
    }
    for (let i = 0; i < rec.extras.length; i++) {
      const ex = rec.extras[i];
      const vis = Boolean(ex.sourceVisibility?.visible);
      ex.mesh.visible = vis;
      if (vis) {
        ex.root.updateMatrixWorld(true);
        ex.mesh.matrix.copy(ex.root.matrixWorld);
        ex.mesh.matrixWorld.copy(ex.root.matrixWorld);
        drawCalls++;
        triangles += ex.triCount;
      }
    }
    return { drawCalls, triangles };
  }

  function runBlurPyramid() {
    if (!blurMidRT || !blurFarTmpRT || !blurFarRT) return;
    const bu = blurPass.blurUniforms;
    // Pass 1: Sharp (W x H) -> Mid (W/2 x H/2), height-aware anisotropic Kawase (2x vertical bias)
    bu.uBlurSrc.value = renderTarget.texture;
    bu.uBlurAxis.value.set(1.25 / renderTarget.width, 2.5 / renderTarget.height);
    bu.uBlurCross.value = 1.0;
    renderer.setRenderTarget?.(blurMidRT);
    renderer.render?.(blurPass.blurScene, blurPass.blurCam);

    // Pass 2: Mid (W/2 x H/2) -> FarTmp (W/4 x H/4), separable 9-tap horizontal Gaussian
    bu.uBlurSrc.value = blurMidRT.texture;
    bu.uBlurAxis.value.set(1.35 / blurMidRT.width, 0.0);
    bu.uBlurCross.value = 0.0;
    renderer.setRenderTarget?.(blurFarTmpRT);
    renderer.render?.(blurPass.blurScene, blurPass.blurCam);

    // Pass 3: FarTmp (W/4 x H/4) -> Far (W/4 x H/4), separable 9-tap vertical Gaussian (wide water stretch)
    bu.uBlurSrc.value = blurFarTmpRT.texture;
    bu.uBlurAxis.value.set(0.0, 1.55 / blurFarTmpRT.height);
    bu.uBlurCross.value = 0.0;
    renderer.setRenderTarget?.(blurFarRT);
    renderer.render?.(blurPass.blurScene, blurPass.blurCam);
  }

  function renderPlanarPass({
    camera,
    state,
    arwing,
    arenas,
    boss,
    canyonBoss,
    boaBoss,
    sunLight,
    hemiLight,
    waterY,
    matrixFrameId = 0,
  }) {
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const level = state?.level || 1;
    attachSectorToScene(level);

    if (!computePlanarReflectionCamera(camera, reflCamera, waterY, matrixFrameId)) {
      SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 0.0;
      stats.planarActive = false;
      stats.lastDrawCalls = 0;
      stats.lastTriangles = 0;
      stats.lastPassMs = 0;
      return;
    }

    proxyUniforms.uWaterY.value = waterY;
    if (sunLight?.color) proxyUniforms.uSunColor.value.copy(sunLight.color);
    if (hemiLight?.color) proxyUniforms.uHemiSky.value.copy(hemiLight.color);
    if (hemiLight?.groundColor) proxyUniforms.uHemiGnd.value.copy(hemiLight.groundColor);
    if (reflSkyMesh) {
      reflSkyMesh.position.set(reflCamera.position.x, waterY, reflCamera.position.z);
      reflSkyMesh.updateMatrixWorld(true);
    }

    const secCounts = syncSectorProxies(sectorRecords.get(level), state);
    const dynCounts = syncDynamicProxies({
      level,
      arwing,
      arenas,
      boss,
      canyonBoss,
      boaBoss,
      waterY,
      matrixFrameId,
    });
    lastSyncedSimTime = state?.simTime ?? -1;
    lastSyncedLevel = level;
    lastSyncedWaterY = waterY;
    lastSyncedSecCounts = secCounts;
    lastSyncedDynCounts = dynCounts;
    waterFloor.mesh.visible = false;

    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = true;
    renderer.setRenderTarget?.(renderTarget);
    renderer.clear?.(true, true, false);
    renderer.render?.(reflectionScene, reflCamera);
    runBlurPyramid();
    renderer.setRenderTarget?.(prevTarget);
    renderer.autoClear = prevAutoClear;

    SHARED_WATER_REFL_UNIFORMS.uWaterReflMatrix.value.multiplyMatrices(
      reflCamera.projectionMatrix,
      reflCamera.matrixWorldInverse
    );
    SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 1.0;

    stats.planarActive = true;
    stats.lastDrawCalls = secCounts.drawCalls + dynCounts.drawCalls + 3;
    stats.lastTriangles = secCounts.triangles + dynCounts.triangles + 6;
    stats.lastPassMs = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    needsInitialRender = false;
  }

  function update({
    camera,
    state,
    arwing = null,
    arenas = null,
    boss = null,
    canyonBoss = null,
    boaBoss = null,
    sunLight = null,
    hemiLight = null,
    forceRender = false,
    matrixFrameId = 0,
  }) {
    const waterY = (state?.plateauY || 0) >= 7 ? 14.0 : 0.0;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.x = waterY;
    if (waterY !== lastWaterY) {
      lastWaterY = waterY;
      needsInitialRender = true;
    }

    if (!activeSpec.planar || !renderTarget || !camera) {
      SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 0.0;
      stats.planarActive = false;
      stats.lastDrawCalls = 0;
      stats.lastTriangles = 0;
      stats.lastPassMs = 0;
      return;
    }

    if (deferredRenderFrames > 0 && !forceRender) {
      deferredRenderFrames--;
      SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 0.0;
      stats.planarActive = false;
      stats.lastDrawCalls = 0;
      stats.lastTriangles = 0;
      stats.lastPassMs = 0;
      return;
    }
    if (forceRender) deferredRenderFrames = 0;

    const photoActive = Boolean(getStateCaps(state?.fsm?.current).simFrozen);
    const shouldRender =
      forceRender ||
      needsInitialRender ||
      photoActive ||
      activeSpec.interval <= 1 ||
      framesSinceRender + 1 >= activeSpec.interval;
    if (!shouldRender) {
      framesSinceRender++;
      stats.lastDrawCalls = 0;
      stats.lastPassMs = 0;
      return;
    }
    framesSinceRender = 0;
    renderPlanarPass({
      camera,
      state,
      arwing,
      arenas,
      boss,
      canyonBoss,
      boaBoss,
      sunLight,
      hemiLight,
      waterY,
      matrixFrameId,
    });
  }

  function syncExternalProxyData({
    level,
    state,
    arwing,
    arenas,
    boss,
    canyonBoss,
    boaBoss,
    sunLight,
    hemiLight,
    waterY,
    matrixFrameId = 0,
  }) {
    const simTime = state?.simTime ?? -1;
    const fresh =
      simTime >= 0 && simTime === lastSyncedSimTime && level === lastSyncedLevel && waterY === lastSyncedWaterY;
    if (fresh) return { secCounts: lastSyncedSecCounts, dynCounts: lastSyncedDynCounts };

    proxyUniforms.uWaterY.value = waterY;
    if (sunLight?.color) proxyUniforms.uSunColor.value.copy(sunLight.color);
    if (hemiLight?.color) proxyUniforms.uHemiSky.value.copy(hemiLight.color);
    if (hemiLight?.groundColor) proxyUniforms.uHemiGnd.value.copy(hemiLight.groundColor);
    const secCounts = syncSectorProxies(sectorRecords.get(level), state);
    const dynCounts = syncDynamicProxies({
      level,
      arwing,
      arenas,
      boss,
      canyonBoss,
      boaBoss,
      waterY,
      matrixFrameId,
    });
    lastSyncedSimTime = simTime;
    lastSyncedLevel = level;
    lastSyncedWaterY = waterY;
    lastSyncedSecCounts = secCounts;
    lastSyncedDynCounts = dynCounts;
    return { secCounts, dynCounts };
  }

  function prepareExternalProxyScene({
    state,
    arwing = null,
    arenas = null,
    boss = null,
    canyonBoss = null,
    boaBoss = null,
    sunLight = null,
    hemiLight = null,
    waterY = 0,
    includeArwing = false,
    showWaterFloor = true,
    centerPos = null,
  }) {
    const level = state?.level || 1;
    attachSectorToScene(level);
    const { secCounts, dynCounts } = syncExternalProxyData({
      level,
      state,
      arwing,
      arenas,
      boss,
      canyonBoss,
      boaBoss,
      sunLight,
      hemiLight,
      waterY,
    });

    const prevArwingVis = Boolean(arwingMesh?.visible);
    if (arwingMesh) arwingMesh.visible = Boolean(includeArwing && arwing?.shipRoot?.visible);

    const cx = centerPos?.x || 0;
    const cz = centerPos?.z || 0;
    if (reflSkyMesh) {
      reflSkyMesh.position.set(cx, waterY, cz);
      reflSkyMesh.updateMatrixWorld(true);
    }
    waterFloor.mesh.visible = Boolean(showWaterFloor);
    if (showWaterFloor) {
      waterFloor.mesh.position.set(cx, waterY, cz);
      waterFloor.mesh.updateMatrixWorld(true);
    }

    const hidArwing = prevArwingVis && !arwingMesh?.visible;
    const floorDc = showWaterFloor ? 1 : 0;
    const floorTri = showWaterFloor ? 2 : 0;

    return {
      scene: reflectionScene,
      drawCalls: Math.max(0, secCounts.drawCalls + dynCounts.drawCalls - (hidArwing ? 1 : 0) + floorDc),
      triangles: Math.max(0, secCounts.triangles + dynCounts.triangles - (hidArwing ? arwingTris : 0) + floorTri),
      restore() {
        waterFloor.mesh.visible = false;
        if (arwingMesh) arwingMesh.visible = prevArwingVis;
      },
    };
  }

  function dispose() {
    disposeRenderTargets();
    bindRenderTargetUniforms();
    fallbackTex.dispose();
    proxyMat.dispose();
    waterFloor.geo.dispose();
    waterFloor.mat.dispose();
    blurPass.blurGeo.dispose();
    blurPass.blurMat.dispose();
    reflSkyMesh?.geometry?.dispose?.();
    ironGeo.dispose();
    goliathGeo.dispose();
    boaGeo.dispose();
    enemyGeo.dispose();
    arwingMesh?.geometry?.dispose?.();
    for (const rec of sectorRecords.values()) {
      for (let i = 0; i < rec.batches.length; i++) rec.batches[i].inst.geometry.dispose();
      for (let i = 0; i < rec.extras.length; i++) rec.extras[i].mesh.geometry.dispose();
    }
    sectorRecords.clear();
  }

  function setDeferredRender(frames = 0) {
    deferredRenderFrames = Math.max(0, Number.parseInt(frames, 10) || 0);
  }

  return {
    registerSectorProxies,
    registerArwingProxy,
    prepareExternalProxyScene,
    syncSettings,
    setDebug,
    setDeferredRender,
    update,
    dispose,
    compileTargets: [],
    getStats: () => ({ ...stats }),
    getRenderTargets: () => {
      if (!renderTarget) return [];
      const list = [{ name: 'water_planar_refl', rt: renderTarget, role: 'scene_3d' }];
      if (blurMidRT) list.push({ name: 'water_planar_refl_mid', rt: blurMidRT, role: 'postfx_2d' });
      if (blurFarTmpRT) list.push({ name: 'water_planar_refl_far_tmp', rt: blurFarTmpRT, role: 'postfx_2d' });
      if (blurFarRT) list.push({ name: 'water_planar_refl_far', rt: blurFarRT, role: 'postfx_2d' });
      return list;
    },
    getDebugState: () => ({ reflectionScene, reflCamera, renderTarget, blurMidRT, blurFarRT }),
  };
}
