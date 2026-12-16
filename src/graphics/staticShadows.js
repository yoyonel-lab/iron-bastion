import * as THREE from 'three';
import { SUN_DIR, clamp, lerp } from '../core/math.js';
import { CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { ARENA_CLEAR_HALF_X } from '../core/bossApproach.js';
import { isCoarsePointer } from '../core/device.js';
import { computeMinAreaObb2D, rotateLightBasis } from '../core/shadowFrustumObb.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { createBossShadowPass } from './bossShadows.js';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';
import {
  SHARED_WATER_SHADOW_UNIFORMS,
  buildWaterSoftShadowFragPars,
  createWaterSoftShadowManager,
} from './waterSoftShadows.js';

export const CORRIDOR_SHADOW_MIN_Z = CORRIDOR_BOUNDS.minZ;
export const CORRIDOR_SHADOW_MAX_Z = CORRIDOR_BOUNDS.maxZ;
export const CORRIDOR_SHADOW_SPAN = CORRIDOR_BOUNDS.spanZ;
const S3_PLATEAU_Y = CORRIDOR_BOUNDS.plateauY;
const S3_PLATEAU_MID_Y = S3_PLATEAU_Y * 0.5;
const LOWER_BASIN_BUCKET_SIZE = 6;
const LOWER_BASIN_ALL_BUCKET = 99;
const CLEARED_BUCKET_SIZE = 8;
export const STATIC_SHADOW_SPEC = Object.freeze({
  elevationDeg: 18,
  defaultStrength: 0.72,
  backfaceCutoffNdl: -0.28,
  distFadeStartM: 225,
  distFadeEndM: 295,
  pcfLodDistM: 125,
  minStrengthEps: 0.001,
});
const GHOST_OVERHANG_Z = 100;
const SHADOW_ELEVATION_RAD = (STATIC_SHADOW_SPEC.elevationDeg * Math.PI) / 180;
const RIGHT_OUTER_SKIP_X = 48;
const _tmpVec = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
export const HERO_FOCUS_KINDS = new Set(['oilrig', 'bastion', 'bridge', 'carbet', 'junglearch']);
const HERO_HYSTERESIS_MUL = 1.15;
const HERO_SHADOW_MARGIN_M = 12;
const HERO_MAX_DIST_M = 200;
const _sstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export function scoreHeroFocusCandidate({
  sx,
  sy = 0,
  sz,
  radius,
  camX,
  camY,
  camZ,
  fx,
  fy,
  fz,
  tanHalfH,
  isPrev,
}) {
  const r = Math.max(4, radius || 10);
  const shadowR = r + HERO_SHADOW_MARGIN_M;
  const [dx, dy, dz] = [sx - camX, sy - camY, sz - camZ];
  const fwd = dx * fx + dy * fy + dz * fz;
  if (fwd < -shadowR) return null;
  const dist = Math.hypot(dx, dy, dz);
  if (dist >= HERO_MAX_DIST_M) return null;
  const lat = Math.sqrt(Math.max(0, dist * dist - fwd * fwd));
  const coneR = Math.max(1, fwd) * tanHalfH + shadowR;
  const inFront = _sstep(-shadowR, r * 0.35, fwd);
  const inCone = 1 - _sstep(coneR * 0.75, coneR * 1.15, lat);
  const frustumWeight = inFront * inCone;
  if (frustumWeight <= 0.005) return null;
  const footprint = r / Math.max(dist, r * 0.75);
  const rawScore = footprint * frustumWeight;
  return {
    score: isPrev ? rawScore * HERO_HYSTERESIS_MUL : rawScore,
    rawScore,
    footprint,
    frustumWeight,
    dist,
  };
}
const [_tmpMat4, _ghostMat4] = [new THREE.Matrix4(), new THREE.Matrix4()];
const _zeroMat4 = new THREE.Matrix4().makeScale(0, 0, 0);

export function evalDirectSunVisibility(shadowFactor, strength = STATIC_SHADOW_SPEC.defaultStrength) {
  if (!Number.isFinite(strength) || strength <= STATIC_SHADOW_SPEC.minStrengthEps) return 1.0;
  const s = clamp(strength, 0, 1);
  return clamp(((Number.isFinite(shadowFactor) ? shadowFactor : 1.0) - (1.0 - s)) / s, 0.0, 1.0);
}
export function computeShadowSunDirection(sunDir = SUN_DIR, elevationRad = SHADOW_ELEVATION_RAD) {
  const h = Math.hypot(sunDir.x, sunDir.z) || 1;
  const [c, s] = [Math.cos(elevationRad), Math.sin(elevationRad)];
  return new THREE.Vector3((sunDir.x / h) * c, s, (sunDir.z / h) * c).normalize();
}
const _v2 = (x, y) => ({ value: new THREE.Vector2(x, y) });
const _v4 = (x, y, z, w) => ({ value: new THREE.Vector4(x, y, z, w) });
export const SHARED_STATIC_SHADOW_UNIFORMS = {
  uStaticShadowMap: { value: null },
  uStaticShadowMatrix: { value: new THREE.Matrix4() },
  uStaticShadowTexelSize: _v2(1 / 1024, 1 / 2048),
  uStaticShadowScrollZ: { value: 0 },
  uStaticShadowParams: _v4(0, 0, 1, 0),
  uStaticShadowBias: _v2(0.26, 0.00085),
  uStaticShadowSunDir: { value: computeShadowSunDirection() },
  uBossShadowMap: { value: null },
  uBossShadowMatrix: { value: new THREE.Matrix4() },
  uBossShadowTexelSize: _v2(1 / 512, 1 / 512),
  uBossShadowParams: { value: new THREE.Vector3(0, 0.22, 0.0022) },
  uStaticShadowDebugOpt: _v4(0, 1, 0, 0),
};
const U = SHARED_STATIC_SHADOW_UNIFORMS;
export const bindStaticShadowUniforms = (uniforms) => Object.assign(uniforms, U, SHARED_WATER_SHADOW_UNIFORMS);

const _eps = STATIC_SHADOW_SPEC.minStrengthEps.toFixed(3);
// Requires GLSL ES 3.00 (Three.js auto-promotes built-in + ShaderMaterial; do NOT inject into RawShaderMaterial)
export const STATIC_SHADOW_FRAG_PARS = `
${ANALYTICAL_GRID_FRAG_PARS}
uniform sampler2DShadow uStaticShadowMap; uniform mat4 uStaticShadowMatrix; uniform vec2 uStaticShadowTexelSize;
uniform float uStaticShadowScrollZ; uniform vec4 uStaticShadowParams; uniform vec2 uStaticShadowBias;
uniform vec3 uStaticShadowSunDir; uniform sampler2DShadow uBossShadowMap; uniform mat4 uBossShadowMatrix;
uniform vec2 uBossShadowTexelSize; uniform vec3 uBossShadowParams; uniform vec4 uStaticShadowDebugOpt;
float _tapStaticShadowDepth(vec2 uv, float cmp) { return texture(uStaticShadowMap, vec3(uv, cmp)); }
float _tapBossShadowDepth(vec2 uv, float cmp) { return texture(uBossShadowMap, vec3(uv, cmp)); }
mat2 _shadowIgnRot(vec2 fc) { float a = 6.2831853 * fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715)))), s = sin(a), c = cos(a); return mat2(c, -s, s, c); }
float _sampleStaticShadowPCF(vec2 uv, float cmp, vec2 r, float pcf, mat2 rot) {
  if (pcf < 0.5) return _tapStaticShadowDepth(uv, cmp);
  if (pcf < 1.5) return 0.5 * (_tapStaticShadowDepth(uv + (rot * vec2(0.450, 0.120)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(-0.450, -0.120)) * r, cmp));
  return 0.25 * (_tapStaticShadowDepth(uv + (rot * vec2(0.354, 0.0)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(-0.452, 0.414)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(0.069, -0.788)) * r, cmp) + _tapStaticShadowDepth(uv + (rot * vec2(0.569, 0.742)) * r, cmp));
}
float _sampleBossShadowPCF(vec2 uv, float cmp, vec2 r, float pcf, mat2 rot) {
  if (pcf < 0.5) return _tapBossShadowDepth(uv, cmp);
  if (pcf < 1.5) return 0.5 * (_tapBossShadowDepth(uv + (rot * vec2(0.450, 0.120)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(-0.450, -0.120)) * r, cmp));
  return 0.25 * (_tapBossShadowDepth(uv + (rot * vec2(0.354, 0.0)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(-0.452, 0.414)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(0.069, -0.788)) * r, cmp) + _tapBossShadowDepth(uv + (rot * vec2(0.569, 0.742)) * r, cmp));
}
float evalDirectSunVisibility(float shadowFactor) { float s = clamp(uStaticShadowParams.x, 0.0, 1.0); return s <= ${_eps} ? 1.0 : clamp((shadowFactor - (1.0 - s)) / max(s, ${_eps}), 0.0, 1.0); }
float evalStaticShadowFactor(vec3 worldPos, vec3 worldNorm, float horizonDist) {
  float strength = uStaticShadowParams.x; if (strength <= ${_eps}) return 1.0;
  vec3 nW = normalize(worldNorm + vec3(0.0, 1e-5, 0.0)); float ndl = dot(nW, uStaticShadowSunDir);
  if (ndl <= ${STATIC_SHADOW_SPEC.backfaceCutoffNdl.toFixed(2)}) return 1.0;
  float distFade = uStaticShadowDebugOpt.z > 0.5 ? 1.0 : (1.0 - smoothstep(${STATIC_SHADOW_SPEC.distFadeStartM.toFixed(1)}, ${STATIC_SHADOW_SPEC.distFadeEndM.toFixed(1)}, horizonDist));
  if (distFade <= ${_eps}) return 1.0;
  float slopeFactor = 1.0 - clamp(ndl, 0.0, 1.0), rMul = max(0.15, uStaticShadowDebugOpt.y), effPcf = horizonDist > ${STATIC_SHADOW_SPEC.pcfLodDistM.toFixed(1)} ? 0.0 : uStaticShadowParams.z;
  mat2 rot = effPcf >= 0.5 ? _shadowIgnRot(gl_FragCoord.xy) : mat2(1.0); float factor = 1.0;
  vec3 sPos = worldPos + nW * (uStaticShadowBias.x * (1.0 - clamp(ndl, 0.0, 1.0) * 0.45));
  if (!(uStaticShadowParams.y > 0.5 && (worldPos.z < ${(CORRIDOR_SHADOW_MIN_Z - 4).toFixed(1)} || worldPos.z > ${(CORRIDOR_SHADOW_MAX_Z + 1).toFixed(1)}))) {
    float spanFade = uStaticShadowParams.y > 0.5 ? (1.0 - smoothstep(${(CORRIDOR_SHADOW_MAX_Z - 1.5).toFixed(1)}, ${(CORRIDOR_SHADOW_MAX_Z + 1).toFixed(1)}, worldPos.z)) * smoothstep(${(CORRIDOR_SHADOW_MIN_Z - 4).toFixed(1)}, ${CORRIDOR_SHADOW_MIN_Z.toFixed(1)}, worldPos.z) : 1.0;
    if (uStaticShadowParams.y > 0.5) sPos.z = mod(sPos.z - uStaticShadowScrollZ + ${(-CORRIDOR_SHADOW_MIN_Z).toFixed(1)}, ${CORRIDOR_SHADOW_SPAN.toFixed(1)}) - ${(-CORRIDOR_SHADOW_MIN_Z).toFixed(1)};
    vec4 cp = uStaticShadowMatrix * vec4(sPos, 1.0); vec3 proj = cp.xyz / cp.w * 0.5 + 0.5;
    if (proj.x > 0.0 && proj.x < 1.0 && proj.y > 0.0 && proj.y < 1.0 && proj.z > 0.0 && proj.z < 1.0) {
      float lit = _sampleStaticShadowPCF(proj.xy, proj.z - uStaticShadowBias.y * (1.0 + slopeFactor * 2.2), uStaticShadowTexelSize * (2.35 * rMul), effPcf, rot);
      float edge = smoothstep(0.0, 0.035, proj.x) * smoothstep(0.0, 0.035, 1.0 - proj.x) * smoothstep(0.0, 0.025, proj.y) * smoothstep(0.0, 0.025, 1.0 - proj.y);
      factor = mix(1.0, lit, clamp(strength * edge * distFade * spanFade, 0.0, 1.0));
    }
  }
  float bMode = uBossShadowParams.x;
  if (bMode < -0.001 || (bMode > 0.001 && factor > 1.0 - strength + 0.02)) {
    vec4 bClip = uBossShadowMatrix * vec4(worldPos + nW * (uBossShadowParams.y * (1.0 - clamp(ndl, 0.0, 1.0) * 0.45)), 1.0);
    vec3 bp = bClip.xyz / bClip.w * 0.5 + 0.5;
    if (bp.x > 0.0 && bp.x < 1.0 && bp.y > 0.0 && bp.y < 1.0 && bp.z > 0.0 && bp.z < 1.0) {
      float bRad = bMode < -0.001 ? 1.65 : 2.55;
      float bLit = _sampleBossShadowPCF(bp.xy, bp.z - uBossShadowParams.z * (1.0 + slopeFactor * 2.2), uBossShadowTexelSize * (bRad * rMul), effPcf, rot);
      float bEdge = smoothstep(0.0, 0.05, bp.x) * smoothstep(0.0, 0.05, 1.0 - bp.x) * smoothstep(0.0, 0.05, bp.y) * smoothstep(0.0, 0.05, 1.0 - bp.y);
      // Hero Focus (bMode < 0) bakes the FULL shadowScene (incl. neighbor Sea Stacks with 70-105m sun headroom),
      // so mix() replaces 15.6cm corridor texel bloat with crisp 5.9cm edges; Boss (bMode > 0) renders only the
      // Boss proxy and must combine additively via min() to preserve static corridor shadows.
      if (bMode < -0.001) {
        float bFac = mix(1.0, bLit, clamp(strength * distFade, 0.0, 1.0));
        factor = mix(factor, bFac, clamp((-bMode) * bEdge, 0.0, 1.0));
      } else {
        factor = min(factor, mix(1.0, bLit, clamp(strength * bMode * bEdge * distFade, 0.0, 1.0)));
      }
    }
  }
  return factor;
}
vec3 evalStaticShadowDebugColor(vec3 worldPos, float sf) {
  if (uStaticShadowDebugOpt.x < 0.5) return vec3(sf);
  bool useBoss = uStaticShadowDebugOpt.x > 1.5; vec2 ts = useBoss ? uBossShadowTexelSize : uStaticShadowTexelSize;
  vec4 cc = (useBoss ? uBossShadowMatrix : uStaticShadowMatrix) * vec4(worldPos, 1.0);
  vec2 tcD = evalGridDeriv((cc.xy / max(abs(cc.w), 1e-5) * 0.5 + 0.5) / max(ts, vec2(1e-5)));
  vec3 sPos = worldPos; bool nearWrap = false;
  if (!useBoss && uStaticShadowParams.y > 0.5) {
    if (sPos.z < -314.0 || sPos.z > 46.0) return vec3(0.72, 0.14, 0.18) * (0.55 + 0.45 * sf);
    float rawZ = mod(sPos.z - uStaticShadowScrollZ + 310.0, 355.0) - 310.0; nearWrap = (rawZ < -307.5 || rawZ > 42.5); sPos.z = rawZ;
  }
  vec4 cp = (useBoss ? uBossShadowMatrix : uStaticShadowMatrix) * vec4(sPos, 1.0); vec3 proj = cp.xyz / cp.w * 0.5 + 0.5;
  if (proj.x <= 0.0 || proj.x >= 1.0 || proj.y <= 0.0 || proj.y >= 1.0 || proj.z <= 0.0 || proj.z >= 1.0) return vec3(0.72, 0.14, 0.18) * (0.55 + 0.45 * sf);
  vec2 tc = proj.xy / max(ts, vec2(1e-5)); float ck = evalAnalyticalChecker(tc, tcD), bd = evalPristineGrid(tc, tcD, 0.16);
  vec3 col = mix(mix(mix(vec3(0.14, 0.22, 0.62), vec3(0.24, 0.34, 0.82), ck), mix(vec3(0.18, 0.78, 0.46), vec3(0.32, 0.92, 0.62), ck), smoothstep(0.35, 0.92, sf)), vec3(0.05, 0.08, 0.14), bd * 0.48);
  return nearWrap ? mix(col, vec3(1.0, 0.88, 0.15), 0.72) : col;
}
vec3 evalWaterRoleDebugColor(vec3 baseCol, float sf) {
  return uStaticShadowDebugOpt.w < 0.5 ? baseCol : (uStaticShadowDebugOpt.w > 1.5 && uStaticShadowDebugOpt.w < 2.5 ? vec3(0.08, 0.12, 0.18) * (0.65 + 0.35 * sf) : vec3(0.02, 0.72, 0.84) * (0.45 + 0.55 * sf));
}
${buildWaterSoftShadowFragPars(STATIC_SHADOW_SPEC)}`;

const mkSpec = (enabled, width, height, depth24, pcf, mode, bossMapSize) => ({
  enabled,
  width,
  height,
  depth24,
  pcf,
  mode,
  bossMapSize,
});
export function resolveStaticShadowSpec(settings, win = globalThis.window) {
  const mode = Number.parseInt(settings?.staticShadowMode ?? 2, 10);
  if (mode <= 0) return mkSpec(false, 512, 1024, false, 0, 0, 0);
  const preset = settings?.preset || 'HIGH';
  if (mode === 1 || preset === 'MOBILE' || preset === 'PERFORMANCE')
    return mkSpec(true, 512, 1024, false, 0, 1, 256);
  if (preset === 'BALANCED') return mkSpec(true, 512, 2048, false, 1, 2, 256);
  const mobile = isCoarsePointer(win);
  if (mobile && preset === 'HIGH') return mkSpec(true, 1024, 2048, false, 1, 2, 256);
  return mkSpec(true, 1024, 2048, !mobile, 2, 2, 512);
}
export function buildCorridorLightBasis(shadowSunDir = U.uStaticShadowSunDir.value) {
  const zBack = shadowSunDir.clone().normalize();
  const vUp = new THREE.Vector3(-zBack.z * zBack.x, -zBack.z * zBack.y, 1 - zBack.z * zBack.z);
  if (vUp.lengthSq() < 1e-4) vUp.set(0, 1, 0);
  else vUp.normalize();
  return { uRight: new THREE.Vector3().crossVectors(vUp, zBack).normalize(), vUp, zBack };
}
export const wrapCorridorZ = (z) =>
  ((((z - CORRIDOR_SHADOW_MIN_Z) % CORRIDOR_SHADOW_SPAN) + CORRIDOR_SHADOW_SPAN) % CORRIDOR_SHADOW_SPAN) +
  CORRIDOR_SHADOW_MIN_Z;
const projectAxis = (a, b) => {
  const c = (a.x * (b.minX + b.maxX) + a.y * (b.minY + b.maxY) + a.z * (b.minZ + b.maxZ)) * 0.5;
  const r =
    (Math.abs(a.x) * (b.maxX - b.minX) + Math.abs(a.y) * (b.maxY - b.minY) + Math.abs(a.z) * (b.maxZ - b.minZ)) *
    0.5;
  return [c - r, c + r];
};
function applyOrthoFit(cam, b, uMid, vMid, spanU, spanV, mapW, mapH, camZ, far) {
  const [texelU, texelV] = [spanU / Math.max(1, mapW), spanV / Math.max(1, mapH)];
  cam.position.set(0, 0, 0).addScaledVector(b.uRight, Math.floor(uMid / texelU) * texelU);
  cam.position.addScaledVector(b.vUp, Math.floor(vMid / texelV) * texelV).addScaledVector(b.zBack, camZ);
  cam.quaternion.setFromRotationMatrix(_tmpMat4.makeBasis(b.uRight, b.vUp, b.zBack));
  Object.assign(cam, { left: -spanU * 0.5, right: spanU * 0.5, top: spanV * 0.5, bottom: -spanV * 0.5 });
  cam.near = 1;
  cam.far = far;
  cam.updateMatrixWorld(true);
  cam.updateProjectionMatrix();
  return { texelU, texelV };
}
function pushBoxCorners(box, b, uvPts, zBnd) {
  const { min, max } = box;
  if (max.y > zBnd[2]) zBnd[2] = max.y;
  for (let m = 0; m < 8; m++) {
    const [x, y, z] = [m & 1 ? max.x : min.x, m & 2 ? max.y : min.y, m & 4 ? max.z : min.z];
    uvPts.push({
      u: x * b.uRight.x + y * b.uRight.y + z * b.uRight.z,
      v: x * b.vUp.x + y * b.vUp.y + z * b.vUp.z,
    });
    const lz = x * b.zBack.x + y * b.zBack.y + z * b.zBack.z;
    if (lz < zBnd[0]) zBnd[0] = lz;
    if (lz > zBnd[1]) zBnd[1] = lz;
  }
}
export function fitOrientedArenaOrthoCamera(
  camera,
  basis,
  worldBoxes,
  { mapWidth = 1024, mapHeight = 2048, floorY = 0 } = {}
) {
  const [uvPts, zBnd] = [[], [Infinity, -Infinity, floorY + 4]];
  for (const box of worldBoxes) pushBoxCorners(box, basis, uvPts, zBnd);
  const obb = computeMinAreaObb2D(uvPts, mapWidth / Math.max(1, mapHeight));
  const [spanU, spanV, camZ] = [obb.spanU + 4, obb.spanV + 4, zBnd[1] + 4];
  const rb = rotateLightBasis(basis, obb.angle);
  const rayDrop = Math.max(4, zBnd[2] - floorY) / Math.max(0.25, basis.zBack.y);
  const [uM, vM, far] = [
    (obb.uMin + obb.uMax) * 0.5,
    (obb.vMin + obb.vMax) * 0.5,
    Math.max(24, camZ - (zBnd[0] - rayDrop - 4)),
  ];
  const { texelU, texelV } = applyOrthoFit(camera, rb, uM, vM, spanU, spanV, mapWidth, mapHeight, camZ, far);
  const obbEfficiency = obb.obbArea / Math.max(1e-4, obb.axisAlignedArea);
  return { texelU, texelV, spanU, spanV, obbAngleDeg: (obb.angle * 180) / Math.PI, obbEfficiency };
}
export function fitCorridorOrthoCamera(camera, basis, b) {
  const { casterPadSun = 6, receiverPadFar = 6, mapWidth = 512, mapHeight = 2048 } = b;
  const [[uMin, uMax], [vMin, vMax], [zMin, zMax]] = [
    projectAxis(basis.uRight, b),
    projectAxis(basis.vUp, b),
    projectAxis(basis.zBack, b),
  ];
  const [spanU, spanV, camZ] = [uMax - uMin + 8, vMax - vMin + 8, zMax + casterPadSun];
  const [uM, vM, far] = [(uMin + uMax) * 0.5, (vMin + vMax) * 0.5, Math.max(20, camZ - (zMin - receiverPadFar))];
  const { texelU, texelV } = applyOrthoFit(camera, basis, uM, vM, spanU, spanV, mapWidth, mapHeight, camZ, far);
  return { spanU, spanV, texelU, texelV, far: camera.far };
}
export function buildMergedShadowGeometry(root, { skipMaterials = null } = {}) {
  if (!root) return null;
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const entries = [];
  let [vTot, iTot] = [0, 0];
  root.traverse((o) => {
    if (!isOpaqueCasterMaterial(o, skipMaterials)) return;
    const { position: pos } = o.geometry.attributes;
    const idx = o.geometry.index;
    entries.push({ pos, idx, relMat: new THREE.Matrix4().multiplyMatrices(invRoot, o.matrixWorld) });
    vTot += pos.count;
    iTot += idx ? idx.count : pos.count;
  });
  if (!vTot) return null;
  const positions = new Float32Array(vTot * 3);
  const indices = vTot > 65535 ? new Uint32Array(iTot) : new Uint16Array(iTot);
  let [vOff, iOff] = [0, 0];
  for (const { pos, idx, relMat } of entries) {
    for (let i = 0; i < pos.count; i++) {
      _tmpVec.fromBufferAttribute(pos, i).applyMatrix4(relMat);
      positions.set([_tmpVec.x, _tmpVec.y, _tmpVec.z], (vOff + i) * 3);
    }
    const n = idx ? idx.count : pos.count;
    for (let i = 0; i < n; i++) indices[iOff++] = (idx ? idx.getX(i) : i) + vOff;
    vOff += pos.count;
  }
  const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingSphere();
  return geo;
}
const createDepthMat = () => {
  const vs = `void main() { vec4 wp = vec4(position, 1.0);
#ifdef USE_INSTANCING
wp = instanceMatrix * wp;
#endif
gl_Position = projectionMatrix * viewMatrix * (modelMatrix * wp); gl_Position.z = max(gl_Position.z, -gl_Position.w); }`;
  const opts = {
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
    polygonOffset: true,
  };
  opts.polygonOffsetFactor = 1.8;
  opts.polygonOffsetUnits = 2.5;
  opts.vertexShader = vs;
  opts.fragmentShader = 'void main() {}';
  return Object.assign(new THREE.ShaderMaterial(opts), {
    customProgramCacheKey: () => 'static-shadow-depth-v2-clamp',
  });
};
const _clearDepthOne = new Float32Array([1.0]);
function makeShadowDepthTexture(w, h, depth24) {
  const depthTexture = new THREE.DepthTexture(w, h);
  Object.assign(depthTexture, {
    type: depth24 ? THREE.UnsignedIntType : THREE.UnsignedShortType,
    format: THREE.DepthFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    compareFunction: THREE.LessEqualCompare,
    generateMipmaps: false,
  });
  return depthTexture;
}
function clearActiveFboDepth(gl) {
  const prevScissor = gl.isEnabled(gl.SCISSOR_TEST);
  const prevDepthMask = gl.getParameter(gl.DEPTH_WRITEMASK);
  if (prevScissor) gl.disable(gl.SCISSOR_TEST);
  if (!prevDepthMask) gl.depthMask(true);
  gl.clearBufferfv(gl.DEPTH, 0, _clearDepthOne);
  if (!prevDepthMask) gl.depthMask(false);
  if (prevScissor) gl.enable(gl.SCISSOR_TEST);
}
function attachDepthOnlyFbo(renderer, depthTexture) {
  const gl = renderer?.getContext?.();
  if (
    !gl ||
    typeof gl.drawBuffers !== 'function' ||
    typeof renderer?.initTexture !== 'function' ||
    typeof renderer?.setRenderTargetFramebuffer !== 'function'
  ) {
    return null;
  }
  depthTexture.needsUpdate = true;
  renderer.initTexture(depthTexture);
  const webglTex = renderer.properties?.get?.(depthTexture)?.__webglTexture;
  if (!webglTex) return null;
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const fbo = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, webglTex, 0);
  gl.drawBuffers([gl.NONE]);
  gl.readBuffer?.(gl.NONE);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  if (complete) clearActiveFboDepth(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  if (!complete) {
    gl.deleteFramebuffer(fbo);
    return null;
  }
  return { gl, fbo };
}
function clearDepthWithDummyColorRbo(renderer, depthTexture) {
  const gl = renderer?.getContext?.();
  const webglTex = renderer?.properties?.get?.(depthTexture)?.__webglTexture;
  if (!gl || !webglTex || typeof gl.createRenderbuffer !== 'function') return;
  const prevFbo = gl.getParameter(gl.FRAMEBUFFER_BINDING);
  const fbo = gl.createFramebuffer();
  const rbo = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, rbo);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.R8, 1, 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, rbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, webglTex, 0);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE) clearActiveFboDepth(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, prevFbo);
  gl.bindRenderbuffer(gl.RENDERBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.deleteRenderbuffer(rbo);
}
function createFallbackShadowDepthTexture(renderer) {
  const tex = makeShadowDepthTexture(1, 1, false);
  const fboInfo = attachDepthOnlyFbo(renderer, tex);
  if (fboInfo) fboInfo.gl.deleteFramebuffer(fboInfo.fbo);
  else clearDepthWithDummyColorRbo(renderer, tex);
  return tex;
}
function createShadowRenderTarget(w, h, depth24, renderer = null) {
  const depthTexture = makeShadowDepthTexture(w, h, depth24);
  const gl = renderer?.getContext?.();
  if (!gl) {
    return new THREE.WebGLRenderTarget(w, h, {
      count: 0,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
    });
  }
  const fboInfo = attachDepthOnlyFbo(renderer, depthTexture);
  if (fboInfo) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      count: 0,
      depthBuffer: true,
      stencilBuffer: false,
      depthTexture,
    });
    renderer.setRenderTargetFramebuffer(rt, fboInfo.fbo);
    rt.addEventListener('dispose', () => {
      fboInfo.gl.deleteFramebuffer(fboInfo.fbo);
      renderer.properties?.remove?.(rt);
    });
    return rt;
  }
  // Color-only dummy attachment fallback (depthTexture keeps LinearFilter + HW compare)
  const f = THREE.NearestFilter;
  const rt = new THREE.WebGLRenderTarget(w, h, {
    minFilter: f,
    magFilter: f,
    format: THREE.RedFormat,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture,
  });
  rt.texture.generateMipmaps = false;
  return rt;
}
export function pickPhaseAnchorPair(sceneryList) {
  if (!Array.isArray(sceneryList)) return [null, null];
  const [outer, side, any] = [[], [], []];
  for (const s of sceneryList) {
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    any.push(s);
    const lx = Math.abs(s.baseX ?? s.currPos?.x ?? 0);
    if (lx >= ARENA_CLEAR_HALF_X) outer.push(s);
    else if (lx >= 28) side.push(s);
  }
  const cands = outer.length ? outer : side.length ? side : any;
  if (!cands.length) return [null, null];
  const primary = cands[0];
  let [secondary, bestSep] = [primary, -1];
  const pZ = primary.currPos?.z ?? primary.mesh?.position?.z ?? 0;
  for (let i = 1; i < cands.length; i++) {
    const raw = Math.abs((cands[i].currPos?.z ?? cands[i].mesh?.position?.z ?? 0) - pZ);
    const sep = Math.min(raw, CORRIDOR_SHADOW_SPAN - raw);
    if (sep > bestSep) [bestSep, secondary] = [sep, cands[i]];
  }
  return [primary, secondary];
}
const readSlotZ = (s, a) =>
  !s ? 0 : s.prevPos && s.currPos ? lerp(s.prevPos.z, s.currPos.z, a) : (s.currPos?.z ?? s.mesh?.position?.z ?? 0);
const isSafeAnchor = (s) => {
  if (!s?.currPos || s.approachCleared) return false;
  const z = s.currPos.z;
  const wrapped = s.wrappedThisTick || (s.prevPos && Math.abs(z - s.prevPos.z) > CORRIDOR_SHADOW_SPAN * 0.5);
  return z > CORRIDOR_SHADOW_MIN_Z + 12 && z < CORRIDOR_SHADOW_MAX_Z - 12 && !wrapped;
};
const shouldBakeSlot = (s, per) => {
  if (!s?.mesh || s.approachCleared || s.kind === 'waterfall') return false;
  if (s.kind === 'junglebank' && (s.currPos?.x ?? 0) > RIGHT_OUTER_SKIP_X) return false;
  if (per) return true;
  if (!s.mesh.visible) return false;
  const z = s.currPos?.z ?? s.mesh.position?.z ?? 0;
  return z >= -185 && z <= 40;
};
const geoTris = (g) => (g ? Math.round((g.index ? g.index.count : g.attributes?.position?.count || 0) / 3) : 0);
function buildSectorShadowRecord(level, sceneryList, extraStaticMeshes, skipMaterials, depthMat) {
  const batches = [];
  for (const src of sceneryList?.shadowBatches || []) {
    const geo = buildMergedShadowGeometry(src.templateGroup, { skipMaterials });
    if (!geo) continue;
    geo.computeBoundingBox();
    const maxCount = Math.max(1, (src.slots?.length || src.capacity || 1) * 2);
    const inst = new THREE.InstancedMesh(geo, depthMat, maxCount);
    Object.assign(inst, { count: 0, visible: false, frustumCulled: false });
    batches.push({
      inst,
      slots: src.slots || [],
      maxCount,
      triCount: geoTris(geo),
      localBox: geo.boundingBox.clone(),
      slotInstIdx: new Map(),
      slotBakeZ: new Map(),
    });
  }
  const extras = [];
  for (const e of extraStaticMeshes) {
    const geo = buildMergedShadowGeometry(e.root, { skipMaterials });
    if (!geo) continue;
    geo.computeBoundingBox();
    const mesh = Object.assign(new THREE.Mesh(geo, depthMat), { visible: false, frustumCulled: false });
    const ex = {
      mesh,
      root: e.root,
      sourceVisibility: e.sourceVisibility || e.root,
      phase2Only: Boolean(e.phase2Only),
    };
    Object.assign(ex, { includeWhenScrolling: Boolean(e.includeWhenScrolling), scrollMinZ: e.scrollMinZ ?? -265 });
    Object.assign(ex, { triCount: geoTris(geo), localBox: geo.boundingBox.clone() });
    extras.push(ex);
  }
  const [anchorSlot, anchorSlotAlt] = pickPhaseAnchorPair(sceneryList);
  const canonicalAnchorZ = anchorSlot
    ? wrapCorridorZ(anchorSlot.currPos?.z ?? anchorSlot.mesh?.position?.z ?? 0)
    : 0;
  const canonicalAnchorAltZ = anchorSlotAlt
    ? wrapCorridorZ(anchorSlotAlt.currPos?.z ?? anchorSlotAlt.mesh?.position?.z ?? 0)
    : 0;
  return {
    level,
    sceneryList,
    anchorSlot,
    anchorSlotAlt,
    canonicalAnchorZ,
    canonicalAnchorAltZ,
    batches,
    extras,
  };
}
export function syncStaticShadowUniforms(settings, shadowDebug = null) {
  const spec = resolveStaticShadowSpec(settings);
  const str = Number.isFinite(settings?.staticShadowStrength)
    ? settings.staticShadowStrength
    : STATIC_SHADOW_SPEC.defaultStrength;
  U.uStaticShadowParams.value.x = spec.enabled ? clamp(str, 0, 1) : 0;
  U.uStaticShadowParams.value.z = spec.pcf;
  if (shadowDebug !== null) U.uStaticShadowParams.value.w = shadowDebug ? 1 : 0;
  return spec;
}
const pushArenaBox = (boxes, localBox, mat) => {
  const wb = localBox.clone().applyMatrix4(mat);
  if (wb.max.z >= -165 && wb.min.z <= 34) boxes.push(wb);
};
function collectArenaTightWorldBoxes(rec, py) {
  const boxes = [];
  for (const b of rec.batches) {
    if (!b.inst.visible || b.inst.count <= 0) continue;
    for (let k = 0; k < b.inst.count; k++) {
      b.inst.getMatrixAt(k, _tmpMat4);
      pushArenaBox(boxes, b.localBox, _tmpMat4);
    }
  }
  for (const ex of rec.extras) {
    if (ex.mesh.visible) pushArenaBox(boxes, ex.localBox, ex.mesh.matrixWorld);
  }
  if (boxes.length) {
    rec.lastArenaBoxes = boxes;
    return boxes;
  }
  return (
    rec.lastArenaBoxes || [
      new THREE.Box3(new THREE.Vector3(-44, py - 1, -145), new THREE.Vector3(44, py + 14, 24)),
    ]
  );
}
function collectPeriodicTightBounds(rec, py, rt, level = 1) {
  let [minX, maxX, minY, maxY] = [-36, 36, py - 1, py + 12];
  for (const b of rec.batches) {
    if (!b.inst.visible || b.inst.count <= 0) continue;
    for (let k = 0; k < b.inst.count; k++) {
      b.inst.getMatrixAt(k, _tmpMat4);
      const wb = b.localBox.clone().applyMatrix4(_tmpMat4);
      [minX, maxX] = [Math.min(minX, wb.min.x), Math.max(maxX, wb.max.x)];
      [minY, maxY] = [Math.min(minY, wb.min.y), Math.max(maxY, wb.max.y)];
    }
  }
  const isS3 = level === 3;
  const out = {
    minX: Math.max(-56, minX),
    maxX: Math.min(46, maxX),
    minY: isS3 ? Math.max(-2, minY) : Math.max(py - 2, minY),
    maxY: Math.min((isS3 ? Math.max(py, S3_PLATEAU_Y) : py) + 38, maxY),
  };
  return Object.assign(out, {
    minZ: CORRIDOR_SHADOW_MIN_Z,
    maxZ: CORRIDOR_SHADOW_MAX_Z,
    casterPadSun: 4,
    receiverPadFar: 4,
    mapWidth: rt.width,
    mapHeight: rt.height,
  });
}
function composeSlotShadowMatrix(slot, periodic, alpha, out) {
  if (periodic && slot.prevPos && slot.currPos) slot.mesh.position.lerpVectors(slot.prevPos, slot.currPos, alpha);
  else if (periodic && slot.currPos) slot.mesh.position.copy(slot.currPos);
  slot.mesh.updateMatrix();
  out.copy(slot.mesh.matrix);
  if (slot.partMats?.[0]) out.multiply(slot.partMats[0]);
  return out;
}
function populateBatchInstances(batch, periodic, alpha) {
  const { inst, slots, maxCount, slotInstIdx, slotBakeZ } = batch;
  slotInstIdx?.clear();
  slotBakeZ?.clear();
  let count = 0;
  for (const slot of slots) {
    if (!shouldBakeSlot(slot, periodic)) continue;
    composeSlotShadowMatrix(slot, periodic, alpha, _tmpMat4);
    if (count < maxCount) {
      slotInstIdx?.set(slot, count);
      slotBakeZ?.set(slot, slot.mesh.position.z);
      inst.setMatrixAt(count++, _tmpMat4);
    }
    if (periodic && slot.mesh.position.z > CORRIDOR_SHADOW_MAX_Z - GHOST_OVERHANG_Z && count < maxCount) {
      _ghostMat4.copy(_tmpMat4);
      _ghostMat4.elements[14] -= CORRIDOR_SHADOW_SPAN;
      inst.setMatrixAt(count++, _ghostMat4);
    }
  }
  if (!count) inst.setMatrixAt(0, _zeroMat4);
  inst.count = count;
  inst.visible = count > 0;
  if (count > 0) {
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, count * 16);
    inst.instanceMatrix.needsUpdate = true;
  }
  return count;
}
function resolveLowerBasinBucket(level, periodic, sceneryList) {
  if (level !== 3 || !periodic || !Array.isArray(sceneryList)) return 0;
  let [lower, total] = [0, 0];
  for (const s of sceneryList) {
    if (!s || s.kind === 'waterfall' || s.approachCleared) continue;
    total++;
    if ((s.currPos?.y ?? 0) < S3_PLATEAU_MID_Y) lower++;
  }
  if (!lower) return 0;
  return lower >= total ? LOWER_BASIN_ALL_BUCKET : 1 + Math.floor((lower - 1) / LOWER_BASIN_BUCKET_SIZE);
}
function resolveClearedBucket(sceneryList, periodic, fsmState, approach) {
  if (!periodic || (!approach && fsmState !== 'BOSS_APPROACH' && fsmState !== 'BOSS_REVEAL')) return 0;
  let c = 0;
  if (Array.isArray(sceneryList)) for (const s of sceneryList) if (s?.approachCleared) c++;
  return !c ? 0 : 1 + Math.floor((c - 1) / CLEARED_BUCKET_SIZE);
}
const ZERO_STATS =
  'bakesTotal lastBakeMs lastBakeDrawCalls lastBakeInstances lastBakeTriangles texelU texelV scrollDeltaZ activeLevel activePhase frameDrawCalls frameTriangles frameObjects vramKB bossShadowDrawCalls bossShadowTriangles bossShadowObjects bossShadowMs'.split(
    ' '
  );

export function createStaticShadowSystem(
  renderer,
  settings,
  { gpuManager = null, waterShadowLoader = null } = {}
) {
  const shadowSunDir = computeShadowSunDirection(SUN_DIR, SHADOW_ELEVATION_RAD);
  U.uStaticShadowSunDir.value.copy(shadowSunDir);
  const basis = buildCorridorLightBasis(shadowSunDir);
  const depthMat = createDepthMat();
  const shadowScene = Object.assign(new THREE.Scene(), { overrideMaterial: depthMat });
  const shadowCamera = new THREE.OrthographicCamera(-50, 50, 150, -150, 1, 300);
  const fallbackTex = createFallbackShadowDepthTexture(renderer);
  U.uStaticShadowMap.value = U.uBossShadowMap.value = fallbackTex;
  const bpCfg = {
    renderer,
    depthMat,
    basis,
    fallbackTex,
    uniforms: U,
    createRenderTarget: (w, h, d24) => createShadowRenderTarget(w, h, d24, renderer),
    buildMergedGeometry: (root) => buildMergedShadowGeometry(root),
  };
  const bossPass = createBossShadowPass(bpCfg);
  const urlWaterSoftOff =
    typeof globalThis.location?.search === 'string' &&
    new URLSearchParams(globalThis.location.search).get('waterSoftShadow') === '0';
  const waterSoft = createWaterSoftShadowManager({
    gpuManager,
    loader: waterShadowLoader,
    enabled: !urlWaterSoftOff && settings?.waterSoftShadow !== false,
  });
  let lastWaterUpdateMs = 0;

  const sectorRecords = new Map();
  let [renderTarget, activeSpec, bakedKey] = [null, resolveStaticShadowSpec(settings), null];
  let [bakedLevel, bakedAnchorZ, bakedAnchorAltZ, deferredBakeFrames, bakedPeriodic] = [0, 0, 0, 0, false];
  const tuning = {
    normalOffset: null,
    depthBias: null,
    pcfRadiusMul: 1,
    pcfOverride: null,
    sunElevationDeg: STATIC_SHADOW_SPEC.elevationDeg,
  };
  const stats = Object.fromEntries(ZERO_STATS.map((k) => [k, 0]));
  const syncSpecStats = (sp) => {
    Object.assign(stats, { enabled: sp.enabled, width: sp.width, height: sp.height, depth24: sp.depth24 });
    Object.assign(stats, { pcf: sp.pcf, bossShadowMapSize: sp.bossMapSize });
  };
  syncSpecStats(activeSpec);
  // waterfallFade: deprecated constant (1.0) — S3 uses real 3D multi-elevation continuity instead of blackout fade
  Object.assign(stats, { lastBakeMode: 'none', waterfallFade: 1, bossShadowActive: false });

  function ensureRenderTarget(spec) {
    if (!spec.enabled) return (U.uStaticShadowMap.value = fallbackTex);
    const sameD24 = (renderTarget?.depthTexture?.type === THREE.UnsignedIntType) === Boolean(spec.depth24);
    if (!renderTarget || renderTarget.width !== spec.width || renderTarget.height !== spec.height || !sameD24) {
      renderTarget?.depthTexture?.dispose?.();
      renderTarget?.dispose?.();
      renderTarget = createShadowRenderTarget(spec.width, spec.height, spec.depth24, renderer);
      bakedKey = null;
    }
    U.uStaticShadowMap.value = renderTarget.depthTexture;
    U.uStaticShadowTexelSize.value.set(1 / spec.width, 1 / spec.height);
  }
  ensureRenderTarget(activeSpec);
  syncStaticShadowUniforms(settings, false);

  const onContextRestored = () => {
    renderTarget?.depthTexture?.dispose?.();
    renderTarget?.dispose?.();
    renderTarget = null;
    bakedKey = null;
    bossPass.syncSize(0);
    ensureRenderTarget(activeSpec);
  };
  const domEl = renderer?.domElement;
  domEl?.addEventListener?.('webglcontextrestored', onContextRestored);

  const clearScene = () => {
    while (shadowScene.children.length) shadowScene.remove(shadowScene.children[shadowScene.children.length - 1]);
  };
  function executeBake(rec, { periodic, plateauY, arenaSettled, isScrolling, alpha }) {
    if (!renderTarget) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    clearScene();
    let [dc, instC, triC] = [0, 0, 0];
    for (const b of rec.batches) {
      const n = populateBatchInstances(b, periodic, alpha);
      if (n > 0) {
        shadowScene.add(b.inst);
        [dc, instC, triC] = [dc + 1, instC + n, triC + n * (b.triCount || 0)];
      }
    }
    for (const ex of rec.extras) {
      const scrollOk = ex.includeWhenScrolling && isScrolling && (ex.root.position?.z ?? -9999) >= ex.scrollMinZ;
      if (
        !(ex.mesh.visible = Boolean(ex.sourceVisibility?.visible) && (!ex.phase2Only || arenaSettled || scrollOk))
      )
        continue;
      ex.root.updateMatrixWorld(true);
      ex.mesh.matrixAutoUpdate = false;
      ex.mesh.matrix.copy(ex.root.matrixWorld);
      ex.mesh.matrixWorld.copy(ex.root.matrixWorld);
      shadowScene.add(ex.mesh);
      [dc, instC, triC] = [dc + 1, instC + 1, triC + (ex.triCount || 0)];
    }
    const fit = periodic
      ? fitCorridorOrthoCamera(
          shadowCamera,
          basis,
          collectPeriodicTightBounds(rec, plateauY, renderTarget, rec.level)
        )
      : fitOrientedArenaOrthoCamera(shadowCamera, basis, collectArenaTightWorldBoxes(rec, plateauY), {
          mapWidth: renderTarget.width,
          mapHeight: renderTarget.height,
          floorY: plateauY,
        });
    U.uStaticShadowMatrix.value.multiplyMatrices(shadowCamera.projectionMatrix, shadowCamera.matrixWorldInverse);
    const maxTexel = Math.max(fit.texelU, fit.texelV);
    const nOff = tuning.normalOffset ?? clamp(maxTexel * 0.72, 0.08, 0.24);
    const depthBiasM = activeSpec.depth24 ? 0.1 : 0.16;
    const dBias = tuning.depthBias ?? clamp(depthBiasM / Math.max(20, shadowCamera.far), 0.00022, 0.0012);
    U.uStaticShadowBias.value.set(nOff, dBias);
    const [prevT, prevAC, prevSc] = [
      renderer.getRenderTarget?.() ?? null,
      renderer.autoClear,
      renderer.getScissorTest?.() ?? false,
    ];
    try {
      renderer.autoClear = false;
      renderer.setScissorTest?.(false);
      renderer.setRenderTarget?.(renderTarget);
      renderer.clear?.(false, true, false);
      renderer.render?.(shadowScene, shadowCamera);
    } finally {
      renderer.setRenderTarget?.(prevT);
      renderer.setScissorTest?.(prevSc);
      renderer.autoClear = prevAC;
    }
    bakedAnchorZ = readSlotZ(rec.anchorSlot, alpha);
    bakedAnchorAltZ = readSlotZ(rec.anchorSlotAlt, alpha);
    [bakedPeriodic, bakedLevel] = [periodic, rec.level];
    const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    Object.assign(stats, { bakesTotal: stats.bakesTotal + 1, lastBakeMs: ms, lastBakeDrawCalls: dc });
    Object.assign(stats, {
      lastBakeInstances: instC,
      lastBakeTriangles: triC,
      texelU: fit.texelU,
      texelV: fit.texelV,
    });
    stats.lastBakeMode = periodic ? 'periodic-355m' : 'arena-oneshot';
  }
  function applySunElevation(deg) {
    const cDeg = clamp(Number(deg) || STATIC_SHADOW_SPEC.elevationDeg, 8, 70);
    if (Math.abs(cDeg - tuning.sunElevationDeg) < 0.01) return;
    tuning.sunElevationDeg = cDeg;
    const nextSun = computeShadowSunDirection(SUN_DIR, (cDeg * Math.PI) / 180);
    shadowSunDir.copy(nextSun);
    U.uStaticShadowSunDir.value.copy(nextSun);
    const nb = buildCorridorLightBasis(nextSun);
    basis.uRight.copy(nb.uRight);
    basis.vUp.copy(nb.vUp);
    basis.zBack.copy(nb.zBack);
    bakedKey = null;
  }
  const rtBytes = (rt) =>
    !rt
      ? 0
      : rt.width * rt.height * ((rt.texture ? 1 : 0) + (rt.depthTexture?.type === THREE.UnsignedIntType ? 4 : 2));
  function recordBossStats(bRes, bakedNow = false) {
    const bRt = bossPass.getDebugState().renderTarget;
    const mainB = renderTarget && activeSpec.enabled ? rtBytes(renderTarget) : 0;
    const obj = bRes.objects || 0;
    Object.assign(stats, {
      bossShadowActive: Boolean(bRes.active),
      bossShadowDrawCalls: bRes.drawCalls,
      heroFocusActive: Boolean(bRes.heroFocus),
      heroFocusKind: bRes.heroFocus ? bRes.heroKind || 'hero' : '',
      heroFocusFade: bRes.heroFocus ? bRes.heroFade || 0 : 0,
      heroFocusTexelU: bRes.heroFocus ? bRes.heroTexelU || 0 : 0,
      heroFocusTexelV: bRes.heroFocus ? bRes.heroTexelV || 0 : 0,
    });
    Object.assign(stats, { bossShadowTriangles: bRes.triangles, bossShadowObjects: obj, bossShadowMs: bRes.ms });
    stats.bossShadowMapSize = bRes.mapSize;
    stats.frameDrawCalls = (bakedNow ? stats.lastBakeDrawCalls : 0) + bRes.drawCalls;
    stats.frameTriangles = (bakedNow ? stats.lastBakeTriangles : 0) + bRes.triangles;
    stats.frameObjects = (bakedNow ? stats.lastBakeInstances : 0) + obj;
    stats.vramKB = Math.round((mainB + rtBytes(bRt)) / 1024) + (waterSoft.getStats().vramKB || 0);
  }
  const computeWaterScrollDeltaZ = (rec, alpha) =>
    !rec?.anchorSlot
      ? 0
      : isSafeAnchor(rec.anchorSlot) || !rec.anchorSlotAlt
        ? readSlotZ(rec.anchorSlot, alpha) - rec.canonicalAnchorZ
        : readSlotZ(rec.anchorSlotAlt, alpha) - rec.canonicalAnchorAltZ;
  const computeScrollDeltaZ = (rec, alpha) =>
    !bakedPeriodic || !rec.anchorSlot
      ? 0
      : isSafeAnchor(rec.anchorSlot) || !rec.anchorSlotAlt
        ? readSlotZ(rec.anchorSlot, alpha) - bakedAnchorZ
        : readSlotZ(rec.anchorSlotAlt, alpha) - bakedAnchorAltZ;
  function buildBakeKey(level, rec, isScrolling, arenaSettled, py, fsmState, state, bVis) {
    const cleared = resolveClearedBucket(
      rec.sceneryList,
      isScrolling,
      fsmState,
      Boolean(state?.bossApproachActive)
    );
    const lowerB = resolveLowerBasinBucket(level, isScrolling, rec.sceneryList);
    const bd = rec.sceneryList?.bossBackdrop;
    const bdReady = bd?.visible && (!isScrolling || (bd.position?.z ?? -9999) >= -265) ? 1 : 0;
    return `${level}:${+isScrolling}:${+arenaSettled}:${py}:${cleared}:${lowerB}:${+(arenaSettled && Boolean(bVis))}:${bdReady}:${renderTarget?.width}x${renderTarget?.height}`;
  }
  function computeHeroSpatialFade(sz, dist, frustumWeight) {
    const farIn = _sstep(CORRIDOR_SHADOW_MIN_Z + 5, CORRIDOR_SHADOW_MIN_Z + 25, sz);
    const nearOut = 1 - _sstep(CORRIDOR_SHADOW_MAX_Z - 14, CORRIDOR_SHADOW_MAX_Z - 2, sz);
    const distOut = 1 - _sstep(HERO_MAX_DIST_M - 35, HERO_MAX_DIST_M, dist);
    return farIn * nearOut * distOut * frustumWeight;
  }
  function resolveBatchHeroRadius(batch) {
    if (batch.heroRadius) return batch.heroRadius;
    const g = batch.inst?.geometry;
    if (g && !g.boundingSphere) g.computeBoundingSphere();
    return (batch.heroRadius = Math.max(4, g?.boundingSphere?.radius || 10));
  }
  function evalHeroSlotCandidate(slot, batch, camCtx, alpha, prevSlot, best) {
    if (!HERO_FOCUS_KINDS.has(slot?.kind) || !shouldBakeSlot(slot, true) || !batch.slotInstIdx.has(slot)) return;
    const sz = readSlotZ(slot, alpha);
    if (sz < CORRIDOR_SHADOW_MIN_Z + 5 || sz > CORRIDOR_SHADOW_MAX_Z - 2) return;
    const sx = slot.currPos?.x ?? slot.mesh?.position?.x ?? 0;
    const sy = slot.currPos?.y ?? slot.mesh?.position?.y ?? 0;
    const res = scoreHeroFocusCandidate({
      sx,
      sy,
      sz,
      radius: resolveBatchHeroRadius(batch),
      ...camCtx,
      isPrev: slot === prevSlot,
    });
    if (res && res.score > best.score)
      Object.assign(best, {
        heroSlot: slot,
        heroBatch: batch,
        currentZ: sz,
        dist: res.dist,
        frustumWeight: res.frustumWeight,
        score: res.score,
      });
  }
  function pickHeroFocusTarget(rec, camera, alpha, prevSlot) {
    const camCtx = {
      camX: 0,
      camY: 12,
      camZ: 4,
      fx: 0,
      fy: 0,
      fz: -1,
      tanHalfH: Math.tan(Math.PI / 6) * (16 / 9),
    };
    if (camera?.position && camera.getWorldDirection) {
      camera.getWorldDirection(_camFwd);
      const fovRad = ((camera.fov || 60) * Math.PI) / 360;
      Object.assign(camCtx, {
        camX: camera.position.x,
        camY: camera.position.y,
        camZ: camera.position.z,
        fx: _camFwd.x,
        fy: _camFwd.y,
        fz: _camFwd.z,
        tanHalfH: Math.tan(fovRad) * (camera.aspect || 16 / 9),
      });
    }
    const best = { heroSlot: null, heroBatch: null, currentZ: 0, dist: Infinity, frustumWeight: 0, score: 0 };
    for (const b of rec.batches) {
      if (!b.slotInstIdx?.size) continue;
      for (const slot of b.slots) evalHeroSlotCandidate(slot, b, camCtx, alpha, prevSlot, best);
    }
    return best.heroSlot ? best : null;
  }
  function updateBossOrHeroPass(rec, cfg) {
    const {
      level,
      phase,
      bossApproachActive,
      isScrolling,
      py,
      boss,
      canyonBoss,
      boaBoss,
      camera,
      alpha,
      forceBake,
    } = cfg;
    const canHero =
      phase === 1 &&
      !bossApproachActive &&
      isScrolling &&
      bakedPeriodic &&
      activeSpec.enabled &&
      settings?.heroFocusShadow !== false;
    const prevHero = bossPass.getHeroSlot();
    const allowFadeOut =
      !canHero && Boolean(prevHero) && activeSpec.enabled && settings?.heroFocusShadow !== false && !forceBake;
    const bCfg = {
      enabled: activeSpec.enabled,
      mapSize: activeSpec.bossMapSize,
      level,
      isScrolling,
      boss,
      canyonBoss,
      boaBoss,
      plateauY: py,
      preserveHeroFocus: canHero || allowFadeOut,
    };
    const bRes = bossPass.update(bCfg);
    if (bRes.active) return bRes;
    if (!canHero) return allowFadeOut ? bossPass.fadeOutHeroFocus(readSlotZ(prevHero, alpha)) : bRes;
    const hero = pickHeroFocusTarget(rec, camera, alpha, prevHero);
    if (!hero)
      return prevHero && !forceBake
        ? bossPass.fadeOutHeroFocus(readSlotZ(prevHero, alpha))
        : bossPass.deactivate();
    const spatialFade = computeHeroSpatialFade(hero.currentZ, hero.dist, hero.frustumWeight);
    if (spatialFade <= 0.005)
      return prevHero && !forceBake
        ? bossPass.fadeOutHeroFocus(readSlotZ(prevHero, alpha))
        : bossPass.deactivate();
    return bossPass.updateHeroFocus({
      enabled: true,
      mapSize: activeSpec.bossMapSize,
      heroSlot: hero.heroSlot,
      heroBatch: hero.heroBatch,
      shadowScene,
      level,
      plateauY: py,
      currentZ: hero.currentZ,
      bakedKeyTag: `${bakedKey}|${Math.round(tuning.sunElevationDeg * 10)}`,
      spatialFade,
      instant: Boolean(forceBake),
    });
  }
  function syncWaterSoftShadow(level, phase, rec, state, alpha, dtSec, forceBake) {
    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    const effDtSec =
      dtSec > 0 ? dtSec : lastWaterUpdateMs > 0 ? Math.max(0, (nowMs - lastWaterUpdateMs) / 1000) : 0;
    lastWaterUpdateMs = nowMs;
    const rawPy = state?.plateauY || 0;
    const dropEdge = 2.2;
    const waterWeight =
      level === 3 && rawPy > 0.05 && rawPy < S3_PLATEAU_Y - 0.05
        ? Math.max(1 - clamp(rawPy / dropEdge, 0, 1), clamp((rawPy - (S3_PLATEAU_Y - dropEdge)) / dropEdge, 0, 1))
        : 1;
    const allowed =
      !urlWaterSoftOff &&
      settings?.waterSoftShadow !== false &&
      Math.abs(tuning.sunElevationDeg - STATIC_SHADOW_SPEC.elevationDeg) < 0.05;
    waterSoft.setEnabled(allowed);
    if (!allowed) return;
    waterSoft.setTarget(level, phase === 2 ? 2 : 1, {
      scrollDeltaZ: computeWaterScrollDeltaZ(rec, alpha),
      dtSec: effDtSec,
      instant: Boolean(forceBake),
      weight: waterWeight,
    });
  }
  function update({
    state,
    boss = null,
    canyonBoss = null,
    boaBoss = null,
    camera = null,
    alpha = 1,
    dtSec = 0,
    forceBake = false,
  }) {
    stats.enabled = activeSpec.enabled;
    if (!activeSpec.enabled) {
      U.uStaticShadowParams.value.x = 0;
      waterSoft.setEnabled(false);
      recordBossStats(bossPass.update({ enabled: false, mapSize: 0, level: 0 }));
      return false;
    }
    if (forceBake) deferredBakeFrames = 0;
    else if (deferredBakeFrames > 0) {
      deferredBakeFrames--;
      U.uStaticShadowParams.value.x = 0;
      recordBossStats(bossPass.deactivate());
      return false;
    }
    const [level, phase, fsmState] = [state?.level || 1, state?.fsm?.activePhase ?? 1, state?.fsm?.current || ''];
    const rec = sectorRecords.get(level);
    [stats.activeLevel, stats.activePhase] = [level, phase];
    if (!rec) return false;
    const rawStr = Number.isFinite(settings?.staticShadowStrength) ? settings.staticShadowStrength : 0.72;
    U.uStaticShadowParams.value.x = clamp(rawStr, 0, 1);
    const isScrolling = phase === 1 || Boolean(state?.bossApproachActive);
    const arenaSettled = phase === 2 && !state?.bossApproachActive && fsmState !== 'BOSS_REVEAL';
    const py = (state?.plateauY || 0) >= S3_PLATEAU_MID_Y ? S3_PLATEAU_Y : 0;
    const bVis =
      level === 1 ? boss?.root?.visible : level === 2 ? canyonBoss?.root?.visible : boaBoss?.root?.visible;
    const key = buildBakeKey(level, rec, isScrolling, arenaSettled, py, fsmState, state, bVis);
    let bakedNow = false;
    if (key !== bakedKey) {
      executeBake(rec, { periodic: isScrolling, plateauY: py, arenaSettled, isScrolling, alpha });
      bakedKey = key;
      bakedNow = true;
    }
    U.uStaticShadowParams.value.y = bakedPeriodic ? 1 : 0;
    U.uStaticShadowScrollZ.value = stats.scrollDeltaZ = computeScrollDeltaZ(rec, alpha);
    syncWaterSoftShadow(level, phase, rec, state, alpha, dtSec, forceBake);
    const bRes = updateBossOrHeroPass(rec, {
      level,
      phase,
      bossApproachActive: Boolean(state?.bossApproachActive),
      isScrolling,
      py,
      boss,
      canyonBoss,
      boaBoss,
      camera,
      alpha,
      forceBake,
    });
    recordBossStats(bRes, bakedNow);
    return bakedNow;
  }

  return {
    registerSectorCasters({ level, sceneryList, extraStaticMeshes = [], skipMaterials = null }) {
      const rec = buildSectorShadowRecord(level, sceneryList, extraStaticMeshes, skipMaterials, depthMat);
      sectorRecords.set(level, rec);
      if (bakedLevel === level) bakedKey = null;
      return { batches: rec.batches.length, extras: rec.extras.length };
    },
    syncSettings(cfg = settings) {
      activeSpec = syncStaticShadowUniforms(cfg);
      ensureRenderTarget(activeSpec);
      bossPass.syncSize(activeSpec.bossMapSize);
      syncSpecStats(activeSpec);
    },
    setDebug: (en) => syncStaticShadowUniforms(settings, Boolean(en)),
    setDeferredBake: (f = 0) => {
      deferredBakeFrames = Math.max(0, Number.parseInt(f, 10) || 0);
    },
    invalidate: () => {
      bakedKey = null;
    },
    resetState() {
      bakedKey = null;
      bakedPeriodic = false;
      deferredBakeFrames = 0;
      bakedAnchorZ = bakedAnchorAltZ = 0;
      lastWaterUpdateMs = 0;
      for (const r of sectorRecords.values()) r.lastArenaBoxes = null;
      U.uStaticShadowParams.value.x = 0;
      U.uStaticShadowScrollZ.value = U.uStaticShadowParams.value.y = stats.scrollDeltaZ = 0;
      recordBossStats(bossPass.deactivate());
    },
    setTuning(p = {}) {
      if (p.normalOffset !== undefined)
        tuning.normalOffset = p.normalOffset === null ? null : clamp(Number(p.normalOffset), 0, 1.5);
      if (p.depthBias !== undefined)
        tuning.depthBias = p.depthBias === null ? null : clamp(Number(p.depthBias), 0, 0.01);
      if (p.pcfRadiusMul !== undefined)
        U.uStaticShadowDebugOpt.value.y = tuning.pcfRadiusMul = clamp(Number(p.pcfRadiusMul), 0.15, 4);
      if (p.pcf !== undefined) {
        tuning.pcfOverride = p.pcf === null ? null : clamp(Number(p.pcf), 0, 2);
        stats.pcf = U.uStaticShadowParams.value.z = tuning.pcfOverride ?? activeSpec.pcf;
      }
      if (p.sunElevationDeg !== undefined) applySunElevation(p.sunElevationDeg);
      if (tuning.normalOffset !== null) U.uStaticShadowBias.value.x = tuning.normalOffset;
      if (tuning.depthBias !== null) U.uStaticShadowBias.value.y = tuning.depthBias;
    },
    resetTuning() {
      tuning.normalOffset = tuning.depthBias = tuning.pcfOverride = null;
      stats.pcf = U.uStaticShadowParams.value.z = activeSpec.pcf;
      U.uStaticShadowDebugOpt.value.y = tuning.pcfRadiusMul = 1;
      applySunElevation(STATIC_SHADOW_SPEC.elevationDeg);
      bakedKey = null;
    },
    getTuning: () => {
      const b = U.uStaticShadowBias.value;
      return {
        normalOffset: b.x,
        depthBias: b.y,
        pcfRadiusMul: tuning.pcfRadiusMul,
        sunElevationDeg: tuning.sunElevationDeg,
      };
    },
    update,
    dispose() {
      domEl?.removeEventListener?.('webglcontextrestored', onContextRestored);
      waterSoft.dispose();
      bossPass.dispose();
      clearScene();
      for (const rec of sectorRecords.values()) {
        for (const b of rec.batches) b.inst.geometry.dispose();
        for (const e of rec.extras) e.mesh.geometry.dispose();
      }
      sectorRecords.clear();
      depthMat.dispose();
      renderTarget?.depthTexture?.dispose?.();
      renderTarget?.dispose?.();
      renderTarget = null;
      fallbackTex.dispose();
    },
    whenWaterSoftShadowReady: () => waterSoft.whenReady(),
    setWaterSoftShadowEnabled: (en) => {
      if (settings && typeof settings === 'object') settings.waterSoftShadow = Boolean(en);
      waterSoft.setEnabled(Boolean(en));
    },
    getStats: () => ({ ...stats, waterSoftShadow: waterSoft.getStats() }),
    getDebugState: () => {
      const activeRecord = sectorRecords.get(stats.activeLevel || bakedLevel) || null;
      const a = { shadowScene, shadowCamera, renderTarget, basis, activeRecord, bakedPeriodic, bakedAnchorZ };
      return Object.assign(a, { bakedAnchorAltZ, uniforms: U, boss: bossPass.getDebugState() });
    },
  };
}
