import * as THREE from 'three';

/**
 * Steep Cotangent Parallax / Relief Mapping (6 linear + 1 refinement steps)
 * fading cleanly between 55m and 145m, driven by a shared runtime uniform.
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

          vec2 traceReliefUv(vec2 baseUv, mat3 TBN, vec3 V, float distFade, out float reliefAO) {
            reliefAO = 1.0;
            if (distFade <= 0.001 || uParallaxScale <= 0.0001) return baseUv;
            vec3 viewNorm = normalize(V);
            vec3 viewTS = vec3(dot(TBN[0], viewNorm), dot(TBN[1], viewNorm), dot(TBN[2], viewNorm));
            vec2 maxOff = -viewTS.xy / max(abs(viewTS.z), 0.25) * (uParallaxScale * distFade);

            const float steps = 6.0;
            float layerDepth = 1.0 / steps;
            vec2 deltaUv = maxOff / steps;
            vec2 currUv = baseUv;
            float currLayer = 0.0;
            float currH = 1.0 - texture2D(uReliefHeightMap, currUv).r;
            float prevH = currH;

            for (int i = 0; i < 6; i++) {
              if (currLayer >= currH) break;
              prevH = currH;
              currUv += deltaUv;
              currH = 1.0 - texture2D(uReliefHeightMap, currUv).r;
              currLayer += layerDepth;
            }
            vec2 prevUv = currUv - deltaUv;
            float afterD = currH - currLayer;
            float beforeD = prevH - (currLayer - layerDepth);
            float weight = clamp(afterD / (afterD - beforeD + 1e-5), 0.0, 1.0);
            vec2 finalUv = mix(currUv, prevUv, weight);
            float finalH = 1.0 - mix(currH, prevH, weight);
            reliefAO = mix(1.0, 0.72 + 0.28 * finalH, distFade);
            return finalUv;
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
          float reliefAO = 1.0;
          vec2 reliefBaseUv = vReliefUv;
          #ifdef USE_MAP
            reliefBaseUv = vMapUv;
          #endif
          mat3 reliefTBN = buildCotangentFrame(reliefGeoN, -vViewPosition, reliefBaseUv);
          vec2 reliefUv = traceReliefUv(reliefBaseUv, reliefTBN, vViewPosition, vReliefFade, reliefAO);
          #ifdef USE_MAP
            vec4 sampledDiffuseColor = texture2D(map, reliefUv);
            diffuseColor *= sampledDiffuseColor;
          #endif
          diffuseColor.rgb *= reliefAO;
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

  const foliageMap = textures.foliageMap || textures.rockMap;
  const foliageNorm = textures.foliageNormalMap || textures.rockNormalMap;
  const foliageHeight = textures.foliageHeightMap || textures.rockHeightMap;
  const barkMap = textures.barkMap || textures.rockMap;
  const boaMap = textures.boaScaleMap || textures.armorMap;
  const boaNorm = textures.boaScaleNormalMap || textures.armorNormalMap;
  const boaHeight = textures.boaScaleHeightMap || textures.armorHeightMap;

  const makeFoliageMat = (color, roughness = 0.84, emissive = 0x09220c) =>
    applyReliefMapping(
      new THREE.MeshStandardMaterial({
        color,
        emissive,
        map: foliageMap,
        normalMap: foliageNorm,
        roughness,
        metalness: 0.04,
      }),
      foliageHeight,
      reliefScaleUniform
    );

  const jungleCanopyDeepMat = makeFoliageMat(0x2a883d, 0.86, 0x09260f);
  const jungleCanopyMidMat = makeFoliageMat(0x4fc849, 0.8, 0x103614);
  const jungleCanopySunMat = makeFoliageMat(0xa6e84b, 0.74, 0x1c4512);

  const jungleTrunkMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0x7c5a42,
      map: barkMap,
      normalMap: textures.rockNormalMap,
      roughness: 0.9,
      metalness: 0.03,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const jungleSnagMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0xe6e0cf,
      map: barkMap,
      normalMap: textures.rockNormalMap,
      roughness: 0.84,
      metalness: 0.02,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const jungleMossRockMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0xd2d4b4,
      emissive: 0x1c2216,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      roughness: 0.88,
      metalness: 0.04,
    }),
    textures.rockHeightMap,
    reliefScaleUniform
  );

  const jungleWaterFoamMat = new THREE.MeshBasicMaterial({
    color: 0xe6f9ff,
    transparent: true,
    opacity: 0.56,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const jungleMistMat = new THREE.MeshBasicMaterial({
    color: 0xeaf8ff,
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
  });

  const tropicalFlowerMat = new THREE.MeshStandardMaterial({
    color: 0xff4628,
    emissive: 0x3b0b04,
    roughness: 0.55,
    metalness: 0.05,
  });

  const jungleEarthMat = new THREE.MeshStandardMaterial({
    color: 0x7c5c38,
    emissive: 0x16120a,
    map: foliageMap,
    normalMap: foliageNorm,
    roughness: 0.94,
    metalness: 0.02,
  });

  const jungleGrassMat = new THREE.MeshStandardMaterial({
    color: 0x569c2c,
    emissive: 0x0e1d06,
    map: foliageMap,
    normalMap: foliageNorm,
    roughness: 0.88,
    metalness: 0.02,
  });

  const woodPlankMat = new THREE.MeshStandardMaterial({
    color: 0xa47c54,
    emissive: 0x1a1108,
    map: barkMap,
    normalMap: textures.rockNormalMap,
    roughness: 0.86,
    metalness: 0.03,
  });

  const thatchRoofMat = new THREE.MeshStandardMaterial({
    color: 0xd4a259,
    emissive: 0x221608,
    map: barkMap,
    normalMap: textures.rockNormalMap,
    roughness: 0.92,
    metalness: 0.01,
  });

  const cabinDarkMat = new THREE.MeshStandardMaterial({
    color: 0x1e1712,
    roughness: 0.95,
    metalness: 0.0,
  });

  const cabinLanternMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.4, 1.55, 0.55),
  });

  const boaArmorMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0x3ba866,
      map: boaMap,
      normalMap: boaNorm,
      roughness: 0.34,
      metalness: 0.58,
    }),
    boaHeight,
    reliefScaleUniform
  );

  const boaSaddleMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0xf4aa2c,
      map: boaMap,
      normalMap: boaNorm,
      roughness: 0.28,
      metalness: 0.7,
    }),
    boaHeight,
    reliefScaleUniform
  );

  const boaBellyMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: 0x7a8a98,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      roughnessMap: textures.armorRoughMap,
      roughness: 0.4,
      metalness: 0.66,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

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
