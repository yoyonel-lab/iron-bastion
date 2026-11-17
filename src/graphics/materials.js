import * as THREE from 'three';

/**
 * Steep Cotangent Parallax / Relief Mapping (6 linear + 1 refinement steps)
 * fading cleanly between 55m and 145m, driven by a shared runtime uniform.
 */
export function applyReliefMapping(material, heightMap, sharedScaleUniform) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uReliefHeightMap = { value: heightMap };
    shader.uniforms.uParallaxScale = sharedScaleUniform;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vReliefUv;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvReliefUv = uv;');

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uReliefHeightMap;
        uniform float uParallaxScale;
        varying vec2 vReliefUv;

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

        vec2 traceReliefUv(vec2 baseUv, vec3 N, vec3 V, float distFade, out float reliefAO) {
          reliefAO = 1.0;
          if (distFade <= 0.001 || uParallaxScale <= 0.0001) return baseUv;
          mat3 TBN = buildCotangentFrame(N, -V, baseUv);
          vec3 viewNorm = normalize(V);
          vec3 viewTS = vec3(dot(TBN[0], viewNorm), dot(TBN[1], viewNorm), dot(TBN[2], viewNorm));
          vec2 maxOff = -viewTS.xy / max(abs(viewTS.z), 0.25) * (uParallaxScale * distFade);

          const float steps = 6.0;
          float layerDepth = 1.0 / steps;
          vec2 deltaUv = maxOff / steps;
          vec2 currUv = baseUv;
          float currLayer = 0.0;
          float currH = 1.0 - texture2D(uReliefHeightMap, currUv).r;

          for (int i = 0; i < 6; i++) {
            if (currLayer >= currH) break;
            currUv += deltaUv;
            currH = 1.0 - texture2D(uReliefHeightMap, currUv).r;
            currLayer += layerDepth;
          }
          vec2 prevUv = currUv - deltaUv;
          float afterD = currH - currLayer;
          float beforeD = (1.0 - texture2D(uReliefHeightMap, prevUv).r) - (currLayer - layerDepth);
          float weight = clamp(afterD / (afterD - beforeD + 1e-5), 0.0, 1.0);
          vec2 finalUv = mix(currUv, prevUv, weight);
          float finalH = texture2D(uReliefHeightMap, finalUv).r;
          reliefAO = mix(1.0, 0.72 + 0.28 * finalH, distFade);
          return finalUv;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `float reliefDistFade = 1.0 - smoothstep(55.0, 145.0, length(vViewPosition));
        #ifdef FLAT_SHADED
          vec3 reliefGeoN = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
        #else
          vec3 reliefGeoN = normalize(vNormal);
        #endif
        float reliefAO = 1.0;
        vec2 reliefUv = vReliefUv;
        #ifdef USE_MAP
          reliefUv = vMapUv;
        #endif
        reliefUv = traceReliefUv(reliefUv, reliefGeoN, vViewPosition, reliefDistFade, reliefAO);
        #ifdef USE_MAP
          vec4 sampledDiffuseColor = texture2D(map, reliefUv);
          diffuseColor *= sampledDiffuseColor;
        #endif
        diffuseColor.rgb *= reliefAO;`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
        #ifdef USE_ROUGHNESSMAP
          vec4 texelRoughness = texture2D(roughnessMap, reliefUv);
          roughnessFactor *= texelRoughness.g;
        #endif`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 mapN = texture2D(normalMap, reliefUv).xyz * 2.0 - 1.0;
          mapN.xy *= normalScale;
          mat3 reliefTBN = buildCotangentFrame(normal, -vViewPosition, reliefUv);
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
        #endif`
      );
  };
  material.customProgramCacheKey = () => 'relief-mapping-v1';
  return material;
}

/** Shared architectural & industrial material palette. */
export function createMaterialLibrary(textures, reliefScaleUniform) {
  const reliefRockMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0x9aa4af,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      roughness: 0.86,
      metalness: 0.08,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const reliefArmorMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0xc2ccd8,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      roughnessMap: textures.armorRoughMap,
      roughness: 0.62,
      metalness: 0.54,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const yellowModuleMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0xc7922c,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      roughness: 0.56,
      metalness: 0.38,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const darkDeckMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0x627082,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      roughnessMap: textures.armorRoughMap,
      roughness: 0.52,
      metalness: 0.55,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const foamCollarMat = new THREE.MeshBasicMaterial({
    color: 0xdff2ff,
    transparent: true,
    opacity: 0.46,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const hdrFlareMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(3.6, 1.45, 0.25),
    transparent: true,
    opacity: 0.92,
  });

  const hdrStrobeMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(3.2, 0.22, 0.18),
  });

  const canyonCliffMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0xc26e42,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      roughness: 0.9,
      metalness: 0.04,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const canyonMesaMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0x8c472b,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      roughness: 0.92,
      metalness: 0.03,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const canyonBridgeMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0x6b5c50,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      roughnessMap: textures.armorRoughMap,
      roughness: 0.68,
      metalness: 0.36,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const riverFoamMat = new THREE.MeshBasicMaterial({
    color: 0xdcc7a4,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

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
  };
}
