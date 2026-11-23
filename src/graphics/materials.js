import * as THREE from 'three';
import { FACTION_ENERGY, SURFACE_HEX, hdrColor } from './palette.js';
import { createWaterCollarMaterial } from './waterShaders.js';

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
  material.onBeforeCompile = (shader, renderer) => {
    if (prevCompile) prevCompile.call(material, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying float vHorizonDist;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvHorizonDist = length(mvPosition.xyz);');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying float vHorizonDist;
        float horizonIgn(vec2 p) {
          return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
        }`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
        if (vHorizonDist > ${startLit}) {
          float hFade = 1.0 - smoothstep(${startLit}, ${endLit}, vHorizonDist);
          if (hFade <= horizonIgn(gl_FragCoord.xy)) discard;
        }`
      );
  };
  if (!hasCustomCompile) {
    material.customProgramCacheKey = () => `horizon-dissolve-${startLit}-${endLit}`;
  }
  return material;
}

/** Shared architectural & industrial material palette. */
export function createMaterialLibrary(textures, reliefScaleUniform) {
  const reliefRockMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.rock,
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
      color: SURFACE_HEX.armor,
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
      color: SURFACE_HEX.yellowModule,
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
      color: SURFACE_HEX.darkDeck,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      roughnessMap: textures.armorRoughMap,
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
      roughness: 0.9,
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
      roughness: 0.92,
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
      roughnessMap: textures.armorRoughMap,
      roughness: 0.68,
      metalness: 0.36,
    }),
    textures.armorHeightMap,
    reliefScaleUniform
  );

  const riverFoamMat = createWaterCollarMaterial({
    foamTex,
    foamColor: 0xd0ecee,
    shallowColor: 0x106c64,
    surgeSpeed: 3.1,
    currentStretch: 0.65,
    shallowStrength: 0.96,
    opacity: 0.94,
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

  const jungleCanopyDeepMat = makeFoliageMat(
    SURFACE_HEX.jungleCanopyDeep,
    0.86,
    SURFACE_HEX.jungleCanopyDeepEmissive
  );
  const jungleCanopyMidMat = makeFoliageMat(SURFACE_HEX.jungleCanopyMid, 0.8, SURFACE_HEX.jungleCanopyMidEmissive);
  const jungleCanopySunMat = makeFoliageMat(
    SURFACE_HEX.jungleCanopySun,
    0.74,
    SURFACE_HEX.jungleCanopySunEmissive
  );

  const jungleTrunkMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.jungleTrunk,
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
      color: SURFACE_HEX.jungleSnag,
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
      color: SURFACE_HEX.jungleMossRock,
      emissive: SURFACE_HEX.jungleMossRockEmissive,
      map: textures.rockMap,
      normalMap: textures.rockNormalMap,
      roughness: 0.88,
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
    opacity: 0.42,
    depthWrite: false,
  });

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
    roughness: 0.94,
    metalness: 0.02,
  });

  const jungleGrassMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.jungleGrass,
    emissive: SURFACE_HEX.jungleGrassEmissive,
    map: foliageMap,
    normalMap: foliageNorm,
    roughness: 0.88,
    metalness: 0.02,
  });

  const woodPlankMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.woodPlank,
    emissive: SURFACE_HEX.woodPlankEmissive,
    map: barkMap,
    normalMap: textures.rockNormalMap,
    roughness: 0.86,
    metalness: 0.03,
  });

  const thatchRoofMat = new THREE.MeshStandardMaterial({
    color: SURFACE_HEX.thatchRoof,
    emissive: SURFACE_HEX.thatchRoofEmissive,
    map: barkMap,
    normalMap: textures.rockNormalMap,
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
      roughness: 0.34,
      metalness: 0.58,
    }),
    boaHeight,
    reliefScaleUniform
  );

  const boaSaddleMat = applyReliefMapping(
    new THREE.MeshStandardMaterial({
      color: SURFACE_HEX.boaSaddle,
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
      color: SURFACE_HEX.boaBelly,
      map: textures.armorMap,
      normalMap: textures.armorNormalMap,
      roughnessMap: textures.armorRoughMap,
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
  for (let i = 0; i < sceneryMats.length; i++) applyHorizonDissolve(sceneryMats[i]);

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
