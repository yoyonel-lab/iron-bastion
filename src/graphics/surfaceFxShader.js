// @ts-check
import * as THREE from 'three';
import { SURFACE_HEX } from './palette.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';

export const SHARED_HORIZON_UNIFORMS = { uHorizonDissolveDisable: { value: 0.0 } };
export const SHARED_WATERLINE_UNIFORMS = { uWaterlineParams: { value: new THREE.Vector4(0.0, 1.75, 0.56, 0.22) } };
export const SHARED_RIVER_MIST_UNIFORMS = {
  uRiverMistParams: { value: new THREE.Vector4(0.0, 14.0, 4.4, 30.0) },
  uRiverMistFade: { value: new THREE.Vector4(165.0, 0.28, 22.0, 0.0) },
  uRiverMistColor: { value: new THREE.Color(0xd4e6d8) },
};

export function syncWaterlineUniforms(plateauY = 0) {
  SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x = plateauY >= 7 ? 14.0 : 0.0;
}

export function syncRiverMistUniforms(jungleMix = 0, plateauY = 0) {
  const j = Math.max(0, Math.min(1, Number(jungleMix) || 0));
  SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams.value.set(
    j > 0.001 ? j * 0.56 : 0.0,
    plateauY >= 7 ? 14.0 : 0.0,
    4.4,
    30.0
  );
}

export function applyHorizonDissolve(material, fadeStart = 240, fadeEnd = 306) {
  const hasCustom = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile');
  const prev = hasCustom ? material.onBeforeCompile : null;
  const sLit = fadeStart.toFixed(1);
  const eLit = fadeEnd.toFixed(1);
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(material, shader, renderer);
    shader.uniforms.uHorizonDissolveDisable = SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable;
    shader.uniforms.uRiverMistParams = SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams;
    shader.uniforms.uRiverMistFade = SHARED_RIVER_MIST_UNIFORMS.uRiverMistFade;
    shader.uniforms.uRiverMistColor = SHARED_RIVER_MIST_UNIFORMS.uRiverMistColor;
    shader.uniforms.uRiverMistScrollZ = SHARED_WATER_UNIFORMS.uScrollZ;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHorizonDist;\nvarying vec3 vRiverMistWPos;')
      .replace(
        '#include <fog_vertex>',
        '#include <fog_vertex>\nvHorizonDist = length(mvPosition.xyz);\nvec4 _rmWp=vec4(transformed,1.0);\n#ifdef USE_INSTANCING\n_rmWp=instanceMatrix*_rmWp;\n#endif\nvRiverMistWPos=(modelMatrix*_rmWp).xyz;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform float uHorizonDissolveDisable,uRiverMistScrollZ;uniform vec4 uRiverMistParams,uRiverMistFade;uniform vec3 uRiverMistColor;varying float vHorizonDist;varying vec3 vRiverMistWPos;float horizonIgn(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))));}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\nif(uHorizonDissolveDisable<0.5&&vHorizonDist>${sLit}){if(1.0-smoothstep(${sLit},${eLit},vHorizonDist)<=horizonIgn(gl_FragCoord.xy))discard;}`
      )
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>\nif(uRiverMistParams.x>0.001){float _rmD=length(cameraPosition-vRiverMistWPos),_rmH=max(0.0,vRiverMistWPos.y-uRiverMistParams.y),_rmHF=exp(-_rmH/max(uRiverMistParams.z,0.25)),_rmDF=smoothstep(uRiverMistParams.w,uRiverMistFade.x,_rmD),_rmZ=vRiverMistWPos.z-uRiverMistScrollZ,_rmW=0.78+uRiverMistFade.y*(sin(vRiverMistWPos.x*0.085+_rmZ*0.055)*cos(_rmZ*0.040-vRiverMistWPos.x*0.050)),_rmRB=1.0-0.32*smoothstep(14.0,34.0,abs(vRiverMistWPos.x));gl_FragColor.rgb=mix(gl_FragColor.rgb,uRiverMistColor,clamp(uRiverMistParams.x*_rmHF*_rmDF*_rmW*_rmRB,0.0,0.82));}`
      );
  };
  if (!hasCustom) material.customProgramCacheKey = () => `horizon-dissolve-${sLit}-${eLit}`;
  return material;
}

export function createJungleMistMat() {
  const mat = new THREE.MeshBasicMaterial({
    color: SURFACE_HEX.jungleMist,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
  });
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMistViewNorm,vMistViewPos;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>\nvec3 _mN=normal;\n#ifdef USE_INSTANCING\n_mN=mat3(instanceMatrix)*_mN;\n#endif\nvMistViewNorm=normalize(normalMatrix*_mN);vMistViewPos=mvPosition.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMistViewNorm,vMistViewPos;')
      .replace(
        '#include <dithering_fragment>',
        `float mistSoft=smoothstep(0.08,0.82,abs(dot(normalize(vMistViewNorm),normalize(-vMistViewPos))));gl_FragColor.a*=mistSoft*mistSoft;\n#include <dithering_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 's3-jungle-mist-soft-v1';
  return mat;
}
