// @ts-check
import * as THREE from 'three';
import { SURFACE_HEX } from './palette.js';

export const SHARED_HORIZON_UNIFORMS = { uHorizonDissolveDisable: { value: 0.0 } };
export const SHARED_WATERLINE_UNIFORMS = { uWaterlineParams: { value: new THREE.Vector4(0.0, 1.75, 0.56, 0.22) } };

export function syncWaterlineUniforms(plateauY = 0) {
  SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x = plateauY >= 7 ? 14.0 : 0.0;
}

export function applyHorizonDissolve(material, fadeStart = 240, fadeEnd = 306) {
  const hasCustom = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile');
  const prev = hasCustom ? material.onBeforeCompile : null;
  const sLit = fadeStart.toFixed(1);
  const eLit = fadeEnd.toFixed(1);
  material.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(material, shader, renderer);
    shader.uniforms.uHorizonDissolveDisable = SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHorizonDist;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvHorizonDist = length(mvPosition.xyz);');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>\nuniform float uHorizonDissolveDisable;varying float vHorizonDist;float horizonIgn(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))));}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>\nif(uHorizonDissolveDisable<0.5&&vHorizonDist>${sLit}){if(1.0-smoothstep(${sLit},${eLit},vHorizonDist)<=horizonIgn(gl_FragCoord.xy))discard;}`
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
