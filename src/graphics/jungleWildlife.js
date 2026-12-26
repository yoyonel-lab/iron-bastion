// @ts-check
import * as THREE from 'three';
import {
  DEFAULT_WATERFALL_TRANSITION_SPAN_M,
  INACTIVE_TRANSITION_Z,
  resolveAltitudeFrame,
} from '../core/altitudeContract.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';
import { applyHorizonDissolve, SHARED_HORIZON_UNIFORMS, SHARED_RIVER_MIST_UNIFORMS } from './surfaceFxShader.js';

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

/**
 * Builds an articulated 6-triangle winged creature template (butterflies & soaring birds share 1 draw call).
 * Vertex attributes: position (wing span x in [-1..1], z forward/back), normal, aWingSide (-1 left, 0 body, +1 right).
 */
function buildWingedCreatureGeo() {
  // Left forewing+hindwing (2 tris), Right forewing+hindwing (2 tris), slender center torso/tail (2 tris)
  const pos = new Float32Array([
    // Left wing (x < 0): 0 root-front, 1 tip-front, 2 tip-rear, 3 root-rear
    -0.06, 0.0, -0.36, -1.0, 0.04, -0.18, -0.82, 0.0, 0.42, -0.06, 0.0, 0.34,
    // Right wing (x > 0): 4 root-front, 5 tip-front, 6 tip-rear, 7 root-rear
    0.06, 0.0, -0.36, 1.0, 0.04, -0.18, 0.82, 0.0, 0.42, 0.06, 0.0, 0.34,
    // Center body/tail: 8 head, 9 left-mid, 10 right-mid, 11 tail
    0.0, 0.02, -0.58, -0.12, 0.0, 0.05, 0.12, 0.0, 0.05, 0.0, -0.01, 0.68,
  ]);
  const norm = new Float32Array([
    0, 1, 0, -0.15, 0.98, 0, -0.15, 0.98, 0, 0, 1, 0, 0, 1, 0, 0.15, 0.98, 0, 0.15, 0.98, 0, 0, 1, 0, 0, 1, 0, 0,
    1, 0, 0, 1, 0, 0, 1, 0,
  ]);
  // aWingData: x = wingSide (-1, 0, +1), y = radial fraction (0 root -> 1 tip)
  const wing = new Float32Array([
    -1, 0.0, -1, 1.0, -1, 0.9, -1, 0.0, 1, 0.0, 1, 1.0, 1, 0.9, 1, 0.0, 0, 0.0, 0, 0.0, 0, 0.0, 0, 0.0,
  ]);
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('aWingData', new THREE.BufferAttribute(wing, 2));
  geo.setIndex([0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 8, 9, 10, 9, 11, 10]);
  return geo;
}

function appendButterflies(acc, rng, colors) {
  for (let i = 0; i < 42; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    const x = side * (11.5 + rng() * 14.5);
    const y = 0.8 + rng() * 5.2;
    const z = -290 + (i / 42) * 320 + (rng() - 0.5) * 14;
    const scale = 0.24 + rng() * 0.14;
    const freq = 9.0 + rng() * 4.5;
    const pick = i % 5;
    const c = pick < 3 ? colors.morphoBlue : pick === 3 ? colors.tigerGold : colors.limeSwallow;
    acc.home.push(x, y, z, scale);
    acc.motion.push(1.4 + rng() * 2.4, 0.55 + rng() * 0.9, freq, rng() * Math.PI * 2);
    acc.style.push(scale, 0.0, pick < 3 ? 1.0 : 0.35, 0.45 + rng() * 0.55);
    acc.col.push(c.r, c.g, c.b);
  }
}

const BIRD_FLOCK_DEFS = [
  [-20, 24, -78, 6, 0],
  [24, 27, -118, 6, 1],
  [-14, 30, -195, 5, 2],
  [18, 22, -255, 6, 0],
  [-6, 26, -112, 5, 1],
];

function appendBirdFlocks(acc, rng, birdPalette) {
  for (let fi = 0; fi < BIRD_FLOCK_DEFS.length; fi++) {
    const [fx, fy, fz, count, species] = BIRD_FLOCK_DEFS[fi];
    const c = birdPalette[species];
    const baseScale = species === 1 ? 1.1 : 0.9;
    for (let k = 0; k < count; k++) {
      const ox = fx + (k - count * 0.5) * 3.4 + (rng() - 0.5) * 2.0;
      const oy = fy + (rng() - 0.5) * 3.2;
      const oz = fz + Math.abs(k - count * 0.5) * 2.6 + (rng() - 0.5) * 2.8;
      const scale = baseScale + rng() * 0.22;
      acc.home.push(ox, oy, oz, scale);
      acc.motion.push(11.0 + rng() * 6.0, 1.0 + rng() * 1.2, 3.0 + rng() * 0.8, fi * 1.4 + k * 0.65);
      acc.style.push(scale, 1.0, 0.28, 0.16 + rng() * 0.07);
      acc.col.push(c.r, c.g, c.b);
    }
  }
}

function populateWingedCreatures(geo, seed = 7331) {
  const rng = createPrng(seed);
  const acc = { home: [], motion: [], style: [], col: [] };
  appendButterflies(acc, rng, {
    morphoBlue: new THREE.Color(0x169eff),
    tigerGold: new THREE.Color(0xf4a828),
    limeSwallow: new THREE.Color(0x98e43c),
  });
  appendBirdFlocks(acc, rng, [new THREE.Color(0xd83224), new THREE.Color(0xdcdcd2), new THREE.Color(0xeab22a)]);
  const count = acc.home.length / 4;
  geo.instanceCount = count;
  geo.setAttribute('aHome', new THREE.InstancedBufferAttribute(new Float32Array(acc.home), 4));
  geo.setAttribute('aMotion', new THREE.InstancedBufferAttribute(new Float32Array(acc.motion), 4));
  geo.setAttribute('aStyle', new THREE.InstancedBufferAttribute(new Float32Array(acc.style), 4));
  geo.setAttribute('aColor', new THREE.InstancedBufferAttribute(new Float32Array(acc.col), 3));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 18, -130), 260);
  return count;
}

/** Soft glowing golden rainforest sunbeam motes & riverbank fireflies (64 particles, 1 DC, 0 texture). */
function createSunbeamMotes(seed = 9001) {
  const rng = createPrng(seed);
  const count = 64;
  const pos = new Float32Array(count * 3);
  const phase = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const side = i % 2 === 0 ? -1 : 1;
    pos[i * 3] = side * (9.5 + rng() * 18.0);
    pos[i * 3 + 1] = 0.6 + rng() * 7.5;
    pos[i * 3 + 2] = -280 + (i / count) * 300 + (rng() - 0.5) * 14;
    phase[i * 3] = rng() * Math.PI * 2;
    phase[i * 3 + 1] = 0.6 + rng() * 0.9;
    phase[i * 3 + 2] = 3.2 + rng() * 3.4;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('aMote', new THREE.BufferAttribute(phase, 3));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 10, -130), 260);

  const uniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uHorizonDissolveDisable: SHARED_HORIZON_UNIFORMS.uHorizonDissolveDisable,
    uRiverMistParams: SHARED_RIVER_MIST_UNIFORMS.uRiverMistParams,
    uAltParams: {
      value: new THREE.Vector4(0.0, 0.0, INACTIVE_TRANSITION_Z, DEFAULT_WATERFALL_TRANSITION_SPAN_M),
    },
    uMaxFarZ: { value: -290.0 },
    uOpacity: { value: 0.0 },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    vertexShader: `attribute vec3 aMote;uniform float uTime,uScrollZ,uMaxFarZ;uniform vec4 uAltParams;varying float vPulse,vDist;void main(){float t=uTime*aMote.y+aMote.x,wz=mod(position.z+uScrollZ+290.0,320.0)-290.0,vis=step(uMaxFarZ,wz),fy=mix(uAltParams.y,uAltParams.x,smoothstep(uAltParams.z-uAltParams.w,uAltParams.z,wz));vec3 wp=vec3(position.x+sin(t*0.9)*1.4,position.y+fy+cos(t*1.15)*0.65,wz);vec4 mv=viewMatrix*modelMatrix*vec4(wp,1.0);vDist=length(mv.xyz);vPulse=(0.35+0.65*(0.5+0.5*sin(uTime*2.2+aMote.x*3.0)))*vis;gl_PointSize=clamp(aMote.z*(44.0/max(vDist,6.0)),1.5,9.0)*vis;gl_Position=projectionMatrix*mv;}`,
    fragmentShader: `uniform float uOpacity;varying float vPulse,vDist;void main(){float d=length(gl_PointCoord-vec2(0.5))*2.0;if(d>1.0)discard;float s=pow(1.0-d,2.2),f=(1.0-smoothstep(130.0,220.0,vDist))*smoothstep(3.0,12.0,vDist);gl_FragColor=vec4(vec3(0.855,0.915,0.39)*s*vPulse*f*uOpacity*0.72,1.0);}`,
  });
  mat.customProgramCacheKey = () => 's3-jungle-motes-v2';
  mat.userData = { shadowCaster: false };
  const pts = new THREE.Points(geo, mat);
  pts.name = 's3-jungle-motes';
  pts.visible = false;
  pts.frustumCulled = false;
  pts.renderOrder = 11; // Additive energy/ambient FX slot: strictly above waterfalls(-3..-1) & waterVfx(3..5)
  pts.userData = { shadowCaster: false, gpuOwner: 'environment' };
  return { points: pts, material: mat, uniforms };
}

/**
 * Creates 100% GPU-animated S3 Amazonian ambient wildlife (42 butterflies + 28 soaring macaws/egrets
 * in 1 instanced draw call, plus 64 additive golden sunbeam motes in 1 `THREE.Points` draw call,
 * zero texture samplers and zero per-frame JS allocations).
 * @param {THREE.Scene | null | undefined} scene - Target scene receiving wildlife and mote nodes.
 * @returns {{
 *   mesh: THREE.Mesh,
 *   motes: THREE.Points,
 *   material: THREE.MeshLambertMaterial,
 *   update: (jungleMix?: number, altitudeOrY?: import('../core/altitudeContract.js').AltitudeFrame | number, activePhase?: number) => boolean,
 *   dispose: () => void,
 * }}
 */
export function createJungleWildlife(scene) {
  const geo = buildWingedCreatureGeo();
  const creatureCount = populateWingedCreatures(geo);
  const motes = createSunbeamMotes();

  const extraUniforms = {
    uWildTime: SHARED_WATER_UNIFORMS.uTime,
    uWildScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uWildAltParams: {
      value: new THREE.Vector4(0.0, 0.0, INACTIVE_TRANSITION_Z, DEFAULT_WATERFALL_TRANSITION_SPAN_M),
    },
    uWildMaxFarZ: { value: -290.0 },
    uWildOpacity: { value: 0.0 },
  };

  const mat = new THREE.MeshLambertMaterial({
    color: 0xffffff,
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
attribute vec2 aWingData;attribute vec4 aHome,aMotion,aStyle;attribute vec3 aColor;uniform float uWildTime,uWildScrollZ,uWildMaxFarZ;uniform vec4 uWildAltParams;varying vec3 vWildCol;varying float vWildIridesce;`
      )
      .replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
float _wT=uWildTime*aStyle.w+aMotion.w,_wFT=uWildTime*aMotion.z+aMotion.w*2.3,_wGl=aStyle.y>0.5?(0.45+0.55*smoothstep(-0.35,0.35,sin(_wT*1.4))):(0.65+0.35*sin(_wT*2.1)),_wAng=sin(_wFT)*(aStyle.y>0.5?0.52:1.02)*_wGl*aWingData.x,_wCa=cos(_wAng),_wSa=sin(_wAng);objectNormal=vec3(objectNormal.x*_wCa-objectNormal.y*_wSa,objectNormal.x*_wSa+objectNormal.y*_wCa,objectNormal.z);`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
float _wZ=mod(aHome.z+uWildScrollZ+290.0,320.0)-290.0,_wVis=step(uWildMaxFarZ,_wZ)*(aStyle.y>0.5?step(_wZ,-26.0):1.0),_wFloorY=mix(uWildAltParams.y,uWildAltParams.x,smoothstep(uWildAltParams.z-uWildAltParams.w,uWildAltParams.z,_wZ));vec3 _wP=transformed;if(aStyle.y>0.5){if(abs(aWingData.x)>0.5){_wP.z=_wP.z*mix(0.46,0.14,aWingData.y)+aWingData.y*0.34;_wP.x*=1.32;}else{_wP.z*=_wP.z>0.0?1.65:1.15;_wP.x*=0.72;}}_wP.xy=vec2(_wP.x*_wCa-_wP.y*_wSa,_wP.x*_wSa+_wP.y*_wCa);_wP*=aStyle.x*_wVis;float _wDx=cos(_wT)*aMotion.x,_wM=aStyle.y>0.5?1.0:2.0,_wS=aStyle.y>0.5?0.75:0.6,_wDz=sin(_wT*_wM)*aMotion.x*_wS,_wVx=-sin(_wT)*aMotion.x,_wVz=cos(_wT*_wM)*aMotion.x*_wS*_wM,_wYaw=atan(_wVx,-_wVz),_wCy=cos(_wYaw),_wSy=sin(_wYaw);vec3 _wR=vec3(_wP.x*_wCy+_wP.z*_wSy,_wP.y,-_wP.x*_wSy+_wP.z*_wCy);float _wBob=-sin(_wFT)*(aStyle.y>0.5?0.16:0.08)*aStyle.x;transformed=vec3(aHome.x+_wDx+_wR.x,aHome.y+_wFloorY+sin(_wT*1.7)*aMotion.y+_wBob+_wR.y,_wZ+_wDz+_wR.z);vWildCol=aColor*(0.78+0.22*aWingData.y);vWildIridesce=aStyle.z*aWingData.y*abs(sin(_wFT));`
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uWildOpacity;varying vec3 vWildCol;varying float vWildIridesce;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
if(uWildOpacity<0.02)discard;diffuseColor.rgb*=vWildCol;`
      )
      .replace(
        '#include <opaque_fragment>',
        `outgoingLight+=vWildCol*(0.20+vWildIridesce*0.60);
#include <opaque_fragment>`
      );
  };
  mat.customProgramCacheKey = () => 's3-jungle-wildlife-v2';

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 's3-jungle-wildlife';
  mesh.visible = false;
  mesh.frustumCulled = false;
  mesh.userData = { shadowCaster: false, gpuOwner: 'environment', creatureCount };
  scene?.add?.(mesh);
  scene?.add?.(motes.points);

  const update = (jungleMix = 0, altitudeOrY = 0, activePhase = 1) => {
    if (jungleMix <= 0.02) {
      mesh.visible = false;
      motes.points.visible = false;
      extraUniforms.uWildOpacity.value = 0.0;
      motes.uniforms.uOpacity.value = 0.0;
      return false;
    }
    mesh.visible = true;
    motes.points.visible = true;
    const frame = resolveAltitudeFrame(altitudeOrY);
    const op = Math.max(0, Math.min(1, (jungleMix - 0.05) / 0.5));
    const maxFarZ = activePhase === 2 ? -144.0 : -290.0;
    extraUniforms.uWildOpacity.value = op;
    extraUniforms.uWildAltParams.value.set(
      frame.upperFloorY,
      frame.lowerFloorY,
      frame.transitionZWorld,
      frame.transitionSpanM
    );
    extraUniforms.uWildMaxFarZ.value = maxFarZ;
    motes.uniforms.uOpacity.value = op;
    motes.uniforms.uAltParams.value.copy(extraUniforms.uWildAltParams.value);
    motes.uniforms.uMaxFarZ.value = maxFarZ;
    return true;
  };

  const dispose = () => {
    geo.dispose();
    mat.dispose();
    motes.points.geometry.dispose();
    motes.material.dispose();
  };

  return { mesh, motes: motes.points, material: mat, update, dispose };
}
