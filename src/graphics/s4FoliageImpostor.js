// @ts-check
/**
 * Scale-invariant multi-angle foliage impostor builder for Sector 04 (`8` azimuths × `2` elevations).
 * Renders camera-facing, world-upright billboards with exact billboard-space normal rotation,
 * dual-elevation blending, backlit SSS, S4 aerial haze, and complementary IGN LOD cross-fade.
 * @module graphics/s4FoliageImpostor
 */
import * as THREE from 'three';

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
  sssStrength: 0.08,
  fadeRange: /** @type {readonly [number, number]} */ (Object.freeze([650, 780])),
  lod0MaxStreamDist: 800,
  lod1FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([1520, 1750])),
  lod1StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([630, 1780])),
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
  sssStrength: 0.08,
  fadeInRange: /** @type {readonly [number, number]} */ (Object.freeze([1520, 1750])),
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
  sssStrength: 0.22,
  lod0FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([175, 225])),
  lod0StreamMax: 235,
  lod1FadeIn: /** @type {readonly [number, number]} */ (Object.freeze([175, 225])),
  lod1FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([360, 420])),
  lod1StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([165, 430])),
  lod2FadeIn: /** @type {readonly [number, number]} */ (Object.freeze([360, 420])),
  lod2StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([350, 3600])),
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
  sssStrength: 0.18,
  lod0FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([200, 255])),
  lod0StreamMax: 265,
  lod1FadeIn: /** @type {readonly [number, number]} */ (Object.freeze([200, 255])),
  lod1FadeOut: /** @type {readonly [number, number]} */ (Object.freeze([1350, 1580])),
  lod1StreamRange: /** @type {readonly [number, number]} */ (Object.freeze([190, 1600])),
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
 *   sunDirUniform: { value: THREE.Vector3 },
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
 *     sssStrength: number,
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
    sunDirUniform,
    fadeInRange,
    fadeOutRange,
    spec = S4_CANOPY_IMPOSTOR_SPEC,
    cacheTag = 'canopy-v1',
  } = opts;

  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
    map: albedoTex,
    side: THREE.FrontSide,
    fog: false,
  });

  const fadeInUniform = { value: new THREE.Vector2(fadeInRange[0], fadeInRange[1]) };
  const fadeOutUniform = { value: new THREE.Vector2(fadeOutRange[0], fadeOutRange[1]) };
  const albedoTintUniform = {
    value: new THREE.Vector3(spec.albedoTint[0], spec.albedoTint[1], spec.albedoTint[2]),
  };
  const sssStrengthUniform = { value: spec.sssStrength };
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
    shader.uniforms.uSunDir = sunDirUniform;
    shader.uniforms.uFadeInRange = fadeInUniform;
    shader.uniforms.uFadeOutRange = fadeOutUniform;
    shader.uniforms.uAlbedoTint = albedoTintUniform;
    shader.uniforms.uSssStrength = sssStrengthUniform;
    shader.uniforms.uImpGeom = geomParamsUniform;
    shader.uniforms.uImpAtlas = atlasParamsUniform;
    shader.uniforms.uImpUvPad = uvPadUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uCamLocalPos;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        uniform vec4 uImpGeom;
        uniform vec4 uImpAtlas;
        uniform float uImpUvPad;
        varying vec2 vImpUv0;
        varying vec2 vImpUv1;
        varying float vImpElBlend;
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
        vec3 _impLocalPos = _centerLocal + _right * (position.x * _halfW) + _up * (position.y * _halfH) + _fwd * (uImpGeom.z * _sxz);
        float _lx = _fwd.x * _c - _fwd.z * _s;
        float _lz = _fwd.x * _s + _fwd.z * _c;
        float _az = _rLen > 1e-4 ? atan(_lz, _lx) : 0.0;
        if (_az < 0.0) _az += 6.28318530718;
        float _cols = uImpAtlas.x;
        float _rows = uImpAtlas.y;
        float _col = mod(floor(_az / (6.28318530718 / _cols) + 0.5), _cols);
        float _el = asin(_sinEl);
        vImpElBlend = clamp((_el - uImpAtlas.z) / max(uImpAtlas.w - uImpAtlas.z, 1e-4), 0.0, 1.0);
        float _u = (_col + mix(uImpUvPad, 1.0 - uImpUvPad, uv.x)) / _cols;
        float _v0 = (0.0 + mix(uImpUvPad, 1.0 - uImpUvPad, 1.0 - uv.y)) / _rows;
        float _v1 = (1.0 + mix(uImpUvPad, 1.0 - uImpUvPad, 1.0 - uv.y)) / _rows;
        vImpUv0 = vec2(_u, _v0);
        vImpUv1 = vec2(_u, _v1);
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
        uniform vec3 uSunDir;
        uniform vec2 uFadeInRange;
        uniform vec2 uFadeOutRange;
        uniform vec3 uAlbedoTint;
        uniform float uSssStrength;
        uniform vec4 uImpGeom;
        varying vec2 vImpUv0;
        varying vec2 vImpUv1;
        varying float vImpElBlend;
        varying vec3 vBbRightView;
        varying vec3 vBbUpView;
        varying vec3 vBbFwdView;
        varying vec3 vImpViewPos;
        varying float vImpDist;
        varying float vImpLocalY;
        float _s4SssMask;`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        float _ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
        if (uFadeInRange.y > uFadeInRange.x) {
          float _fi = smoothstep(uFadeInRange.x, uFadeInRange.y, vImpDist);
          if (_fi <= 0.001 || (_fi < 0.999 && _ign > _fi)) discard;
        }
        if (uFadeOutRange.y > uFadeOutRange.x) {
          float _fo = smoothstep(uFadeOutRange.x, uFadeOutRange.y, vImpDist);
          if (_fo >= 0.999 || (_fo > 0.001 && _ign <= _fo)) discard;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `vec4 _imp = vImpElBlend <= 0.01
          ? texture2D(map, vImpUv0)
          : (vImpElBlend >= 0.99
            ? texture2D(map, vImpUv1)
            : mix(texture2D(map, vImpUv0), texture2D(map, vImpUv1), vImpElBlend));
        if (_imp.a < uImpGeom.w) discard;
        diffuseColor.rgb *= _imp.rgb * uAlbedoTint;`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        vec4 _impN = vImpElBlend <= 0.01
          ? texture2D(uImpostorNormal, vImpUv0)
          : (vImpElBlend >= 0.99
            ? texture2D(uImpostorNormal, vImpUv1)
            : mix(texture2D(uImpostorNormal, vImpUv0), texture2D(uImpostorNormal, vImpUv1), vImpElBlend));
        _s4SssMask = _impN.a;
        vec3 _nRaw = _impN.rgb * 2.0 - 1.0;
        float _nLen = length(_nRaw);
        vec3 _nBb = _nLen > 1e-4 ? (_nRaw / _nLen) : vec3(0.0, 0.0, 1.0);
        normal = normalize(vBbRightView * _nBb.x + vBbUpView * _nBb.y + vBbFwdView * _nBb.z);`
      )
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
        `#include <fog_fragment>
        float _fhDist = smoothstep(1350.0, 5600.0, vImpDist);
        float _fhAlt = exp(-max(vImpLocalY, 0.0) / 265.0);
        vec3 _fhDir = -normalize(vImpViewPos);
        vec3 _fhSunV = normalize((viewMatrix * vec4(normalize(uSunDir), 0.0)).xyz);
        float _fhMie = pow(max(dot(_fhDir, _fhSunV), 0.0), 4.0) * 0.35;
        vec3 _fhFogCol = mix(uS4FogColor, vec3(1.0, 0.799, 0.462), _fhMie);
        gl_FragColor.rgb = mix(gl_FragColor.rgb, _fhFogCol, clamp(_fhDist * (0.18 + 0.82 * _fhAlt), 0.0, 0.66));`
      );
  };
  mat.customProgramCacheKey = () => `s4-foliage-impostor-v2-${cacheTag}-${fadeInRange[0]}-${fadeOutRange[0]}`;
  return mat;
}
