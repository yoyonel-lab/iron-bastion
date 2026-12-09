import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { getWaterSurfaceFactor } from '../core/waterSurface.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';
import { SHARED_WATER_UNIFORMS, WATER_SWELL_GLSL } from './waterShaders.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadows.js';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';

export const WATER_RIPPLE_SLOTS = 4;
const MAX_SUBMERGED_DEBRIS = 12;

const _tipL = new THREE.Vector3();
const _tipR = new THREE.Vector3();
const _qShip = new THREE.Quaternion();
const _worldMat = new THREE.Matrix4();
const _tmpVec = new THREE.Vector3();
const _tmpNorm = new THREE.Vector3();
const _tmpNormMat = new THREE.Matrix3();
const _tmpCol = new THREE.Color();

export const SHARED_WATER_PENETRATION_UNIFORMS = {
  uWaterRipples: {
    value: Array.from({ length: WATER_RIPPLE_SLOTS }, () => new THREE.Vector4(0, 0, 99, 0)),
  },
  uWaterRippleEnabled: { value: 1.0 },
  uWaterPenDebug: { value: 0.0 },
};

export const WATER_RIPPLE_FRAG_PARS = `
${ANALYTICAL_GRID_FRAG_PARS}
uniform vec4 uWaterRipples[${WATER_RIPPLE_SLOTS}];
uniform float uWaterRippleEnabled;
uniform float uWaterPenDebug;

vec2 evalWaterRipplesSlope(float wx, float wzWorld) {
  if (uWaterRippleEnabled < 0.5) return vec2(0.0);
  vec2 slope = vec2(0.0);
  for (int i = 0; i < ${WATER_RIPPLE_SLOTS}; i++) {
    vec4 rp = uWaterRipples[i];
    if (rp.w <= 0.005 || rp.z > 2.6) continue;
    vec2 d = vec2(wx - rp.x, wzWorld - rp.y);
    float r2 = dot(d, d);
    if (r2 > 360.0) continue;
    float r = sqrt(r2 + 0.04);
    vec2 dir = d / r;
    float waveFront = rp.z * 9.5;
    float band = exp(-pow((r - waveFront) / (1.35 + rp.z * 1.15), 2.0));
    float fade = exp(-rp.z * 1.35) * rp.w;
    float phase = (r - waveFront) * 4.4;
    float ringWave = cos(phase) * band * fade;
    // Continuous high-frequency bow-ripple near slot 0 (slicing wingtip)
    float localChop = i == 0 ? sin(r * 6.5 - uTime * 18.0) * exp(-r * 0.42) * rp.w * 0.46 : 0.0;
    slope += dir * (ringWave * 0.36 + localChop);
  }
  return clamp(slope, vec2(-0.65), vec2(0.65));
}

vec3 evalWaterPenDebugColor(float wx, float wzWorld) {
  vec2 gridUv = vec2(wx, wzWorld) * 0.25;
  vec2 gridDeriv = evalGridDeriv(gridUv);
  float gridLine = evalPristineGrid(gridUv, gridDeriv, 0.06);
  vec3 base = mix(vec3(0.11, 0.17, 0.24), vec3(0.05, 0.09, 0.14), gridLine);
  vec2 sl = evalWaterRipplesSlope(wx, wzWorld);
  float mag = clamp(length(sl) * 2.2, 0.0, 1.0);
  vec3 heat = mix(vec3(0.0, 0.85, 1.0), vec3(1.0, 0.42, 0.12), mag);
  return mix(base, heat, smoothstep(0.04, 0.65, mag));
}
`;

export function bindWaterRippleUniforms(uniforms) {
  uniforms.uWaterRipples = SHARED_WATER_PENETRATION_UNIFORMS.uWaterRipples;
  uniforms.uWaterRippleEnabled = SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled;
  uniforms.uWaterPenDebug = SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug;
}

const SUBMERGED_VERT = `
  attribute vec3 color;
  uniform float uTime;
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uWaterY;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  varying vec3 vColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vHorizonDist;
  ${WATER_SWELL_GLSL}

  void main() {
    vColor = color;
    vec4 worldPos4 = modelMatrix * vec4(position, 1.0);
    vec3 wp = worldPos4.xyz;
    float localWaterY = uWaterY + (uWaterY < 7.0
      ? evalWaterSwellHeight(wp.x, wp.z, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight)
      : 0.0);
    float depth = max(0.0, localWaterY - wp.y);
    // Snell wave refraction wobble + apparent optical shallowing (zero offset at depth=0 seam)
    float depthRamp = smoothstep(0.0, 0.55, depth);
    float wobbleAmp = depthRamp * min(depth, 2.2) * 0.14;
    float wx = sin(wp.x * 1.85 + uTime * 5.6 + (wp.z - uScrollZ) * 0.65);
    float wz = cos((wp.z - uScrollZ) * 1.65 - uTime * 4.9 + wp.x * 0.58);
    vec3 refractedWp = wp + vec3(wx * wobbleAmp, depthRamp * min(depth, 1.8) * 0.11, wz * wobbleAmp);
    vWorldPos = wp;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vec4 mvPos = viewMatrix * vec4(refractedWp, 1.0);
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SUBMERGED_FRAG = `
  uniform float uTime;
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uWaterY;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  uniform sampler2D uFoamTex;
  uniform vec3 uSunDir;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uWaterPenDebug;
  varying vec3 vColor;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying float vHorizonDist;
  ${STATIC_SHADOW_FRAG_PARS}
  ${WATER_SWELL_GLSL}

  void main() {
    float localWaterY = uWaterY + (uWaterY < 7.0
      ? evalWaterSwellHeight(vWorldPos.x, vWorldPos.z, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight)
      : 0.0);
    if (vWorldPos.y >= localWaterY + 0.03) discard;
    float depth = max(0.0, localWaterY - vWorldPos.y);
    float maxDepth = mix(mix(4.2, 2.1, uBiomeMix), 2.4, uJungleMix);
    if (depth > maxDepth) discard;

    float distFade = 1.0 - smoothstep(68.0, 96.0, vHorizonDist);
    if (distFade <= 0.01) discard;

    vec3 N = normalize(vWorldNormal);
    vec3 L = normalize(uSunDir);
    float ndotl = max(dot(N, L), 0.0);
    float shadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    vec3 litBase = vColor * (0.48 + 0.72 * ndotl * shadow);

    // Dual-layer animated underwater caustics from oceanFoamMap.r
    float zW = vWorldPos.z - uScrollZ;
    vec2 cUvA = vec2(vWorldPos.x * 0.19 + uTime * 0.14, zW * 0.19 - uTime * 0.18);
    vec2 cUvB = vec2(vWorldPos.x * -0.25 - uTime * 0.11, zW * 0.23 + uTime * 0.15);
    float cA = texture2D(uFoamTex, cUvA).r;
    float cB = texture2D(uFoamTex, cUvB).r;
    float caustic = pow(clamp(cA * cB * 2.2, 0.0, 1.0), 1.35) * exp(-depth * 0.55) * shadow;
    float foamNoise = texture2D(uFoamTex, vec2(vWorldPos.x * 0.45, zW * 0.45 - uTime * 0.9)).g;

    // Beer-Lambert biome absorption + deep scatter tint
    vec3 sigma = mix(vec3(0.82, 0.26, 0.16), vec3(0.95, 1.45, 2.25), uBiomeMix);
    sigma = mix(sigma, vec3(1.55, 1.00, 1.85), uJungleMix);
    vec3 scatterCol = mix(vec3(0.03, 0.24, 0.36), vec3(0.36, 0.23, 0.11), uBiomeMix);
    scatterCol = mix(scatterCol, vec3(0.05, 0.19, 0.13), uJungleMix);

    vec3 transmittance = exp(-sigma * (depth + 0.12));
    vec3 causticTint = mix(vec3(0.45, 0.95, 1.0), vec3(0.96, 0.80, 0.52), uBiomeMix);
    causticTint = mix(causticTint, vec3(0.55, 0.88, 0.62), uJungleMix);

    vec3 submergedCol = (litBase + causticTint * caustic * 0.95) * transmittance + scatterCol * (1.0 - transmittance) * 0.45;

    // Crisp bright foam meniscus right at the water-entry contour (depth ~ 0..0.18m)
    float meniscus = exp(-depth * 16.5) * (0.68 + 0.38 * foamNoise);
    vec3 meniscusCol = mix(vec3(0.88, 0.97, 1.0), vec3(0.96, 0.90, 0.80), uBiomeMix);
    submergedCol = mix(submergedCol, meniscusCol * mix(0.62, 1.0, shadow), clamp(meniscus * 0.88, 0.0, 0.92));

    float depthFade = 1.0 - smoothstep(maxDepth * 0.52, maxDepth, depth);
    float transLuma = dot(transmittance, vec3(0.299, 0.587, 0.114));
    float alpha = clamp(max(transLuma * 0.92 * depthFade, meniscus * 0.94), 0.0, 0.94) * distFade;
    if (alpha <= 0.015) discard;

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    if (uWaterPenDebug > 0.5) {
      float dn = clamp(depth / maxDepth, 0.0, 1.0);
      vec3 dbgCol = mix(vec3(0.0, 0.95, 1.0), vec3(0.95, 0.15, 0.85), smoothstep(0.0, 0.55, dn));
      dbgCol = mix(dbgCol, vec3(0.18, 0.08, 0.52), smoothstep(0.55, 1.0, dn));
      if (depth < 0.14) dbgCol = vec3(1.0, 1.0, 1.0);
      gl_FragColor = vec4(dbgCol, 0.96 * distFade);
      return;
    }
    gl_FragColor = vec4(mix(submergedCol, uFogColor, fogF), alpha);
  }
`;

function buildRoosterTailGeometry(segsZ = 12, segsH = 4) {
  const cols = segsH + 1;
  const rows = segsZ + 1;
  const positions = new Float32Array(rows * cols * 3);
  const uvs = new Float32Array(rows * cols * 2);
  const indices = [];

  for (let iz = 0; iz <= segsZ; iz++) {
    const v = iz / segsZ;
    for (let ih = 0; ih <= segsH; ih++) {
      const u = ih / segsH;
      const idx = iz * cols + ih;
      positions[idx * 3] = u;
      positions[idx * 3 + 1] = u;
      positions[idx * 3 + 2] = v;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }
  for (let iz = 0; iz < segsZ; iz++) {
    for (let ih = 0; ih < segsH; ih++) {
      const a = iz * cols + ih;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

const ROOSTER_VERT = `
  uniform vec3 uCutOrigin;
  uniform float uSide;
  uniform float uPenetration;
  uniform float uSpeedMul;
  uniform float uTime;
  uniform float uScrollZ;
  uniform float uSwellTime;
  uniform float uSwellHeight;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${WATER_SWELL_GLSL}

  void main() {
    vUv = uv;
    float u = uv.x; // 0 = waterline root, 1 = top curling crest
    float v = uv.y; // 0 = slice impact point, 1 = trailing tail

    float pen = clamp(uPenetration, 0.0, 1.8);
    float sheetLen = (6.2 + pen * 5.2) * uSpeedMul;
    float crestArc = sin(clamp(v * 1.18, 0.0, 1.0) * 3.1415926);
    float peakH = (1.35 + pen * 2.35) * (0.45 + 0.55 * crestArc) * uSpeedMul;
    float flareX = uSide * (0.18 + pow(u, 1.35) * (1.25 + pen * 1.15) + v * (1.8 + pen * 1.4));
    float curlY = u * peakH - pow(max(0.0, u - 0.65), 2.0) * peakH * 0.55;
    float flutter = sin(v * 14.0 - uTime * 28.0 + u * 5.0) * 0.09 * u * (0.35 + pen * 0.5);

    float wx = uCutOrigin.x + flareX + uSide * flutter;
    float wz = uCutOrigin.z - 0.35 + v * sheetLen;
    float swellY = uCutOrigin.y < 7.0
      ? evalWaterSwellHeight(wx, wz, uScrollZ, uSwellTime, uBiomeMix, uJungleMix, uSwellHeight)
      : 0.0;
    vec3 wp = vec3(
      wx,
      uCutOrigin.y + swellY + 0.04 + max(0.0, curlY),
      wz
    );
    vWorldPos = wp;
    vec4 mvPos = viewMatrix * vec4(wp, 1.0);
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const ROOSTER_FRAG = `
  uniform float uTime;
  uniform float uBiomeMix;
  uniform float uJungleMix;
  uniform float uAlphaScale;
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  uniform float uWaterPenDebug;
  varying vec2 vUv;
  varying vec3 vWorldPos;
  varying float vHorizonDist;
  ${STATIC_SHADOW_FRAG_PARS}

  void main() {
    float u = vUv.x;
    float v = vUv.y;
    vec2 fUvA = vec2(u * 1.9, v * 2.8 - uTime * 6.4);
    vec2 fUvB = vec2(u * 3.1 + 0.37, v * 4.4 - uTime * 8.6);
    vec4 fA = texture2D(uFoamTex, fUvA);
    vec4 fB = texture2D(uFoamTex, fUvB);
    float lace = mix(fA.r, fB.r, 0.52);
    float froth = mix(fA.g, fB.g, 0.50);

    float noseFade = smoothstep(0.0, 0.07, v);
    float tailFade = 1.0 - smoothstep(0.42, 1.0, v + (0.45 - froth) * 0.25);
    float topBreakup = 1.0 - smoothstep(0.55, 1.0, u + (0.5 - lace) * 0.38);
    float coreBlade = smoothstep(0.18, 0.85, froth * 0.72 + lace * 0.62) * (1.0 - u * 0.32);
    float rootRibbon = exp(-u * 4.2) * (1.0 - v * 0.55);

    float alpha = clamp((coreBlade * 0.92 + rootRibbon * 0.78) * noseFade * tailFade * topBreakup * uAlphaScale, 0.0, 0.95);
    if (alpha <= 0.015) discard;

    float shadow = evalStaticShadowFactor(vWorldPos, vec3(0.0, 1.0, 0.0), vHorizonDist);
    vec3 waterBody = mix(vec3(0.58, 0.86, 0.96), vec3(0.84, 0.72, 0.56), uBiomeMix);
    waterBody = mix(waterBody, vec3(0.58, 0.74, 0.62), uJungleMix);
    vec3 crestWhite = mix(vec3(0.96, 0.99, 1.0), vec3(0.98, 0.93, 0.84), uBiomeMix);
    vec3 col = mix(waterBody, crestWhite, clamp(u * 0.75 + froth * 0.45, 0.0, 1.0)) * mix(0.60, 1.0, shadow);

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    gl_FragColor = vec4(mix(col, uFogColor, fogF), alpha);
  }
`;

function copyMeshVertex(vi, i, pos, norm, vCol, baseCol, pArr, nArr, cArr) {
  _tmpVec.fromBufferAttribute(pos, vi).applyMatrix4(_worldMat);
  pArr[i * 3] = _tmpVec.x;
  pArr[i * 3 + 1] = _tmpVec.y;
  pArr[i * 3 + 2] = _tmpVec.z;
  if (norm) _tmpNorm.fromBufferAttribute(norm, vi).applyMatrix3(_tmpNormMat).normalize();
  else _tmpNorm.set(0, 1, 0);
  nArr[i * 3] = _tmpNorm.x;
  nArr[i * 3 + 1] = _tmpNorm.y;
  nArr[i * 3 + 2] = _tmpNorm.z;
  cArr[i * 3] = vCol ? vCol.getX(vi) : baseCol.r;
  cArr[i * 3 + 1] = vCol ? vCol.getY(vi) : baseCol.g;
  cArr[i * 3 + 2] = vCol ? vCol.getZ(vi) : baseCol.b;
}

function appendMeshGeometry(obj, invRoot, posList, normList, colList) {
  if (!obj.isMesh || !obj.geometry || !obj.material) return 0;
  const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
  const pos = obj.geometry.attributes?.position;
  if (mat.transparent || !pos || pos.count === 0) return 0;

  _worldMat.multiplyMatrices(invRoot, obj.matrixWorld);
  _tmpNormMat.getNormalMatrix(_worldMat);
  const norm = obj.geometry.attributes?.normal;
  const vCol = obj.geometry.attributes?.color;
  const baseCol = mat.color ? _tmpCol.copy(mat.color) : _tmpCol.setRGB(0.75, 0.8, 0.88);
  const idx = obj.geometry.index;
  const triCount = idx ? idx.count : pos.count;

  const pArr = new Float32Array(triCount * 3);
  const nArr = new Float32Array(triCount * 3);
  const cArr = new Float32Array(triCount * 3);
  for (let i = 0; i < triCount; i++) {
    copyMeshVertex(idx ? idx.getX(i) : i, i, pos, norm, vCol, baseCol, pArr, nArr, cArr);
  }
  posList.push(pArr);
  normList.push(nArr);
  colList.push(cArr);
  return triCount;
}

function collectMergedSubmergedGeo(root) {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const posList = [];
  const normList = [];
  const colList = [];
  let totalVerts = 0;

  root.traverse((obj) => {
    totalVerts += appendMeshGeometry(obj, invRoot, posList, normList, colList);
  });

  if (totalVerts === 0) return null;
  const outPos = new Float32Array(totalVerts * 3);
  const outNorm = new Float32Array(totalVerts * 3);
  const outCol = new Float32Array(totalVerts * 3);
  let off = 0;
  for (let i = 0; i < posList.length; i++) {
    outPos.set(posList[i], off);
    outNorm.set(normList[i], off);
    outCol.set(colList[i], off);
    off += posList[i].length;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(outNorm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(outCol, 3));
  return geo;
}

function resolveWingTipAnchor(parts, side, out) {
  const outerDet = side < 0 ? parts?.wing_tip_l?.detached : parts?.wing_tip_r?.detached;
  const innerDet = side < 0 ? parts?.wing_inner_l?.detached : parts?.wing_inner_r?.detached;
  const anchor = innerDet
    ? ARWING_ANCHORS.coreStub
    : outerDet
      ? ARWING_ANCHORS.wingInnerKink
      : ARWING_ANCHORS.wingTip;
  return out.set(side * anchor[0], anchor[1], anchor[2]);
}

function computeWingTipPos(arwing, parts, side, out) {
  resolveWingTipAnchor(parts, side, out);
  _qShip.copy(arwing.attitudePivot.quaternion).multiply(arwing.rollSpinPivot.quaternion);
  return out.multiplyScalar(ARWING_SCALE).applyQuaternion(_qShip).add(arwing.shipRoot.position);
}

function createRoosterMesh(geo, foamTex, side) {
  const uniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
    uCutOrigin: { value: new THREE.Vector3() },
    uSide: { value: side },
    uPenetration: { value: 0 },
    uSpeedMul: { value: 1 },
    uAlphaScale: { value: 0 },
    uFoamTex: { value: foamTex },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
    uWaterPenDebug: SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug,
  };
  bindStaticShadowUniforms(uniforms);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: ROOSTER_VERT,
    fragmentShader: ROOSTER_FRAG,
  });
  mat.customProgramCacheKey = () => 'water-rooster-tail-v1';
  const mesh = new THREE.Mesh(geo, mat);
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  return { mesh, uniforms, mat };
}

/**
 * Zero-FBO water penetration visual system:
 * 1. GreaterDepth submerged refraction silhouette (Snell wobble + Beer-Lambert + caustics + meniscus)
 * 2. Curved Rooster-Tail hydro-slice blade for 82 deg banked Arwing wingtips
 * 3. Surface cavitation boil puffs above sinking debris
 * 4. Analytical 4-slot water-entry ripples distorting oceanMat normals, GGX glints & planar reflections
 */
export function createWaterPenetrationSystem(scene, textures, settings = null, oceanMat = null) {
  const foamTex = textures.oceanFoamMap;
  const submergedUniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uWaterY: { value: 0 },
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
    uFoamTex: { value: foamTex },
    uSunDir: { value: new THREE.Vector3(0.45, 0.35, -0.82).normalize() },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
    uWaterPenDebug: SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug,
  };
  bindStaticShadowUniforms(submergedUniforms);

  const submergedMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: true,
    depthFunc: THREE.GreaterDepth,
    depthWrite: false,
    stencilWrite: true,
    stencilRef: 1,
    stencilFunc: THREE.EqualStencilFunc,
    stencilFail: THREE.KeepStencilOp,
    stencilZFail: THREE.KeepStencilOp,
    stencilZPass: THREE.KeepStencilOp,
    side: THREE.DoubleSide,
    uniforms: submergedUniforms,
    vertexShader: SUBMERGED_VERT,
    fragmentShader: SUBMERGED_FRAG,
  });
  submergedMat.customProgramCacheKey = () => 'water-submerged-refract-v1';

  const fallbackGeo = new THREE.BufferGeometry();
  fallbackGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
  fallbackGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  fallbackGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array([1, 1, 1, 1, 1, 1, 1, 1, 1]), 3));

  const arwingSubMesh = new THREE.Mesh(fallbackGeo, submergedMat);
  arwingSubMesh.visible = false;
  arwingSubMesh.frustumCulled = false;
  arwingSubMesh.renderOrder = 2;
  scene.add(arwingSubMesh);
  let arwingSubGeoBuilt = false;
  let arwingSubGeo = null;

  const debrisOverlays = [];
  for (let i = 0; i < MAX_SUBMERGED_DEBRIS; i++) {
    const m = new THREE.Mesh(fallbackGeo, submergedMat);
    m.visible = false;
    m.frustumCulled = false;
    m.renderOrder = 2;
    scene.add(m);
    debrisOverlays.push(m);
  }

  const roosterGeo = buildRoosterTailGeometry(12, 4);
  const roosterL = createRoosterMesh(roosterGeo, foamTex, -1);
  const roosterR = createRoosterMesh(roosterGeo, foamTex, 1);
  scene.add(roosterL.mesh, roosterR.mesh);

  const ripples = SHARED_WATER_PENETRATION_UNIFORMS.uWaterRipples.value;
  let nextSplashRippleSlot = 1;
  let boilAccum = 0;
  let sliceSprayAccum = 0;
  let lastLevel = -1;
  let lastScrollZ = 0;

  const stats = {
    wingPenetrationL: 0,
    wingPenetrationR: 0,
    arwingSubmergedVisible: false,
    roosterActive: 0,
    debrisSubmergedActive: 0,
    ripplesActive: 0,
    debug: false,
  };

  function setDebug(enabled) {
    const on = Boolean(enabled);
    stats.debug = on;
    SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug.value = on ? 1.0 : 0.0;
  }

  function ensureArwingSubGeo(arwing) {
    if (arwingSubGeoBuilt || !arwing?.rollSpinPivot) return;
    arwingSubGeoBuilt = true;
    const geo = collectMergedSubmergedGeo(arwing.rollSpinPivot);
    if (geo) {
      arwingSubGeo = geo;
      arwingSubMesh.geometry = geo;
    }
  }

  function registerSplashRipple(x, zWorld, widthScale = 1.0) {
    const slot = ripples[nextSplashRippleSlot];
    nextSplashRippleSlot = 1 + (nextSplashRippleSlot % (WATER_RIPPLE_SLOTS - 1));
    slot.set(x, zWorld, 0.0, clamp(0.45 + widthScale * 0.25, 0.4, 1.25));
  }

  function reset() {
    arwingSubMesh.visible = false;
    roosterL.mesh.visible = false;
    roosterR.mesh.visible = false;
    if (oceanMat) oceanMat.stencilWrite = false;
    SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value = 0.0;
    for (let i = 0; i < MAX_SUBMERGED_DEBRIS; i++) debrisOverlays[i].visible = false;
    for (let i = 0; i < WATER_RIPPLE_SLOTS; i++) ripples[i].set(0, 0, 99, 0);
    boilAccum = 0;
    sliceSprayAccum = 0;
    stats.wingPenetrationL = 0;
    stats.wingPenetrationR = 0;
    stats.arwingSubmergedVisible = false;
    stats.roosterActive = 0;
    stats.debrisSubmergedActive = 0;
    stats.ripplesActive = 0;
  }

  function updateRoosterSide(rooster, side, shipPos, tip, waterY, overWater, speedMul, bMix, jMix) {
    const pen = waterY - tip.y;
    if (pen <= 0.02 || overWater <= 0.1 || speedMul <= 0.12) {
      rooster.mesh.visible = false;
      return { pen: 0, cutX: tip.x, cutZ: tip.z };
    }
    const denom = shipPos.y - tip.y;
    const tCut = denom > 0.05 ? clamp((shipPos.y - waterY) / denom, 0.12, 1.0) : 1.0;
    const cutX = shipPos.x + (tip.x - shipPos.x) * tCut;
    const cutZ = shipPos.z + (tip.z - shipPos.z) * tCut;
    rooster.uniforms.uCutOrigin.value.set(cutX, waterY, cutZ);
    rooster.uniforms.uPenetration.value = pen;
    rooster.uniforms.uSpeedMul.value = speedMul;
    rooster.uniforms.uBiomeMix.value = bMix;
    rooster.uniforms.uJungleMix.value = jMix;
    rooster.uniforms.uAlphaScale.value = clamp((0.45 + pen * 0.65) * overWater * speedMul, 0, 1);
    rooster.mesh.visible = true;
    return { pen, cutX, cutZ };
  }

  function emitSliceSpray(waterVfx, side, cutX, waterY, cutZ, pen, forwardSpeed, bMix, simDt) {
    if (!waterVfx?.spawnMistPuff || simDt <= 0 || pen <= 0.03) return;
    sliceSprayAccum += (36 + pen * 34) * simDt;
    let emitted = 0;
    while (sliceSprayAccum >= 1 && emitted < 3) {
      sliceSprayAccum -= 1;
      emitted++;
      const r1 = (((emitted * 0.37 + cutX * 0.13) % 1) + 1) % 1;
      waterVfx.spawnMistPuff({
        x: cutX + side * (0.2 + r1 * 0.55),
        y: waterY + 0.35 + pen * 0.55,
        z: cutZ + 0.3 + r1 * 1.4,
        vx: side * (5.5 + pen * 4.2 + r1 * 3.5),
        vy: 5.0 + pen * 4.5 + r1 * 2.8,
        vz: clamp(forwardSpeed * 0.32, 8, 34),
        scale0: 0.75 + pen * 0.35,
        scale1: 2.3 + pen * 1.1,
        life: 0.34 + r1 * 0.16,
        alphaMax: 0.74,
        gravity: 12.5,
        tint: bMix,
      });
    }
  }

  function maybeEmitDebrisBoil(m, idx, waterY, bMix, simDt, waterVfx) {
    if (simDt <= 0 || m.position.y >= waterY || m.position.y <= waterY - 2.6 || !waterVfx?.spawnMistPuff) return;
    boilAccum += 12 * simDt;
    if (boilAccum < 1) return;
    boilAccum -= 1;
    waterVfx.spawnMistPuff({
      x: m.position.x,
      y: waterY + 0.12,
      z: m.position.z,
      vx: (idx % 2 === 0 ? 1 : -1) * 0.9,
      vy: 1.25,
      vz: 4.0,
      scale0: 0.55,
      scale1: 1.65,
      life: 0.42,
      alphaMax: 0.52,
      gravity: 5.5,
      tint: bMix,
    });
  }

  function stepDebrisSubmerged(arenas, waterY, level, bMix, jMix, renderScrollZ, simDt, waterVfx) {
    const pool = arenas?.debrisPool;
    let activeOv = 0;
    if (pool && pool.activeCount > 0) {
      for (let i = 0; i < pool.activeCount && activeOv < MAX_SUBMERGED_DEBRIS; i++) {
        const m = pool.slots[pool.activeIndices[i]].mesh;
        if (!m?.visible) continue;
        const py = m.position.y;
        if (py > waterY + 0.9 || py < waterY - 4.3 || m.position.z < -95 || m.position.z > 24) continue;
        if (getWaterSurfaceFactor(m.position.x, m.position.z - renderScrollZ, level, jMix) <= 0.1) continue;

        const ov = debrisOverlays[activeOv++];
        ov.geometry = m.geometry;
        ov.position.copy(m.position);
        ov.quaternion.copy(m.quaternion);
        ov.scale.copy(m.scale);
        ov.visible = true;
        maybeEmitDebrisBoil(m, i, waterY, bMix, simDt, waterVfx);
      }
    }
    for (let i = activeOv; i < MAX_SUBMERGED_DEBRIS; i++) debrisOverlays[i].visible = false;
    stats.debrisSubmergedActive = activeOv;
  }

  function stepArwingPenetration(
    arwing,
    state,
    waterY,
    level,
    bMix,
    jMix,
    renderScrollZ,
    forwardSpeed,
    speedMul,
    simDt,
    waterVfx,
    matrixFrameId = 0
  ) {
    const parts = state.shipDamage?.parts || null;
    computeWingTipPos(arwing, parts, -1, _tipL);
    computeWingTipPos(arwing, parts, 1, _tipR);
    const overL = getWaterSurfaceFactor(_tipL.x, _tipL.z - renderScrollZ, level, jMix);
    const overR = getWaterSurfaceFactor(_tipR.x, _tipR.z - renderScrollZ, level, jMix);
    const rL = updateRoosterSide(
      roosterL,
      -1,
      arwing.shipRoot.position,
      _tipL,
      waterY,
      overL,
      speedMul,
      bMix,
      jMix
    );
    const rR = updateRoosterSide(
      roosterR,
      1,
      arwing.shipRoot.position,
      _tipR,
      waterY,
      overR,
      speedMul,
      bMix,
      jMix
    );

    if (rL.pen <= 0.02 && rR.pen <= 0.02) {
      arwingSubMesh.visible = false;
      return { penL: rL.pen, penR: rR.pen, sliceCut: null };
    }
    ensureArwingSubGeo(arwing);
    if (arwingSubGeo) {
      if (!(matrixFrameId > 0 && arwing.shipRoot?.userData?._matrixFrameId === matrixFrameId)) {
        arwing.rollSpinPivot.updateMatrixWorld(true);
      }
      arwingSubMesh.matrixAutoUpdate = false;
      arwingSubMesh.matrix.copy(arwing.rollSpinPivot.matrixWorld);
      arwingSubMesh.matrixWorld.copy(arwing.rollSpinPivot.matrixWorld);
      arwingSubMesh.visible = true;
    }
    const deepSide = rL.pen >= rR.pen ? -1 : 1;
    const cut = rL.pen >= rR.pen ? rL : rR;
    emitSliceSpray(waterVfx, deepSide, cut.cutX, waterY, cut.cutZ, cut.pen, forwardSpeed, bMix, simDt);
    return { penL: rL.pen, penR: rR.pen, sliceCut: { side: deepSide, ...cut } };
  }

  function stepRipples(sliceCut, renderScrollZ, simDt) {
    if (sliceCut) {
      ripples[0].set(
        sliceCut.cutX,
        sliceCut.cutZ - renderScrollZ,
        0.12,
        clamp(0.45 + sliceCut.pen * 0.7, 0.45, 1.35)
      );
    } else if (ripples[0].w > 0.005) {
      ripples[0].z += simDt;
      ripples[0].w = Math.max(0, ripples[0].w - simDt * 1.4);
    }
    let activeRipples = ripples[0].w > 0.005 ? 1 : 0;
    for (let i = 1; i < WATER_RIPPLE_SLOTS; i++) {
      if (ripples[i].w > 0.005 && ripples[i].z < 2.6) {
        ripples[i].z += simDt;
        if (ripples[i].z >= 2.6) ripples[i].w = 0;
        else activeRipples++;
      }
    }
    return activeRipples;
  }

  function update({
    dt = 0,
    state,
    arwing,
    arenas = null,
    renderScrollZ = 0,
    waterVfx = null,
    matrixFrameId = 0,
  }) {
    if (!state || !arwing?.shipRoot) return;
    const level = state.level || 1;
    if (lastLevel !== -1 && (level !== lastLevel || Math.abs(renderScrollZ - lastScrollZ) > 60)) reset();
    lastLevel = level;
    lastScrollZ = renderScrollZ;

    const caps = state.fsm
      ? getStateCaps(state.fsm.current)
      : { shipVisible: true, simFrozen: false, ended: false };
    const simDt = caps.simFrozen ? 0 : Math.min(Math.max(dt, 0), 0.05);
    const waterY = state.plateauY || 0;
    const bMix = state.biomeMix || 0;
    const jMix = state.jungleMix || 0;
    const forwardSpeed = caps.phase === 2 ? 0 : Math.max(0, state.worldSpeed ?? 72);
    const speedMul = clamp(forwardSpeed / 72, 0, 1.45);

    submergedUniforms.uWaterY.value = waterY;
    submergedUniforms.uBiomeMix.value = bMix;
    submergedUniforms.uJungleMix.value = jMix;

    const activeOk = Boolean(caps.shipVisible && !caps.ended && arwing.shipRoot.visible);
    let wingRes = { penL: 0, penR: 0, sliceCut: null };
    if (activeOk) {
      wingRes = stepArwingPenetration(
        arwing,
        state,
        waterY,
        level,
        bMix,
        jMix,
        renderScrollZ,
        forwardSpeed,
        speedMul,
        simDt,
        waterVfx,
        matrixFrameId
      );
    } else {
      arwingSubMesh.visible = false;
      roosterL.mesh.visible = false;
      roosterR.mesh.visible = false;
    }

    const activeRipples = stepRipples(wingRes.sliceCut, renderScrollZ, simDt);
    SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value =
      settings?.preset !== 'MOBILE' && activeRipples > 0 ? 1.0 : 0.0;

    stepDebrisSubmerged(arenas, waterY, level, bMix, jMix, renderScrollZ, simDt, waterVfx);
    if (oceanMat) {
      oceanMat.stencilWrite = arwingSubMesh.visible || stats.debrisSubmergedActive > 0;
    }

    stats.wingPenetrationL = Number(wingRes.penL.toFixed(2));
    stats.wingPenetrationR = Number(wingRes.penR.toFixed(2));
    stats.arwingSubmergedVisible = arwingSubMesh.visible;
    stats.roosterActive = (roosterL.mesh.visible ? 1 : 0) + (roosterR.mesh.visible ? 1 : 0);
    stats.ripplesActive = activeRipples;
  }

  function dispose() {
    reset();
    setDebug(false);
    scene.remove(arwingSubMesh, roosterL.mesh, roosterR.mesh);
    for (let i = 0; i < MAX_SUBMERGED_DEBRIS; i++) scene.remove(debrisOverlays[i]);
    if (arwingSubGeo) arwingSubGeo.dispose();
    fallbackGeo.dispose();
    roosterGeo.dispose();
    submergedMat.dispose();
    roosterL.mat.dispose();
    roosterR.mat.dispose();
  }

  return {
    arwingSubMesh,
    debrisOverlays,
    roosterL: roosterL.mesh,
    roosterR: roosterR.mesh,
    compileTargets: [arwingSubMesh, roosterL.mesh],
    registerSplashRipple,
    setDebug,
    update,
    reset,
    dispose,
    getStats: () => ({ ...stats }),
  };
}
