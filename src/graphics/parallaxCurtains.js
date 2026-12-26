// @ts-check
import * as THREE from 'three';
import {
  DEFAULT_WATERFALL_TRANSITION_SPAN_M,
  INACTIVE_TRANSITION_Z,
  resolveAltitudeFrame,
} from '../core/altitudeContract.js';
import { BUILTIN_BIOMES } from '../core/biomesBuiltin.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import { applyHorizonDissolve, SHARED_HORIZON_UNIFORMS, SHARED_RIVER_MIST_UNIFORMS } from './surfaceFxShader.js';
import { applyLambertGi } from './aoLightingShader.js';
import { bindGiUniforms, PRECOMPUTED_GI_SAMPLE_PARS, PRECOMPUTED_GI_DEBUG_PARS } from './giSystem.js';
import {
  FALLBACK_PARALLAX_TEX,
  SHARED_PARALLAX_UNIFORMS,
  bindParallaxAtlas,
  clearParallaxAtlas,
  registerParallaxMaterial,
  unregisterParallaxMaterial,
} from './parallaxState.js';

/** Re-exported parallax atlas state uniforms and atlas bind/clear helpers from `parallaxState.js`. */
export { SHARED_PARALLAX_UNIFORMS, bindParallaxAtlas, clearParallaxAtlas };

const S3_PX = BUILTIN_BIOMES[2].parallax;

/**
 * Biome-generic 2.5D depth-staggered photorealistic impostor forest specs (`8` tiles `4x2`; S1/S2 pluggable),
 * with colors/gains sourced from `assets/studio/biomes/amazon.json` SSOT.
 */
export const BIOME_PARALLAX_SPECS = Object.freeze({
  3: Object.freeze({
    id: 's3',
    prefix: 'parallax_s3',
    cols: 4,
    rows: 2,
    spanZ: 360.0,
    minZ: -310.0,
    bossMaxFarZ: -146.0,
    gainNear: S3_PX.gainNear,
    gainFar: S3_PX.gainFar,
    shadeVertLow: 0.44,
    shadeVertHigh: 0.88,
    nearTint: S3_PX.nearTint,
    nearTintMix: S3_PX.nearTintMix,
    farTint: S3_PX.farTint,
    farTintMix: S3_PX.farTintMix,
    backWallX: 126.0,
    backWallHeight: 52.0,
    backWallBotCol: S3_PX.backWallBotCol,
    backWallTopCol: S3_PX.backWallTopCol,
    belts: Object.freeze([
      // [countPerSide, xMin, xMax, wMin, wMax, hMin, hMax, yBase, tiles, depthFactor]
      [32, 42.0, 55.0, 22.0, 32.0, 16.0, 30.0, -1.4, [5, 7, 4, 6, 5, 1, 7], 0.0],
      [28, 55.0, 74.0, 26.0, 38.0, 28.0, 44.0, -1.2, [4, 2, 6, 0, 1, 4, 3], 0.34],
      [24, 74.0, 96.0, 34.0, 48.0, 40.0, 58.0, -1.4, [0, 2, 3, 4, 0, 6, 2], 0.68],
      [20, 96.0, 124.0, 42.0, 60.0, 52.0, 72.0, -1.8, [3, 0, 2, 4, 3, 0], 1.0],
    ]),
  }),
});

function createPrng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Builds a 2-crossed-quad 3D impostor card (4 tris, outward dome normals, full 3D volume in Photo Orbit). */
function buildCrossedImpostorGeo() {
  const pos = [];
  const norm = [];
  const uv = [];
  const idx = [];
  const angles = [-0.56, 0.56];
  for (let q = 0; q < 2; q++) {
    const ca = Math.cos(angles[q]);
    const sa = Math.sin(angles[q]);
    const base = pos.length / 3;
    const verts = [
      [-0.5, 0.0, 0.0, 0.0],
      [0.5, 0.0, 1.0, 0.0],
      [-0.5, 1.0, 0.0, 1.0],
      [0.5, 1.0, 1.0, 1.0],
    ];
    for (let i = 0; i < 4; i++) {
      const [lx, ly, lu, lv] = verts[i];
      const rx = lx * ca;
      const rz = lx * sa;
      pos.push(rx, ly, rz);
      const nx = rx * 0.35;
      const ny = 0.85 + ly * 0.15;
      const nz = rz * 0.35;
      const inv = 1 / Math.hypot(nx, ny, nz);
      norm.push(nx * inv, ny * inv, nz * inv);
      uv.push(lu, lv);
    }
    idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
  }
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

function appendBeltSideInstances(acc, rng, spec, belt, bi, sIdx) {
  const [countPerSide, xMin, xMax, wMin, wMax, hMin, hMax, yBase, tiles, depthFactor] = belt;
  const side = sIdx === 0 ? -1 : 1;
  const stepZ = spec.spanZ / countPerSide;
  const baseYaw = side > 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
  const invCols = 1.0 / spec.cols;
  const invRows = 1.0 / spec.rows;
  for (let i = 0; i < countPerSide; i++) {
    const x = side * (xMin + rng() * (xMax - xMin));
    const z = spec.minZ + (i + (sIdx ? 0.5 : 0.0)) * stepZ + (rng() - 0.5) * stepZ * 0.72;
    const yaw = baseYaw + (rng() - 0.5) * 0.85;
    const w = wMin + rng() * (wMax - wMin);
    const h = hMin + rng() * (hMax - hMin);
    const tileIdx = tiles[(i * 5 + sIdx * 2 + bi) % tiles.length];
    const col = tileIdx % spec.cols;
    const row = Math.floor(tileIdx / spec.cols);
    const tx = col * invCols + 0.008;
    const ty = (spec.rows - 1 - row) * invRows + 0.01;
    acc.pos.push(x, yBase, z, yaw);
    acc.scale.push(w, h, depthFactor, rng() < 0.5 ? -1.0 : 1.0);
    acc.tile.push(tx, ty);
  }
}

function populateImpostorInstances(geo, spec, seed = 4242) {
  const rng = createPrng(seed);
  const acc = { pos: [], scale: [], tile: [] };
  for (let bi = 0; bi < spec.belts.length; bi++) {
    appendBeltSideInstances(acc, rng, spec, spec.belts[bi], bi, 0);
    appendBeltSideInstances(acc, rng, spec, spec.belts[bi], bi, 1);
  }
  geo.instanceCount = acc.tile.length / 2;
  geo.setAttribute('aTreePos', new THREE.InstancedBufferAttribute(new Float32Array(acc.pos), 4));
  geo.setAttribute('aTreeScale', new THREE.InstancedBufferAttribute(new Float32Array(acc.scale), 4));
  geo.setAttribute('aTile', new THREE.InstancedBufferAttribute(new Float32Array(acc.tile), 2));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 28, -130), 280);
  return geo.instanceCount;
}

/** Builds a Z-segmented continuous undulating deep-forest occlusion veil behind Belt 4 (conforms to spatial escarpment). */
function createForestOcclusionBackWall(spec) {
  const x = spec.backWallX;
  const h = spec.backWallHeight;
  const segZ = 32;
  const [zStart, zEnd] = [60, -310];
  const pos = [];
  const uv = [];
  const idx = [];
  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const sx = sideIdx === 0 ? -x : x;
    const base = pos.length / 3;
    for (let i = 0; i <= segZ; i++) {
      const u = i / segZ;
      const z = zStart + (zEnd - zStart) * u;
      pos.push(sx, -3, z, sx, h, z);
      uv.push(u, 0, u, 1);
    }
    for (let i = 0; i < segZ; i++) {
      const a = base + i * 2;
      if (sideIdx === 0) idx.push(a, a + 2, a + 1, a + 2, a + 3, a + 1);
      else idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 12, -130), 280);

  const uniforms = bindGiUniforms({
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uHorizonDissolveDisable: SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable,
    uRiverMistParams: SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams,
    uRiverMistFade: SHARED_RIVER_MIST_UNIFORMS.uRiverMistFade,
    uRiverMistColor: SHARED_RIVER_MIST_UNIFORMS.uRiverMistColor,
    uRiverMistAltProfile: SHARED_RIVER_MIST_UNIFORMS.uRiverMistAltProfile,
    uFogColor: { value: new THREE.Color(0x9ec8bc) },
    uFogRange: { value: new THREE.Vector2(95.0, 315.0) },
    uAltParams: {
      value: new THREE.Vector4(0.0, 0.0, INACTIVE_TRANSITION_Z, DEFAULT_WATERFALL_TRANSITION_SPAN_M),
    },
    uMaxFarZ: { value: spec.minZ },
    uBotCol: { value: new THREE.Color(spec.backWallBotCol) },
    uTopCol: { value: new THREE.Color(spec.backWallTopCol) },
    uOpacity: { value: 1.0 },
  });
  const mat = new THREE.ShaderMaterial({
    uniforms,
    side: THREE.DoubleSide,
    depthWrite: true,
    depthTest: true,
    vertexShader: `uniform vec4 uAltParams;varying vec2 vUv;varying vec3 vWPos;varying float vDist;void main(){vUv=uv;vec3 p=position;float _fy=mix(uAltParams.y,uAltParams.x,smoothstep(uAltParams.z-uAltParams.w,uAltParams.z,p.z));p.y+=_fy;vec4 wp=modelMatrix*vec4(p,1.0);vWPos=wp.xyz;vec4 mv=viewMatrix*wp;vDist=length(mv.xyz);gl_Position=projectionMatrix*mv;}`,
    fragmentShader: `uniform float uScrollZ,uHorizonDissolveDisable,uMaxFarZ,uOpacity;uniform vec4 uRiverMistParams,uRiverMistFade,uRiverMistAltProfile;uniform vec3 uRiverMistColor,uFogColor,uBotCol,uTopCol;uniform vec2 uFogRange;varying vec2 vUv;varying vec3 vWPos;varying float vDist;
${PRECOMPUTED_GI_SAMPLE_PARS}
${PRECOMPUTED_GI_DEBUG_PARS}
float horizonIgn(vec2 p){return fract(52.9829189*fract(dot(p,vec2(0.06711056,0.00583715))));}void main(){float _bwFade=uOpacity*smoothstep(uMaxFarZ,uMaxFarZ+12.0,vWPos.z);if(_bwFade<0.999&&_bwFade<=horizonIgn(gl_FragCoord.xy))discard;if(uHorizonDissolveDisable<0.5&&vDist>240.0&&1.0-smoothstep(240.0,306.0,vDist)<=horizonIgn(gl_FragCoord.xy))discard;float wz=vWPos.z-uScrollZ+(vWPos.x>0.0?53.0:0.0),ridge=0.80+0.09*sin(wz*0.042)+0.06*cos(wz*0.105+1.3)+0.03*sin(wz*0.24);if(vUv.y>ridge)discard;float gy=clamp(vUv.y/max(ridge,0.01),0.0,1.0),sh=0.88+0.12*sin(wz*0.17+gy*4.5);vec3 col=mix(uBotCol,uTopCol,pow(gy,0.62))*sh;if(uGiDebug>0.5&&uGiParams.w>0.5){col=evalGiDebugColor(vWPos,evalPrecomputedGi(vWPos,normalize(vec3(-sign(vWPos.x),0.35,0.0))),mix(0.45,0.95,gy),col,col);}else{col=mix(col,uFogColor,smoothstep(uFogRange.x,uFogRange.y,vDist)*0.85);if(uRiverMistParams.x>0.001){float wy=mix(uRiverMistAltProfile.y,uRiverMistAltProfile.x,smoothstep(uRiverMistAltProfile.z-uRiverMistAltProfile.w,uRiverMistAltProfile.z,vWPos.z)),d=length(cameraPosition-vWPos),hf=exp(-max(0.0,vWPos.y-wy)/max(uRiverMistParams.z,0.25)),df=smoothstep(uRiverMistParams.w,uRiverMistFade.x,d);col=mix(col,uRiverMistColor,clamp(uRiverMistParams.x*hf*df*0.65,0.0,0.68));}}gl_FragColor=vec4(col,1.0);#include <tonemapping_fragment>
#include <colorspace_fragment>
}`,
  });
  mat.customProgramCacheKey = () => 'biome-parallax-backwall-v2';
  mat.userData = { shadowCaster: false };
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'biome-parallax-backwall';
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.userData = { shadowCaster: false, gpuOwner: 'environment' };
  return { mesh, material: mat, uniforms };
}

function resolveActiveParallaxSector(canyonMix, jungleMix) {
  if (BIOME_PARALLAX_SPECS[3] && jungleMix > 0.01) return { sector: 3, mix: jungleMix };
  if (BIOME_PARALLAX_SPECS[2] && canyonMix > 0.01) return { sector: 2, mix: canyonMix };
  if (BIOME_PARALLAX_SPECS[1] && canyonMix <= 0.01 && jungleMix <= 0.01) return { sector: 1, mix: 1.0 };
  return { sector: 0, mix: 0.0 };
}

/**
 * Creates biome-generic 2.5D staggered photorealistic impostor forest (4 depth belts, 208 crossed-quad
 * instances in 1 draw call) plus a 4-tri deep-forest occlusion backwall behind Belt 4.
 * Registers the impostor material with `parallaxState.js` for hot-swap atlas hydration.
 * @param {THREE.Scene | null | undefined} scene
 * @returns {{
 *   mesh: THREE.Mesh,
 *   backWallMesh: THREE.Mesh,
 *   material: THREE.MeshLambertMaterial,
 *   uniforms: Record<string, { value: any }>,
 *   update: (canyonMix?: number, jungleMix?: number, altitudeOrY?: import('../core/altitudeContract.js').AltitudeFrame | number, activePhase?: number, fog?: THREE.Fog | null) => boolean,
 *   dispose: () => void,
 * }}
 */
export function createBiomeParallaxCurtains(scene) {
  const defaultSpec = BIOME_PARALLAX_SPECS[3];
  const geo = buildCrossedImpostorGeo();
  const instanceCount = populateImpostorInstances(geo, defaultSpec);
  const backWall = createForestOcclusionBackWall(defaultSpec);

  const extraUniforms = {
    uParallaxScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uParallaxAltParams: {
      value: new THREE.Vector4(0.0, 0.0, INACTIVE_TRANSITION_Z, DEFAULT_WATERFALL_TRANSITION_SPAN_M),
    },
    uParallaxSpanZ: { value: defaultSpec.spanZ },
    uParallaxMinZ: { value: defaultSpec.minZ },
    uParallaxMaxFarZ: { value: defaultSpec.minZ },
    uParallaxOpacity: { value: 0.0 },
    uParallaxTileSpan: { value: new THREE.Vector2(1 / defaultSpec.cols - 0.016, 1 / defaultSpec.rows - 0.02) },
    uParallaxGain: { value: new THREE.Vector2(defaultSpec.gainNear, defaultSpec.gainFar) },
    uParallaxNearTint: { value: new THREE.Color(defaultSpec.nearTint) },
    uParallaxNearTintMix: { value: defaultSpec.nearTintMix },
    uParallaxFarTint: { value: new THREE.Color(defaultSpec.farTint) },
    uParallaxFarTintMix: { value: defaultSpec.farTintMix },
    uParallaxShadeVert: { value: new THREE.Vector2(defaultSpec.shadeVertLow, defaultSpec.shadeVertHigh) },
  };

  const mat = new THREE.MeshLambertMaterial({
    map: SHARED_PARALLAX_UNIFORMS.uParallaxMap.value || FALLBACK_PARALLAX_TEX,
    alphaTest: 0.5,
    side: THREE.DoubleSide,
    fog: true,
  });
  mat.userData = { shadowCaster: false };
  applyHorizonDissolve(mat);
  const prevOBC = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prevOBC) prevOBC.call(mat, shader, renderer);
    Object.assign(shader.uniforms, extraUniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute vec4 aTreePos,aTreeScale;attribute vec2 aTile;uniform float uParallaxScrollZ,uParallaxSpanZ,uParallaxMinZ,uParallaxMaxFarZ;uniform vec4 uParallaxAltParams;uniform vec2 uParallaxTileSpan;varying float vImpDepth,vImpHeight;varying vec2 vImpUv,vImpLocalUv;`
      )
      .replace(
        '#include <uv_vertex>',
        `#include <uv_vertex>
float _iu=aTreeScale.w<0.0?(1.0-uv.x):uv.x;vImpLocalUv=uv;vImpUv=aTile+vec2(_iu,uv.y)*uParallaxTileSpan;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
float _iCy=cos(aTreePos.w),_iSy=sin(aTreePos.w);objectNormal=vec3(objectNormal.x*_iCy+objectNormal.z*_iSy,objectNormal.y,-objectNormal.x*_iSy+objectNormal.z*_iCy);`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
float _iZ=mod(aTreePos.z+uParallaxScrollZ-uParallaxMinZ,uParallaxSpanZ)+uParallaxMinZ,_iVis=step(uParallaxMaxFarZ,_iZ),_iFloorY=mix(uParallaxAltParams.y,uParallaxAltParams.x,smoothstep(uParallaxAltParams.z-uParallaxAltParams.w,uParallaxAltParams.z,_iZ));vImpDepth=aTreeScale.z;vImpHeight=clamp(position.y,0.0,1.0);vec3 _iL=vec3(transformed.x*aTreeScale.x,transformed.y*aTreeScale.y,transformed.z*aTreeScale.x)*_iVis;transformed=vec3(_iL.x*_iCy+_iL.z*_iSy+aTreePos.x,_iL.y+aTreePos.y+_iFloorY,-_iL.x*_iSy+_iL.z*_iCy+_iZ);`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uParallaxOpacity,uParallaxNearTintMix,uParallaxFarTintMix;uniform vec2 uParallaxGain,uParallaxShadeVert;uniform vec3 uParallaxNearTint,uParallaxFarTint;varying float vImpDepth,vImpHeight;varying vec2 vImpUv,vImpLocalUv;`
      )
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
vec4 sampledDiffuseColor=texture2D(map,vImpUv);float _iEdgeMask=smoothstep(0.0,0.045,vImpLocalUv.x)*smoothstep(0.0,0.045,1.0-vImpLocalUv.x)*smoothstep(0.0,0.06,1.0-vImpLocalUv.y);if(uParallaxOpacity<0.999&&uParallaxOpacity<=horizonIgn(gl_FragCoord.xy))discard;sampledDiffuseColor.a*=_iEdgeMask;diffuseColor*=sampledDiffuseColor;
#endif`
      )
      .replace(
        '#include <opaque_fragment>',
        `float _iVS=mix(uParallaxShadeVert.x,uParallaxShadeVert.y,pow(vImpHeight,0.65)),_iNW=(1.0-smoothstep(0.0,0.55,vImpDepth))*(1.0-vImpHeight*0.5),_iFW=smoothstep(0.25,1.0,vImpDepth)*(0.45+0.55*vImpHeight);outgoingLight*=mix(uParallaxGain.x,uParallaxGain.y,vImpDepth)*_iVS;outgoingLight=mix(outgoingLight,uParallaxNearTint,_iNW*uParallaxNearTintMix);outgoingLight=mix(outgoingLight,uParallaxFarTint,_iFW*uParallaxFarTintMix);
#include <opaque_fragment>`
      );
  };
  applyLambertGi(mat, {
    giMixExpr: 'mix(0.85,0.25,vImpDepth)',
    aoExpr: 'mix(uParallaxShadeVert.x,uParallaxShadeVert.y,pow(vImpHeight,0.65))',
  });
  mat.customProgramCacheKey = () => 'biome-parallax-impostors-v5';
  registerParallaxMaterial(mat);

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'biome-parallax-impostors';
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.userData = { shadowCaster: false, gpuOwner: 'environment', instanceCount };
  scene?.add?.(mesh);
  scene?.add?.(backWall.mesh);

  const update = (canyonMix = 0, jungleMix = 0, altitudeOrY = 0, activePhase = 1, fog = null) => {
    const { sector, mix } = resolveActiveParallaxSector(canyonMix, jungleMix);
    const spec = BIOME_PARALLAX_SPECS[sector];
    const ready =
      Boolean(spec) &&
      SHARED_PARALLAX_UNIFORMS.uParallaxReady.value > 0.5 &&
      SHARED_PARALLAX_UNIFORMS.uParallaxSector.value === sector;
    if (!ready || mix <= 0.01) {
      mesh.visible = false;
      backWall.mesh.visible = false;
      extraUniforms.uParallaxOpacity.value = 0.0;
      backWall.uniforms.uOpacity.value = 0.0;
      return false;
    }
    mesh.visible = true;
    backWall.mesh.visible = true;
    const frame = resolveAltitudeFrame(altitudeOrY);
    const t = Math.max(0, Math.min(1, (mix - 0.05) / 0.5));
    const op = t * t * (3 - 2 * t);
    const maxFarZ = activePhase === 2 ? spec.bossMaxFarZ : spec.minZ;
    extraUniforms.uParallaxOpacity.value = op;
    extraUniforms.uParallaxAltParams.value.set(
      frame.upperFloorY,
      frame.lowerFloorY,
      frame.transitionZWorld,
      frame.transitionSpanM
    );
    extraUniforms.uParallaxSpanZ.value = spec.spanZ;
    extraUniforms.uParallaxMinZ.value = spec.minZ;
    extraUniforms.uParallaxMaxFarZ.value = maxFarZ;
    backWall.uniforms.uAltParams.value.copy(extraUniforms.uParallaxAltParams.value);
    backWall.uniforms.uMaxFarZ.value = maxFarZ;
    backWall.uniforms.uOpacity.value = op;
    if (fog) {
      backWall.uniforms.uFogColor.value.copy(fog.color);
      backWall.uniforms.uFogRange.value.set(fog.near, fog.far);
    }
    return true;
  };

  const dispose = () => {
    unregisterParallaxMaterial(mat);
    geo.dispose();
    mat.dispose();
    backWall.mesh.geometry.dispose();
    backWall.material.dispose();
  };

  return { mesh, backWallMesh: backWall.mesh, material: mat, uniforms: extraUniforms, update, dispose };
}
