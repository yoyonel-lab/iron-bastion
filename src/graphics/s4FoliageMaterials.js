// @ts-check
/**
 * Custom Lambert bark & alpha-cutout botanical foliage materials for Sector 04.
 * Supports tropical wind sway, world-tangent normal perturbation, backlit golden SSS,
 * scale-invariant aerial fog (`uS4FogFar`), and smooth screen-space IGN LOD crossfades.
 * @module graphics/s4FoliageMaterials
 */
import * as THREE from 'three';
import {
  S4_FAST_IBL_FRAG_GLSL,
  S4_SCREEN_IGN_GLSL,
  buildS4FadeFragmentGlsl,
  buildS4FogFragmentGlsl,
} from './s4FoliageImpostor.js';

const INST_CULL_GLSL = `vec3 _instPos = vec3(0.0);
        float _cullPad = 32.0;
        #ifdef USE_INSTANCING
          _instPos = instanceMatrix[3].xyz;
          _cullPad = 1.6 * max(
            length(instanceMatrix[0].xyz),
            max(length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz))
          );
        #endif
        float _dist = length(cameraPosition - (modelMatrix * vec4(_instPos, 1.0)).xyz);
        bool _instCulled =
          (uFadeOutRange.y > uFadeOutRange.x && _dist > uFadeOutRange.y + _cullPad) ||
          (uFadeInRange.y > uFadeInRange.x && _dist < uFadeInRange.x - _cullPad);`;

/**
 * Creates a Far Cry 6 bark material for curved coconut palm trunks with smooth screen-space IGN fade.
 * @param {{ value: THREE.Color }} fogColorUniform
 * @param {{ value: number }} timeUniform
 * @param {THREE.DataTexture} barkMap
 * @param {THREE.DataTexture} barkNormalMap
 * @param {[number, number]} fadeInRange
 * @param {[number, number]} fadeOutRange
 * @param {{ value: number }} [fogFarUniform]
 */
export function buildBarkMaterial(
  fogColorUniform,
  timeUniform,
  barkMap,
  barkNormalMap,
  fadeInRange,
  fadeOutRange,
  fogFarUniform = { value: 5600 }
) {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: barkMap,
    normalMap: barkNormalMap,
    normalScale: new THREE.Vector2(1.15, 1.15),
    vertexColors: true,
    fog: false,
  });
  const fadeInUniform = { value: new THREE.Vector2(fadeInRange[0], fadeInRange[1]) };
  const fadeOutUniform = { value: new THREE.Vector2(fadeOutRange[0], fadeOutRange[1]) };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uS4FogColor = fogColorUniform;
    shader.uniforms.uS4FogFar = fogFarUniform;
    shader.uniforms.uTime = timeUniform;
    shader.uniforms.uFadeInRange = fadeInUniform;
    shader.uniforms.uFadeOutRange = fadeOutUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aWindWeight;
        uniform float uTime;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying float vFolDist;
        varying float vFolLocalY;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        ${INST_CULL_GLSL}
        float _sway = sin(uTime * 1.15 + _instPos.x * 0.09 + _instPos.z * 0.07) * 0.022 * aWindWeight;
        transformed.x += _sway;
        transformed.z += cos(uTime * 0.92 + _instPos.z * 0.08) * 0.014 * aWindWeight;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (_instCulled) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vec4 _fwL = instanceMatrix * vec4(transformed, 1.0);
        #else
          vec4 _fwL = vec4(transformed, 1.0);
        #endif
        vFolLocalY = _fwL.y;
        vFolDist = length(cameraPosition - (modelMatrix * _fwL).xyz);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uS4FogColor;
        uniform float uS4FogFar;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying float vFolDist;
        varying float vFolLocalY;
        ${S4_SCREEN_IGN_GLSL}`
      )
      .replace('#include <clipping_planes_fragment>', buildS4FadeFragmentGlsl('vFolDist'))
      .replace('#include <lights_fragment_maps>', S4_FAST_IBL_FRAG_GLSL)
      .replace('#include <envmap_fragment>', '')
      .replace(
        '#include <fog_fragment>',
        `#include <fog_fragment>
        float _fhDist = smoothstep(uS4FogFar * 0.2410714, uS4FogFar, vFolDist);
        float _fhAlt = exp(-max(vFolLocalY, 0.0) / 265.0);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, uS4FogColor, clamp(_fhDist * (0.18 + 0.82 * _fhAlt), 0.0, 0.68));`
      );
  };
  mat.customProgramCacheKey = () => 's4-bark-v7-smooth';
  return mat;
}

/**
 * Creates the Far Cry 6 botanical foliage material:
 * - Configurable face culling (`THREE.FrontSide` for outward palm fronds/grass, `THREE.DoubleSide` for bush/canopy)
 * - World-space tropical breeze wind sway
 * - Spherical/hemispherical normal blending + world-tangent `normalTex.rg` perturbation
 * - Backlit golden-chartreuse SSS from `normalTex.b`
 * - Exact S4 height-stratified aerial haze + smooth screen-space IGN LOD crossfades
 * @param {THREE.Texture} albedoTex
 * @param {THREE.Texture} normalTex
 * @param {{ value: THREE.Color }} fogColorUniform
 * @param {{ value: THREE.Vector3 }} sunDirUniform
 * @param {{ value: number }} timeUniform
 * @param {[number, number]} fadeInRange
 * @param {[number, number]} fadeOutRange
 * @param {number} windAmp
 * @param {number} sssStrength
 * @param {THREE.Vector3} albedoTint
 * @param {{ value: number }} [fogFarUniform]
 * @param {THREE.Side} [side=THREE.DoubleSide]
 */
export function buildFoliageMaterial(
  albedoTex,
  normalTex,
  fogColorUniform,
  sunDirUniform,
  timeUniform,
  fadeInRange,
  fadeOutRange,
  windAmp,
  sssStrength,
  albedoTint,
  fogFarUniform = { value: 5600 },
  side = THREE.DoubleSide
) {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: albedoTex,
    vertexColors: true,
    side,
    alphaTest: 0.42,
    fog: false,
  });
  const fadeInUniform = { value: new THREE.Vector2(fadeInRange[0], fadeInRange[1]) };
  const fadeOutUniform = { value: new THREE.Vector2(fadeOutRange[0], fadeOutRange[1]) };
  const windAmpUniform = { value: windAmp };
  const sssStrengthUniform = { value: sssStrength };
  const albedoTintUniform = { value: albedoTint };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uFoliageNormal = { value: normalTex };
    shader.uniforms.uS4FogColor = fogColorUniform;
    shader.uniforms.uS4FogFar = fogFarUniform;
    shader.uniforms.uSunDir = sunDirUniform;
    shader.uniforms.uTime = timeUniform;
    shader.uniforms.uFadeInRange = fadeInUniform;
    shader.uniforms.uFadeOutRange = fadeOutUniform;
    shader.uniforms.uWindAmp = windAmpUniform;
    shader.uniforms.uSssStrength = sssStrengthUniform;
    shader.uniforms.uAlbedoTint = albedoTintUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aSoftNormal;
        attribute float aWindWeight;
        uniform float uTime;
        uniform float uWindAmp;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying vec3 vSoftViewNormal;
        varying vec3 vFolTanView;
        varying vec3 vFolBitanView;
        varying vec3 vFolViewPos;
        varying vec2 vFolUv;
        varying float vFolDist;
        varying float vFolLocalY;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        ${INST_CULL_GLSL}
        float _wPh = _instPos.x * 0.08 + _instPos.z * 0.06;
        float _gust = sin(uTime * 1.15 + _wPh) + 0.42 * sin(uTime * 2.65 + _wPh * 1.7 + position.x * 3.2);
        transformed.x += _gust * uWindAmp * aWindWeight;
        transformed.y += sin(uTime * 1.95 + _wPh * 1.3 + position.z * 2.8) * uWindAmp * 0.35 * aWindWeight;
        transformed.z += cos(uTime * 0.96 + _wPh * 0.9) * uWindAmp * 0.62 * aWindWeight;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (_instCulled) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vec4 _fwL = instanceMatrix * vec4(transformed, 1.0);
          vec3 _snObj = mat3(instanceMatrix) * aSoftNormal;
        #else
          vec4 _fwL = vec4(transformed, 1.0);
          vec3 _snObj = aSoftNormal;
        #endif
        vSoftViewNormal = normalize(normalMatrix * _snObj);
        vec3 _snN = normalize(_snObj);
        vec3 _tRef = abs(_snN.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 _tObj = normalize(cross(_tRef, _snN));
        vec3 _bObj = cross(_snN, _tObj);
        vFolTanView = normalize(normalMatrix * _tObj);
        vFolBitanView = normalize(normalMatrix * _bObj);
        vFolViewPos = vViewPosition;
        vFolUv = uv;
        vFolLocalY = _fwL.y;
        vFolDist = length(cameraPosition - (modelMatrix * _fwL).xyz);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uFoliageNormal;
        uniform vec3 uS4FogColor;
        uniform float uS4FogFar;
        uniform vec3 uSunDir;
        uniform float uSssStrength;
        uniform vec3 uAlbedoTint;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying vec3 vSoftViewNormal;
        varying vec3 vFolTanView;
        varying vec3 vFolBitanView;
        varying vec3 vFolViewPos;
        varying vec2 vFolUv;
        varying float vFolDist;
        varying float vFolLocalY;
        float _s4SssMask;
        ${S4_SCREEN_IGN_GLSL}`
      )
      .replace('#include <clipping_planes_fragment>', buildS4FadeFragmentGlsl('vFolDist'))
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        diffuseColor.rgb *= uAlbedoTint;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec3 _fnSample = texture2D(uFoliageNormal, vFolUv).rgb;
        _s4SssMask = _fnSample.b;
        vec2 _fnPert = (_fnSample.rg * 2.0 - 1.0) * 0.34;
        vec3 _blendN = normalize(mix(normal, normalize(vSoftViewNormal), 0.65) + normalize(vFolTanView) * _fnPert.x + normalize(vFolBitanView) * _fnPert.y);
        normal = _blendN;`
      )
      .replace('#include <lights_fragment_maps>', S4_FAST_IBL_FRAG_GLSL)
      .replace('#include <envmap_fragment>', '')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          vec3 _fV = normalize(vFolViewPos);
          vec3 _fL = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
          float _backLit = pow(clamp(dot(_fV, -_fL), 0.0, 1.0), 4.5) * 0.42;
          reflectedLight.directDiffuse += vec3(0.45, 0.42, 0.05) * _s4SssMask * _backLit * diffuseColor.rgb * uSssStrength;
        }`
      )
      .replace(
        '#include <fog_fragment>',
        buildS4FogFragmentGlsl('vFolDist', 'vFolLocalY', 'vFolViewPos', 'uS4FogFar')
      );
  };
  mat.customProgramCacheKey = () => (side === THREE.FrontSide ? 's4-foliage-v7-front' : 's4-foliage-v7-double');
  return mat;
}

/**
 * Creates an opaque zero-texture-fetch botanical foliage material for distant tapered-ribbon
 * `LOD1` palm fronds (`side: THREE.FrontSide`, `vertexColors: true`, zero `map`/`alphaTest`/`discard`).
 * @param {{ value: THREE.Color }} fogColorUniform
 * @param {{ value: THREE.Vector3 }} sunDirUniform
 * @param {{ value: number }} timeUniform
 * @param {[number, number]} fadeInRange
 * @param {[number, number]} fadeOutRange
 * @param {number} windAmp
 * @param {number} sssStrength
 * @param {THREE.Vector3} albedoTint
 * @param {{ value: number }} [fogFarUniform]
 */
export function buildOpaqueFoliageMaterial(
  fogColorUniform,
  sunDirUniform,
  timeUniform,
  fadeInRange,
  fadeOutRange,
  windAmp,
  sssStrength,
  albedoTint,
  fogFarUniform = { value: 5600 }
) {
  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.FrontSide,
    fog: false,
  });
  const fadeInUniform = { value: new THREE.Vector2(fadeInRange[0], fadeInRange[1]) };
  const fadeOutUniform = { value: new THREE.Vector2(fadeOutRange[0], fadeOutRange[1]) };
  const windAmpUniform = { value: windAmp };
  const sssStrengthUniform = { value: sssStrength };
  const albedoTintUniform = { value: albedoTint };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uS4FogColor = fogColorUniform;
    shader.uniforms.uS4FogFar = fogFarUniform;
    shader.uniforms.uSunDir = sunDirUniform;
    shader.uniforms.uTime = timeUniform;
    shader.uniforms.uFadeInRange = fadeInUniform;
    shader.uniforms.uFadeOutRange = fadeOutUniform;
    shader.uniforms.uWindAmp = windAmpUniform;
    shader.uniforms.uSssStrength = sssStrengthUniform;
    shader.uniforms.uAlbedoTint = albedoTintUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec3 aSoftNormal;
        attribute float aWindWeight;
        uniform float uTime;
        uniform float uWindAmp;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying vec3 vSoftViewNormal;
        varying vec3 vFolViewPos;
        varying float vFolDist;
        varying float vFolLocalY;`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        ${INST_CULL_GLSL}
        float _wPh = _instPos.x * 0.08 + _instPos.z * 0.06;
        float _gust = sin(uTime * 1.15 + _wPh) + 0.42 * sin(uTime * 2.65 + _wPh * 1.7 + position.x * 3.2);
        transformed.x += _gust * uWindAmp * aWindWeight;
        transformed.y += sin(uTime * 1.95 + _wPh * 1.3 + position.z * 2.8) * uWindAmp * 0.35 * aWindWeight;
        transformed.z += cos(uTime * 0.96 + _wPh * 0.9) * uWindAmp * 0.62 * aWindWeight;`
      )
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (_instCulled) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vec4 _fwL = instanceMatrix * vec4(transformed, 1.0);
          vec3 _snObj = mat3(instanceMatrix) * aSoftNormal;
        #else
          vec4 _fwL = vec4(transformed, 1.0);
          vec3 _snObj = aSoftNormal;
        #endif
        vSoftViewNormal = normalize(normalMatrix * _snObj);
        vFolViewPos = vViewPosition;
        vFolLocalY = _fwL.y;
        vFolDist = length(cameraPosition - (modelMatrix * _fwL).xyz);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uS4FogColor;
        uniform float uS4FogFar;
        uniform vec3 uSunDir;
        uniform float uSssStrength;
        uniform vec3 uAlbedoTint;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying vec3 vSoftViewNormal;
        varying vec3 vFolViewPos;
        varying float vFolDist;
        varying float vFolLocalY;
        ${S4_SCREEN_IGN_GLSL}`
      )
      .replace('#include <clipping_planes_fragment>', buildS4FadeFragmentGlsl('vFolDist'))
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        diffuseColor.rgb *= uAlbedoTint;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        normal = normalize(mix(normal, normalize(vSoftViewNormal), 0.65));`
      )
      .replace('#include <lights_fragment_maps>', S4_FAST_IBL_FRAG_GLSL)
      .replace('#include <envmap_fragment>', '')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          vec3 _fV = normalize(vFolViewPos);
          vec3 _fL = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
          float _backLit = pow(clamp(dot(_fV, -_fL), 0.0, 1.0), 4.5) * 0.42;
          reflectedLight.directDiffuse += vec3(0.45, 0.42, 0.05) * _backLit * diffuseColor.rgb * uSssStrength;
        }`
      )
      .replace(
        '#include <fog_fragment>',
        buildS4FogFragmentGlsl('vFolDist', 'vFolLocalY', 'vFolViewPos', 'uS4FogFar')
      );
  };
  mat.customProgramCacheKey = () => 's4-foliage-opaque-v3-front';
  return mat;
}
