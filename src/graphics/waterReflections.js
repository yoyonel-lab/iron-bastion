import * as THREE from 'three';
import { SUN_DIR, clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { isOpaqueCasterMaterial } from '../core/shadowPolicy.js';
import { EXTENDED_SCENERY_MIN_Z, EXTENDED_SCENERY_MAX_Z, DEBUG_THIRD_CAM_MAX_Z } from '../entities/sceneryLod.js';
import { SHARED_WATER_UNIFORMS } from './waterShaders.js';
import * as BossSh from './bossShadows.js';

const [MAX_ENEMY_REFL_SLOTS, MAX_BOA_REFL_SLOTS] = [32, 20];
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

const [_tmpVec, _tmpNorm, _tmpPos, _tmpScale, _camX, _camY, _camZ, _reflX, _reflY, _reflZ] = Array.from(
  { length: 10 },
  () => new THREE.Vector3()
);
const [_tmpMat4, _localMat4, _reflBasis, _zeroMat4] = [0, 0, 0, 0].map(() => new THREE.Matrix4());
_zeroMat4.makeScale(0, 0, 0);
const [_tmpQuat, _normMat3, _tmpColor] = [new THREE.Quaternion(), new THREE.Matrix3(), new THREE.Color()];

export const SHARED_WATER_REFL_UNIFORMS = {
  uWaterReflMap: { value: null },
  uWaterReflMidMap: { value: null },
  uWaterReflFarMap: { value: null },
  uWaterReflMatrix: { value: new THREE.Matrix4() },
  uWaterReflTexel: { value: new THREE.Vector2(1 / 320, 1 / 180) },
  uWaterReflParams: { value: new THREE.Vector4(1.0, 0.0, 0.068, 0.42) },
  uWaterReflMeta: { value: new THREE.Vector4(0, 0, 0, 0) },
};
export const bindWaterReflectionUniforms = (u) => {
  Object.assign(u, SHARED_WATER_REFL_UNIFORMS);
};
export const WATER_REFL_VERT_PARS = `uniform mat4 uWaterReflMatrix;varying vec4 vOceanReflClip;`;
export const WATER_REFL_HEIGHT_SPEC = Object.freeze({
  maxHeightMeters: 22.0,
  maxObjectAlpha: 0.86,
  minCamHeightMeters: 3.5,
  thalesBlurGain: 1.38,
  minDistortScale: 0.16,
  clarityExponent: 1.25,
});
export const WATER_SPECULAR_OCCLUSION_SPEC = Object.freeze({
  objMaskMin: 0.08,
  objMaskMax: 0.55,
  planarObjSunBlock: 1.0,
  shadowIndirectFloor: 0.42,
});

export function evalWaterPlanarSunOcclusion(objMask, edge = 1.0) {
  const S = WATER_SPECULAR_OCCLUSION_SPEC;
  const m = clamp(Number.isFinite(objMask) ? objMask : 0.0, 0.0, 1.0);
  const e = clamp(Number.isFinite(edge) ? edge : 0.0, 0.0, 1.0);
  const t = clamp((m - S.objMaskMin) / Math.max(S.objMaskMax - S.objMaskMin, 1e-4), 0.0, 1.0);
  return 1.0 - clamp(t * t * (3.0 - 2.0 * t) * e * S.planarObjSunBlock, 0.0, 1.0);
}

export const encodeReflectionHeightAlpha = (h) =>
  WATER_REFL_HEIGHT_SPEC.maxObjectAlpha *
  Math.sqrt(clamp(Math.max(0, h || 0) / WATER_REFL_HEIGHT_SPEC.maxHeightMeters, 0, 1));

export function decodeReflectionContact(alpha, camH = 8.8) {
  const S = WATER_REFL_HEIGHT_SPEC;
  const a = clamp(Number.isFinite(alpha) ? alpha : 1.0, 0, 1);
  const tObj = clamp((0.99 - a) / 0.13, 0, 1);
  const objMask = tObj * tObj * (3 - 2 * tObj);
  if (objMask <= 0.001)
    return { objMask: 0, heightMeters: S.maxHeightMeters, contactT: 1, distortScale: 1, blurLevel: 1, clarity: 0 };
  const hf = clamp(a / S.maxObjectAlpha, 0, 1);
  const heightMeters = S.maxHeightMeters * hf * hf;
  const contactT = clamp(
    (S.thalesBlurGain * heightMeters) /
      (heightMeters + Math.max(Number.isFinite(camH) ? camH : 8.8, S.minCamHeightMeters)),
    0,
    1
  );
  const distortScale = S.minDistortScale + (1 - S.minDistortScale) * contactT;
  return {
    objMask,
    heightMeters,
    contactT,
    distortScale,
    blurLevel: contactT,
    clarity: Math.pow(1.0 - contactT, S.clarityExponent),
  };
}

export const WATER_REFL_FRAG_PARS = `uniform sampler2D uWaterReflMap,uWaterReflMidMap,uWaterReflFarMap;uniform vec2 uWaterReflTexel;uniform vec4 uWaterReflParams,uWaterReflMeta;varying vec4 vOceanReflClip;
struct WaterPlanarSample{vec3 rgb;float edge;float objMask;float clarity;float waveFacing;};
float evalWaterFresnel(float ndotv,float r){float f0=0.0204;return f0+(max(f0,1.0-r)-f0)*pow(clamp(1.0-ndotv,0.0,1.0),5.0);}
float evalWaterContactT(float a,float cH){if(a>=0.94)return 1.0;float hf=clamp(a/0.86,0.0,1.0),hm=22.0*hf*hf;return clamp((1.38*hm)/(hm+max(cH,3.5)),0.0,1.0);}
WaterPlanarSample evalWaterPlanarReflection(vec3 wn,float cH,float bM,float jM){WaterPlanarSample res;res.rgb=vec3(0.0);res.edge=res.objMask=res.clarity=res.waveFacing=0.0;if(uWaterReflParams.y<0.5||vOceanReflClip.w<=0.001)return res;vec2 rUv=(vOceanReflClip.xy/max(vOceanReflClip.w,1e-4))*0.5+0.5,cR=clamp(rUv,vec2(0.006),vec2(0.994));float rA=texture2D(uWaterReflMap,cR).a,mA=texture2D(uWaterReflMidMap,cR).a,rCT=evalWaterContactT(min(rA,mA),cH);vec2 cRX=vec2(viewMatrix[0][0],viewMatrix[2][0]),cBX=vec2(viewMatrix[0][2],viewMatrix[2][2]);float rL=length(cRX),bL=length(cBX);cRX=rL>1e-4?cRX/rL:vec2(1.0,0.0);cBX=bL>1e-4?cBX/bL:vec2(0.0,1.0);float sU=dot(wn.xz,cRX),sV=dot(wn.xz,cBX);res.waveFacing=max(sV,0.0);vec2 uv=rUv+vec2(sU,sV*0.85)*mix(mix(uWaterReflParams.z,0.058,bM),0.032,jM)*mix(0.16,1.0,rCT);float edge=smoothstep(0.0,0.06,uv.x)*smoothstep(0.0,0.06,1.0-uv.x)*smoothstep(0.0,0.06,uv.y)*smoothstep(0.0,0.06,1.0-uv.y);if(edge<=0.001)return res;float bT=clamp(rCT*mix(mix(1.0,1.12,bM),0.80,jM),0.0,1.0);vec2 cU=clamp(uv,vec2(0.006),vec2(0.994));vec4 cM=texture2D(uWaterReflMidMap,cU),bl=bT<0.45?mix(texture2D(uWaterReflMap,cU),cM,smoothstep(0.0,0.45,bT)):mix(cM,texture2D(uWaterReflFarMap,cU),smoothstep(0.45,1.0,bT));res.rgb=bl.rgb;res.edge=edge;res.objMask=1.0-smoothstep(0.86,0.99,bl.a);res.clarity=pow(clamp(1.0-evalWaterContactT(min(rA,bl.a),cH),0.0,1.0),1.25);return res;}
float evalWaterPlanarWeight(float pF,float wC,vec3 wn,float bM,WaterPlanarSample rs){float skyW=clamp(pF*wC*uWaterReflParams.x,0.0,mix(0.42,0.24,bM));if(rs.objMask<=0.001)return skyW*rs.edge;float cM=0.78+0.32*clamp((1.0-wn.y)*3.6+rs.waveFacing*1.15,0.0,1.0),oF=mix(mix(0.10,0.44,rs.clarity),mix(0.06,0.32,rs.clarity),bM);return mix(skyW,clamp(max(pF*mix(1.10,0.90,bM),oF)*cM*uWaterReflParams.x,0.0,mix(0.56,0.38,bM)),rs.objMask)*rs.edge;}
float evalWaterPlanarSunOcclusion(WaterPlanarSample reflSample){return 1.0-clamp(smoothstep(${WATER_SPECULAR_OCCLUSION_SPEC.objMaskMin.toFixed(2)},${WATER_SPECULAR_OCCLUSION_SPEC.objMaskMax.toFixed(2)},reflSample.objMask)*reflSample.edge*${WATER_SPECULAR_OCCLUSION_SPEC.planarObjSunBlock.toFixed(2)},0.0,1.0);}
vec3 evalWaterWaveSss(vec3 wn,vec3 vD,vec3 sD,float bM,float jM,float shF){float sS=uWaterReflParams.w;if(sS<=0.001)return vec3(0.0);return mix(mix(vec3(0.02,0.36,0.42),vec3(0.14,0.24,0.14),bM),vec3(0.04,0.20,0.13),jM)*((0.20+0.80*pow(clamp(dot(-vD,sD),0.0,1.0),3.0))*clamp((1.0-wn.y)*5.0,0.0,1.0)*(0.42+0.58*pow(1.0-max(dot(wn,vD),0.0),2.2))*sS*mix(mix(1.0,0.28,bM),0.22,jM)*shF);}`;

export function resolveWaterReflectionSpec(settings, gpuProfile = null) {
  const mode = clamp(Number.parseInt(settings?.waterReflectionMode ?? 2, 10) || 0, 0, 2);
  if (mode <= 0) return { mode: 0, planar: false, width: 0, height: 0, interval: 0 };
  if (mode === 1) return { mode: 1, planar: true, width: 256, height: 144, interval: 2 };
  const ultra = settings?.preset === 'ULTRA';
  const interval = !ultra && gpuProfile?.policy?.waterReflectionHalfRateNonUltra ? 2 : 1;
  return { mode: 2, planar: true, width: ultra ? 384 : 320, height: ultra ? 216 : 180, interval };
}

export function computePlanarReflectionCamera(mainCam, reflCam, waterY = 0, fid = 0) {
  if (!mainCam || !reflCam) return false;
  if (!(fid > 0 && mainCam.userData?._matrixFrameId === fid)) mainCam.updateMatrixWorld?.();
  if (mainCam.position.y <= waterY + 0.15) return false;
  mainCam.matrixWorld.extractBasis(_camX, _camY, _camZ);
  _reflX.set(_camX.x, -_camX.y, _camX.z);
  _reflY.set(-_camY.x, _camY.y, -_camY.z);
  _reflZ.set(_camZ.x, -_camZ.y, _camZ.z);
  _reflBasis.makeBasis(_reflX, _reflY, _reflZ);
  reflCam.position.set(mainCam.position.x, 2 * waterY - mainCam.position.y, mainCam.position.z);
  reflCam.quaternion.setFromRotationMatrix(_reflBasis);
  Object.assign(reflCam, {
    fov: mainCam.fov,
    aspect: mainCam.aspect,
    near: mainCam.near,
    far: mainCam.far,
    zoom: mainCam.zoom,
  });
  reflCam.updateMatrixWorld(true);
  reflCam.updateProjectionMatrix();
  return true;
}

const packS8 = (v) => Math.max(-127, Math.min(127, Math.round(v * 127)));
const packU8 = (v) => Math.max(0, Math.min(255, Math.round(clamp(v, 0, 1) * 255)));

function extractMaterialLinearRgb(mat, fallbackHex) {
  _tmpColor.setHex(fallbackHex);
  if (mat?.color?.isColor) _tmpColor.copy(mat.color);
  if (mat?.emissive?.isColor && (mat.emissiveIntensity ?? 1.0) > 0.01) {
    const k = (mat.emissiveIntensity ?? 1.0) * 0.65;
    _tmpColor.setRGB(
      clamp(_tmpColor.r + mat.emissive.r * k, 0, 1),
      clamp(_tmpColor.g + mat.emissive.g * k, 0, 1),
      clamp(_tmpColor.b + mat.emissive.b * k, 0, 1)
    );
  }
  return [_tmpColor.r, _tmpColor.g, _tmpColor.b];
}

function collectOpaqueReflectionEntries(root, invRoot, skipMaterials, fallbackHex) {
  const entries = [];
  let [totalVerts, totalIndices] = [0, 0];
  root.traverse((obj) => {
    if (!isOpaqueCasterMaterial(obj, skipMaterials)) return;
    const pos = obj.geometry?.attributes?.position;
    if (!pos || pos.count <= 0) return;
    const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
    const idx = obj.geometry.index;
    const relMat = new THREE.Matrix4().multiplyMatrices(invRoot, obj.matrixWorld);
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

function copyReflectionEntryVertices(entry, vOff, positions, normals, colors) {
  const { pos, norm, vcol, relMat, rgb } = entry;
  _normMat3.getNormalMatrix(relMat);
  for (let i = 0; i < pos.count; i++) {
    const o = (vOff + i) * 3;
    _tmpVec.fromBufferAttribute(pos, i).applyMatrix4(relMat);
    [positions[o], positions[o + 1], positions[o + 2]] = [_tmpVec.x, _tmpVec.y, _tmpVec.z];
    if (norm) _tmpNorm.fromBufferAttribute(norm, i).applyMatrix3(_normMat3).normalize();
    else _tmpNorm.set(0, 1, 0);
    [normals[o], normals[o + 1], normals[o + 2]] = [packS8(_tmpNorm.x), packS8(_tmpNorm.y), packS8(_tmpNorm.z)];
    colors[o] = packU8(vcol ? rgb[0] * vcol.getX(i) : rgb[0]);
    colors[o + 1] = packU8(vcol ? rgb[1] * vcol.getY(i) : rgb[1]);
    colors[o + 2] = packU8(vcol ? rgb[2] * vcol.getZ(i) : rgb[2]);
  }
}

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
  const [positions, normals, colors] = [
    new Float32Array(totalVerts * 3),
    new Int8Array(totalVerts * 3),
    new Uint8Array(totalVerts * 3),
  ];
  const indices = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);
  for (let e = 0, vOff = 0, iOff = 0; e < entries.length; e++) {
    const en = entries[e];
    const n = en.idx ? en.idx.count : en.pos.count;
    copyReflectionEntryVertices(en, vOff, positions, normals, colors);
    for (let i = 0; i < n; i++) indices[iOff++] = (en.idx ? en.idx.getX(i) : i) + vOff;
    vOff += en.pos.count;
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
  const [pos, srcNorm] = [srcGeo.attributes.position, srcGeo.attributes.normal];
  const [normals, colors] = [new Int8Array(pos.count * 3), new Uint8Array(pos.count * 3)];
  _tmpColor.setHex(hexColor);
  const [cr, cg, cb] = [packU8(_tmpColor.r), packU8(_tmpColor.g), packU8(_tmpColor.b)];
  for (let i = 0; i < pos.count; i++) {
    const o = i * 3;
    [normals[o], normals[o + 1], normals[o + 2]] = [
      packS8(srcNorm.getX(i)),
      packS8(srcNorm.getY(i)),
      packS8(srcNorm.getZ(i)),
    ];
    [colors[o], colors[o + 1], colors[o + 2]] = [cr, cg, cb];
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

const REFL_PROXY_VERT = `attribute vec3 aReflColor;varying vec3 vWorldPos,vWorldNorm,vReflCol;varying float vHorizonDist;
void main(){vec4 wp=vec4(position,1.0);vec3 wn=normal;
#ifdef USE_INSTANCING
wp=instanceMatrix*wp;wn=mat3(instanceMatrix)*wn;
#endif
wp=modelMatrix*wp;vWorldPos=wp.xyz;vWorldNorm=normalize(mat3(modelMatrix)*wn);vReflCol=aReflColor;vec4 mv=viewMatrix*wp;vHorizonDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`;
const REFL_PROXY_FRAG = `uniform float uWaterY,uFogNear,uFogFar;uniform vec3 uSunDir,uSunColor,uHemiSky,uHemiGnd,uFogColor;varying vec3 vWorldPos,vWorldNorm,vReflCol;varying float vHorizonDist;
void main(){if(vWorldPos.y<uWaterY-0.14||vHorizonDist>306.0)discard;vec3 N=normalize(vWorldNorm),lit=vReflCol*(mix(uHemiGnd,uHemiSky,clamp(N.y*0.5+0.5,0.0,1.0))*0.85+uSunColor*(max(dot(N,uSunDir),0.0)*1.18+0.08));lit=mix(lit/(vec3(1.0)+lit*0.35),uFogColor,clamp(max(smoothstep(uFogNear,uFogFar,vHorizonDist),smoothstep(245.0,304.0,vHorizonDist)),0.0,1.0));gl_FragColor=vec4(clamp(lit,0.0,1.0),0.86*sqrt(clamp(max(0.0,vWorldPos.y-uWaterY)/22.0,0.0,1.0)));}`;
const REFL_BLUR_VERT = `varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}`;
const REFL_BLUR_FRAG = `uniform sampler2D uBlurSrc;uniform vec2 uBlurAxis;uniform float uBlurCross;varying vec2 vUv;
void main(){vec4 c=texture2D(uBlurSrc,vUv);vec3 cS=c.rgb*0.22;float cW=0.22,aS=c.a*0.22,aW=0.22,cB=smoothstep(0.32,0.14,c.a);if(uBlurCross>0.5){vec2 o[8];o[0]=vec2(-uBlurAxis.x,-uBlurAxis.y);o[1]=vec2(uBlurAxis.x,-uBlurAxis.y);o[2]=vec2(-uBlurAxis.x,uBlurAxis.y);o[3]=vec2(uBlurAxis.x,uBlurAxis.y);o[4]=vec2(0.0,-uBlurAxis.y*1.65);o[5]=vec2(0.0,uBlurAxis.y*1.65);o[6]=vec2(-uBlurAxis.x*1.35,0.0);o[7]=vec2(uBlurAxis.x*1.35,0.0);for(int i=0;i<8;i++){vec4 t=texture2D(uBlurSrc,clamp(vUv+o[i],vec2(0.004),vec2(0.996)));float bW=i<4?0.11:(i<6?0.12:0.06),wR=bW*mix(smoothstep(0.10,0.34,t.a),1.0,cB);cS+=t.rgb*wR;cW+=wR;aS+=t.a*bW;aW+=bW;}}else{float gw[4];gw[0]=0.194;gw[1]=0.121;gw[2]=0.054;gw[3]=0.018;for(int i=0;i<4;i++){vec2 d=uBlurAxis*float(i+1);vec4 tp=texture2D(uBlurSrc,clamp(vUv+d,vec2(0.004),vec2(0.996))),tn=texture2D(uBlurSrc,clamp(vUv-d,vec2(0.004),vec2(0.996)));float wp=gw[i]*mix(smoothstep(0.10,0.34,tp.a),1.0,cB),wn=gw[i]*mix(smoothstep(0.10,0.34,tn.a),1.0,cB);cS+=tp.rgb*wp+tn.rgb*wn;cW+=wp+wn;aS+=(tp.a+tn.a)*gw[i];aW+=2.0*gw[i];}}gl_FragColor=vec4(cS/max(cW,1e-4),aS/max(aW,1e-4));}`;
const SHIP_WATER_FLOOR_VERT = `varying vec3 vFloorWPos;void main(){vec4 wp=modelMatrix*vec4(position,1.0);vFloorWPos=wp.xyz;gl_Position=projectionMatrix*viewMatrix*wp;}`;
const SHIP_WATER_FLOOR_FRAG = `uniform vec3 uSunDir,uSunColor,uHemiSky,uFogColor;uniform float uFogNear,uFogFar,uBiomeMix,uJungleMix,uTime,uScrollZ;varying vec3 vFloorWPos;
void main(){vec3 V=normalize(cameraPosition-vFloorWPos);float dist=length(cameraPosition-vFloorWPos),fres=0.02+0.98*pow(1.0-max(V.y,0.0),4.0),wz=vFloorWPos.z-uScrollZ,wave=sin(vFloorWPos.x*0.22+wz*0.18+uTime*1.4)*0.5+cos(vFloorWPos.x*0.37-wz*0.29+uTime*0.9)*0.5,nh=max(dot(normalize(vec3(wave*0.08,1.0,wave*0.06)),normalize(uSunDir+V)),0.0),nh2=nh*nh,nh4=nh2*nh2;vec3 baseCol=mix(mix(vec3(0.06,0.24,0.42),vec3(0.36,0.20,0.13),uBiomeMix),vec3(0.05,0.22,0.20),uJungleMix),col=mix(baseCol*(0.9+wave*0.12),uHemiSky*0.95,fres*0.72)+uSunColor*(nh4*nh4*nh4*1.35);gl_FragColor=vec4(mix(col,uFogColor,clamp(smoothstep(uFogNear,uFogFar,dist),0.0,1.0)),1.0);}`;

const mkShader = (uniforms, vertexShader, fragmentShader, key, extra) => {
  const m = new THREE.ShaderMaterial({ uniforms, vertexShader, fragmentShader, ...extra });
  m.customProgramCacheKey = () => key;
  return m;
};
const createPlanarRT = (w, h, depthBuffer = true) => {
  const opts = {
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
  };
  const rt = new THREE.WebGLRenderTarget(w, h, { ...opts, depthBuffer, stencilBuffer: false, samples: 0 });
  rt.texture.generateMipmaps = false;
  return rt;
};
const countTris = (g) => (g ? Math.round((g.index ? g.index.count : g.attributes?.position?.count || 0) / 3) : 0);
const makeProxyMesh = (g, m) =>
  Object.assign(new THREE.Mesh(g, m), { visible: false, frustumCulled: false, matrixAutoUpdate: false });
const makeProxyInst = (g, m, n) =>
  Object.assign(new THREE.InstancedMesh(g, m, n), { count: 0, visible: false, frustumCulled: false });

function commitInstanceRange(inst, count, zeroOnEmpty = false) {
  if (count === 0 && zeroOnEmpty) inst.setMatrixAt(0, _zeroMat4);
  inst.count = count;
  inst.visible = count > 0;
  if (count > 0) {
    inst.instanceMatrix.clearUpdateRanges?.();
    inst.instanceMatrix.addUpdateRange?.(0, count * 16);
    inst.instanceMatrix.needsUpdate = true;
  }
  return count;
}

function isSlotInReflectionRange(slot, phase, scrolling, thirdCam) {
  if (!slot?.mesh || slot.approachCleared || slot.kind === 'waterfall') return false;
  if (slot.kind === 'junglebank' && Math.abs(slot.currPos?.x ?? 0) > 42) return false;
  if (phase === 1 || scrolling) {
    const z = slot.currPos?.z ?? slot.mesh.position.z;
    return z > EXTENDED_SCENERY_MIN_Z && z < (thirdCam ? DEBUG_THIRD_CAM_MAX_Z : EXTENDED_SCENERY_MAX_Z);
  }
  return Boolean(slot.mesh.visible);
}

function syncSectorBatchInstances(batch, phase, scrolling, thirdCam) {
  let count = 0;
  for (let i = 0; i < batch.slots.length && count < batch.maxCount; i++) {
    const slot = batch.slots[i];
    if (!isSlotInReflectionRange(slot, phase, scrolling, thirdCam)) continue;
    slot.mesh.updateMatrix();
    if (slot.partMats?.[0]) {
      _localMat4.copy(slot.mesh.matrix).multiply(slot.partMats[0]);
      batch.inst.setMatrixAt(count++, _localMat4);
    } else {
      batch.inst.setMatrixAt(count++, slot.mesh.matrix);
    }
  }
  return commitInstanceRange(batch.inst, count, true);
}

function syncBoaReflInstances(boa, inst, waterY) {
  if (!boa?.root?.visible) return commitInstanceRange(inst, 0);
  boa.root.updateWorldMatrix(true, false, true);
  let count = 0;
  if (boa.headGroup && count < MAX_BOA_REFL_SLOTS) {
    boa.headGroup.updateWorldMatrix(true, false, true);
    _localMat4.compose(_tmpPos.set(0, 0.2, 1.45), _tmpQuat.identity(), _tmpScale.set(2.55, 1.65, 7.2));
    inst.setMatrixAt(count++, _tmpMat4.multiplyMatrices(boa.headGroup.matrixWorld, _localMat4));
  }
  for (const seg of boa.spineSegments || []) {
    if (count >= MAX_BOA_REFL_SLOTS || !seg?.group) continue;
    seg.group.updateWorldMatrix(true, false, true);
    if (_tmpPos.setFromMatrixPosition(seg.group.matrixWorld).y < waterY - 2.5) continue;
    const r = Math.max(0.46, seg.girth ?? 0.85);
    _localMat4.compose(_tmpPos.set(0, 0.05, 0), _tmpQuat.identity(), _tmpScale.set(2.05 * r, 1.9 * r, 5.1));
    inst.setMatrixAt(count++, _tmpMat4.multiplyMatrices(seg.group.matrixWorld, _localMat4));
  }
  return commitInstanceRange(inst, count);
}

function syncEnemyReflInstances(arenas, inst, waterY) {
  const pools = arenas?.enemyPoolList;
  if (!pools) return commitInstanceRange(inst, 0);
  let count = 0;
  for (let pi = 0; pi < pools.length && count < MAX_ENEMY_REFL_SLOTS; pi++) {
    const pool = pools[pi];
    for (let i = 0; i < pool.activeCount && count < MAX_ENEMY_REFL_SLOTS; i++) {
      const e = pool.slots[pool.activeIndices[i]];
      const p = e?.mesh?.position;
      if (!e?.mesh?.visible || p.y < waterY - 0.5 || p.y > waterY + 28 || p.z < -190 || p.z > 28) continue;
      e.mesh.updateMatrix();
      inst.setMatrixAt(count++, e.mesh.matrix);
    }
  }
  return commitInstanceRange(inst, count);
}

function createShipWaterFloorMesh(skyMat, pu) {
  const geo = new THREE.PlaneGeometry(920, 920);
  geo.rotateX(-Math.PI / 2);
  geo.deleteAttribute('uv');
  geo.deleteAttribute('normal');
  const u = {
    uSunDir: pu.uSunDir,
    uSunColor: pu.uSunColor,
    uHemiSky: pu.uHemiSky,
    uFogColor: pu.uFogColor,
    uFogNear: pu.uFogNear,
    uFogFar: pu.uFogFar,
  };
  Object.assign(u, {
    uBiomeMix: skyMat?.uniforms?.uBiomeMix || { value: 0 },
    uJungleMix: skyMat?.uniforms?.uJungleMix || { value: 0 },
  });
  Object.assign(u, { uTime: SHARED_WATER_UNIFORMS.uTime, uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ });
  const mat = mkShader(u, SHIP_WATER_FLOOR_VERT, SHIP_WATER_FLOOR_FRAG, 'ship-refl-water-floor-v1', {
    side: THREE.FrontSide,
  });
  const mesh = Object.assign(new THREE.Mesh(geo, mat), {
    name: 'shipReflWaterFloor',
    visible: false,
    frustumCulled: false,
    renderOrder: -5,
  });
  return { mesh, geo, mat };
}

export function createWaterReflectionSystem({ renderer, skyMat = null, settings = null, gpuProfile = null }) {
  const fallbackTex = new THREE.DataTexture(new Uint8Array([92, 134, 176, 255]), 1, 1, THREE.RGBAFormat);
  Object.assign(fallbackTex, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    needsUpdate: true,
  });
  const [reflectionScene, reflCamera] = [new THREE.Scene(), new THREE.PerspectiveCamera(60, 16 / 9, 0.3, 620)];
  const blurUniforms = {
    uBlurSrc: { value: null },
    uBlurAxis: { value: new THREE.Vector2() },
    uBlurCross: { value: 1.0 },
  };
  const blurMat = mkShader(blurUniforms, REFL_BLUR_VERT, REFL_BLUR_FRAG, 'water-refl-blur-v1', {
    depthTest: false,
    depthWrite: false,
  });
  const [blurGeo, blurScene, blurCam] = [
    new THREE.PlaneGeometry(2, 2),
    new THREE.Scene(),
    new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1),
  ];
  blurScene.add(Object.assign(new THREE.Mesh(blurGeo, blurMat), { frustumCulled: false }));

  const proxyUniforms = {
    uWaterY: { value: 0.0 },
    uSunDir: { value: SUN_DIR.clone() },
    uSunColor: { value: new THREE.Color(0xffcf94) },
  };
  Object.assign(proxyUniforms, {
    uHemiSky: { value: new THREE.Color(0x8bb6e0) },
    uHemiGnd: { value: new THREE.Color(0x223a4e) },
  });
  Object.assign(proxyUniforms, {
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  });
  const proxyMat = mkShader(proxyUniforms, REFL_PROXY_VERT, REFL_PROXY_FRAG, 'water-refl-proxy-v1', {
    side: THREE.FrontSide,
  });

  let reflSkyMesh = null;
  if (skyMat) {
    const g = new THREE.SphereGeometry(460, 16, 10);
    g.deleteAttribute('uv');
    g.deleteAttribute('normal');
    reflSkyMesh = Object.assign(new THREE.Mesh(g, skyMat), {
      name: 'waterReflSky',
      frustumCulled: false,
      renderOrder: -10,
    });
    reflectionScene.add(reflSkyMesh);
  }

  const waterFloor = createShipWaterFloorMesh(skyMat, proxyUniforms);
  const ironGeo = decorateLowPolyProxyGeometry(BossSh.buildIronBastionShadowProxyGeometry(), 0x5c6876);
  const goliathGeo = decorateLowPolyProxyGeometry(BossSh.buildGoliathShadowProxyGeometry(), 0x9b4b32);
  const boaGeo = decorateLowPolyProxyGeometry(BossSh.buildBoaShadowProxyGeometry(), 0x3b8e4c);
  const dartRaw = new THREE.ConeGeometry(1.15, 3.6, 4, 1);
  dartRaw.rotateX(-Math.PI / 2);
  dartRaw.scale(1.45, 0.42, 1.0);
  const enemyGeo = decorateLowPolyProxyGeometry(dartRaw, 0xc8d2de);
  const [ironMesh, goliathMesh] = [makeProxyMesh(ironGeo, proxyMat), makeProxyMesh(goliathGeo, proxyMat)];
  const [boaInst, enemyInst] = [
    makeProxyInst(boaGeo, proxyMat, MAX_BOA_REFL_SLOTS),
    makeProxyInst(enemyGeo, proxyMat, MAX_ENEMY_REFL_SLOTS),
  ];
  const [ironTris, goliathTris, boaSegTris, enemyTris] = [ironGeo, goliathGeo, boaGeo, enemyGeo].map(countTris);
  reflectionScene.add(waterFloor.mesh, ironMesh, goliathMesh, boaInst, enemyInst);

  let [arwingMesh, arwingTris, pendingArwing, activeLevelAttached] = [null, 0, null, 0];
  let activeSpec = resolveWaterReflectionSpec(settings, gpuProfile);
  let [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT] = [null, null, null, null];
  let [framesSinceRender, needsInitialRender, deferredRenderFrames] = [0, true, 0];
  let [lastWaterY, lastSyncedSimTime, lastSyncedLevel, lastSyncedWaterY] = [0, -1, 0, -999];
  let [lastSyncedSecCounts, lastSyncedDynCounts] = [
    { drawCalls: 0, triangles: 0 },
    { drawCalls: 0, triangles: 0 },
  ];
  const sectorRecords = new Map();
  const stats = {
    mode: activeSpec.mode,
    width: activeSpec.width,
    height: activeSpec.height,
    interval: activeSpec.interval,
  };
  Object.assign(stats, {
    planarActive: false,
    lastDrawCalls: 0,
    lastTriangles: 0,
    lastPassMs: 0,
    vramKB: 0,
    debug: false,
  });

  const clearPlanarInactive = (resetVram = false) => {
    SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 0.0;
    Object.assign(stats, { planarActive: false, lastDrawCalls: 0, lastTriangles: 0, lastPassMs: 0 });
    if (resetVram) stats.vramKB = 0;
  };
  const disposeRenderTargets = () => {
    for (const rt of [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT]) rt?.dispose();
    [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT] = [null, null, null, null];
  };
  const bindRTUniforms = () => {
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMap.value = renderTarget ? renderTarget.texture : fallbackTex;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMidMap.value = blurMidRT ? blurMidRT.texture : fallbackTex;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflFarMap.value = blurFarRT ? blurFarRT.texture : fallbackTex;
  };

  function ensureRenderTarget(spec) {
    if (!spec.planar) return (disposeRenderTargets(), bindRTUniforms(), clearPlanarInactive(true));
    if (renderTarget && renderTarget.width === spec.width && renderTarget.height === spec.height) {
      bindRTUniforms();
      return void SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel.value.set(1 / spec.width, 1 / spec.height);
    }
    disposeRenderTargets();
    const [midW, midH, farW, farH] = [
      Math.max(32, spec.width >> 1),
      Math.max(18, spec.height >> 1),
      Math.max(16, spec.width >> 2),
      Math.max(9, spec.height >> 2),
    ];
    [renderTarget, blurMidRT, blurFarTmpRT, blurFarRT] = [
      createPlanarRT(spec.width, spec.height, true),
      createPlanarRT(midW, midH, false),
      createPlanarRT(farW, farH, false),
      createPlanarRT(farW, farH, false),
    ];
    bindRTUniforms();
    SHARED_WATER_REFL_UNIFORMS.uWaterReflTexel.value.set(1 / spec.width, 1 / spec.height);
    stats.vramKB = Math.round((spec.width * spec.height * 6 + midW * midH * 4 + farW * farH * 8) / 1024);
    needsInitialRender = true;
  }

  function syncSettings(nextSettings) {
    activeSpec = resolveWaterReflectionSpec(nextSettings, gpuProfile);
    ensureRenderTarget(activeSpec);
    Object.assign(stats, {
      mode: activeSpec.mode,
      width: activeSpec.width,
      height: activeSpec.height,
      interval: activeSpec.interval,
    });
    return activeSpec;
  }
  bindRTUniforms();
  syncSettings(settings);

  function buildSectorRecord(rec) {
    if (!rec || rec.built) return;
    for (const src of rec.sceneryList?.shadowBatches || []) {
      const geo = buildMergedReflectionGeometry(src.reflectionTemplateGroup || src.templateGroup, {
        skipMaterials: rec.skipMaterials,
      });
      if (!geo) continue;
      const maxCount = Math.max(1, src.slots?.length || src.capacity || 1);
      rec.batches.push({
        inst: makeProxyInst(geo, proxyMat, maxCount),
        slots: src.slots || [],
        maxCount,
        triCount: countTris(geo),
      });
    }
    for (const entry of rec.extraStaticMeshes) {
      const geo = buildMergedReflectionGeometry(entry.root, { skipMaterials: rec.skipMaterials });
      if (geo)
        rec.extras.push({
          mesh: makeProxyMesh(geo, proxyMat),
          root: entry.root,
          sourceVisibility: entry.sourceVisibility || entry.root,
          triCount: countTris(geo),
        });
    }
    rec.built = true;
  }

  function attachSectorToScene(level) {
    if (activeLevelAttached === level) return;
    const prev = sectorRecords.get(activeLevelAttached);
    if (prev?.built) {
      for (const b of prev.batches) reflectionScene.remove(b.inst);
      for (const ex of prev.extras) reflectionScene.remove(ex.mesh);
    }
    const next = sectorRecords.get(level);
    if (next) {
      buildSectorRecord(next);
      for (const b of next.batches) reflectionScene.add(b.inst);
      for (const ex of next.extras) reflectionScene.add(ex.mesh);
    }
    [activeLevelAttached, needsInitialRender] = [level, true];
  }

  const syncMatrixTarget = (mesh, src) => {
    src.updateWorldMatrix(true, false, true);
    mesh.matrix.copy(src.matrixWorld);
    mesh.matrixWorld.copy(src.matrixWorld);
    mesh.visible = true;
  };

  function syncArwingProxy(arwing, fid) {
    if (!arwingMesh && pendingArwing?.rollSpinPivot) {
      const geo = buildMergedReflectionGeometry(pendingArwing.rollSpinPivot, { defaultColor: 0xd8e2ec });
      if (geo) {
        arwingMesh = makeProxyMesh(geo, proxyMat);
        arwingTris = countTris(geo);
        reflectionScene.add(arwingMesh);
      }
    }
    if (!arwingMesh || !(arwingMesh.visible = Boolean(arwing?.shipRoot?.visible))) return false;
    if (!(fid > 0 && arwing.shipRoot?.userData?._matrixFrameId === fid))
      arwing.rollSpinPivot.updateMatrixWorld(true);
    arwingMesh.matrix.copy(arwing.rollSpinPivot.matrixWorld);
    arwingMesh.matrixWorld.copy(arwing.rollSpinPivot.matrixWorld);
    return true;
  }

  function syncDynamicProxies({ level, arwing, arenas, boss, canyonBoss, boaBoss, waterY, matrixFrameId = 0 }) {
    let [drawCalls, triangles] = reflSkyMesh ? [1, 320] : [0, 0];
    if (syncArwingProxy(arwing, matrixFrameId)) {
      drawCalls++;
      triangles += arwingTris;
    }
    ironMesh.visible = goliathMesh.visible = boaInst.visible = false;
    if (level === 1 && boss?.root?.visible && boss?.carrierHull) {
      syncMatrixTarget(ironMesh, boss.carrierHull);
      drawCalls++;
      triangles += ironTris;
    } else if (level === 2 && canyonBoss?.root?.visible && canyonBoss?.hullRig) {
      syncMatrixTarget(goliathMesh, canyonBoss.hullRig);
      drawCalls++;
      triangles += goliathTris;
    } else if (level === 3 && boaBoss?.root?.visible) {
      const n = syncBoaReflInstances(boaBoss, boaInst, waterY);
      if (n > 0) {
        drawCalls++;
        triangles += n * boaSegTris;
      }
    }
    const nE = syncEnemyReflInstances(arenas, enemyInst, waterY);
    if (nE > 0) {
      drawCalls++;
      triangles += nE * enemyTris;
    }
    return { drawCalls, triangles };
  }

  function syncSectorProxies(rec, state) {
    let [drawCalls, triangles] = [0, 0];
    if (!rec) return { drawCalls, triangles };
    const [phase, scrolling, thirdCam] = [
      state?.fsm?.activePhase ?? 1,
      Boolean(state?.bossApproachActive),
      Boolean(state?.debugThirdCamActive),
    ];
    for (const b of rec.batches) {
      const n = syncSectorBatchInstances(b, phase, scrolling, thirdCam);
      if (n > 0) {
        drawCalls++;
        triangles += n * b.triCount;
      }
    }
    for (const ex of rec.extras) {
      if ((ex.mesh.visible = Boolean(ex.sourceVisibility?.visible))) {
        ex.root.updateMatrixWorld(true);
        ex.mesh.matrix.copy(ex.root.matrixWorld);
        ex.mesh.matrixWorld.copy(ex.root.matrixWorld);
        drawCalls++;
        triangles += ex.triCount;
      }
    }
    return { drawCalls, triangles };
  }

  function syncProxyState(args, allowCache = false) {
    const { level, state, sunLight, hemiLight, waterY } = args;
    const simTime = state?.simTime ?? -1;
    if (
      allowCache &&
      simTime >= 0 &&
      simTime === lastSyncedSimTime &&
      level === lastSyncedLevel &&
      waterY === lastSyncedWaterY
    )
      return { secCounts: lastSyncedSecCounts, dynCounts: lastSyncedDynCounts };
    proxyUniforms.uWaterY.value = waterY;
    if (sunLight?.color) proxyUniforms.uSunColor.value.copy(sunLight.color);
    if (hemiLight?.color) proxyUniforms.uHemiSky.value.copy(hemiLight.color);
    if (hemiLight?.groundColor) proxyUniforms.uHemiGnd.value.copy(hemiLight.groundColor);
    lastSyncedSecCounts = syncSectorProxies(sectorRecords.get(level), state);
    lastSyncedDynCounts = syncDynamicProxies(args);
    [lastSyncedSimTime, lastSyncedLevel, lastSyncedWaterY] = [simTime, level, waterY];
    return { secCounts: lastSyncedSecCounts, dynCounts: lastSyncedDynCounts };
  }

  const runBlurStep = (srcTex, ax, ay, cross, target) => {
    blurUniforms.uBlurSrc.value = srcTex;
    blurUniforms.uBlurAxis.value.set(ax, ay);
    blurUniforms.uBlurCross.value = cross;
    renderer.setRenderTarget?.(target);
    renderer.render?.(blurScene, blurCam);
  };

  function renderPlanarPass(args) {
    const { camera, state, waterY, matrixFrameId = 0 } = args;
    const t0 = typeof performance !== 'undefined' ? performance.now() : 0;
    const level = state?.level || 1;
    attachSectorToScene(level);
    if (!computePlanarReflectionCamera(camera, reflCamera, waterY, matrixFrameId)) return clearPlanarInactive();
    if (reflSkyMesh) {
      reflSkyMesh.position.set(reflCamera.position.x, waterY, reflCamera.position.z);
      reflSkyMesh.updateMatrixWorld(true);
    }
    const { secCounts, dynCounts } = syncProxyState({ ...args, level }, false);
    waterFloor.mesh.visible = false;
    const [prevTarget, prevAutoClear] = [renderer.getRenderTarget?.() ?? null, renderer.autoClear];
    renderer.autoClear = true;
    renderer.setRenderTarget?.(renderTarget);
    renderer.clear?.(true, true, false);
    renderer.render?.(reflectionScene, reflCamera);
    if (blurMidRT && blurFarTmpRT && blurFarRT) {
      runBlurStep(renderTarget.texture, 1.25 / renderTarget.width, 2.5 / renderTarget.height, 1.0, blurMidRT);
      runBlurStep(blurMidRT.texture, 1.35 / blurMidRT.width, 0.0, 0.0, blurFarTmpRT);
      runBlurStep(blurFarTmpRT.texture, 0.0, 1.55 / blurFarTmpRT.height, 0.0, blurFarRT);
    }
    renderer.setRenderTarget?.(prevTarget);
    renderer.autoClear = prevAutoClear;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMatrix.value.multiplyMatrices(
      reflCamera.projectionMatrix,
      reflCamera.matrixWorldInverse
    );
    SHARED_WATER_REFL_UNIFORMS.uWaterReflParams.value.y = 1.0;
    const ms = typeof performance !== 'undefined' ? performance.now() - t0 : 0;
    Object.assign(stats, {
      planarActive: true,
      lastDrawCalls: secCounts.drawCalls + dynCounts.drawCalls + 3,
      lastTriangles: secCounts.triangles + dynCounts.triangles + 6,
      lastPassMs: ms,
    });
    needsInitialRender = false;
  }

  function update(args) {
    const { camera, state, forceRender = false } = args;
    const waterY = (state?.plateauY || 0) >= 7 ? 14.0 : 0.0;
    SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.x = waterY;
    if (waterY !== lastWaterY) [lastWaterY, needsInitialRender] = [waterY, true];
    if (!activeSpec.planar || !renderTarget || !camera) return clearPlanarInactive();
    if (deferredRenderFrames > 0 && !forceRender) return (deferredRenderFrames--, clearPlanarInactive());
    if (forceRender) deferredRenderFrames = 0;
    const photo = Boolean(getStateCaps(state?.fsm?.current).simFrozen);
    const due =
      forceRender ||
      needsInitialRender ||
      photo ||
      activeSpec.interval <= 1 ||
      framesSinceRender + 1 >= activeSpec.interval;
    if (!due) return void (framesSinceRender++, (stats.lastDrawCalls = stats.lastPassMs = 0));
    framesSinceRender = 0;
    renderPlanarPass({ ...args, waterY });
  }

  return {
    registerSectorProxies: ({ level, sceneryList, extraStaticMeshes = [], skipMaterials = null }) => {
      const rec = { level, sceneryList, extraStaticMeshes, skipMaterials, built: false, batches: [], extras: [] };
      sectorRecords.set(level, rec);
      if (activeLevelAttached === level) activeLevelAttached = 0;
      needsInitialRender = true;
      return { batches: (sceneryList?.shadowBatches || []).length, extras: extraStaticMeshes.length };
    },
    registerArwingProxy: (arwing) => {
      if (!arwing?.rollSpinPivot) return false;
      if (arwingMesh) {
        reflectionScene.remove(arwingMesh);
        arwingMesh.geometry.dispose();
        [arwingMesh, arwingTris] = [null, 0];
      }
      [pendingArwing, needsInitialRender] = [arwing, true];
      return true;
    },
    prepareExternalProxyScene: (args) => {
      const {
        state,
        arwing = null,
        waterY = 0,
        includeArwing = false,
        showWaterFloor = true,
        centerPos = null,
      } = args;
      const level = state?.level || 1;
      attachSectorToScene(level);
      const { secCounts, dynCounts } = syncProxyState({ ...args, level, waterY }, true);
      const prevVis = Boolean(arwingMesh?.visible);
      if (arwingMesh) arwingMesh.visible = Boolean(includeArwing && arwing?.shipRoot?.visible);
      const [cx, cz] = [centerPos?.x || 0, centerPos?.z || 0];
      if (reflSkyMesh) {
        reflSkyMesh.position.set(cx, waterY, cz);
        reflSkyMesh.updateMatrixWorld(true);
      }
      if ((waterFloor.mesh.visible = Boolean(showWaterFloor))) {
        waterFloor.mesh.position.set(cx, waterY, cz);
        waterFloor.mesh.updateMatrixWorld(true);
      }
      const hid = prevVis && !arwingMesh?.visible;
      return {
        scene: reflectionScene,
        drawCalls: Math.max(
          0,
          secCounts.drawCalls + dynCounts.drawCalls - (hid ? 1 : 0) + (showWaterFloor ? 1 : 0)
        ),
        triangles: Math.max(
          0,
          secCounts.triangles + dynCounts.triangles - (hid ? arwingTris : 0) + (showWaterFloor ? 2 : 0)
        ),
        restore() {
          waterFloor.mesh.visible = false;
          if (arwingMesh) arwingMesh.visible = prevVis;
        },
      };
    },
    syncSettings,
    update,
    compileTargets: [],
    setDebug: (en) => {
      stats.debug = Boolean(en);
      SHARED_WATER_REFL_UNIFORMS.uWaterReflMeta.value.y = stats.debug ? 1.0 : 0.0;
    },
    setDeferredRender: (f = 0) => {
      deferredRenderFrames = Math.max(0, Number.parseInt(f, 10) || 0);
    },
    dispose: () => {
      disposeRenderTargets();
      bindRTUniforms();
      const disp = [
        fallbackTex,
        proxyMat,
        waterFloor.geo,
        waterFloor.mat,
        blurGeo,
        blurMat,
        reflSkyMesh?.geometry,
        ironGeo,
        goliathGeo,
        boaGeo,
        enemyGeo,
        arwingMesh?.geometry,
      ];
      for (const r of disp) r?.dispose?.();
      for (const rec of sectorRecords.values()) {
        for (const b of rec.batches) b.inst.geometry.dispose();
        for (const ex of rec.extras) ex.mesh.geometry.dispose();
      }
      sectorRecords.clear();
    },
    getStats: () => ({ ...stats }),
    getRenderTargets: () => {
      if (!renderTarget) return [];
      const out = [{ name: 'water_planar_refl', rt: renderTarget, role: 'scene_3d' }];
      for (const [n, rt] of [
        ['water_planar_refl_mid', blurMidRT],
        ['water_planar_refl_far_tmp', blurFarTmpRT],
        ['water_planar_refl_far', blurFarRT],
      ])
        if (rt) out.push({ name: n, rt, role: 'postfx_2d' });
      return out;
    },
    getDebugState: () => ({ reflectionScene, reflCamera, renderTarget, blurMidRT, blurFarRT }),
  };
}
