// @ts-check
import * as THREE from 'three';
import { RCS_JET_SPECS } from '../core/worldSpecs.js';
import { bakeGroupVertexAO } from '../graphics/aoBaker.js';
import {
  mergeStaticParts,
  freezeStaticMatrices,
  addPart,
  addGroup,
  mkShaderMat,
  disposeAll,
  RENDER_ORDER,
  U,
  cyl,
  ico,
} from './loft.js';
import {
  ARWING_PART_INDEX,
  STUB_PARENTS,
  toLathe,
  setFloatAttrs,
  pushGeoVerts,
  appendThrusterPetals,
  buildFuselageAndCanopy,
  buildGDiffuserBlades,
  buildCrankedMainWings,
  buildFractureStubs,
  mergeConformalShellGeometries,
} from './arwingGeometry.js';
import {
  isLowPreset,
  ARWING_BAKED_AO_MAT_KEYS,
  createArwingDepthMaterial,
  createArwingMaterials,
  createPbrController,
  applyArwingBakedAoUvs,
} from './arwingAppearance.js';

/** Re-exported Arwing part-index constants and debris geometry builder from `arwingGeometry.js`. */
export { ARWING_PART_INDEX, ARWING_NOZZLE_MASK, createArwingDebrisGeometries } from './arwingGeometry.js';
/** Re-exported RCS thruster nozzle specs from `arwingAppearance.js`. */
export { RCS_JET_SPECS };

/**
 * @typedef {import('./arwingAppearance.js').ArwingTextures} ArwingTextures
 * @typedef {Object} ArwingRigOptions
 * @property {string} [preset] Graphics quality preset (`'MOBILE'`, `'PERFORMANCE'`, `'HIGH'`, etc.).
 * @property {boolean} [usePhysicalHull] Override physical clearcoat/iridescence toggle.
 *
 * @typedef {Object} RcsAcc
 * @property {number[]} pos
 * @property {number[]} norm
 * @property {number[]} uv
 * @property {number[]} jetIdx
 * @property {number[]} jetOrigin
 * @property {number[]} jetAxis
 * @property {number[]} jetLayer
 *
 * @typedef {Object} PlumeAcc
 * @property {number[]} pos
 * @property {number[]} norm
 * @property {number[]} uv
 * @property {number[]} part
 * @property {number[]} layer
 * @property {number[]} origin
 */

const ROLL_DISC_V = /* glsl */ `varying vec2 vLocalPos; void main(){ vLocalPos = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ROLL_DISC_F = /* glsl */ `
  uniform float uTime, uProgress, uOpacity, uRollDir, uDeflectFlash; uniform vec3 uColorInner, uColorOuter; varying vec2 vLocalPos;
  void main() {
    float rn = clamp((length(vLocalPos) - 0.95) / 4.35, 0.0, 1.0); if (rn <= 0.001 || rn >= 0.999) discard;
    float ang = atan(vLocalPos.y, vLocalPos.x), spin = uTime * 19.0 * uRollDir + uProgress * 12.56637 * uRollDir;
    float wb = 0.52 + 0.48 * cos((ang - spin) * 2.0), am = mix(wb, wb * (0.55 + 0.45 * sin((ang - spin * 1.45 + rn * 2.6 * uRollDir) * 3.0 + sin(rn * 12.0))), 0.55);
    float r = exp(-pow((rn - 0.30) / 0.065, 2.0)) * 0.42 + exp(-pow((rn - 0.62) / 0.075, 2.0)) * 0.68 + exp(-pow((rn - 0.86) / 0.055, 2.0)) * 0.92;
    float d = (r * (0.28 + 0.72 * am) + exp(-pow((rn - 0.93) / 0.028, 2.0)) * 0.65 * (0.35 + 0.65 * wb)) * smoothstep(0.0, 0.14, rn) * (1.0 - smoothstep(0.88, 1.0, rn));
    vec3 col = mix(uColorInner, uColorOuter, smoothstep(0.18, 0.86, rn)) + vec3(0.75, 0.95, 1.0) * (uDeflectFlash * 1.65);
    float a = clamp(d * (0.44 + uDeflectFlash * 0.56) * uOpacity, 0.0, 1.0); if (a < 0.008) discard; gl_FragColor = vec4(col * a, a);
  }
`;
const ROLL_SHROUD_V = /* glsl */ `varying vec2 vUv; varying vec3 vNormalView, vViewPos; void main(){ vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vViewPos = -mv.xyz; vNormalView = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv; }`;
const ROLL_SHROUD_F = /* glsl */ `
  uniform float uTime, uProgress, uOpacity, uRollDir, uDeflectFlash, uPhaseMode; uniform vec3 uColorInner, uColorOuter; varying vec2 vUv; varying vec3 vNormalView, vViewPos;
  void main() {
    float fr = pow(1.0 - abs(dot(normalize(vNormalView), normalize(vViewPos))), 1.55), ax = smoothstep(0.0, 0.22, vUv.y) * (1.0 - smoothstep(0.76, 1.0, vUv.y));
    float b = smoothstep(0.32, 0.94, 0.5 + 0.5 * sin(vUv.x * 12.5663706 - vUv.y * 5.2 * uRollDir - uTime * 18.0 * uRollDir - uProgress * 9.0 * uRollDir));
    float rm = (0.06 + 0.42 * b * (0.45 + 0.55 * sin(vUv.x * 37.6991118 + vUv.y * 8.0 * uRollDir - uTime * 24.0 * uRollDir)) + 0.52 * fr) * ax;
    float pm = (0.14 + 0.28 * (0.5 + 0.5 * sin(vUv.x * 37.6991118 + uTime * 2.2) * sin(vUv.y * 18.85)) + 0.55 * fr) * ax;
    vec3 col = mix(uColorOuter, uColorInner, clamp(fr + uDeflectFlash * 0.6, 0.0, 1.0)) + vec3(0.65, 0.92, 1.0) * (uDeflectFlash * 1.45);
    float a = clamp(mix(rm, pm, uPhaseMode) * (0.38 + uDeflectFlash * 0.52) * uOpacity, 0.0, 1.0); if (a < 0.008) discard; gl_FragColor = vec4(col * a, a);
  }
`;
/** @type {THREE.ShaderMaterialParameters} */
const ADD_DBL = { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide };

function buildBarrelRollVortex(attitudePivot) {
  const uniforms = {
    uTime: U(0),
    uProgress: U(0),
    uOpacity: U(0),
    uRollDir: U(1),
    uDeflectFlash: U(0),
    uPhaseMode: U(0),
    uColorInner: U(new THREE.Color(0.55, 0.88, 1)),
    uColorOuter: U(new THREE.Color(0.24, 0.74, 0.98)),
  };
  const discMat = mkShaderMat(ROLL_DISC_V, ROLL_DISC_F, uniforms, 'arwing-roll-vortex-disc-v1', ADD_DBL);
  const shroudMat = mkShaderMat(ROLL_SHROUD_V, ROLL_SHROUD_F, uniforms, 'arwing-roll-vortex-shroud-v1', ADD_DBL);
  const group = addGroup(attitudePivot);
  group.visible = false;
  const disc = addPart(group, new THREE.RingGeometry(0.95, 5.3, 36, 1), discMat, [0, 0.05, 0.72]);
  const shroud = addPart(group, cyl(3.45, 4.35, 6.2, 28, 1, true).rotateX(Math.PI / 2), shroudMat, [0, 0.04, 0.6]);
  return { group, disc, shroud, discMat, shroudMat, uniforms };
}

const SHELL_V = /* glsl */ `
  attribute float aPartId; uniform float uPartHealth[7]; varying vec3 vNormalView, vViewPos, vLocalPos; varying float vPartHealth;
  void main() {
    vPartHealth = uPartHealth[int(aPartId + 0.5)]; vLocalPos = position;
    vec4 mv = modelViewMatrix * vec4(position + normal * 0.062, 1.0); vViewPos = -mv.xyz; vNormalView = normalize(normalMatrix * normal);
    gl_Position = vPartHealth < 0.0 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
  }
`;
const SHELL_F = /* glsl */ `
  uniform float uTime, uProgress, uIntensity; uniform vec3 uColorInner, uColorOuter; varying vec3 vNormalView, vViewPos, vLocalPos; varying float vPartHealth;
  void main() {
    if (vPartHealth < 0.0) discard;
    float ndv = 1.0 - abs(dot(normalize(vNormalView), normalize(vViewPos))), fr = ndv * ndv;
    float dz = clamp(1.0 - abs(clamp((vLocalPos.z + 4.4) * 0.125, 0.0, 1.0) - uProgress) * 3.2, 0.0, 1.0);
    float b0 = 1.0 - min(abs(sin(vLocalPos.x * 9.5 + vLocalPos.z * 6.5 - uTime * 26.0)), abs(sin(vLocalPos.y * 12.0 - vLocalPos.z * 11.0 + uTime * 31.0))), bolt = (b0 * b0) * (b0 * b0);
    vec3 col = mix(uColorOuter, uColorInner, clamp(fr * 0.65 + bolt * 0.85 + dz * dz * 0.5, 0.0, 1.0));
    float a = clamp((fr * 0.92 + dz * dz * 0.85 + bolt * 1.15) * uIntensity, 0.0, 1.0); if (a < 0.01) discard; gl_FragColor = vec4(col * (1.2 + uIntensity * 1.15) * a, a);
  }
`;

function buildArwingEnergyShell(rollSpinPivot, sourceMeshes, uPartHealth) {
  const uniforms = {
    uPartHealth,
    uTime: U(0),
    uProgress: U(0),
    uIntensity: U(0),
    uColorInner: U(new THREE.Color(2.4, 1.85, 0.55)),
    uColorOuter: U(new THREE.Color(1.45, 0.92, 0.16)),
  };
  const mat = mkShaderMat(SHELL_V, SHELL_F, uniforms, 'arwing-energy-shell-v1', {
    ...ADD_DBL,
    side: THREE.FrontSide,
  });
  const mesh = addPart(rollSpinPivot, mergeConformalShellGeometries(sourceMeshes.map((m) => m.geometry)), mat);
  Object.assign(mesh, {
    visible: false,
    castShadow: false,
    receiveShadow: false,
    renderOrder: RENDER_ORDER.ADDITIVE_ENERGY_FX,
    userData: { isEnergyShell: true },
  });
  return { mesh, mat, uniforms };
}

const RCS_V = /* glsl */ `
  attribute float aJetIdx, aJetLayer; attribute vec3 aJetOrigin, aJetAxis; uniform float uJetPower[10], uTime;
  varying vec2 vUv; varying float vPower, vLayer; varying vec3 vNormalView, vViewPos;
  float pickJetPower(float i) {
    if (i < 0.5) return uJetPower[0]; if (i < 1.5) return uJetPower[1]; if (i < 2.5) return uJetPower[2];
    if (i < 3.5) return uJetPower[3]; if (i < 4.5) return uJetPower[4]; if (i < 5.5) return uJetPower[5];
    if (i < 6.5) return uJetPower[6]; if (i < 7.5) return uJetPower[7]; if (i < 8.5) return uJetPower[8]; return uJetPower[9];
  }
  void main() {
    vUv = uv; vLayer = aJetLayer; float pwr = pickJetPower(aJetIdx); vPower = pwr; vec3 lo = position - aJetOrigin, pos = aJetOrigin;
    if (pwr > 0.005) {
      float fl = 1.0 + 0.09 * sin(uTime * 86.0 + aJetIdx * 2.3 + uv.y * 5.0), ax = dot(lo, aJetAxis);
      pos += aJetAxis * (ax * (0.58 + pwr * 1.95) * fl) + (lo - aJetAxis * ax) * (0.72 + pwr * 0.48) * (1.0 + 0.04 * (fl - 1.0));
    }
    vec4 mv = modelViewMatrix * vec4(pos, 1.0); vViewPos = -mv.xyz; vNormalView = normalize(normalMatrix * normal); gl_Position = projectionMatrix * mv;
  }
`;
const RCS_F = /* glsl */ `
  uniform float uTime; varying vec2 vUv; varying float vPower, vLayer; varying vec3 vNormalView, vViewPos;
  void main() {
    if (vPower <= 0.005) discard;
    float f = pow(clamp(abs(dot(normalize(vNormalView), normalize(vViewPos))), 0.0, 1.0), 0.72), y = vUv.y;
    float fade = smoothstep(0.0, 0.09, y) * (1.0 - smoothstep(0.32, 1.0, y));
    float st = 0.62 + 0.38 * sin(vUv.x * 18.849556 + sin(y * 10.0) * 0.9 - uTime * 34.0), mc = 0.68 + 0.32 * cos(y * 25.1327 - uTime * 62.0);
    vec3 col = mix(mix(vec3(0.58, 0.90, 1.0), vec3(0.18, 0.68, 0.98), smoothstep(0.08, 0.78, y)), vec3(0.92, 0.98, 1.0), clamp(vLayer * 0.85 + (1.0 - smoothstep(0.0, 0.28, y)) * 0.65, 0.0, 1.0));
    float a = clamp(mix(st * 0.62, mc * 1.05, vLayer) * fade * mix(f, mix(0.48, 1.0, f), vLayer) * (0.58 + vPower * 0.62) * vPower, 0.0, 1.0);
    if (a < 0.01) discard; gl_FragColor = vec4(col * a * (1.05 + vLayer * 0.42), a);
  }
`;

const [_rcsUp, _rcsFlip, _rcsDir, _rcsQuat, _rcsMat] = [
  new THREE.Vector3(0, 1, 0),
  new THREE.Vector3(1, 0, 0),
  new THREE.Vector3(),
  new THREE.Quaternion(),
  new THREE.Matrix4(),
];

function appendRcsCone(acc, coneGeo, spec, jetIdx, layerVal) {
  const g = coneGeo.clone().scale(spec.radMul || 1, spec.lenMul || 1, spec.radMul || 1);
  _rcsDir.set(.../** @type {[number, number, number]} */ (spec.dir)).normalize();
  if (_rcsDir.y < -0.999) _rcsQuat.setFromAxisAngle(_rcsFlip, Math.PI);
  else _rcsQuat.setFromUnitVectors(_rcsUp, _rcsDir);
  g.applyMatrix4(_rcsMat.makeRotationFromQuaternion(_rcsQuat)).translate(
    .../** @type {[number, number, number]} */ (spec.origin)
  );
  pushGeoVerts(acc, g, (a) => {
    a.jetIdx.push(jetIdx);
    a.jetOrigin.push(...spec.origin);
    a.jetAxis.push(_rcsDir.x, _rcsDir.y, _rcsDir.z);
    a.jetLayer.push(layerVal);
  });
  g.dispose();
}

function buildWingRcsThrusters(rollSpinPivot) {
  const outer = cyl(0.26, 0.042, 1, 10, 1, true).translate(0, 0.5, 0);
  const inner = cyl(0.088, 0.028, 0.54, 8, 1, true).translate(0, 0.27, 0);
  /** @type {RcsAcc} */
  const acc = { pos: [], norm: [], uv: [], jetIdx: [], jetOrigin: [], jetAxis: [], jetLayer: [] };
  RCS_JET_SPECS.forEach((s, i) => (appendRcsCone(acc, outer, s, i, 0), appendRcsCone(acc, inner, s, i, 1)));
  disposeAll(outer, inner);
  const geo = setFloatAttrs(new THREE.BufferGeometry(), [
    ['position', acc.pos, 3],
    ['normal', acc.norm, 3],
    ['uv', acc.uv, 2],
    ['aJetIdx', acc.jetIdx, 1],
    ['aJetOrigin', acc.jetOrigin, 3],
    ['aJetAxis', acc.jetAxis, 3],
    ['aJetLayer', acc.jetLayer, 1],
  ]);
  geo.computeBoundingSphere();
  const powerArr = new Float32Array(RCS_JET_SPECS.length);
  const uniforms = { uJetPower: U(powerArr), uTime: U(0) };
  const mat = mkShaderMat(RCS_V, RCS_F, uniforms, 'arwing-wing-rcs-jets-v2', ADD_DBL);
  const mesh = addPart(rollSpinPivot, geo, mat);
  mesh.visible = mesh.frustumCulled = false;
  return { mesh, mat, uniforms, powerArr, specs: RCS_JET_SPECS };
}

const PLUME_V = /* glsl */ `
  attribute float aPlumePart, aPlumeLayer; attribute vec3 aPlumeOrigin;
  uniform float uTime, uThrust, uBoostMix, uBrakeMix, uHoverMix, uPartHealth[7];
  varying vec2 vUv; varying float vLayer, vFacing, vAlive;
  void main() {
    vUv = uv; vLayer = aPlumeLayer; vAlive = uPartHealth[int(aPlumePart + 0.5)] >= 0.0 ? 1.0 : 0.0;
    vec3 lo = position - aPlumeOrigin, pos = aPlumeOrigin;
    if (vAlive > 0.5) {
      float hp = 1.0 + uHoverMix * 0.085 * sin(uTime * 7.5 + aPlumePart * 1.7);
      float fl = 1.0 + (0.055 + uBoostMix * 0.055) * sin(uTime * (64.0 + uBoostMix * 38.0) + aPlumePart * 2.3 + uv.y * 7.0);
      float bLen = mix(mix(mix(0.88 + uThrust * 0.42, (0.88 + uThrust * 0.42) * 1.48, uBoostMix), 0.48, uBrakeMix), 0.76 * hp, uHoverMix * (1.0 - uBoostMix) * (1.0 - uBrakeMix));
      float rS = (0.92 + uThrust * 0.14 + uBoostMix * 0.18 - uBrakeMix * 0.14) * hp;
      pos += vec3(lo.x * rS, lo.y * rS - lo.z * 0.085, lo.z * bLen * fl);
    }
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    vFacing = pow(clamp(abs(dot(normalize(normalMatrix * normal), normalize(-mv.xyz))), 0.0, 1.0), 0.65); gl_Position = projectionMatrix * mv;
  }
`;
const PLUME_F = /* glsl */ `
  uniform float uTime, uThrust, uBoostMix, uBrakeMix, uHoverMix; varying vec2 vUv; varying float vLayer, vFacing, vAlive;
  vec3 rCol(vec3 c, vec3 bo, vec3 br, vec3 hv, float brK, float hvK, float hEff) { return mix(mix(mix(c, bo, uBoostMix), br, uBrakeMix * brK), hv, hEff * hvK); }
  void main() {
    if (vAlive < 0.5) discard;
    float y = vUv.y, nIn = smoothstep(0.0, 0.07, y), tOut = pow(clamp(1.0 - smoothstep(0.14, 1.0, y), 0.0, 1.0), 1.25);
    float mc = (0.76 - uBoostMix * 0.08) + (0.24 + uBoostMix * 0.18) * cos(y * mix(28.0, 42.0, uBoostMix) - uTime * mix(68.0, 112.0, uBoostMix));
    float st = 0.74 + 0.26 * sin(vUv.x * 25.1327 - uTime * (36.0 + uBoostMix * 28.0) + sin(y * 10.0));
    float hEff = uHoverMix * (1.0 - uBoostMix) * (1.0 - uBrakeMix);
    vec3 hC = rCol(vec3(3.4, 2.85, 3.2), vec3(3.7, 3.9, 4.4), vec3(2.35, 1.45, 0.95), vec3(2.4, 3.6, 3.2), 0.72, 0.68, hEff);
    vec3 mP = rCol(vec3(2.2, 0.75, 2.55), vec3(2.6, 0.65, 3.65), vec3(1.45, 0.68, 0.92), vec3(0.45, 2.25, 2.45), 0.75, 0.78, hEff);
    vec3 mB = rCol(vec3(0.32, 0.65, 3.45), vec3(0.28, 1.15, 4.15), vec3(0.26, 0.34, 1.45), vec3(0.16, 1.95, 2.15), 0.78, 0.82, hEff);
    vec3 tC = rCol(vec3(0.14, 1.65, 3.35), vec3(0.38, 2.45, 4.25), vec3(0.24, 0.42, 1.25), vec3(0.18, 2.35, 1.75), 0.80, 0.85, hEff);
    float iSc = 1.0 + uBoostMix * 0.32 - uBrakeMix * 0.34 + hEff * 0.06 * sin(uTime * 7.5); vec3 col; float a;
    if (vLayer > 1.5) { col = mix(mP * 1.15, hC, 1.0 - smoothstep(0.0, 0.48, y)); a = clamp(nIn * pow(clamp(1.0 - smoothstep(0.0, 0.85, y), 0.0, 1.0), 1.4) * mix(0.65, 1.0, vFacing) * 0.96 * iSc, 0.0, 1.0); }
    else if (vLayer > 0.5) { col = mix(mix(mP, mB, smoothstep(0.05, 0.34, y)), tC, smoothstep(0.32, 0.80, y)); a = clamp(nIn * tOut * mc * mix(0.55, 1.0, vFacing) * (0.76 + uThrust * 0.24) * iSc, 0.0, 0.98); }
    else { col = mix(mix(mP * 0.75, mB * 0.82, smoothstep(0.06, 0.42, y)), tC * 0.75, smoothstep(0.42, 0.92, y)); a = clamp(nIn * tOut * st * vFacing * (0.48 + uThrust * 0.22) * iSc, 0.0, 0.82); }
    if (a < 0.01) discard; gl_FragColor = vec4(col * a, a);
  }
`;

function buildTriPlumeAssembly(rollSpinPivot, uPartHealth, uBoostMix = U(0)) {
  /** @type {PlumeAcc} */
  const acc = { pos: [], norm: [], uv: [], part: [], layer: [], origin: [] };
  const cz = (rt, rb, l, seg, tz) =>
    cyl(rt, rb, l, seg, 1, true)
      .rotateX(Math.PI / 2)
      .translate(0, 0, tz);
  /** @type {Array<[[number, number, number], number, number, number]>} */
  const plumeSpecs = [
    [[0, 0.03, 2.34], ARWING_PART_INDEX.core, 0.3, 3.35],
    [[-0.88, -0.02, 2.3], ARWING_PART_INDEX.gdiff_l, 0.23, 2.95],
    [[0.88, -0.02, 2.3], ARWING_PART_INDEX.gdiff_r, 0.23, 2.95],
  ];
  for (const [origin, pid, r, l] of plumeSpecs) {
    /** @type {Array<[THREE.BufferGeometry, number]>} */
    const layers = [
      [cz(r * 0.03, r * 1.32, l, 16, l * 0.5), 0],
      [cz(r * 0.02, r * 0.86, l * 0.84, 16, l * 0.42), 1],
      [cz(r * 0.02, r * 0.64, l * 0.44, 14, l * 0.22), 2],
      [
        ico(r * 0.56, 1)
          .scale(1, 1, 1.65)
          .translate(0, 0, r * 0.55),
        2,
      ],
    ];
    for (const [g, lv] of layers) {
      g.translate(...origin);
      pushGeoVerts(acc, g, (a) => (a.part.push(pid), a.layer.push(lv), a.origin.push(...origin)));
      g.dispose();
    }
  }
  const geo = setFloatAttrs(new THREE.BufferGeometry(), [
    ['position', acc.pos, 3],
    ['normal', acc.norm, 3],
    ['uv', acc.uv, 2],
    ['aPlumePart', acc.part, 1],
    ['aPlumeLayer', acc.layer, 1],
    ['aPlumeOrigin', acc.origin, 3],
  ]);
  geo.computeBoundingSphere();
  const uniforms = {
    uTime: U(0),
    uThrust: U(0.5),
    uBoostMix,
    uBrakeMix: U(0),
    uHoverMix: U(0),
    uPartHealth,
  };
  const plumeGroup = addGroup(rollSpinPivot);
  addPart(plumeGroup, geo, mkShaderMat(PLUME_V, PLUME_F, uniforms, 'arwing-tri-plume-v2', ADD_DBL)).frustumCulled =
    false;
  const shockDiamond = new THREE.Object3D();
  plumeGroup.add(shockDiamond);
  return { plumeGroup, shockDiamond, uniforms };
}

/**
 * Creates the 3-tier hierarchical Star Fox Arwing MK-IV rig (`shipRoot -> attitudePivot -> rollSpinPivot`),
 * complete with GPU part damage masking, fracture stubs, tri-plume exhaust, wing RCS jets, barrel-roll vortex, and PBR/AO controller.
 * @param {ArwingTextures} [textures={}]
 * @param {ArwingRigOptions} [opts={}]
 */
export function createArwingRig(textures = {}, opts = {}) {
  const shipRoot = new THREE.Group();
  const attitudePivot = addGroup(shipRoot);
  const rollSpinPivot = addGroup(attitudePivot);
  const partHealthArr = new Float32Array([1, 1, 1, 1, 1, 1, 1]);
  const uHP = { value: partHealthArr };
  const uBoostMix = U(0);
  const lowPreset = isLowPreset(opts.preset);
  const usePhysicalHull = opts.usePhysicalHull ?? !lowPreset;
  const partDepthMat = createArwingDepthMaterial(uHP);
  const mats = createArwingMaterials(textures, uHP, { usePhysicalHull, uBoostHeat: uBoostMix });
  const buckets = /** @type {import('./loft.js').StaticPartEntry[][]} */ (Array.from({ length: 7 }, () => []));

  const { canopyMesh, pilotVisor } = buildFuselageAndCanopy(buckets, mats);
  const rudders = buildGDiffuserBlades(rollSpinPivot, buckets, mats);
  const ailerons = buildCrankedMainWings(rollSpinPivot, buckets, mats);
  const nozzle = toLathe([0.24, 0, 0.41, 0.14, 0.43, 0.44, 0.34, 0.62, 0.28, 0.62, 0.26, 0.18], 18);
  buckets[5].push([nozzle, [0, 0.03, 1.96], null, ARWING_PART_INDEX.core]);
  appendThrusterPetals(buckets[5], buckets[2], 0, 0.03, 2.585, 0.31, 0.173, 12, ARWING_PART_INDEX.core, null);

  // Preserve exact first-9 child order [white..cyan, pilotVisor, canopyMesh] for ThreeArwingInspector CAD explode
  for (const ch of [...rudders, ...ailerons]) rollSpinPivot.remove(ch);
  const matKeys = [...ARWING_BAKED_AO_MAT_KEYS, 'hdrCyanMat'];
  /** @type {THREE.Mesh[]} */
  const bakedAoHullMeshes = [];
  matKeys.forEach((mk, i) => {
    const mesh = mergeStaticParts(buckets[i], mats[mk], { withPartId: true });
    mesh.name = `arwing_${mk}`;
    mesh.customDepthMaterial = partDepthMat;
    if (i < ARWING_BAKED_AO_MAT_KEYS.length) bakedAoHullMeshes.push(mesh);
    rollSpinPivot.add(mesh);
  });
  rollSpinPivot.add(pilotVisor, canopyMesh, ...rudders, ...ailerons);
  bakeGroupVertexAO(rollSpinPivot, { radius: 2.2, strength: 1.6, minAo: 0.3, hemiWeight: 0.35 });
  applyArwingBakedAoUvs(bakedAoHullMeshes);

  const fractureStubs = buildFractureStubs(rollSpinPivot, mats);
  const {
    plumeGroup,
    shockDiamond,
    uniforms: triPlumeUniforms,
  } = buildTriPlumeAssembly(rollSpinPivot, uHP, uBoostMix);
  const { contrailMat } = mats;
  const contrailGeo = new THREE.PlaneGeometry(0.05, 4.6).rotateX(-Math.PI / 2).translate(0, 0, 2.3);
  const contrails = [-1, 1].map((s) => addPart(rollSpinPivot, contrailGeo, contrailMat, [s * 3.82, 0.35, 3.52]));
  const rcsThrusters = buildWingRcsThrusters(rollSpinPivot);
  const rollVortex = buildBarrelRollVortex(attitudePivot);
  const energyShell = buildArwingEnergyShell(
    rollSpinPivot,
    [0, 1, 3].map((i) => /** @type {THREE.Mesh} */ (rollSpinPivot.children[i])),
    uHP
  );
  freezeStaticMatrices(rollSpinPivot, [
    ...rudders,
    ...ailerons,
    plumeGroup,
    ...contrails,
    rcsThrusters.mesh,
    energyShell.mesh,
  ]);

  /**
   * Synchronizes GPU part health uniforms, control surface visibility, wingtip contrails, and charred fracture stubs.
   * @param {{ parts?: Record<string, { hp: number, maxHp: number, detached?: boolean }> } | null | undefined} shipDamage
   * @returns {void}
   */
  const syncDamageVisuals = (shipDamage) => {
    const parts = shipDamage?.parts;
    if (!parts) {
      partHealthArr.fill(1);
      for (let i = 0; i < 2; i++) ailerons[i].visible = rudders[i].visible = contrails[i].visible = true;
      for (const stub of Object.values(fractureStubs)) stub.visible = false;
      return;
    }
    for (const [id, idx] of Object.entries(ARWING_PART_INDEX)) {
      const rec = parts[id];
      partHealthArr[idx] = !rec ? 1 : rec.detached ? -1 : Math.max(0, Math.min(1, rec.hp / rec.maxHp));
    }
    [ailerons[0].visible, ailerons[1].visible] = [!parts.wing_inner_l?.detached, !parts.wing_inner_r?.detached];
    [rudders[0].visible, rudders[1].visible] = [!parts.gdiff_l?.detached, !parts.gdiff_r?.detached];
    [contrails[0].visible, contrails[1].visible] = [!parts.wing_tip_l?.detached, !parts.wing_tip_r?.detached];
    for (const [id, stub] of Object.entries(fractureStubs)) {
      const pid = STUB_PARENTS[/** @type {keyof typeof STUB_PARENTS} */ (id)];
      stub.visible = Boolean(parts[id]?.detached && (!pid || !parts[pid]?.detached));
    }
  };
  const [reticleNear, reticleFar] = [new THREE.Object3D(), new THREE.Object3D()];
  shipRoot.add(reticleNear, reticleFar);

  const pbrCtrl = createPbrController(mats, { lowPreset, uBoostMix });
  if (textures?.arwingAoMap) pbrCtrl.setBakedAoAtlas(textures.arwingAoMap);
  if (textures?.arwingFrameNormalMap || textures?.arwingSlateNormalMap) {
    pbrCtrl.setMechanicalPbr({
      frameNormal: textures.arwingFrameNormalMap,
      frameOrmh: textures.arwingFrameOrmhMap,
      slateNormal: textures.arwingSlateNormalMap,
      slateOrmh: textures.arwingSlateOrmhMap,
    });
  }
  return {
    shipRoot,
    attitudePivot,
    rollSpinPivot,
    ailerons,
    rudders,
    plumeGroup,
    shockDiamond,
    triPlumeUniforms,
    contrails,
    contrailMat,
    rollRibbon: rollVortex.group,
    rollVortex,
    energyShell,
    rcsThrusters,
    hexMat: rollVortex.shroudMat,
    reticleNear,
    reticleFar,
    partHealthArr,
    fractureStubs,
    syncDamageVisuals,
    /** Returns the 6 baked-AO Arwing hull geometries in material-bucket order. @returns {THREE.BufferGeometry[]} */
    getBakedAoGeometries: () => bakedAoHullMeshes.map((m) => m.geometry),
    ...pbrCtrl,
  };
}
