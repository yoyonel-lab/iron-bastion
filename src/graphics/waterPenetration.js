// @ts-check
/**
 * Water penetration effects: stencil-gated underwater refraction overlays for Arwing & debris,
 * wingtip rooster-tail water slices, slice spray mist, and analytical water surface ripple normals.
 *
 * @module graphics/waterPenetration
 */

import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { evalWaterYAtZ, resolveAltitudeFrame } from '../core/altitudeContract.js';
import { getWaterSurfaceFactor } from '../core/waterSurface.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import { WATER_SWELL_GLSL } from './waterShaders.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadowShader.js';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';

/** Maximum simultaneous analytical ripple rings (`slot 0` = Arwing wingtip wake, `1..3` = impact splashes). */
export const WATER_RIPPLE_SLOTS = 4;
const MAX_SUBMERGED_DEBRIS = 12;
const MIN_WING_PENETRATION_M = 0.02;
const MAX_DEBRIS_SUBMERGE_DEPTH_M = 4.3;
const MIN_RIPPLE_WEIGHT = 0.005;
const MAX_RIPPLE_AGE_S = 2.6;
const _tipL = /* @__PURE__ */ new THREE.Vector3();
const _tipR = /* @__PURE__ */ new THREE.Vector3();
const _qShip = /* @__PURE__ */ new THREE.Quaternion();
const _worldMat = /* @__PURE__ */ new THREE.Matrix4();
const _tmpVec = /* @__PURE__ */ new THREE.Vector3();
const _tmpNorm = /* @__PURE__ */ new THREE.Vector3();
const _tmpNormMat = /* @__PURE__ */ new THREE.Matrix3();
const _tmpCol = /* @__PURE__ */ new THREE.Color();

/**
 * Shared water ripple uniforms: `uWaterRipples` `(wx, wzWorld, ageSec, strength)` array and enable/debug flags.
 */
export const SHARED_WATER_PENETRATION_UNIFORMS = {
  uWaterRipples: {
    value: Array.from({ length: WATER_RIPPLE_SLOTS }, () => /* @__PURE__ */ new THREE.Vector4(0, 0, 99, 0)),
  },
  uWaterRippleEnabled: { value: 1.0 },
  uWaterPenDebug: { value: 0.0 },
};

/**
 * GLSL fragment snippet exposing `evalWaterRipplesSlope(wx, wzW)` and `evalWaterPenDebugColor(wx, wzW)`.
 */
export const WATER_RIPPLE_FRAG_PARS = `${ANALYTICAL_GRID_FRAG_PARS}
uniform vec4 uWaterRipples[${WATER_RIPPLE_SLOTS}];uniform float uWaterRippleEnabled,uWaterPenDebug;
vec2 evalWaterRipplesSlope(float wx,float wzW){if(uWaterRippleEnabled<0.5)return vec2(0.0);vec2 sl=vec2(0.0);for(int i=0;i<${WATER_RIPPLE_SLOTS};i++){vec4 rp=uWaterRipples[i];if(rp.w<=0.005||rp.z>2.6)continue;vec2 d=vec2(wx-rp.x,wzW-rp.y);float r2=dot(d,d);if(r2>360.0)continue;float r=sqrt(r2+0.04),wf=rp.z*9.5,rw=cos((r-wf)*4.4)*exp(-pow((r-wf)/(1.35+rp.z*1.15),2.0))*exp(-rp.z*1.35)*rp.w,ch=i==0?sin(r*6.5-uTime*18.0)*exp(-r*0.42)*rp.w*0.46:0.0;sl+=(d/r)*(rw*0.36+ch);}return clamp(sl,vec2(-0.65),vec2(0.65));}
vec3 evalWaterPenDebugColor(float wx,float wzW){vec2 g=vec2(wx,wzW)*0.25;vec3 b=mix(vec3(0.11,0.17,0.24),vec3(0.05,0.09,0.14),evalPristineGrid(g,evalGridDeriv(g),0.06));float m=clamp(length(evalWaterRipplesSlope(wx,wzW))*2.2,0.0,1.0);return mix(b,mix(vec3(0.0,0.85,1.0),vec3(1.0,0.42,0.12),m),smoothstep(0.04,0.65,m));}`;

/**
 * Attaches `SHARED_WATER_PENETRATION_UNIFORMS` entries to a material uniform dictionary.
 *
 * @param {Record<string, { value: any }>} uniforms - Target uniform dictionary.
 * @returns {Record<string, { value: any }>} Mutated uniform dictionary.
 */
export function bindWaterRippleUniforms(uniforms) {
  Object.assign(uniforms, SHARED_WATER_PENETRATION_UNIFORMS);
  return uniforms;
}

const SUBMERGED_VERT = `attribute vec3 color;uniform float uTime,uScrollZ,uSwellTime,uSwellHeight,uWaterY,uBiomeMix,uJungleMix;varying vec3 vColor,vWorldPos,vWorldNormal;varying float vHorizonDist;
${WATER_SWELL_GLSL}
void main(){vColor=color;vec3 wp=(modelMatrix*vec4(position,1.0)).xyz;float lY=uWaterY+(uWaterY<7.0?evalWaterSwellHeight(wp.x,wp.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight):0.0),dep=max(0.0,lY-wp.y),dR=smoothstep(0.0,0.55,dep),wA=dR*min(dep,2.2)*0.14;vWorldPos=wp;vWorldNormal=normalize(mat3(modelMatrix)*normal);vec4 mv=viewMatrix*vec4(wp+vec3(sin(wp.x*1.85+uTime*5.6+(wp.z-uScrollZ)*0.65)*wA,dR*min(dep,1.8)*0.11,cos((wp.z-uScrollZ)*1.65-uTime*4.9+wp.x*0.58)*wA),1.0);vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const SUBMERGED_FRAG = `uniform float uTime,uScrollZ,uSwellTime,uSwellHeight,uWaterY,uBiomeMix,uJungleMix,uFogNear,uFogFar,uWaterPenDebug;uniform sampler2D uFoamTex;uniform vec3 uSunDir,uFogColor;varying vec3 vColor,vWorldPos,vWorldNormal;varying float vHorizonDist;
${STATIC_SHADOW_FRAG_PARS}
${WATER_SWELL_GLSL}
void main(){float lY=uWaterY+(uWaterY<7.0?evalWaterSwellHeight(vWorldPos.x,vWorldPos.z,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight):0.0);if(vWorldPos.y>=lY+0.03)discard;float dep=max(0.0,lY-vWorldPos.y),maxD=mix(mix(4.2,2.1,uBiomeMix),2.4,uJungleMix);if(dep>maxD)discard;float dF=1.0-smoothstep(68.0,96.0,vHorizonDist);if(dF<=0.01)discard;float sh=evalStaticShadowFactor(vWorldPos,vec3(0.0,1.0,0.0),vHorizonDist),zW=vWorldPos.z-uScrollZ;vec3 lit=vColor*(0.48+0.72*max(dot(normalize(vWorldNormal),normalize(uSunDir)),0.0)*sh);float caus=pow(clamp(texture2D(uFoamTex,vec2(vWorldPos.x*0.19+uTime*0.14,zW*0.19-uTime*0.18)).r*texture2D(uFoamTex,vec2(vWorldPos.x*-0.25-uTime*0.11,zW*0.23+uTime*0.15)).r*2.2,0.0,1.0),1.35)*exp(-dep*0.55)*sh,fn=texture2D(uFoamTex,vec2(vWorldPos.x*0.45,zW*0.45-uTime*0.9)).g;vec3 sig=mix(mix(vec3(0.82,0.26,0.16),vec3(0.95,1.45,2.25),uBiomeMix),vec3(1.55,1.00,1.85),uJungleMix),scC=mix(mix(vec3(0.03,0.24,0.36),vec3(0.36,0.23,0.11),uBiomeMix),vec3(0.05,0.19,0.13),uJungleMix),tr=exp(-sig*(dep+0.12)),cT=mix(mix(vec3(0.45,0.95,1.0),vec3(0.96,0.80,0.52),uBiomeMix),vec3(0.55,0.88,0.62),uJungleMix);float men=exp(-dep*16.5)*(0.68+0.38*fn);vec3 sC=mix((lit+cT*caus*0.95)*tr+scC*(1.0-tr)*0.45,mix(vec3(0.88,0.97,1.0),vec3(0.96,0.90,0.80),uBiomeMix)*mix(0.62,1.0,sh),clamp(men*0.88,0.0,0.92));float al=clamp(max(dot(tr,vec3(0.299,0.587,0.114))*0.92*(1.0-smoothstep(maxD*0.52,maxD,dep)),men*0.94),0.0,0.94)*dF;if(al<=0.015)discard;if(uWaterPenDebug>0.5){float dn=clamp(dep/maxD,0.0,1.0);vec3 dc=dep<0.14?vec3(1.0):mix(mix(vec3(0.0,0.95,1.0),vec3(0.95,0.15,0.85),smoothstep(0.0,0.55,dn)),vec3(0.18,0.08,0.52),smoothstep(0.55,1.0,dn));gl_FragColor=vec4(dc,0.96*dF);return;}if(uStaticShadowParams.w>0.5||uStaticShadowDebugOpt.x>0.5)sC=evalStaticShadowDebugColor(vWorldPos,sh);gl_FragColor=vec4(mix(sC,uFogColor,smoothstep(uFogNear,uFogFar,vHorizonDist)),al);}`;

const ROOSTER_VERT = `uniform vec3 uCutOrigin;uniform float uSide,uPenetration,uSpeedMul,uTime,uScrollZ,uSwellTime,uSwellHeight,uBiomeMix,uJungleMix;varying vec2 vUv;varying vec3 vWorldPos;varying float vHorizonDist;
${WATER_SWELL_GLSL}
void main(){vUv=uv;float u=uv.x,v=uv.y,pen=clamp(uPenetration,0.0,1.8),sL=(6.2+pen*5.2)*uSpeedMul,pH=(1.35+pen*2.35)*(0.45+0.55*sin(clamp(v*1.18,0.0,1.0)*3.1415926))*uSpeedMul,wx=uCutOrigin.x+uSide*(0.18+pow(u,1.35)*(1.25+pen*1.15)+v*(1.8+pen*1.4)+sin(v*14.0-uTime*28.0+u*5.0)*0.09*u*(0.35+pen*0.5)),wz=uCutOrigin.z-0.35+v*sL,sY=uCutOrigin.y<7.0?evalWaterSwellHeight(wx,wz,uScrollZ,uSwellTime,uBiomeMix,uJungleMix,uSwellHeight):0.0;vWorldPos=vec3(wx,uCutOrigin.y+sY+0.04+max(0.0,u*pH-pow(max(0.0,u-0.65),2.0)*pH*0.55),wz);vec4 mv=viewMatrix*vec4(vWorldPos,1.0);vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;

const ROOSTER_FRAG = `uniform float uTime,uBiomeMix,uJungleMix,uAlphaScale,uFogNear,uFogFar,uWaterPenDebug;uniform sampler2D uFoamTex;uniform vec3 uFogColor;varying vec2 vUv;varying vec3 vWorldPos;varying float vHorizonDist;
${STATIC_SHADOW_FRAG_PARS}
void main(){float u=vUv.x,v=vUv.y;vec4 fA=texture2D(uFoamTex,vec2(u*1.9,v*2.8-uTime*6.4)),fB=texture2D(uFoamTex,vec2(u*3.1+0.37,v*4.4-uTime*8.6));float lc=mix(fA.r,fB.r,0.52),fr=mix(fA.g,fB.g,0.50),al=clamp((smoothstep(0.18,0.85,fr*0.72+lc*0.62)*(1.0-u*0.32)*0.92+exp(-u*4.2)*(1.0-v*0.55)*0.78)*smoothstep(0.0,0.07,v)*(1.0-smoothstep(0.42,1.0,v+(0.45-fr)*0.25))*(1.0-smoothstep(0.55,1.0,u+(0.5-lc)*0.38))*uAlphaScale,0.0,0.95);if(al<=0.015)discard;float sh=evalStaticShadowFactor(vWorldPos,vec3(0.0,1.0,0.0),vHorizonDist);vec3 col=mix(mix(mix(vec3(0.58,0.86,0.96),vec3(0.84,0.72,0.56),uBiomeMix),vec3(0.58,0.74,0.62),uJungleMix),mix(vec3(0.96,0.99,1.0),vec3(0.98,0.93,0.84),uBiomeMix),clamp(u*0.75+fr*0.45,0.0,1.0))*mix(0.60,1.0,sh);if(uStaticShadowParams.w>0.5||uStaticShadowDebugOpt.x>0.5)col=evalStaticShadowDebugColor(vWorldPos,sh);gl_FragColor=vec4(mix(col,uFogColor,smoothstep(uFogNear,uFogFar,vHorizonDist)),al);}`;

function buildRoosterTailGeometry(segsZ = 12, segsH = 4) {
  const cols = segsH + 1;
  const pos = new Float32Array((segsZ + 1) * cols * 3);
  const uvs = new Float32Array((segsZ + 1) * cols * 2);
  const indices = [];
  for (let iz = 0; iz <= segsZ; iz++) {
    const v = iz / segsZ;
    for (let ih = 0; ih <= segsH; ih++) {
      const u = ih / segsH;
      const idx = iz * cols + ih;
      pos[idx * 3] = pos[idx * 3 + 1] = u;
      pos[idx * 3 + 2] = v;
      uvs[idx * 2] = u;
      uvs[idx * 2 + 1] = v;
    }
  }
  for (let iz = 0; iz < segsZ; iz++) {
    for (let ih = 0; ih < segsH; ih++) {
      const a = iz * cols + ih;
      const c = a + cols;
      indices.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return geo;
}

function copyVert(vi, o, pos, norm, vCol, baseCol, pArr, nArr, cArr) {
  _tmpVec.fromBufferAttribute(pos, vi).applyMatrix4(_worldMat);
  pArr[o] = _tmpVec.x;
  pArr[o + 1] = _tmpVec.y;
  pArr[o + 2] = _tmpVec.z;
  if (norm) _tmpNorm.fromBufferAttribute(norm, vi).applyMatrix3(_tmpNormMat).normalize();
  else _tmpNorm.set(0, 1, 0);
  nArr[o] = _tmpNorm.x;
  nArr[o + 1] = _tmpNorm.y;
  nArr[o + 2] = _tmpNorm.z;
  cArr[o] = vCol ? vCol.getX(vi) : baseCol.r;
  cArr[o + 1] = vCol ? vCol.getY(vi) : baseCol.g;
  cArr[o + 2] = vCol ? vCol.getZ(vi) : baseCol.b;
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
  const n = idx ? idx.count : pos.count;
  const pArr = new Float32Array(n * 3);
  const nArr = new Float32Array(n * 3);
  const cArr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) copyVert(idx ? idx.getX(i) : i, i * 3, pos, norm, vCol, baseCol, pArr, nArr, cArr);
  posList.push(pArr);
  normList.push(nArr);
  colList.push(cArr);
  return n;
}

function collectMergedSubmergedGeo(root) {
  root.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const posList = [];
  const normList = [];
  const colList = [];
  let total = 0;
  root.traverse((obj) => {
    total += appendMeshGeometry(obj, invRoot, posList, normList, colList);
  });
  if (total === 0) return null;
  const outPos = new Float32Array(total * 3);
  const outNorm = new Float32Array(total * 3);
  const outCol = new Float32Array(total * 3);
  for (let i = 0, off = 0; i < posList.length; i++) {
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

function computeWingTipPos(arwing, parts, side, out) {
  const sfx = side < 0 ? 'l' : 'r';
  const a = parts?.[`wing_inner_${sfx}`]?.detached
    ? ARWING_ANCHORS.coreStub
    : parts?.[`wing_tip_${sfx}`]?.detached
      ? ARWING_ANCHORS.wingInnerKink
      : ARWING_ANCHORS.wingTip;
  out.set(side * a[0], a[1], a[2]);
  _qShip.copy(arwing.attitudePivot.quaternion).multiply(arwing.rollSpinPivot.quaternion);
  return out.multiplyScalar(ARWING_SCALE).applyQuaternion(_qShip).add(arwing.shipRoot.position);
}

function basePenUniforms(foamTex, extra) {
  const u = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uSwellTime: SHARED_WATER_UNIFORMS.uSwellTime,
    uSwellHeight: SHARED_WATER_UNIFORMS.uSwellHeight,
    uBiomeMix: { value: 0 },
    uJungleMix: { value: 0 },
    uFoamTex: { value: foamTex },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
    uWaterPenDebug: SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug,
    ...extra,
  };
  bindStaticShadowUniforms(u);
  return u;
}

function makeHiddenMesh(geo, mat, order) {
  const m = new THREE.Mesh(geo, mat);
  m.visible = false;
  m.frustumCulled = false;
  m.renderOrder = order;
  return m;
}

function createRoosterMesh(geo, foamTex, side) {
  const uniforms = basePenUniforms(foamTex, {
    uCutOrigin: { value: new THREE.Vector3() },
    uSide: { value: side },
    uPenetration: { value: 0 },
    uSpeedMul: { value: 1 },
    uAlphaScale: { value: 0 },
  });
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms,
    vertexShader: ROOSTER_VERT,
    fragmentShader: ROOSTER_FRAG,
  });
  mat.customProgramCacheKey = () => 'water-rooster-tail-v1';
  return { mesh: makeHiddenMesh(geo, mat, 5), uniforms, mat };
}

/**
 * Creates the stencil-gated submerged refraction, rooster-tail, and surface ripple system.
 * Dynamically toggles `oceanMat.stencilWrite` only while submerged meshes are visible to avoid overhead in flight.
 *
 * @param {THREE.Scene} scene - Target Three.js scene.
 * @param {import('../core/types.js').TextureRegistry} textures - Texture registry providing `oceanFoamMap`.
 * @param {import('../core/types.js').Settings | null} [settings=null] - Active user settings (`MOBILE` disables ripples).
 * @param {THREE.Material | null} [oceanMat=null] - Main ocean material whose `stencilWrite` flag is toggled dynamically.
 * @returns {{
 *   arwingSubMesh: THREE.Mesh,
 *   debrisOverlays: THREE.Mesh[],
 *   roosterL: THREE.Mesh,
 *   roosterR: THREE.Mesh,
 *   compileTargets: THREE.Mesh[],
 *   registerSplashRipple: (x: number, zWorld: number, widthScale?: number) => void,
 *   setDebug: (enabled: boolean) => void,
 *   update: (args: { dt?: number, state: any, arwing: any, arenas?: any, renderScrollZ?: number, waterVfx?: any, matrixFrameId?: number }) => void,
 *   reset: () => void,
 *   dispose: () => void,
 *   getStats: () => Record<string, any>,
 * }} Water penetration controller.
 */
export function createWaterPenetrationSystem(scene, textures, settings = null, oceanMat = null) {
  const foamTex = textures.oceanFoamMap;
  const submergedUniforms = basePenUniforms(foamTex, {
    uWaterY: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0.45, 0.35, -0.82).normalize() },
  });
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

  const arwingSubMesh = makeHiddenMesh(fallbackGeo, submergedMat, 2);
  const debrisOverlays = Array.from({ length: MAX_SUBMERGED_DEBRIS }, () =>
    makeHiddenMesh(fallbackGeo, submergedMat, 2)
  );
  const roosterGeo = buildRoosterTailGeometry(12, 4);
  const roosterL = createRoosterMesh(roosterGeo, foamTex, -1);
  const roosterR = createRoosterMesh(roosterGeo, foamTex, 1);
  scene.add(arwingSubMesh, roosterL.mesh, roosterR.mesh, ...debrisOverlays);

  let arwingSubGeoBuilt = false;
  let arwingSubGeo = null;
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
    stats.debug = Boolean(enabled);
    SHARED_WATER_PENETRATION_UNIFORMS.uWaterPenDebug.value = stats.debug ? 1.0 : 0.0;
  }

  function reset() {
    arwingSubMesh.visible = roosterL.mesh.visible = roosterR.mesh.visible = false;
    if (oceanMat) oceanMat.stencilWrite = false;
    SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value = 0.0;
    for (let i = 0; i < MAX_SUBMERGED_DEBRIS; i++) debrisOverlays[i].visible = false;
    for (let i = 0; i < WATER_RIPPLE_SLOTS; i++) ripples[i].set(0, 0, 99, 0);
    boilAccum = sliceSprayAccum = 0;
    stats.wingPenetrationL =
      stats.wingPenetrationR =
      stats.roosterActive =
      stats.debrisSubmergedActive =
      stats.ripplesActive =
        0;
    stats.arwingSubmergedVisible = false;
  }

  function updateRoosterSide(rooster, shipPos, tip, waterY, overWater, speedMul, bMix, jMix) {
    const pen = waterY - tip.y;
    if (pen <= MIN_WING_PENETRATION_M || overWater <= 0.1 || speedMul <= 0.12) {
      rooster.mesh.visible = false;
      return { pen: 0, cutX: tip.x, cutZ: tip.z };
    }
    const denom = shipPos.y - tip.y;
    const tCut = denom > 0.05 ? clamp((shipPos.y - waterY) / denom, 0.12, 1.0) : 1.0;
    const cutX = shipPos.x + (tip.x - shipPos.x) * tCut;
    const cutZ = shipPos.z + (tip.z - shipPos.z) * tCut;
    const u = rooster.uniforms;
    u.uCutOrigin.value.set(cutX, waterY, cutZ);
    u.uPenetration.value = pen;
    u.uSpeedMul.value = speedMul;
    u.uBiomeMix.value = bMix;
    u.uJungleMix.value = jMix;
    u.uAlphaScale.value = clamp((0.45 + pen * 0.65) * overWater * speedMul, 0, 1);
    rooster.mesh.visible = true;
    return { pen, cutX, cutZ };
  }

  function emitSliceSpray(waterVfx, side, cutX, waterY, cutZ, pen, forwardSpeed, bMix, simDt) {
    if (!waterVfx?.spawnMistPuff || simDt <= 0 || pen <= 0.03) return;
    sliceSprayAccum += (36 + pen * 34) * simDt;
    for (let emitted = 0; sliceSprayAccum >= 1 && emitted < 3; emitted++) {
      sliceSprayAccum -= 1;
      const r1 = ((((emitted + 1) * 0.37 + cutX * 0.13) % 1) + 1) % 1;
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

  function maybeEmitBoil(m, idx, waterY, bMix, simDt, waterVfx) {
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

  function stepDebrisSubmerged(arenas, frame, waterY, level, bMix, jMix, renderScrollZ, simDt, waterVfx) {
    const pool = arenas?.debrisPool;
    let activeOv = 0;
    for (let i = 0; pool && i < pool.activeCount && activeOv < MAX_SUBMERGED_DEBRIS; i++) {
      const m = pool.slots[pool.activeIndices[i]].mesh;
      if (!m?.visible) continue;
      const dWaterY = frame ? evalWaterYAtZ(frame, m.position.z) : waterY;
      const py = m.position.y;
      if (
        py > dWaterY + 0.9 ||
        py < dWaterY - MAX_DEBRIS_SUBMERGE_DEPTH_M ||
        m.position.z < -95 ||
        m.position.z > 24
      )
        continue;
      if (getWaterSurfaceFactor(m.position.x, m.position.z - renderScrollZ, level, jMix) <= 0.1) continue;
      const ov = debrisOverlays[activeOv++];
      ov.geometry = m.geometry;
      ov.position.copy(m.position);
      ov.quaternion.copy(m.quaternion);
      ov.scale.copy(m.scale);
      ov.visible = true;
      maybeEmitBoil(m, i, dWaterY, bMix, simDt, waterVfx);
    }
    for (let i = activeOv; i < MAX_SUBMERGED_DEBRIS; i++) debrisOverlays[i].visible = false;
    stats.debrisSubmergedActive = activeOv;
  }

  function stepArwingPenetration(ctx) {
    const {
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
      matrixFrameId,
    } = ctx;
    const parts = state.shipDamage?.parts || null;
    computeWingTipPos(arwing, parts, -1, _tipL);
    computeWingTipPos(arwing, parts, 1, _tipR);
    const overL = getWaterSurfaceFactor(_tipL.x, _tipL.z - renderScrollZ, level, jMix);
    const overR = getWaterSurfaceFactor(_tipR.x, _tipR.z - renderScrollZ, level, jMix);
    const rL = updateRoosterSide(roosterL, arwing.shipRoot.position, _tipL, waterY, overL, speedMul, bMix, jMix);
    const rR = updateRoosterSide(roosterR, arwing.shipRoot.position, _tipR, waterY, overR, speedMul, bMix, jMix);
    if (rL.pen <= MIN_WING_PENETRATION_M && rR.pen <= MIN_WING_PENETRATION_M) {
      arwingSubMesh.visible = false;
      return { penL: rL.pen, penR: rR.pen, sliceCut: null };
    }
    if (!arwingSubGeoBuilt && arwing?.rollSpinPivot) {
      arwingSubGeoBuilt = true;
      arwingSubGeo = collectMergedSubmergedGeo(arwing.rollSpinPivot);
      if (arwingSubGeo) arwingSubMesh.geometry = arwingSubGeo;
    }
    if (arwingSubGeo) {
      if (!(matrixFrameId > 0 && arwing.shipRoot?.userData?._matrixFrameId === matrixFrameId))
        arwing.rollSpinPivot.updateMatrixWorld(true);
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
    if (sliceCut)
      ripples[0].set(
        sliceCut.cutX,
        sliceCut.cutZ - renderScrollZ,
        0.12,
        clamp(0.45 + sliceCut.pen * 0.7, 0.45, 1.35)
      );
    else if (ripples[0].w > MIN_RIPPLE_WEIGHT) {
      ripples[0].z += simDt;
      ripples[0].w = Math.max(0, ripples[0].w - simDt * 1.4);
    }
    let active = ripples[0].w > MIN_RIPPLE_WEIGHT ? 1 : 0;
    for (let i = 1; i < WATER_RIPPLE_SLOTS; i++) {
      if (ripples[i].w > MIN_RIPPLE_WEIGHT && ripples[i].z < MAX_RIPPLE_AGE_S) {
        ripples[i].z += simDt;
        if (ripples[i].z >= MAX_RIPPLE_AGE_S) ripples[i].w = 0;
        else active++;
      }
    }
    return active;
  }

  function update({
    dt = 0,
    state,
    altitudeFrame = null,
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
    const frame = resolveAltitudeFrame(altitudeFrame || state);
    const waterY = frame.waterFloorY ?? frame.renderFloorY;
    const bMix = state.biomeMix || 0;
    const jMix = state.jungleMix || 0;
    const forwardSpeed = caps.phase === 2 ? 0 : Math.max(0, state.worldSpeed ?? 72);
    const speedMul = clamp(forwardSpeed / 72, 0, 1.45);
    submergedUniforms.uWaterY.value = waterY;
    submergedUniforms.uBiomeMix.value = bMix;
    submergedUniforms.uJungleMix.value = jMix;

    let wingRes = { penL: 0, penR: 0, sliceCut: null };
    if (caps.shipVisible && !caps.ended && arwing.shipRoot.visible) {
      wingRes = stepArwingPenetration({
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
        matrixFrameId,
      });
    } else arwingSubMesh.visible = roosterL.mesh.visible = roosterR.mesh.visible = false;

    const activeRipples = stepRipples(wingRes.sliceCut, renderScrollZ, simDt);
    SHARED_WATER_PENETRATION_UNIFORMS.uWaterRippleEnabled.value =
      settings?.preset !== 'MOBILE' && activeRipples > 0 ? 1.0 : 0.0;
    stepDebrisSubmerged(arenas, frame, waterY, level, bMix, jMix, renderScrollZ, simDt, waterVfx);
    if (oceanMat) oceanMat.stencilWrite = arwingSubMesh.visible || stats.debrisSubmergedActive > 0;
    stats.wingPenetrationL = Number(wingRes.penL.toFixed(2));
    stats.wingPenetrationR = Number(wingRes.penR.toFixed(2));
    stats.arwingSubmergedVisible = arwingSubMesh.visible;
    stats.roosterActive = (roosterL.mesh.visible ? 1 : 0) + (roosterR.mesh.visible ? 1 : 0);
    stats.ripplesActive = activeRipples;
  }

  return {
    arwingSubMesh,
    debrisOverlays,
    roosterL: roosterL.mesh,
    roosterR: roosterR.mesh,
    compileTargets: [arwingSubMesh, roosterL.mesh],
    registerSplashRipple: (x, zWorld, widthScale = 1.0) => {
      const slot = ripples[nextSplashRippleSlot];
      nextSplashRippleSlot = 1 + (nextSplashRippleSlot % (WATER_RIPPLE_SLOTS - 1));
      slot.set(x, zWorld, 0.0, clamp(0.45 + widthScale * 0.25, 0.4, 1.25));
    },
    setDebug,
    update,
    reset,
    dispose: () => {
      reset();
      setDebug(false);
      scene.remove(arwingSubMesh, roosterL.mesh, roosterR.mesh, ...debrisOverlays);
      for (const r of [arwingSubGeo, fallbackGeo, roosterGeo, submergedMat, roosterL.mat, roosterR.mat])
        r?.dispose();
    },
    getStats: () => ({ ...stats }),
  };
}
