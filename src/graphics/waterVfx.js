import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { getWaterSurfaceFactor } from '../core/waterSurface.js';
import { SHARED_WATER_UNIFORMS } from './waterShaders.js';

const ARWING_SCALE = 0.68;
const MAX_MIST_SLOTS = 80;
const SKIM_MAX_ALT = 7.8;
const SKIM_PEAK_ALT = 1.6;

const _qShip = new THREE.Quaternion();
const _tipL = new THREE.Vector3();
const _tipR = new THREE.Vector3();
const _dummyMat = new THREE.Matrix4();
const _posVec = new THREE.Vector3();
const _scaleVec = new THREE.Vector3();
const _identQuat = new THREE.Quaternion();

function buildTwinWakeGeometry(segsZ = 10) {
  const vertsPerRibbon = (segsZ + 1) * 2;
  const totalVerts = vertsPerRibbon * 2;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const sides = new Float32Array(totalVerts);
  const indices = [];

  for (let sideIdx = 0; sideIdx < 2; sideIdx++) {
    const side = sideIdx === 0 ? -1 : 1;
    const baseV = sideIdx * vertsPerRibbon;
    for (let iz = 0; iz <= segsZ; iz++) {
      const v = iz / segsZ;
      for (let iu = 0; iu < 2; iu++) {
        const vi = baseV + iz * 2 + iu;
        positions[vi * 3] = iu;
        positions[vi * 3 + 1] = 0;
        positions[vi * 3 + 2] = v;
        uvs[vi * 2] = iu;
        uvs[vi * 2 + 1] = v;
        sides[vi] = side;
      }
    }
    for (let iz = 0; iz < segsZ; iz++) {
      const a = baseV + iz * 2;
      const b = a + 1;
      const c = a + 2;
      const d = c + 1;
      if (side < 0) indices.push(a, c, b, b, c, d);
      else indices.push(a, b, c, b, d, c);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('aSide', new THREE.BufferAttribute(sides, 1));
  geo.setIndex(indices);
  return geo;
}

const VWAKE_VERT = `
  attribute float aSide;
  uniform vec3 uOriginL;
  uniform vec3 uOriginR;
  uniform float uIntensityL;
  uniform float uIntensityR;
  uniform float uLength;
  varying vec2 vUv;
  varying float vIntensity;
  varying float vWorldZ;
  varying float vHorizonDist;

  void main() {
    vUv = uv;
    bool isLeft = aSide < 0.0;
    vec3 origin = isLeft ? uOriginL : uOriginR;
    float inten = isLeft ? uIntensityL : uIntensityR;
    vIntensity = inten;

    float v = uv.y;
    float u = uv.x;
    float spreadCurve = pow(v, 0.92);
    float innerFlare = aSide * (-0.45 + spreadCurve * 6.4);
    float outerFlare = aSide * (0.65 + spreadCurve * 12.2);
    float xOff = mix(innerFlare, outerFlare, u) * mix(0.68, 1.08, inten);
    float zOff = -2.6 + v * uLength * mix(0.68, 1.06, inten);
    float ridgeLift = sin(u * 3.1415926) * (1.0 - v * 0.55) * 0.55 * inten;

    vec3 worldPos = vec3(origin.x + xOff, origin.y + 0.14 + ridgeLift, origin.z + zOff);
    vWorldZ = worldPos.z;
    vec4 mvPos = viewMatrix * vec4(worldPos, 1.0);
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const VWAKE_FRAG = `
  uniform float uTime;
  uniform float uScrollZ;
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vIntensity;
  varying float vWorldZ;
  varying float vHorizonDist;

  void main() {
    if (vIntensity <= 0.01) discard;
    float u = vUv.x;
    float v = vUv.y;

    // Leading V-blade white ridge + dark inner trough + lacy trailing outer wake
    float zFlow = (vWorldZ - uScrollZ) * 0.085 - uTime * 0.55;
    vec2 fUvA = vec2(u * 1.8, v * 3.2 - uTime * 3.8);
    vec2 fUvB = vec2(u * 2.9 + 0.27, zFlow * 0.72);
    vec4 fA = texture2D(uFoamTex, fUvA);
    vec4 fB = texture2D(uFoamTex, fUvB);
    float lace = mix(fA.r, fB.r, 0.48);
    float froth = mix(fA.g, fB.g, 0.50);

    float noseFade = smoothstep(0.0, 0.07, v);
    float tailFade = 1.0 - smoothstep(0.45, 1.0, v);
    float outerEdge = 1.0 - smoothstep(0.50, 1.0, u + (froth - 0.5) * 0.28);
    float innerEdge = smoothstep(0.0, 0.10, u);

    // Bold frothy water-carving V-blade crest near u = 0.20 (Star Fox twin V-lines)
    float bladeCore = exp(-pow((u - 0.20) / (0.12 + v * 0.11), 2.0));
    float bladeFoam = bladeCore * (0.76 + 0.24 * froth) * (1.0 - v * 0.25);
    float outerSpray = smoothstep(0.14, 0.76, lace * 0.72 + froth * 0.45) * outerEdge * innerEdge * (0.55 + 0.45 * (1.0 - v));
    float troughShadow = exp(-pow((u - 0.06) / 0.07, 2.0)) * (1.0 - v * 0.55) * 0.52;

    float foamMask = clamp(bladeFoam * 1.45 + outerSpray * 1.05, 0.0, 1.0);
    float alpha = clamp((foamMask * 0.96 + troughShadow) * noseFade * tailFade * vIntensity, 0.0, 0.96);
    if (alpha <= 0.01) discard;

    vec3 darkTrough = vec3(0.008, 0.048, 0.095);
    vec3 aquaSheen = vec3(0.18, 0.62, 0.72);
    vec3 brightFoam = vec3(1.08, 1.18, 1.24);
    vec3 col = mix(darkTrough, aquaSheen, smoothstep(0.04, 0.38, foamMask));
    col = mix(col, brightFoam, smoothstep(0.24, 0.72, foamMask + bladeCore * 0.42));

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    gl_FragColor = vec4(col, alpha * (1.0 - fogF * 0.85));
  }
`;

const MIST_VERT = `
  attribute vec4 aMistMeta;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  varying float vTint;
  varying float vHorizonDist;

  void main() {
    vUv = uv;
    vAlpha = aMistMeta.x;
    float rot = aMistMeta.y;
    vSeed = aMistMeta.z;
    vTint = aMistMeta.w;

    vec4 centerWorld = modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float scaleX = length(instanceMatrix[0].xyz);
    float scaleY = length(instanceMatrix[1].xyz);
    float c = cos(rot);
    float s = sin(rot);
    vec2 localQuad = vec2(
      position.x * c - position.y * s,
      position.x * s + position.y * c
    ) * vec2(scaleX, scaleY);

    vec4 mvCenter = viewMatrix * centerWorld;
    mvCenter.xy += localQuad;
    vHorizonDist = length(mvCenter.xyz);
    gl_Position = projectionMatrix * mvCenter;
  }
`;

const MIST_FRAG = `
  uniform sampler2D uFoamTex;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vAlpha;
  varying float vSeed;
  varying float vTint;
  varying float vHorizonDist;

  void main() {
    if (vAlpha <= 0.008) discard;
    vec4 puff = texture2D(uFoamTex, vUv);
    vec4 detail = texture2D(uFoamTex, vUv * 1.65 + vec2(vSeed, vSeed * 0.618));
    float cloudMask = puff.a * smoothstep(0.08, 0.72, puff.a * 0.68 + detail.g * 0.58);
    float alpha = clamp(cloudMask * vAlpha * 1.32, 0.0, 0.90);
    if (alpha <= 0.01) discard;

    vec3 shadowCol = mix(vec3(0.48, 0.68, 0.80), vec3(0.58, 0.76, 0.80), vTint);
    vec3 litCol = vec3(1.06, 1.14, 1.20);
    vec3 col = mix(shadowCol, litCol, smoothstep(0.10, 0.86, vUv.y * 0.74 + detail.r * 0.34));

    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    col = mix(col, uFogColor, fogF);
    gl_FragColor = vec4(col, alpha * (1.0 - fogF * 0.85));
  }
`;

function resolveWingAnchorX(parts, side) {
  const suffix = side < 0 ? 'l' : 'r';
  if (!parts) return side * 5.28;
  if (!parts[`wing_tip_${suffix}`]?.detached) return side * 5.28;
  if (!parts[`wing_inner_${suffix}`]?.detached) return side * 3.55;
  return side * 1.25;
}

function resolveWingAnchorYZ(parts, side, out) {
  const suffix = side < 0 ? 'l' : 'r';
  if (!parts || !parts[`wing_tip_${suffix}`]?.detached) {
    out.y = 0.38;
    out.z = 2.15;
    return;
  }
  if (!parts[`wing_inner_${suffix}`]?.detached) {
    out.y = 0.05;
    out.z = 0.95;
    return;
  }
  out.y = 0.0;
  out.z = 1.2;
}

function computeSmoothProximity(alt) {
  const t = clamp((SKIM_MAX_ALT - alt) / (SKIM_MAX_ALT - SKIM_PEAK_ALT), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Zero-allocation hydrodynamic VFX controller in `src/graphics`:
 * - Lot 3: Arwing low-altitude twin V-wake ribbons (1 draw call) + volumetric spray mist InstancedMesh (1 draw call)
 * - Both render 0 draw calls when inactive (high altitude, dry Amazon bank, or title/ended states).
 */
export function createWaterVfx(scene, textures, settings = null) {
  const foamTex = textures?.oceanFoamMap || textures?.oceanNormalMap || null;

  // --- 1. Twin V-Wake Surface Ribbon (1 draw call, hidden when idle) ---
  const wakeGeo = buildTwinWakeGeometry(10);
  const wakeUniforms = {
    uTime: SHARED_WATER_UNIFORMS.uTime,
    uScrollZ: SHARED_WATER_UNIFORMS.uScrollZ,
    uFoamTex: { value: foamTex },
    uOriginL: { value: new THREE.Vector3(-3.5, 0, 1.5) },
    uOriginR: { value: new THREE.Vector3(3.5, 0, 1.5) },
    uIntensityL: { value: 0 },
    uIntensityR: { value: 0 },
    uLength: { value: 16.5 },
    uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
    uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
    uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
  };
  const wakeMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: wakeUniforms,
    vertexShader: VWAKE_VERT,
    fragmentShader: VWAKE_FRAG,
  });
  wakeMat.customProgramCacheKey = () => 'arwing-vwake-v1';
  const wakeMesh = new THREE.Mesh(wakeGeo, wakeMat);
  wakeMesh.frustumCulled = false;
  wakeMesh.visible = false;
  wakeMesh.renderOrder = 4;
  scene.add(wakeMesh);

  // --- 2. Volumetric Mist / Spray Plume InstancedMesh (1 draw call, count=0 at rest) ---
  const mistGeo = new THREE.PlaneGeometry(1, 1);
  const mistMetaArr = new Float32Array(MAX_MIST_SLOTS * 4);
  const mistMetaAttr = new THREE.InstancedBufferAttribute(mistMetaArr, 4);
  mistMetaAttr.setUsage(THREE.DynamicDrawUsage);
  mistGeo.setAttribute('aMistMeta', mistMetaAttr);

  const mistMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uFoamTex: { value: foamTex },
      uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
      uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
      uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
    },
    vertexShader: MIST_VERT,
    fragmentShader: MIST_FRAG,
  });
  mistMat.customProgramCacheKey = () => 'water-mist-puff-v1';
  const mistInst = new THREE.InstancedMesh(mistGeo, mistMat, MAX_MIST_SLOTS);
  mistInst.count = 0;
  mistInst.visible = false;
  mistInst.frustumCulled = false;
  mistInst.renderOrder = 5;
  scene.add(mistInst);

  const mistSlots = new Array(MAX_MIST_SLOTS);
  for (let i = 0; i < MAX_MIST_SLOTS; i++) {
    mistSlots[i] = {
      active: false,
      x: 0,
      y: 0,
      z: 0,
      vx: 0,
      vy: 0,
      vz: 0,
      gravity: 6.5,
      age: 0,
      life: 0.7,
      scale0: 1.0,
      scale1: 3.6,
      rot: 0,
      rotVel: 0,
      seed: 0,
      alphaMax: 0.72,
      tint: 0,
    };
  }
  let mistCursor = 0;
  let emitAccumL = 0;
  let emitAccumR = 0;
  let lastLevel = -1;
  let lastScrollZ = 0;
  let prng = 0x9e3779b9;

  const stats = {
    intensityL: 0,
    intensityR: 0,
    altL: 99,
    altR: 99,
    tipL: [0, 0, 0],
    tipR: [0, 0, 0],
    wakeVisible: false,
    mistActive: 0,
  };

  function nextRand() {
    prng = (Math.imul(prng ^ (prng >>> 15), 0x85ebca6b) + 0x6d2b79f5) >>> 0;
    return (prng & 0x00ffffff) / 0x01000000;
  }

  function spawnMistPuff({
    x,
    y,
    z,
    vx,
    vy,
    vz,
    scale0 = 1.0,
    scale1 = 3.8,
    life = 0.68,
    alphaMax = 0.74,
    gravity = 6.5,
    tint = 0,
  }) {
    const s = mistSlots[mistCursor];
    mistCursor = (mistCursor + 1) % MAX_MIST_SLOTS;
    s.active = true;
    s.x = x;
    s.y = y;
    s.z = z;
    s.vx = vx;
    s.vy = vy;
    s.vz = vz;
    s.gravity = gravity;
    s.age = 0;
    s.life = life;
    s.scale0 = scale0;
    s.scale1 = scale1;
    s.rot = nextRand() * Math.PI * 2;
    s.rotVel = (nextRand() - 0.5) * 2.2;
    s.seed = nextRand();
    s.alphaMax = alphaMax;
    s.tint = tint;
  }

  function reset() {
    for (let i = 0; i < MAX_MIST_SLOTS; i++) mistSlots[i].active = false;
    mistInst.count = 0;
    mistInst.visible = false;
    wakeMesh.visible = false;
    wakeUniforms.uIntensityL.value = 0;
    wakeUniforms.uIntensityR.value = 0;
    emitAccumL = 0;
    emitAccumR = 0;
    stats.intensityL = 0;
    stats.intensityR = 0;
    stats.wakeVisible = false;
    stats.mistActive = 0;
  }

  function emitWingSpray(side, tip, intensity, waterY, worldSpeed, biomeMix, dt) {
    if (intensity <= 0.04 || dt <= 0) return 0;
    const isLowPreset = settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
    const rate = (isLowPreset ? 30 : 52) * intensity;
    let accum = (side < 0 ? emitAccumL : emitAccumR) + rate * dt;
    let emitted = 0;
    while (accum >= 1 && emitted < 4) {
      accum -= 1;
      emitted++;
      const spread = 8.2 + nextRand() * 9.5;
      const lift = (3.4 + nextRand() * 4.2) * (0.48 + intensity * 0.65);
      const trailZ = clamp(worldSpeed * 0.34, 16, 36) + nextRand() * 8;
      spawnMistPuff({
        x: tip.x + side * (0.4 + nextRand() * 1.1),
        y: waterY + 0.45 + nextRand() * 0.45,
        z: tip.z - 2.1 + nextRand() * 2.4,
        vx: side * spread,
        vy: lift,
        vz: trailZ,
        scale0: 1.55 + nextRand() * 0.65,
        scale1: (4.4 + nextRand() * 2.2) * (0.68 + intensity * 0.42),
        life: 0.46 + nextRand() * 0.26,
        alphaMax: (0.66 + intensity * 0.28) * (0.86 + nextRand() * 0.18),
        gravity: 6.4,
        tint: biomeMix,
      });
    }
    return accum;
  }

  function stepMistPool(dt, waterY) {
    let count = 0;
    for (let i = 0; i < MAX_MIST_SLOTS; i++) {
      const s = mistSlots[i];
      if (!s.active) continue;
      if (dt > 0) {
        s.age += dt;
        if (s.age >= s.life) {
          s.active = false;
          continue;
        }
        s.vy -= s.gravity * dt;
        s.x += s.vx * dt;
        s.y = Math.max(waterY + 0.12, s.y + s.vy * dt);
        s.z += s.vz * dt;
        s.rot += s.rotVel * dt;
      }
      const u = clamp(s.age / s.life, 0, 1);
      const fadeIn = clamp(u / 0.14, 0, 1);
      const fadeOut = 1 - u * u;
      const alpha = s.alphaMax * fadeIn * fadeOut;
      const sc = s.scale0 + (s.scale1 - s.scale0) * Math.pow(u, 0.72);
      _posVec.set(s.x, s.y, s.z);
      _scaleVec.set(sc, sc * 0.88, 1);
      _dummyMat.compose(_posVec, _identQuat, _scaleVec);
      mistInst.setMatrixAt(count, _dummyMat);
      const off = count * 4;
      mistMetaArr[off] = alpha;
      mistMetaArr[off + 1] = s.rot;
      mistMetaArr[off + 2] = s.seed;
      mistMetaArr[off + 3] = s.tint;
      count++;
    }

    mistInst.count = count;
    mistInst.visible = count > 0;
    stats.mistActive = count;
    if (count > 0) {
      mistInst.instanceMatrix.clearUpdateRanges?.();
      mistInst.instanceMatrix.addUpdateRange?.(0, count * 16);
      mistInst.instanceMatrix.needsUpdate = true;
      mistMetaAttr.clearUpdateRanges?.();
      mistMetaAttr.addUpdateRange?.(0, count * 4);
      mistMetaAttr.needsUpdate = true;
    }
  }

  function computeWingTipWorld(arwing, parts, side, out) {
    out.x = resolveWingAnchorX(parts, side);
    resolveWingAnchorYZ(parts, side, out);
    _qShip.copy(arwing.attitudePivot.quaternion).multiply(arwing.rollSpinPivot.quaternion);
    return out.multiplyScalar(ARWING_SCALE).applyQuaternion(_qShip).add(arwing.shipRoot.position);
  }

  function evaluateSideContact(tip, waterY, scrollZ, state, activeOk, speedFactor) {
    const alt = Math.max(0, tip.y - waterY);
    if (!activeOk) return { alt, intensity: 0 };
    const overWater = getWaterSurfaceFactor(tip.x, tip.z - scrollZ, state.level || 1, state.jungleMix || 0);
    const intensity = clamp(computeSmoothProximity(alt) * overWater * speedFactor, 0, 1);
    return { alt, intensity };
  }

  function update({ dt = 0, state, arwing, renderScrollZ = 0 }) {
    if (!state || !arwing?.shipRoot) return;
    const caps = state.fsm
      ? getStateCaps(state.fsm.current)
      : { shipVisible: true, simFrozen: false, ended: false };
    const level = state.level || 1;
    if (lastLevel !== -1 && (level !== lastLevel || Math.abs(renderScrollZ - lastScrollZ) > 60)) {
      reset();
    }
    lastLevel = level;
    lastScrollZ = renderScrollZ;

    const waterY = state.plateauY || 0;
    const simDt = caps.simFrozen ? 0 : Math.min(Math.max(dt, 0), 0.05);
    const activeOk = Boolean(caps.shipVisible && !caps.ended && arwing.shipRoot.visible);
    const speedFactor = clamp((state.worldSpeed ?? 72) / 56, 0.35, 1.3);
    const parts = state.shipDamage?.parts || null;

    computeWingTipWorld(arwing, parts, -1, _tipL);
    computeWingTipWorld(arwing, parts, 1, _tipR);
    const cL = evaluateSideContact(_tipL, waterY, renderScrollZ, state, activeOk, speedFactor);
    const cR = evaluateSideContact(_tipR, waterY, renderScrollZ, state, activeOk, speedFactor);

    wakeUniforms.uOriginL.value.set(_tipL.x, waterY, _tipL.z);
    wakeUniforms.uOriginR.value.set(_tipR.x, waterY, _tipR.z);
    wakeUniforms.uIntensityL.value = cL.intensity;
    wakeUniforms.uIntensityR.value = cR.intensity;
    wakeMesh.visible = cL.intensity > 0.015 || cR.intensity > 0.015;

    if (simDt > 0 && activeOk) {
      const bMix = state.biomeMix || 0;
      emitAccumL = emitWingSpray(-1, _tipL, cL.intensity, waterY, state.worldSpeed ?? 72, bMix, simDt);
      emitAccumR = emitWingSpray(1, _tipR, cR.intensity, waterY, state.worldSpeed ?? 72, bMix, simDt);
    }
    stepMistPool(simDt, waterY);

    stats.intensityL = Number(cL.intensity.toFixed(3));
    stats.intensityR = Number(cR.intensity.toFixed(3));
    stats.altL = Number(cL.alt.toFixed(2));
    stats.altR = Number(cR.alt.toFixed(2));
    stats.tipL[0] = Number(_tipL.x.toFixed(2));
    stats.tipL[1] = Number(_tipL.y.toFixed(2));
    stats.tipL[2] = Number(_tipL.z.toFixed(2));
    stats.tipR[0] = Number(_tipR.x.toFixed(2));
    stats.tipR[1] = Number(_tipR.y.toFixed(2));
    stats.tipR[2] = Number(_tipR.z.toFixed(2));
    stats.wakeVisible = wakeMesh.visible;
  }

  return {
    wakeMesh,
    mistInst,
    compileTargets: [wakeMesh, mistInst],
    update,
    spawnMistPuff,
    reset,
    getStats: () => ({
      ...stats,
      tipL: [...stats.tipL],
      tipR: [...stats.tipR],
    }),
  };
}
