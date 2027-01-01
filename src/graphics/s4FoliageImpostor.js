// @ts-check
/**
 * 1×1 physical-pixel screen-space Interleaved Gradient Noise (Jimenez 2014) helper in `[0, 1)`.
 * Eliminates magnified object-space checkerboard blocks while keeping complementary cross-fades fine-grained.
 */
export const S4_SCREEN_IGN_GLSL = `float s4ScreenIgn(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}`;

/**
 * Shared complementary `uFadeInRange`/`uFadeOutRange` 1-pixel screen-space IGN cross-fade snippet
 * injected at `#include <clipping_planes_fragment>` (pair with `S4_SCREEN_IGN_GLSL` in `<common>`).
 * @param {string} distVar Varying holding distance to camera.
 */
export function buildS4FadeFragmentGlsl(distVar) {
  return `#include <clipping_planes_fragment>
        if (uFadeInRange.y > uFadeInRange.x) {
          float _fi = smoothstep(uFadeInRange.x, uFadeInRange.y, ${distVar});
          if (_fi <= 0.001 || (_fi < 0.999 && s4ScreenIgn(gl_FragCoord.xy) > _fi)) discard;
        }
        if (uFadeOutRange.y > uFadeOutRange.x) {
          float _fo = smoothstep(uFadeOutRange.x, uFadeOutRange.y, ${distVar});
          if (_fo >= 0.999 || (_fo > 0.001 && s4ScreenIgn(gl_FragCoord.xy) <= _fo)) discard;
        }`;
}

/**
 * Scale-invariant multi-angle foliage impostor builder for Sector 04 (`8` azimuths × `2` elevations).
 * Renders camera-facing, world-upright billboards with exact billboard-space normal rotation,
 * dual-elevation blending, backlit SSS, S4 aerial haze, and 1×1 screen-space IGN LOD cross-fading.
 * @module graphics/s4FoliageImpostor
 */
import * as THREE from 'three';
import { upgradeTextureWithCoverageMipmaps } from './coverageMipmaps.js';

/**
 * Shared fast sky/ground hemisphere irradiance replacement for S4 Lambert materials.
 * Replaces PMREM `getIBLIrradiance()` cubemap fetch with a 2-op vertical hemisphere gradient.
 */
export const S4_FAST_IBL_FRAG_GLSL = `#if defined( RE_IndirectDiffuse )
  vec3 _s4IblWn = transformNormalByInverseViewMatrix( geometryNormal, viewMatrix );
  iblIrradiance += mix( vec3( 0.09, 0.21, 0.26 ), vec3( 0.44, 0.74, 0.86 ), clamp( _s4IblWn.y * 0.5 + 0.5, 0.0, 1.0 ) ) * envMapIntensity;
#endif`;

/**
 * Shared S4 height-stratified aerial perspective + golden Mie fog GLSL block.
 * Reused identically by real 3D foliage and multi-angle impostors (single SSOT).
 * @param {string} distVar Varying holding distance to camera.
 * @param {string} localYVar Varying holding local terrain Y height.
 * @param {string} viewPosVar Varying holding view-space vector to camera.
 * @param {string} [fogFarExpr='5600.0'] GLSL expression/literal for far fog distance.
 */
export function buildS4FogFragmentGlsl(distVar, localYVar, viewPosVar, fogFarExpr = '5600.0') {
  const fogNearExpr = fogFarExpr === '5600.0' ? '1350.0' : `(${fogFarExpr} * 0.2410714)`;
  return `#include <fog_fragment>
        float _fhDist = smoothstep(${fogNearExpr}, ${fogFarExpr}, ${distVar});
        float _fhAlt = exp(-max(${localYVar}, 0.0) / 265.0);
        vec3 _fhDir = -normalize(${viewPosVar});
        vec3 _fhSunV = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
        float _fhMie = pow(max(dot(_fhDir, _fhSunV), 0.0), 4.0) * 0.35;
        vec3 _fhFogCol = mix(uS4FogColor, vec3(1.0, 0.799, 0.462), _fhMie);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, _fhFogCol, clamp(_fhDist * (0.18 + 0.82 * _fhAlt), 0.0, 0.66));`;
}

/** Single source of truth for the baked `S4_Cirque_Canopy_Impostor_LOD1` atlas contract. */
export const S4_CANOPY_IMPOSTOR_SPEC = Object.freeze({
  cols: 8,
  rows: 2,
  centerY: 0.58,
  orthoRadius: 1.38,
  zBias: 0.22,
  elMinRad: (15 * Math.PI) / 180,
  elMaxRad: (45 * Math.PI) / 180,
  uvPad: 0.004,
  alphaCutoff: 0.46,
  albedoTint: /** @type {readonly [number, number, number]} */ (Object.freeze([0.2, 0.34, 0.14])),
  crownTintStart: 0.0,
  sssStrength: 0.08,
  windAmp: 0.26,
  fadeRange: /** @type {readonly [number, number]} */ (Object.freeze([460, 560])),
  lod0MaxStreamDist: 580,
  lod1FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([1520, 1760])),
  lod1StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([440, 1790])),
  cutout: /** @type {readonly (readonly (readonly number[])[])[]} */ (
    Object.freeze([
      Object.freeze([
        [0.34, 0.2],
        [0.66, 0.2],
        [0.83, 0.34],
        [0.83, 0.68],
        [0.66, 0.82],
        [0.34, 0.82],
        [0.17, 0.68],
        [0.17, 0.34],
      ]),
    ])
  ),
});

/** Single source of truth for the baked `S4_Cirque_Canopy_Cluster_LOD2` 7-tree HLOD atlas contract. */
export const S4_CANOPY_CLUSTER_SPEC = Object.freeze({
  cols: 8,
  rows: 2,
  centerY: 0.3,
  orthoRadius: 1.28,
  zBias: 0.24,
  elMinRad: (15 * Math.PI) / 180,
  elMaxRad: (45 * Math.PI) / 180,
  uvPad: 0.004,
  alphaCutoff: 0.45,
  albedoTint: /** @type {readonly [number, number, number]} */ (Object.freeze([0.2, 0.34, 0.14])),
  crownTintStart: 0.0,
  sssStrength: 0.08,
  windAmp: 0.22,
  fadeInRange: /** @type {readonly [number, number]} */ (Object.freeze([1520, 1760])),
  streamRange: /** @type {readonly [number, number]} */ (Object.freeze([1490, 5600])),
  cutout: /** @type {readonly (readonly (readonly number[])[])[]} */ (
    Object.freeze([
      Object.freeze([
        [0.32, 0.19],
        [0.71, 0.19],
        [0.9, 0.38],
        [0.9, 0.62],
        [0.71, 0.81],
        [0.3, 0.81],
        [0.1, 0.61],
        [0.1, 0.41],
      ]),
    ])
  ),
});

/** Single source of truth for the baked `S4_Palms_Impostor_LOD2` atlas contract. */
export const S4_PALM_IMPOSTOR_SPEC = Object.freeze({
  cols: 8,
  rows: 2,
  centerY: 0.61,
  orthoRadius: 0.78,
  zBias: 0.16,
  elMinRad: (15 * Math.PI) / 180,
  elMaxRad: (45 * Math.PI) / 180,
  uvPad: 0.004,
  alphaCutoff: 0.44,
  albedoTint: /** @type {readonly [number, number, number]} */ (Object.freeze([1.0, 1.0, 1.0])),
  crownTintStart: 0.38,
  sssStrength: 0.22,
  windAmp: 0.28,
  lod0FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([185, 245])),
  lod0StreamMax: 260,
  lod1FadeIn: /** @type {readonly [number, number]} */ (Object.freeze([185, 245])),
  lod1FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([365, 445])),
  lod1StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([175, 460])),
  lod2FadeIn: /** @type {readonly [number, number]} */ (Object.freeze([365, 445])),
  lod2FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([3200, 3600])),
  lod2StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([355, 3600])),
  cutout: /** @type {readonly (readonly (readonly number[])[])[]} */ (
    Object.freeze([
      Object.freeze([
        [0.43, 0.05],
        [0.57, 0.05],
        [0.57, 0.42],
        [0.43, 0.42],
      ]),
      Object.freeze([
        [0.21, 0.36],
        [0.79, 0.36],
        [0.9, 0.52],
        [0.87, 0.84],
        [0.69, 0.95],
        [0.28, 0.95],
        [0.12, 0.84],
        [0.1, 0.52],
      ]),
    ])
  ),
});

/** Single source of truth for the baked `S4_Coastal_Bushes_Impostor_LOD1` atlas contract. */
export const S4_BUSH_IMPOSTOR_SPEC = Object.freeze({
  cols: 8,
  rows: 2,
  centerY: 0.54,
  orthoRadius: 1.32,
  zBias: 0.2,
  elMinRad: (15 * Math.PI) / 180,
  elMaxRad: (45 * Math.PI) / 180,
  uvPad: 0.004,
  alphaCutoff: 0.45,
  albedoTint: /** @type {readonly [number, number, number]} */ (Object.freeze([0.32, 0.48, 0.22])),
  crownTintStart: 0.0,
  sssStrength: 0.18,
  windAmp: 0.18,
  lod0FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([205, 265])),
  lod0StreamMax: 280,
  lod1FadeIn: /** @type {readonly [number, number]} */ (Object.freeze([205, 265])),
  lod1FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([1350, 1580])),
  lod1StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([195, 1600])),
  cutout: /** @type {readonly (readonly (readonly number[])[])[]} */ (
    Object.freeze([
      Object.freeze([
        [0.3, 0.17],
        [0.7, 0.17],
        [0.88, 0.34],
        [0.88, 0.68],
        [0.72, 0.83],
        [0.28, 0.83],
        [0.12, 0.68],
        [0.12, 0.34],
      ]),
    ])
  ),
});

/**
 * Builds an indexed billboard mesh for multi-angle foliage impostors.
 * When `cutoutPolys` (convex CCW polygons in `[0,1]²` cell UV space) is provided,
 * trims empty transparent quad margin to cut fragment overdraw by ~55-64% with 0 clipped pixels.
 * @param {readonly (readonly (readonly number[])[])[]} [cutoutPolys]
 */
export function buildFoliageImpostorGeo(cutoutPolys) {
  const geo = new THREE.BufferGeometry();
  if (!cutoutPolys || cutoutPolys.length === 0) {
    const pos = new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]);
    const nrm = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
    const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.computeBoundingSphere();
    return geo;
  }
  /** @type {number[]} */ const pos = [];
  /** @type {number[]} */ const nrm = [];
  /** @type {number[]} */ const uv = [];
  /** @type {number[]} */ const idx = [];
  for (const poly of cutoutPolys) {
    const base = pos.length / 3;
    for (let i = 0; i < poly.length; i++) {
      const u = poly[i][0];
      const v = poly[i][1];
      pos.push(u * 2 - 1, v * 2 - 1, 0);
      nrm.push(0, 0, 1);
      uv.push(u, v);
    }
    for (let i = 1; i + 1 < poly.length; i++) {
      idx.push(base, base + i, base + i + 1);
    }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Creates a matte Lambert multi-angle impostor material matching Legacy 3D foliage lighting.
 * Uses `vertexColors: false` so Three.js multiplies `diffuseColor` by `instanceColor` via `USE_INSTANCING_COLOR`.
 *
 * @param {{
 *   albedoTex: THREE.Texture,
 *   normalTex: THREE.Texture,
 *   camLocalPosUniform: { value: THREE.Vector3 },
 *   fogColorUniform: { value: THREE.Color },
 *   fogFarUniform?: { value: number },
 *   sunDirUniform: { value: THREE.Vector3 },
 *   timeUniform?: { value: number },
 *   fadeInRange: readonly [number, number],
 *   fadeOutRange: readonly [number, number],
 *   spec?: {
 *     cols: number,
 *     rows: number,
 *     centerY: number,
 *     orthoRadius: number,
 *     zBias: number,
 *     elMinRad: number,
 *     elMaxRad: number,
 *     uvPad: number,
 *     alphaCutoff: number,
 *     albedoTint: readonly [number, number, number],
 *     crownTintStart?: number,
 *     sssStrength: number,
 *     windAmp?: number,
 *   },
 *   cacheTag?: string,
 * }} opts
 */
export function buildFoliageImpostorMaterial(opts) {
  const {
    albedoTex,
    normalTex,
    camLocalPosUniform,
    fogColorUniform,
    fogFarUniform = { value: 5600 },
    sunDirUniform,
    timeUniform = { value: 0 },
    fadeInRange,
    fadeOutRange,
    spec = S4_CANOPY_IMPOSTOR_SPEC,
  } = opts;

  const covTex = upgradeTextureWithCoverageMipmaps(albedoTex, {
    alphaCutoff: spec.alphaCutoff,
    cols: spec.cols,
    rows: spec.rows,
  });

  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: covTex || albedoTex,
    side: THREE.FrontSide,
    fog: false,
  });
  if (covTex) {
    const origDispose = mat.dispose.bind(mat);
    let covDisposed = false;
    mat.dispose = () => {
      if (!covDisposed) {
        covDisposed = true;
        covTex.dispose();
      }
      origDispose();
    };
  }

  const fadeInUniform = { value: new THREE.Vector2(fadeInRange[0], fadeInRange[1]) };
  const fadeOutUniform = { value: new THREE.Vector2(fadeOutRange[0], fadeOutRange[1]) };
  const albedoTintUniform = {
    value: new THREE.Vector3(spec.albedoTint[0], spec.albedoTint[1], spec.albedoTint[2]),
  };
  const crownTintStartUniform = { value: spec.crownTintStart ?? 0.0 };
  const sssStrengthUniform = { value: spec.sssStrength };
  const windAmpUniform = { value: spec.windAmp ?? 0.24 };
  const geomParamsUniform = {
    value: new THREE.Vector4(spec.centerY, spec.orthoRadius, spec.zBias, spec.alphaCutoff),
  };
  const atlasParamsUniform = {
    value: new THREE.Vector4(spec.cols, spec.rows, spec.elMinRad, spec.elMaxRad),
  };
  const uvPadUniform = { value: spec.uvPad };

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uImpostorNormal = { value: normalTex };
    shader.uniforms.uCamLocalPos = camLocalPosUniform;
    shader.uniforms.uS4FogColor = fogColorUniform;
    shader.uniforms.uS4FogFar = fogFarUniform;
    shader.uniforms.uSunDir = sunDirUniform;
    shader.uniforms.uTime = timeUniform;
    shader.uniforms.uWindAmp = windAmpUniform;
    shader.uniforms.uFadeInRange = fadeInUniform;
    shader.uniforms.uFadeOutRange = fadeOutUniform;
    shader.uniforms.uAlbedoTint = albedoTintUniform;
    shader.uniforms.uCrownTintStart = crownTintStartUniform;
    shader.uniforms.uSssStrength = sssStrengthUniform;
    shader.uniforms.uImpGeom = geomParamsUniform;
    shader.uniforms.uImpAtlas = atlasParamsUniform;
    shader.uniforms.uImpUvPad = uvPadUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uCamLocalPos;
        uniform float uTime;
        uniform float uWindAmp;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        uniform vec4 uImpGeom;
        uniform vec4 uImpAtlas;
        uniform float uImpUvPad;
        varying vec2 vImpU01;
        varying vec2 vImpV01;
        varying float vImpAzBlend;
        varying float vImpElBlend;
        varying float vImpLocalUvY;
        varying vec3 vBbRightView;
        varying vec3 vBbUpView;
        varying vec3 vBbFwdView;
        varying vec3 vImpViewPos;
        varying float vImpDist;
        varying float vImpLocalY;`
      )
      .replace(
        '#include <project_vertex>',
        `#ifdef USE_INSTANCING
          vec3 _tPos = instanceMatrix[3].xyz;
          float _sx = length(instanceMatrix[0].xyz);
          float _sy = length(instanceMatrix[1].xyz);
          float _sz = length(instanceMatrix[2].xyz);
          vec2 _cs = normalize(vec2(instanceMatrix[0].x, -instanceMatrix[0].z) + vec2(1e-6, 0.0));
          float _c = _cs.x;
          float _s = _cs.y;
        #else
          vec3 _tPos = vec3(0.0);
          float _sx = 1.0;
          float _sy = 1.0;
          float _sz = 1.0;
          float _c = 1.0;
          float _s = 0.0;
        #endif
        float _sxz = 0.5 * (_sx + _sz);
        vec3 _centerLocal = vec3(_tPos.x, _tPos.y + uImpGeom.x * _sy, _tPos.z);
        vec3 _toCam = uCamLocalPos - _centerLocal;
        float _dist = max(length(_toCam), 0.001);
        vec3 _fwd = _toCam / _dist;
        vec3 _rightRaw = cross(vec3(0.0, 1.0, 0.0), _fwd);
        float _rLen = length(_rightRaw);
        vec3 _right = _rLen > 1e-4 ? (_rightRaw / _rLen) : vec3(1.0, 0.0, 0.0);
        vec3 _up = cross(_fwd, _right);
        float _sinEl = clamp(_fwd.y, 0.0, 0.999);
        float _cosEl2 = max(1.0 - _sinEl * _sinEl, 0.0);
        float _halfW = uImpGeom.y * _sxz;
        float _halfH = uImpGeom.y * sqrt(_sy * _sy * _cosEl2 + _sxz * _sxz * _sinEl * _sinEl);
        float _zBias = uImpGeom.z * _sxz + min(_dist * _dist * 2.2e-7, 14.0);
        float _wMask = clamp(uv.y, 0.0, 1.0);
        float _wPh = _tPos.x * 0.08 + _tPos.z * 0.06;
        float _wSway = (sin(uTime * 1.15 + _wPh) + 0.42 * sin(uTime * 2.65 + _wPh * 1.7)) * uWindAmp * (_wMask * _wMask);
        vec3 _impLocalPos = _centerLocal + _right * (position.x * _halfW + _wSway) + _up * (position.y * _halfH) + _fwd * _zBias;
        float _lx = _fwd.x * _c - _fwd.z * _s;
        float _lz = _fwd.x * _s + _fwd.z * _c;
        float _az = _rLen > 1e-4 ? atan(_lz, _lx) : 0.0;
        if (_az < 0.0) _az += 6.28318530718;
        float _cols = uImpAtlas.x;
        float _rows = uImpAtlas.y;
        float _colF = _az * (_cols / 6.28318530718);
        float _col0 = mod(floor(_colF), _cols);
        float _col1 = mod(_col0 + 1.0, _cols);
        vImpAzBlend = smoothstep(0.18, 0.82, fract(_colF));
        float _el = asin(_sinEl);
        vImpElBlend = clamp((_el - uImpAtlas.z) / max(uImpAtlas.w - uImpAtlas.z, 1e-4), 0.0, 1.0);
        vImpLocalUvY = uv.y;
        float _uLoc = mix(uImpUvPad, 1.0 - uImpUvPad, uv.x);
        float _vLoc = mix(uImpUvPad, 1.0 - uImpUvPad, 1.0 - uv.y);
        vImpU01 = vec2((_col0 + _uLoc) / _cols, (_col1 + _uLoc) / _cols);
        vImpV01 = vec2((0.0 + _vLoc) / _rows, (1.0 + _vLoc) / _rows);
        mat3 _mv3 = mat3(modelViewMatrix);
        vBbRightView = normalize(_mv3 * _right);
        vBbUpView = normalize(_mv3 * _up);
        vBbFwdView = normalize(_mv3 * _fwd);
        vec4 mvPosition = modelViewMatrix * vec4(_impLocalPos, 1.0);
        float _cullPad = 1.6 * uImpGeom.y * max(_sxz, _sy);
        bool _outRange =
          (uFadeOutRange.y > uFadeOutRange.x && _dist > uFadeOutRange.y + _cullPad) ||
          (uFadeInRange.y > uFadeInRange.x && _dist < uFadeInRange.x - _cullPad);
        gl_Position = _outRange ? vec4(2.0, 2.0, 2.0, 1.0) : (projectionMatrix * mvPosition);`
      )
      .replace(
        '#include <worldpos_vertex>',
        `vec4 worldPosition = modelMatrix * vec4(_impLocalPos, 1.0);
        vImpViewPos = -mvPosition.xyz;
        vImpDist = length(cameraPosition - worldPosition.xyz);
        vImpLocalY = _impLocalPos.y;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uImpostorNormal;
        uniform vec3 uS4FogColor;
        uniform float uS4FogFar;
        uniform vec3 uSunDir;
        uniform vec3 uAlbedoTint;
        uniform float uCrownTintStart;
        uniform float uSssStrength;
        uniform vec4 uImpGeom;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        varying vec2 vImpU01;
        varying vec2 vImpV01;
        varying float vImpAzBlend;
        varying float vImpElBlend;
        varying float vImpLocalUvY;
        varying vec3 vBbRightView;
        varying vec3 vBbUpView;
        varying vec3 vBbFwdView;
        varying vec3 vImpViewPos;
        varying float vImpDist;
        varying float vImpLocalY;
        float _s4SssMask;
        ${S4_SCREEN_IGN_GLSL}
        vec4 sampleImpRow(sampler2D tex, float vCoord) {
          if (vImpAzBlend <= 0.02) return texture2D(tex, vec2(vImpU01.x, vCoord));
          if (vImpAzBlend >= 0.98) return texture2D(tex, vec2(vImpU01.y, vCoord));
          return mix(texture2D(tex, vec2(vImpU01.x, vCoord)), texture2D(tex, vec2(vImpU01.y, vCoord)), vImpAzBlend);
        }
        vec4 sampleImp2x2(sampler2D tex) {
          if (vImpElBlend <= 0.01) return sampleImpRow(tex, vImpV01.x);
          if (vImpElBlend >= 0.99) return sampleImpRow(tex, vImpV01.y);
          return mix(sampleImpRow(tex, vImpV01.x), sampleImpRow(tex, vImpV01.y), vImpElBlend);
        }`
      )
      .replace('#include <clipping_planes_fragment>', buildS4FadeFragmentGlsl('vImpDist'))
      .replace(
        '#include <map_fragment>',
        `vec4 _imp = sampleImp2x2(map);
        if (_imp.a < uImpGeom.w) discard;
        float _tintMask = uCrownTintStart > 0.01 ? smoothstep(uCrownTintStart - 0.04, uCrownTintStart + 0.04, vImpLocalUvY) : 1.0;
        diffuseColor.rgb = mix(vec3(1.0), diffuseColor.rgb, _tintMask) * _imp.rgb * uAlbedoTint;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec4 _impN = sampleImp2x2(uImpostorNormal);
        _s4SssMask = _impN.a;
        vec3 _nRaw = _impN.rgb * 2.0 - 1.0;
        float _nLen = length(_nRaw);
        vec3 _nBb = _nLen > 1e-4 ? (_nRaw / _nLen) : vec3(0.0, 0.0, 1.0);
        normal = normalize(vBbRightView * _nBb.x + vBbUpView * _nBb.y + vBbFwdView * _nBb.z);`
      )
      .replace('#include <lights_fragment_maps>', S4_FAST_IBL_FRAG_GLSL)
      .replace('#include <envmap_fragment>', '')
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        {
          vec3 _fV = normalize(vImpViewPos);
          vec3 _fL = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
          float _backLit = pow(clamp(dot(_fV, -_fL), 0.0, 1.0), 4.5) * 0.42;
          reflectedLight.directDiffuse += vec3(0.45, 0.42, 0.05) * _s4SssMask * _backLit * diffuseColor.rgb * uSssStrength;
        }`
      )
      .replace(
        '#include <fog_fragment>',
        buildS4FogFragmentGlsl('vImpDist', 'vImpLocalY', 'vImpViewPos', 'uS4FogFar')
      );
  };
  mat.customProgramCacheKey = () => 's4-foliage-impostor-v3';
  return mat;
}
