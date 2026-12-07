import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from './palette.js';
import { SHARED_WATER_UNIFORMS, createWaterCollarMaterial } from './waterShaders.js';
import { STATIC_SHADOW_FRAG_PARS, bindStaticShadowUniforms } from './staticShadows.js';
import { PRECOMPUTED_GI_SAMPLE_PARS, PRECOMPUTED_GI_DEBUG_PARS, bindGiUniforms } from './giSystem.js';

let activeGiShaderMode = 'frag';
let activeHorizonDissolve = true;
let activeLegacyShadowFast = false;

/** Sets initial compile-time lean 1-tap shadow & no-debug PBR state for LEGACY (0 boot recompile). */
export function setActiveLegacyShadowFast(enabled = false) {
  activeLegacyShadowFast = Boolean(enabled);
}

/**
 * Synchronizes `#ifdef USE_LEGACY_SHADOW_FAST` across all PBR materials and ocean material so
 * LEGACY compiles out unused 8-tap Poisson PCF, IGN trig, and debug overlay branches (lower GRF pressure).
 */
export function syncLegacyShadowFastDefines(scene, enabled = false) {
  activeLegacyShadowFast = Boolean(enabled);
  if (typeof scene?.traverse !== 'function') return 0;
  let updated = 0;
  const seen = new Set();
  scene.traverse((obj) => {
    if (!obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m || seen.has(m)) continue;
      const managesShadow =
        Boolean(m.userData?.giManaged) ||
        Boolean(m.userData?.legacyShadowFastManaged) ||
        Boolean(m.uniforms?.uStaticShadowMap);
      if (!managesShadow) continue;
      seen.add(m);
      m.defines = m.defines || {};
      const had = Boolean(m.defines.USE_LEGACY_SHADOW_FAST);
      if (activeLegacyShadowFast) m.defines.USE_LEGACY_SHADOW_FAST = 1;
      else delete m.defines.USE_LEGACY_SHADOW_FAST;
      if (had !== activeLegacyShadowFast) {
        m.needsUpdate = true;
        updated++;
      }
    }
  });
  return updated;
}

/** Sets initial compile-time horizon dissolve state (false on LEGACY restores Hardware Early-Z). */
export function setActiveHorizonDissolve(enabled = true) {
  activeHorizonDissolve = Boolean(enabled);
}

/**
 * Synchronizes `#ifdef USE_HORIZON_DISSOLVE` across all scenery/enemy/boss materials.
 * On LEGACY (`fog.far = 205 m`, `sceneryMinZ = -210 m`), `vHorizonDist > 240 m` is dead code;
 * compiling out `discard` re-enables Hardware Early-Z / HiZ on 100% of opaque geometry.
 */
export function syncHorizonDissolveDefines(scene, enabled = true) {
  activeHorizonDissolve = Boolean(enabled);
  if (typeof scene?.traverse !== 'function') return 0;
  let updated = 0;
  const seen = new Set();
  scene.traverse((obj) => {
    if (!obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m || seen.has(m) || !m.userData?.horizonDissolveManaged) continue;
      seen.add(m);
      m.defines = m.defines || {};
      const had = Boolean(m.defines.USE_HORIZON_DISSOLVE);
      if (activeHorizonDissolve) m.defines.USE_HORIZON_DISSOLVE = 1;
      else delete m.defines.USE_HORIZON_DISSOLVE;
      if (had !== activeHorizonDissolve) {
        m.needsUpdate = true;
        updated++;
      }
    }
  });
  return updated;
}

function applyGiDefinesToMaterial(mat, shaderMode) {
  if (!mat?.userData?.giManaged) return false;
  mat.defines = mat.defines || {};
  const wantOff = shaderMode === 'off';
  const wantDebug = shaderMode === 'debug';
  const wantVertex = !wantOff && !wantDebug && (shaderMode === 'vertex' || Boolean(mat.userData.giPreferVertex));
  const wantFrag = !wantOff && !wantVertex;

  const hadVertex = Boolean(mat.defines.USE_GI_VERTEX);
  const hadFrag = Boolean(mat.defines.USE_GI_FRAG);
  const hadDebug = Boolean(mat.defines.USE_GI_DEBUG);

  if (wantVertex) mat.defines.USE_GI_VERTEX = 1;
  else delete mat.defines.USE_GI_VERTEX;
  if (wantFrag) mat.defines.USE_GI_FRAG = 1;
  else delete mat.defines.USE_GI_FRAG;
  if (wantDebug) mat.defines.USE_GI_DEBUG = 1;
  else delete mat.defines.USE_GI_DEBUG;

  const changed = hadVertex !== wantVertex || hadFrag !== wantFrag || hadDebug !== wantDebug;
  if (changed) mat.needsUpdate = true;
  return changed;
}

/** Sets the initial GI shader compile tier applied to newly created PBR materials (0 boot recompile). */
export function setActiveGiShaderMode(shaderMode = 'frag') {
  activeGiShaderMode = shaderMode;
}

/**
 * Synchronizes compile-time `#ifdef USE_GI_VERTEX / USE_GI_FRAG / USE_GI_DEBUG` defines across
 * all scene PBR materials so GI-Off compiles out completely (0 Mali Valhall register pressure)
 * and mobile tiers evaluate GI once per vertex with zero fragment texture fetches.
 */
export function syncGiMaterialDefines(scene, shaderMode = 'frag') {
  activeGiShaderMode = shaderMode;
  if (typeof scene?.traverse !== 'function') return 0;
  let updated = 0;
  const seen = new Set();
  scene.traverse((obj) => {
    if (!obj.material) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (let i = 0; i < mats.length; i++) {
      const m = mats[i];
      if (!m || seen.has(m)) continue;
      seen.add(m);
      if (applyGiDefinesToMaterial(m, shaderMode)) updated++;
    }
  });
  return updated;
}

/**
 * Shared runtime uniforms for 3-layer PBR Ambient Occlusion across all MeshStandardMaterials
 * (scenery, bosses, player Arwing, enemies) with O(1) toggle & zero shader recompile.
 */
export const SHARED_AO_UNIFORMS = {
  uVertAoIntensity: { value: 1.0 },
  uAoMapStrength: { value: 1.0 },
  uAoDebug: { value: 0.0 },
};

/**
 * Shared runtime uniforms for screen-space perturbed-normal Specular AA (Kaplanyan/Toksvig variance)
 * complementing Three.js r170's vertex-only `geometryRoughness` across normal-mapped & ocean materials.
 * - `uSpecularAA`: 0=off, 1=on
 * - `uSpecularAaDebug`: 0=normal, 1=variance heatmap, 2=split A/B (left ON, right OFF at `uSpecularAaSplitPx`)
 */
export const SHARED_SPECULAR_AA_UNIFORMS = {
  uSpecularAA: { value: 1.0 },
  uSpecularAaDebug: { value: 0.0 },
  uSpecularAaSplitPx: { value: 640.0 },
};

/** Synchronizes global screen-space Specular AA uniforms with zero shader recompile. */
export function syncSpecularAaUniforms(settings, aaDebugMode = null, splitPx = null) {
  SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA.value = settings?.specularAA !== false ? 1.0 : 0.0;
  if (aaDebugMode !== null) {
    SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug.value = aaDebugMode === 3 ? 1.0 : aaDebugMode === 2 ? 2.0 : 0.0;
  }
  if (Number.isFinite(splitPx) && splitPx > 0) {
    SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaSplitPx.value = splitPx;
  }
}

/** Shared uniform disabling camera-relative horizon dissolve when observing from 3rd debug camera. */
export const SHARED_HORIZON_UNIFORMS = {
  uHorizonDissolveDisable: { value: 0.0 },
};

/**
 * Shared runtime waterline parameters for zero-DC capillary wetness band on scenery/pillar bases:
 * - x: active water plane Y (`0.0` in S1/S2/S3 Boss Basin, `14.0` on S3 Amazon Plateau)
 * - y: capillary wetness height above waterline (`1.75 m`)
 * - z: wet porous albedo darkening multiplier (`0.56`)
 * - w: target wet surface specular roughness (`0.22`)
 */
export const SHARED_WATERLINE_UNIFORMS = {
  uWaterlineParams: { value: new THREE.Vector4(0.0, 1.75, 0.56, 0.22) },
};

/** Synchronizes waterline elevation (`0 m` or `14 m` S3 plateau) for PBR capillary wetness bands. */
export function syncWaterlineUniforms(plateauY = 0) {
  SHARED_WATERLINE_UNIFORMS.uWaterlineParams.value.x = plateauY >= 7 ? 14.0 : 0.0;
}

/** Synchronizes global PBR Ambient Occlusion uniforms from runtime settings & debug flags. */
export function syncAoUniforms(settings, aoDebug = null) {
  const mode = Number.parseInt(settings?.aoMode ?? 2, 10);
  const intensity = Number.isFinite(settings?.aoIntensity) ? settings.aoIntensity : 1.0;
  const active = mode > 0 ? intensity : 0.0;
  SHARED_AO_UNIFORMS.uVertAoIntensity.value = active;
  SHARED_AO_UNIFORMS.uAoMapStrength.value = active;
  if (aoDebug !== null) SHARED_AO_UNIFORMS.uAoDebug.value = aoDebug ? 1.0 : 0.0;
}

/**
 * Steep Cotangent Parallax / Relief Mapping (6 linear + 1 refinement steps)
 * fading cleanly between 55m and 145m, driven by a shared runtime uniform.
 * Samples channel-packed ORMH `.a` height via WebGL2 `textureLod(..., 0.0).a` (zero mip artifacts).
 */
export function applyReliefMapping(material, heightMap, sharedScaleUniform) {
  material.userData.reliefScaleUniform = sharedScaleUniform;
  material.defines = material.defines || {};
  if (sharedScaleUniform.value > 0.0001) material.defines.USE_RELIEF = 1;
  else delete material.defines.USE_RELIEF;

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uReliefHeightMap = { value: heightMap };
    shader.uniforms.uParallaxScale = sharedScaleUniform;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec2 vReliefUv;
        #ifdef USE_RELIEF
          varying float vReliefFade;
        #endif`
      )
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvReliefUv = uv;')
      .replace(
        '#include <fog_vertex>',
        `#include <fog_vertex>
        #ifdef USE_RELIEF
          vReliefFade = 1.0 - smoothstep(55.0, 145.0, length(vViewPosition));
        #endif`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uReliefHeightMap;
        uniform float uParallaxScale;
        varying vec2 vReliefUv;
        #ifdef USE_RELIEF
          varying float vReliefFade;

          mat3 buildCotangentFrame(vec3 N, vec3 p, vec2 uv) {
            vec3 dp1 = dFdx(p);
            vec3 dp2 = dFdy(p);
            vec2 duv1 = dFdx(uv);
            vec2 duv2 = dFdy(uv);
            vec3 dp2perp = cross(dp2, N);
            vec3 dp1perp = cross(N, dp1);
            vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
            vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
            float invmax = inversesqrt(max(dot(T, T), dot(B, B)) + 1e-6);
            return mat3(T * invmax, B * invmax, N);
          }

          vec2 traceReliefUv(vec2 baseUv, mat3 TBN, vec3 V, float distFade) {
            if (distFade <= 0.001 || uParallaxScale <= 0.0001) return baseUv;
            vec3 viewNorm = normalize(V);
            vec3 viewTS = vec3(dot(TBN[0], viewNorm), dot(TBN[1], viewNorm), dot(TBN[2], viewNorm));
            vec2 maxOff = -viewTS.xy / max(abs(viewTS.z), 0.25) * (uParallaxScale * distFade);

            const float steps = 6.0;
            float layerDepth = 1.0 / steps;
            vec2 deltaUv = maxOff / steps;
            vec2 currUv = baseUv;
            float currLayer = 0.0;
            float currH = 1.0 - textureLod(uReliefHeightMap, currUv, 0.0).a;
            float prevH = currH;

            for (int i = 0; i < 6; i++) {
              if (currLayer >= currH) break;
              prevH = currH;
              currUv += deltaUv;
              currH = 1.0 - textureLod(uReliefHeightMap, currUv, 0.0).a;
              currLayer += layerDepth;
            }
            vec2 prevUv = currUv - deltaUv;
            float afterD = currH - currLayer;
            float beforeD = prevH - (currLayer - layerDepth);
            float weight = clamp(afterD / (afterD - beforeD + 1e-5), 0.0, 1.0);
            return mix(currUv, prevUv, weight);
          }
        #endif`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_RELIEF
          #ifdef FLAT_SHADED
            vec3 reliefGeoN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
          #else
            vec3 reliefGeoN = normalize(vNormal);
          #endif
          vec2 reliefBaseUv = vReliefUv;
          #ifdef USE_MAP
            reliefBaseUv = vMapUv;
          #endif
          mat3 reliefTBN = buildCotangentFrame(reliefGeoN, -vViewPosition, reliefBaseUv);
          vec2 reliefUv = traceReliefUv(reliefBaseUv, reliefTBN, vViewPosition, vReliefFade);
          #ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D(map, reliefUv);
            diffuseColor *= sampledDiffuseColor;
          #endif
        #else
          #include <map_fragment>
        #endif`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#ifdef USE_RELIEF
          float roughnessFactor = roughness;
          #ifdef USE_ROUGHNESSMAP
            vec4 texelRoughness = texture2D(roughnessMap, reliefUv);
            roughnessFactor *= texelRoughness.g;
          #endif
        #else
          #include <roughnessmap_fragment>
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_RELIEF
          #ifdef USE_NORMALMAP_TANGENTSPACE
            vec3 mapN = texture2D(normalMap, reliefUv).xyz * 2.0 - 1.0;
            mapN.xy *= normalScale;
            normal = normalize(reliefTBN * mapN);
          #elif defined(USE_NORMALMAP_OBJECTSPACE)
            normal = texture2D(normalMap, reliefUv).xyz * 2.0 - 1.0;
            #ifdef FLIP_SIDED
              normal = -normal;
            #endif
            #ifdef DOUBLE_SIDED
              normal = normal * faceDirection;
            #endif
            normal = normalize(normalMatrix * normal);
          #endif
        #else
          #include <normal_fragment_maps>
        #endif`
      );
  };
  material.customProgramCacheKey = () =>
    sharedScaleUniform.value > 0.0001 ? 'relief-mapping-v1' : 'relief-mapping-off-v1';
  return material;
}

/**
 * Injects physically-accurate 2-layer PBR Ambient Occlusion (L1 ORMH `aoMap` + L2 baked vertex `aAoOcc`)
 * directly into Three.js `#include <aomap_fragment>`, modulating only indirect diffuse & IBL specular
 * (via Lagarde `computeSpecularOcclusion`) while preserving direct sun & HDR emissive highlights.
 * Unbound `aAoOcc` defaults to 0.0 in WebGL2 -> 1.0 lit (zero black-mesh risk on unbaked geometries).
 */
export function applyAmbientOcclusion(
  material,
  { vertWeight = 1.0, wetnessWeight = 0.0, giPreferVertex = false } = {}
) {
  if (!material || (!material.isMeshStandardMaterial && !material.isMeshPhysicalMaterial)) return material;
  const hasCustomCompile = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile');
  const prevCompile = hasCustomCompile ? material.onBeforeCompile : null;
  const wLit = vertWeight.toFixed(2);
  const hasWetness = wetnessWeight > 0.001;
  const wetWeightUniform = { value: wetnessWeight };
  material.userData.wetnessWeightUniform = wetWeightUniform;
  material.userData.giManaged = true;
  material.userData.giPreferVertex = Boolean(giPreferVertex);
  applyGiDefinesToMaterial(material, activeGiShaderMode);
  material.defines = material.defines || {};
  if (activeLegacyShadowFast) material.defines.USE_LEGACY_SHADOW_FAST = 1;
  else delete material.defines.USE_LEGACY_SHADOW_FAST;

  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(material, shader, renderer);
    shader.uniforms.uVertAoIntensity = SHARED_AO_UNIFORMS.uVertAoIntensity;
    shader.uniforms.uAoMapStrength = SHARED_AO_UNIFORMS.uAoMapStrength;
    shader.uniforms.uAoDebug = SHARED_AO_UNIFORMS.uAoDebug;
    shader.uniforms.uSpecularAA = SHARED_SPECULAR_AA_UNIFORMS.uSpecularAA;
    shader.uniforms.uSpecularAaDebug = SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaDebug;
    shader.uniforms.uSpecularAaSplitPx = SHARED_SPECULAR_AA_UNIFORMS.uSpecularAaSplitPx;
    shader.uniforms.uWaterlineParams = SHARED_WATERLINE_UNIFORMS.uWaterlineParams;
    shader.uniforms.uWaterScrollZ = SHARED_WATER_UNIFORMS.uScrollZ;
    shader.uniforms.uWetnessWeight = wetWeightUniform;
    bindStaticShadowUniforms(shader.uniforms);
    bindGiUniforms(shader.uniforms);

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute float aAoOcc;
        varying float vVertAo;
        varying vec3 vStaticShadowPos;
        varying vec3 vStaticShadowNorm;
        varying float vStaticShadowDist;
        #ifdef USE_GI_VERTEX
          varying vec3 vGiIrrad;
          ${PRECOMPUTED_GI_SAMPLE_PARS}
        #endif`
      )
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvVertAo = 1.0 - aAoOcc;')
      .replace(
        '#include <fog_vertex>',
        `#include <fog_vertex>
        vec4 _ssWp = vec4(transformed, 1.0);
        vec3 _ssWn = objectNormal;
        #ifdef USE_INSTANCING
          _ssWp = instanceMatrix * _ssWp;
          _ssWn = mat3(instanceMatrix) * _ssWn;
        #endif
        _ssWp = modelMatrix * _ssWp;
        vStaticShadowPos = _ssWp.xyz;
        vStaticShadowNorm = normalize(mat3(modelMatrix) * _ssWn);
        vStaticShadowDist = length(mvPosition.xyz);
        #ifdef USE_GI_VERTEX
          vGiIrrad = uGiParams.w > 0.5 ? evalPrecomputedGi( vStaticShadowPos, vStaticShadowNorm ) : vec3( 0.0 );
        #endif`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uVertAoIntensity;
        uniform float uAoMapStrength;
        uniform float uAoDebug;
        uniform float uSpecularAA;
        uniform float uSpecularAaDebug;
        uniform float uSpecularAaSplitPx;
        uniform vec4 uWaterlineParams;
        uniform float uWaterScrollZ;
        uniform float uWetnessWeight;
        varying float vVertAo;
        varying vec3 vStaticShadowPos;
        varying vec3 vStaticShadowNorm;
        varying float vStaticShadowDist;
        ${STATIC_SHADOW_FRAG_PARS}
        #ifdef USE_GI_VERTEX
          uniform vec4 uGiParams;
          varying vec3 vGiIrrad;
        #elif defined( USE_GI_FRAG )
          ${PRECOMPUTED_GI_SAMPLE_PARS}
          #ifdef USE_GI_DEBUG
            ${PRECOMPUTED_GI_DEBUG_PARS}
          #endif
        #endif`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        hasWetness
          ? `#include <metalnessmap_fragment>
        if ( uWetnessWeight > 0.01 ) {
          float _wZ = vStaticShadowPos.z - uWaterScrollZ;
          float _wNoise = sin( vStaticShadowPos.x * 1.15 + _wZ * 0.92 ) * 0.16
            + cos( vStaticShadowPos.x * 2.45 - _wZ * 1.85 ) * 0.07;
          float _wH = ( vStaticShadowPos.y - uWaterlineParams.x ) + _wNoise;
          float _wetMask = ( 1.0 - smoothstep( -0.10, uWaterlineParams.y, _wH ) ) * smoothstep( -1.8, -0.3, _wH ) * uWetnessWeight;
          diffuseColor.rgb *= mix( 1.0, uWaterlineParams.z, _wetMask );
          roughnessFactor = mix( roughnessFactor, min( roughnessFactor, uWaterlineParams.w ), _wetMask * 0.85 );
        }`
          : '#include <metalnessmap_fragment>'
      )
      .replace(
        '#include <lights_physical_fragment>',
        `#include <lights_physical_fragment>
        #ifdef USE_LEGACY_SHADOW_FAST
        if ( uSpecularAA > 0.5 ) {
          vec3 _saaDx = dFdx( normal );
          vec3 _saaDy = dFdy( normal );
          float _saaVar = min( max( dot( _saaDx, _saaDx ), dot( _saaDy, _saaDy ) ) * 0.35, 0.18 );
          material.roughness = clamp( sqrt( material.roughness * material.roughness + _saaVar ), 0.0525, 1.0 );
        }
        #else
        float _saaVarDbg = 0.0;
        bool _saaAllowed = ( uSpecularAaDebug > 1.5 )
          ? ( gl_FragCoord.x < uSpecularAaSplitPx )
          : ( uSpecularAA > 0.5 || uSpecularAaDebug > 0.5 );
        if ( _saaAllowed ) {
          vec3 _saaDx = dFdx( normal );
          vec3 _saaDy = dFdy( normal );
          _saaVarDbg = min( max( dot( _saaDx, _saaDx ), dot( _saaDy, _saaDy ) ) * 0.35, 0.18 );
          material.roughness = clamp( sqrt( material.roughness * material.roughness + _saaVarDbg ), 0.0525, 1.0 );
        }
        #endif`
      )
      .replace(
        '#include <aomap_fragment>',
        `float _staticShadow = evalStaticShadowFactor( vStaticShadowPos, vStaticShadowNorm, vStaticShadowDist );
        reflectedLight.directDiffuse *= _staticShadow;
        reflectedLight.directSpecular *= _staticShadow;
        float ambientOcclusion = 1.0;
        #ifdef USE_AOMAP
          #ifdef USE_RELIEF
            float _aoMapVal = texture2D( aoMap, reliefUv ).r;
          #else
            float _aoMapVal = texture2D( aoMap, vAoMapUv ).r;
          #endif
          ambientOcclusion *= ( _aoMapVal - 1.0 ) * ( aoMapIntensity * uAoMapStrength ) + 1.0;
        #endif
        ambientOcclusion *= mix( 1.0, vVertAo, clamp( uVertAoIntensity * ${wLit}, 0.0, 1.5 ) );
        ambientOcclusion = clamp( ambientOcclusion, 0.14, 1.0 );
        #ifdef USE_GI_VERTEX
          if ( uGiParams.w > 0.5 && uGiParams.x > 0.001 ) {
            reflectedLight.indirectDiffuse = mix( reflectedLight.indirectDiffuse, vGiIrrad * material.diffuseColor * uGiParams.x, clamp( uGiParams.y, 0.0, 1.0 ) );
          }
        #elif defined( USE_GI_FRAG )
          vec3 _flatIndirect = reflectedLight.indirectDiffuse;
          vec3 _giIrrad = vec3( 0.0 );
          #ifdef USE_GI_DEBUG
            if ( uGiParams.w > 0.5 ) {
              _giIrrad = evalPrecomputedGi( vStaticShadowPos, vStaticShadowNorm );
              if ( uGiParams.x > 0.001 ) {
                reflectedLight.indirectDiffuse = mix( reflectedLight.indirectDiffuse, _giIrrad * material.diffuseColor * uGiParams.x, clamp( uGiParams.y, 0.0, 1.0 ) );
              }
            }
          #else
            if ( uGiParams.w > 0.5 && uGiParams.x > 0.001 ) {
              _giIrrad = evalPrecomputedGi( vStaticShadowPos, vStaticShadowNorm );
              reflectedLight.indirectDiffuse = mix( reflectedLight.indirectDiffuse, _giIrrad * material.diffuseColor * uGiParams.x, clamp( uGiParams.y, 0.0, 1.0 ) );
            }
          #endif
        #endif
        reflectedLight.indirectDiffuse *= ambientOcclusion;
        // Micro-shadowing coupling in deep crevices (UE-style multi-bounce cavity attenuation, preserves sun highlights)
        reflectedLight.directDiffuse *= mix( 1.0, ambientOcclusion, 0.34 );
        #if defined( USE_CLEARCOAT )
          clearcoatSpecularIndirect *= ambientOcclusion;
        #endif
        #if defined( USE_SHEEN )
          sheenSpecularIndirect *= ambientOcclusion;
        #endif
        #if defined( USE_ENVMAP ) && defined( STANDARD )
          float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
          reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
        #endif`
      )
      .replace(
        '#include <opaque_fragment>',
        `#ifndef USE_LEGACY_SHADOW_FAST
        if ( uSpecularAaDebug > 0.5 && uSpecularAaDebug < 1.5 ) {
          float _sv = clamp( _saaVarDbg / 0.18, 0.0, 1.0 );
          vec3 _svLo = mix( vec3( 0.04, 0.07, 0.14 ), vec3( 0.06, 0.78, 0.94 ), clamp( _sv * 2.0, 0.0, 1.0 ) );
          vec3 _svHi = mix( vec3( 0.98, 0.84, 0.12 ), vec3( 1.0, 0.18, 0.12 ), clamp( ( _sv - 0.5 ) * 2.0, 0.0, 1.0 ) );
          outgoingLight = mix( _svLo, _svHi, step( 0.5, _sv ) );
        } else if ( uAoDebug > 0.5 ) {
          outgoingLight = vec3( ambientOcclusion );
        } else if ( uStaticShadowParams.w > 0.5 || uStaticShadowDebugOpt.x > 0.5 ) {
          outgoingLight = evalStaticShadowDebugColor( vStaticShadowPos, _staticShadow );
        #ifdef USE_GI_DEBUG
        } else if ( uGiDebug > 0.5 && uGiParams.w > 0.5 ) {
          outgoingLight = evalGiDebugColor( vStaticShadowPos, _giIrrad, ambientOcclusion, _flatIndirect, material.diffuseColor );
        #endif
        }
        #endif
        #include <opaque_fragment>`
      );
  };

  if (!hasCustomCompile) {
    material.customProgramCacheKey = () => `pbr-ao-v1-${wLit}${hasWetness ? '-wet' : ''}`;
  }
  return material;
}

/**
 * Screen-door Interleaved Gradient Noise distance dissolve (240m -> 306m) so corridor props
 * wrapping at z = -310m materialize smoothly out of the mist with zero Z-buffer silhouette pop
 * against the sky, clouds, or 360° backdrop. Zero extra draw calls; early-outs for d <= 240m.
 */
export function applyHorizonDissolve(material, fadeStart = 240, fadeEnd = 306) {
  const hasCustomCompile = Object.prototype.hasOwnProperty.call(material, 'onBeforeCompile');
  const prevCompile = hasCustomCompile ? material.onBeforeCompile : null;
  const startLit = fadeStart.toFixed(1);
  const endLit = fadeEnd.toFixed(1);
  material.userData = material.userData || {};
  material.userData.horizonDissolveManaged = true;
  material.defines = material.defines || {};
  if (activeHorizonDissolve) material.defines.USE_HORIZON_DISSOLVE = 1;
  else delete material.defines.USE_HORIZON_DISSOLVE;
  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(material, shader, renderer);
    shader.uniforms.uHorizonDissolveDisable = SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        '#include <common>\n#ifdef USE_HORIZON_DISSOLVE\nvarying float vHorizonDist;\n#endif'
      )
      .replace(
        '#include <fog_vertex>',
        '#include <fog_vertex>\n#ifdef USE_HORIZON_DISSOLVE\nvHorizonDist = length(mvPosition.xyz);\n#endif'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        #ifdef USE_HORIZON_DISSOLVE
        uniform float uHorizonDissolveDisable;
        varying float vHorizonDist;
        float horizonIgn(vec2 p) {
          return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        }
        #endif`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        #ifdef USE_HORIZON_DISSOLVE
        if (uHorizonDissolveDisable < 0.5 && vHorizonDist > ${startLit}) {
          float hFade = 1.0 - smoothstep(${startLit}, ${endLit}, vHorizonDist);
          if (hFade <= horizonIgn(gl_FragCoord.xy)) discard;
        }
        #endif`
      );
  };
  if (!hasCustomCompile) {
    material.customProgramCacheKey = () => `horizon-dissolve-${startLit}-${endLit}`;
  }
  return material;
}

/** Headless null-texture stub for offline bakers, ST4D labo & unit tests (SSOT). */
export function createNullTextures() {
  return {
    rockMap: null,
    rockNormalMap: null,
    rockHeightMap: null,
    rockOrmhMap: null,
    armorMap: null,
    armorNormalMap: null,
    armorHeightMap: null,
    armorOrmhMap: null,
    armorRoughMap: null,
    oceanNormalMap: null,
    oceanFoamMap: null,
    foliageMap: null,
    foliageNormalMap: null,
    foliageHeightMap: null,
    foliageOrmhMap: null,
    barkMap: null,
    barkOrmhMap: null,
    boaScaleMap: null,
    boaScaleNormalMap: null,
    boaScaleHeightMap: null,
    boaScaleOrmhMap: null,
  };
}

/** Shared architectural & industrial material palette with channel-packed ORMH AO + vertex AO. */
export function createMaterialLibrary(textures = createNullTextures(), reliefScaleUniform = { value: 0 }) {
  const rockOrmh = textures.rockOrmhMap || textures.rockHeightMap || null;
  const armorOrmh = textures.armorOrmhMap || textures.armorHeightMap || null;
  const armorRough = textures.armorRoughMap || armorOrmh || null;
  const foliageMap = textures.foliageMap || textures.rockMap;
  const foliageNorm = textures.foliageNormalMap || textures.rockNormalMap;
  const foliageOrmh = textures.foliageOrmhMap || textures.foliageHeightMap || rockOrmh;
  const barkMap = textures.barkMap || textures.rockMap;
  const barkOrmh = textures.barkOrmhMap || rockOrmh;
  const boaMap = textures.boaScaleMap || textures.armorMap;
  const boaNorm = textures.boaScaleNormalMap || textures.armorNormalMap;
  const boaOrmh = textures.boaScaleOrmhMap || textures.boaScaleHeightMap || armorOrmh;

  const reliefRockMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.rock,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      aoMap: rockOrmh,
      aoMapIntensity: 0.92,
      roughnessMap: rockOrmh,
      roughness: 0.96,
      metalness: 0.08,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const reliefArmorMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.armor,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      aoMap: armorOrmh,
      aoMapIntensity: 0.92,
      roughnessMap: armorRough,
      roughness: 0.62,
      metalness: 0.54,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const yellowModuleMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.yellowModule,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      aoMap: armorOrmh,
      aoMapIntensity: 0.88,
      roughness: 0.56,
      metalness: 0.38,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const darkDeckMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.darkDeck,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      aoMap: armorOrmh,
      aoMapIntensity: 0.95,
      roughnessMap: armorRough,
      roughness: 0.52,
      metalness: 0.55,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const foamTex = textures.oceanFoamMap || textures.oceanNormalMap || textures.rockMap;
  const foamCollarMat = createWaterCollarMaterial({
    foamTex,
    foamColor: 0xcceaf4,
    shallowColor: 0x127a84,
    surgeSpeed: 2.4,
    currentStretch: 0.24,
    shallowStrength: 1.0,
    opacity: 0.94,
  });

  const hdrFlareMat = new THREE.MeshBasicMaterial({
    color: hdrColor(FACTION_ENERGY.hdrFlare),
    transparent: true,
    opacity: 0.92,
  });

  const hdrStrobeMat = new THREE.MeshBasicMaterial({
    color: hdrColor(FACTION_ENERGY.hdrStrobe),
  });

  const canyonCliffMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.canyonCliff,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      aoMap: rockOrmh,
      aoMapIntensity: 0.95,
      roughnessMap: rockOrmh,
      roughness: 0.98,
      metalness: 0.04,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const canyonMesaMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.canyonMesa,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      aoMap: rockOrmh,
      aoMapIntensity: 0.95,
      roughnessMap: rockOrmh,
      roughness: 0.98,
      metalness: 0.03,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const canyonBridgeMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.canyonBridge,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      aoMap: armorOrmh,
      aoMapIntensity: 0.95,
      roughnessMap: armorRough,
      roughness: 0.68,
      metalness: 0.36,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const riverFoamMat = createWaterCollarMaterial({
    foamTex,
    foamColor: 0xf0e3cc,
    shallowColor: 0x5c4128,
    surgeSpeed: 3.1,
    currentStretch: 0.65,
    shallowStrength: 0.86,
    opacity: 0.92,
  });

  const makeFoliageMat = (color, roughness = 0.84, emissive = 0x09220c) =>
    applyReliefMapping(
      new THREE.MeshStandardMaterial({
        color,
        emissive,
        map: foliageMap,
        normalMap: foliageNorm,
        aoMap: foliageOrmh,
        aoMapIntensity: 0.92,
        roughnessMap: foliageOrmh,
        roughness,
        metalness: 0.04,
      }),
      foliageOrmh,
      reliefScaleUniform
    );

  const jungleCanopyDeepMat = makeFoliageMat(
    SURFACE_HEX.jungleCanopyDeep,
    0.92,
    SURFACE_HEX.jungleCanopyDeepEmissive
  );
  const jungleCanopyMidMat = makeFoliageMat(
    SURFACE_HEX.jungleCanopyMid,
    0.86,
    SURFACE_HEX.jungleCanopyMidEmissive
  );
  const jungleCanopySunMat = makeFoliageMat(SURFACE_HEX.jungleCanopySun, 0.8, SURFACE_HEX.jungleCanopySunEmissive);

  const jungleTrunkMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.jungleTrunk,
      map: barkMap,
      normalMap: textures.rockNormalMap,
      aoMap: barkOrmh,
      aoMapIntensity: 0.92,
      roughnessMap: barkOrmh,
      roughness: 0.96,
      metalness: 0.03,
    }),
    barkOrmh,
    reliefScaleUniform
  );

  const jungleSnagMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.jungleSnag,
      map: barkMap,
      normalMap: textures.rockNormalMap,
      aoMap: barkOrmh,
      aoMapIntensity: 0.9,
      roughnessMap: barkOrmh,
      roughness: 0.92,
      metalness: 0.02,
    }),
    barkOrmh,
    reliefScaleUniform
  );

  const jungleMossRockMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.jungleMossRock,
      emissive: SURFACE_HEX.jungleMossRockEmissive,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      aoMap: rockOrmh,
      aoMapIntensity: 0.94,
      roughnessMap: rockOrmh,
      roughness: 0.96,
      metalness: 0.04,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const jungleWaterFoamMat = createWaterCollarMaterial({
    foamTex,
    foamColor: 0xc6e4e2,
    shallowColor: 0x0c443c,
    surgeSpeed: 2.1,
    currentStretch: 0.45,
    shallowStrength: 0.78,
    opacity: 0.88,
  });

  const jungleMistMat = new THREE.MeshBasicMaterial({
    color: SURFACE_HEX.jungleMist,
    transparent: true,
    opacity: 0.44,
    depthWrite: false,
  });
  jungleMistMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMistViewNorm;\nvarying vec3 vMistViewPos;')
      .replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        vec3 _mistN = normal;
        #ifdef USE_INSTANCING
          _mistN = mat3(instanceMatrix) * _mistN;
        #endif
        vMistViewNorm = normalize(normalMatrix * _mistN);
        vMistViewPos = mvPosition.xyz;`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMistViewNorm;\nvarying vec3 vMistViewPos;')
      .replace(
        '#include <dithering_fragment>',
        `float mistNdotV = abs(dot(normalize(vMistViewNorm), normalize(-vMistViewPos)));
        float mistSoft = smoothstep(0.08, 0.82, mistNdotV);
        gl_FragColor.a *= mistSoft * mistSoft;
        #include <dithering_fragment>`
      );
  };
  jungleMistMat.customProgramCacheKey = () => 's3-jungle-mist-soft-v1';

  const tropicalFlowerMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.tropicalFlower,
    emissive: SURFACE_HEX.tropicalFlowerEmissive,
    roughness: 0.55,
    metalness: 0.05,
  });

  const jungleEarthMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.jungleEarth,
    emissive: SURFACE_HEX.jungleEarthEmissive,
    map: foliageMap,
    normalMap: foliageNorm,
    aoMap: foliageOrmh,
    aoMapIntensity: 0.85,
    roughness: 0.94,
    metalness: 0.02,
  });

  const jungleGrassMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.jungleGrass,
    emissive: SURFACE_HEX.jungleGrassEmissive,
    map: foliageMap,
    normalMap: foliageNorm,
    aoMap: foliageOrmh,
    aoMapIntensity: 0.82,
    roughness: 0.88,
    metalness: 0.02,
  });

  const woodPlankMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.woodPlank,
    emissive: SURFACE_HEX.woodPlankEmissive,
    map: barkMap,
    normalMap: textures.rockNormalMap,
    aoMap: barkOrmh,
    aoMapIntensity: 0.88,
    roughness: 0.86,
    metalness: 0.03,
  });

  const thatchRoofMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.thatchRoof,
    emissive: SURFACE_HEX.thatchRoofEmissive,
    map: barkMap,
    normalMap: textures.rockNormalMap,
    aoMap: barkOrmh,
    aoMapIntensity: 0.9,
    roughness: 0.92,
    metalness: 0.01,
  });

  const cabinDarkMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.cabinDark,
    roughness: 0.95,
    metalness: 0.0,
  });

  const cabinLanternMat = new THREE.MeshBasicMaterial({
    color: hdrColor(FACTION_ENERGY.cabinLantern),
  });

  const boaArmorMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.boaArmor,
      map: boaMap,
      normalMap: boaNorm,
      aoMap: boaOrmh,
      aoMapIntensity: 0.92,
      roughnessMap: boaOrmh,
      roughness: 0.56,
      metalness: 0.58,
    }),
    boaOrmh,
    reliefScaleUniform
  );

  const boaSaddleMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.boaSaddle,
      map: boaMap,
      normalMap: boaNorm,
      aoMap: boaOrmh,
      aoMapIntensity: 0.9,
      roughnessMap: boaOrmh,
      roughness: 0.48,
      metalness: 0.7,
    }),
    boaOrmh,
    reliefScaleUniform
  );

  const boaBellyMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.boaBelly,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      aoMap: armorOrmh,
      aoMapIntensity: 0.94,
      roughnessMap: armorRough,
      roughness: 0.4,
      metalness: 0.66,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const sceneryMats = [
    reliefRockMat,
    reliefArmorMat,
    yellowModuleMat,
    darkDeckMat,
    hdrFlareMat,
    hdrStrobeMat,
    canyonCliffMat,
    canyonMesaMat,
    canyonBridgeMat,
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleTrunkMat,
    jungleSnagMat,
    jungleMossRockMat,
    jungleMistMat,
    tropicalFlowerMat,
    jungleEarthMat,
    jungleGrassMat,
    woodPlankMat,
    thatchRoofMat,
    cabinDarkMat,
    cabinLanternMat,
    boaArmorMat,
    boaSaddleMat,
    boaBellyMat,
  ];
  const waterlineWetMats = new Set([
    reliefRockMat,
    reliefArmorMat,
    yellowModuleMat,
    darkDeckMat,
    canyonCliffMat,
    canyonMesaMat,
    canyonBridgeMat,
    jungleTrunkMat,
    jungleSnagMat,
    jungleMossRockMat,
    jungleEarthMat,
    woodPlankMat,
    boaArmorMat,
    boaSaddleMat,
    boaBellyMat,
  ]);
  const giVertexSceneryMats = new Set([
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleTrunkMat,
    jungleSnagMat,
    jungleMossRockMat,
    tropicalFlowerMat,
    jungleEarthMat,
    jungleGrassMat,
    woodPlankMat,
    thatchRoofMat,
    cabinDarkMat,
  ]);
  for (let i = 0; i < sceneryMats.length; i++) {
    applyAmbientOcclusion(sceneryMats[i], {
      wetnessWeight: waterlineWetMats.has(sceneryMats[i]) ? 1.0 : 0.0,
      giPreferVertex: giVertexSceneryMats.has(sceneryMats[i]),
    });
    applyHorizonDissolve(sceneryMats[i]);
  }

  return {
    reliefRockMat,
    reliefArmorMat,
    yellowModuleMat,
    darkDeckMat,
    foamCollarMat,
    hdrFlareMat,
    hdrStrobeMat,
    canyonCliffMat,
    canyonMesaMat,
    canyonBridgeMat,
    riverFoamMat,
    jungleCanopyDeepMat,
    jungleCanopyMidMat,
    jungleCanopySunMat,
    jungleTrunkMat,
    jungleSnagMat,
    jungleMossRockMat,
    jungleWaterFoamMat,
    jungleMistMat,
    tropicalFlowerMat,
    jungleEarthMat,
    jungleGrassMat,
    woodPlankMat,
    thatchRoofMat,
    cabinDarkMat,
    cabinLanternMat,
    boaArmorMat,
    boaSaddleMat,
    boaBellyMat,
  };
}
