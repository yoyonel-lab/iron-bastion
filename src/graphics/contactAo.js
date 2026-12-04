import * as THREE from 'three';
import { SUN_DIR, clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';
import { ENEMY_HITBOXES } from '../core/hitboxes.js';
import { SHARED_WATER_UNIFORMS } from './waterShaders.js';

const MAX_CONTACT_AO_SLOTS = 44;

function enemyContactSpec(key, maxAlt, peakOp) {
  const hb = ENEMY_HITBOXES[key];
  let maxX = 2.2;
  let maxZ = 2.6;
  if (hb) {
    maxX = 0;
    maxZ = 0;
    for (let i = 0; i < hb.parts.length; i++) {
      const p = hb.parts[i];
      maxX = Math.max(maxX, Math.abs(p.cx) + p.hx);
      maxZ = Math.max(maxZ, Math.abs(p.cz) + p.hz);
    }
  }
  return { rx: Number((maxX * 1.12).toFixed(2)), rz: Number((maxZ * 1.12).toFixed(2)), maxAlt, peakOp };
}

const ENEMY_CONTACT_SPECS = {
  skimmer: enemyContactSpec('skimmer', 10.0, 0.56),
  crawler: enemyContactSpec('crawler', 11.0, 0.6),
  piranha: enemyContactSpec('piranha', 10.0, 0.58),
  xfoil: enemyContactSpec('xfoil', 13.5, 0.48),
  interceptor: enemyContactSpec('interceptor', 13.5, 0.48),
  frigate: enemyContactSpec('frigate', 15.5, 0.54),
  gunship: enemyContactSpec('gunship', 14.5, 0.52),
  wasp_toucan: enemyContactSpec('wasp_toucan', 13.5, 0.48),
  wasp_macaw: enemyContactSpec('wasp_macaw', 13.5, 0.48),
  cayman: enemyContactSpec('cayman', 14.0, 0.54),
};

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _upAxis = new THREE.Vector3(0, 1, 0);

function computeSubmergeFade(rawAlt) {
  return clamp((rawAlt + 0.6) / 0.8, 0, 1);
}

const CONTACT_AO_VERT = `
  attribute vec4 aContactMeta;
  varying vec2 vUv;
  varying float vOpacity;
  varying float vHorizonDist;

  void main() {
    vUv = uv;
    vOpacity = aContactMeta.x;
    vec4 worldPos = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vec4 mvPos = viewMatrix * worldPos;
    vHorizonDist = length(mvPos.xyz);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const CONTACT_AO_FRAG = `
  uniform sampler2D uContactMap;
  uniform float uGlobalScale;
  uniform vec3 uFogColor;
  uniform float uFogNear;
  uniform float uFogFar;
  varying vec2 vUv;
  varying float vOpacity;
  varying float vHorizonDist;

  void main() {
    float op = vOpacity * uGlobalScale;
    if (op <= 0.008) discard;
    float mask = texture2D(uContactMap, vUv).a;
    float alpha = clamp(mask * op, 0.0, 0.72);
    if (alpha <= 0.008) discard;
    float fogF = smoothstep(uFogNear, uFogFar, vHorizonDist);
    alpha *= (1.0 - fogF * 0.92);
    vec3 shadowCol = mix(vec3(0.015, 0.032, 0.055), uFogColor * 0.16, fogF);
    gl_FragColor = vec4(shadowCol, alpha);
  }
`;

/**
 * Single-draw-call zero-GC instanced World-Space Contact AO system (`MAX_CONTACT_AO_SLOTS = 44`).
 * Projects soft altitude-attenuated ambient shadows onto the water/river/plateau surface under
 * the Arwing and low-altitude enemies (with strict underwater fade-out; debris are excluded and
 * all 3 bosses use the directional `uBossShadowMap` / `uStaticShadowMap` across all presets).
 */
export function createContactAoSystem(scene, contactAoMap, settings) {
  const geo = new THREE.PlaneGeometry(2, 2);
  geo.rotateX(-Math.PI / 2);

  const metaArray = new Float32Array(MAX_CONTACT_AO_SLOTS * 4);
  const metaAttr = new THREE.InstancedBufferAttribute(metaArray, 4);
  metaAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aContactMeta', metaAttr);

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: {
      uContactMap: { value: contactAoMap || null },
      uGlobalScale: { value: 1.0 },
      uFogColor: SHARED_WATER_UNIFORMS.uFogColor,
      uFogNear: SHARED_WATER_UNIFORMS.uFogNear,
      uFogFar: SHARED_WATER_UNIFORMS.uFogFar,
    },
    vertexShader: CONTACT_AO_VERT,
    fragmentShader: CONTACT_AO_FRAG,
  });
  mat.customProgramCacheKey = () => 'world-contact-ao-v1';

  const inst = new THREE.InstancedMesh(geo, mat, MAX_CONTACT_AO_SLOTS);
  inst.count = 0;
  inst.visible = false;
  inst.frustumCulled = false;
  inst.renderOrder = 1;
  scene.add(inst);

  // Sun-projected horizontal offset per meter of altitude (opposite SUN_DIR, clamped for stability)
  const sunSy = Math.max(0.45, SUN_DIR.y);
  const sunShiftX = clamp(-SUN_DIR.x / sunSy, -0.75, 0.75) * 0.42;
  const sunShiftZ = clamp(-SUN_DIR.z / sunSy, -0.75, 0.75) * 0.42;

  const stats = {
    activeCount: 0,
    arwingActive: false,
    arwingAlt: 0,
    arwingOpacity: 0,
    enemyCount: 0,
    bossCount: 0,
    globalScale: 1.0,
  };

  function pushBlob(x, surfaceY, z, rx, rz, opacity, yaw = 0) {
    if (inst.count >= MAX_CONTACT_AO_SLOTS || opacity <= 0.015) return false;
    const idx = inst.count++;
    _pos.set(x, surfaceY + 0.06, z);
    _quat.setFromAxisAngle(_upAxis, yaw);
    _scale.set(rx, 1, rz);
    _mat4.compose(_pos, _quat, _scale);
    inst.setMatrixAt(idx, _mat4);
    const o = idx * 4;
    metaArray[o] = opacity;
    metaArray[o + 1] = 0;
    metaArray[o + 2] = 0;
    metaArray[o + 3] = 0;
    return true;
  }

  function resolveArwingHalfSpanX(parts) {
    const sideSpan = (s) => {
      if (!parts || !parts[`wing_tip_${s}`]?.detached) return ARWING_ANCHORS.wingTip[0];
      if (!parts[`wing_inner_${s}`]?.detached) return ARWING_ANCHORS.wingInnerKink[0];
      return ARWING_ANCHORS.coreStub[0];
    };
    return Math.max(1.2, (sideSpan('l') + sideSpan('r')) * 0.5 * ARWING_SCALE);
  }

  function updateArwingBlob(arwing, state, surfaceY, shadowsEnabled) {
    const caps = getStateCaps(state.fsm?.current);
    if (!arwing?.shipRoot?.visible || !caps.shipVisible) return;
    const sp = arwing.shipRoot.position;
    const rawAlt = sp.y - surfaceY;
    const subFade = computeSubmergeFade(rawAlt);
    if (subFade <= 0.01 || rawAlt > 18.5) return;
    const alt = Math.max(0, rawAlt);
    const atten = Math.exp(-alt * 0.13) * (1 - clamp((alt - 13.5) / 5.0, 0, 1)) * subFade;
    const spread = 1 + alt * 0.085;
    const shadowMul = shadowsEnabled ? 0.58 : 1.0;
    const op = clamp(0.68 * atten * shadowMul, 0, 0.7);
    const halfSpanX = resolveArwingHalfSpanX(state?.shipDamage?.parts);
    if (
      pushBlob(sp.x + alt * sunShiftX, surfaceY, sp.z + alt * sunShiftZ, halfSpanX * spread, 3.75 * spread, op)
    ) {
      stats.arwingActive = true;
      stats.arwingAlt = alt;
      stats.arwingOpacity = op;
    }
  }

  function pushEnemyBlob(e, surfaceY) {
    if (!e?.mesh?.visible) return;
    const specKey = e.kind === 'wasp' ? (e.variant % 2 === 1 ? 'wasp_macaw' : 'wasp_toucan') : e.kind;
    const spec = ENEMY_CONTACT_SPECS[specKey];
    if (!spec) return;
    const ep = e.mesh.position;
    if (ep.z < -240 || ep.z > 24) return;
    const rawAlt = ep.y - surfaceY;
    const subFade = computeSubmergeFade(rawAlt);
    if (subFade <= 0.01 || rawAlt > spec.maxAlt) return;
    const alt = Math.max(0, rawAlt);
    const atten =
      Math.exp(-alt * 0.17) * (1 - clamp((alt - spec.maxAlt * 0.72) / (spec.maxAlt * 0.28), 0, 1)) * subFade;
    const sc = e.baseScale || 1;
    const spread = (1 + alt * 0.07) * sc;
    const op = clamp(spec.peakOp * atten, 0, 0.62);
    const pushed = pushBlob(
      ep.x + alt * sunShiftX,
      surfaceY,
      ep.z + alt * sunShiftZ,
      spec.rx * spread,
      spec.rz * spread,
      op
    );
    if (pushed) stats.enemyCount++;
  }

  function updateEnemyBlobs(arenas, surfaceY) {
    const pools = arenas?.enemyPoolList;
    if (!pools) return;
    for (let pi = 0; pi < pools.length; pi++) {
      const pool = pools[pi];
      for (let i = 0; i < pool.activeCount; i++) {
        if (inst.count >= MAX_CONTACT_AO_SLOTS) return;
        pushEnemyBlob(pool.slots[pool.activeIndices[i]], surfaceY);
      }
    }
  }

  let frozenCacheValid = false;
  let lastFrozenKey = '';

  function buildFrozenCacheKey(mode, intensity, shadowsEnabled, state, arwing) {
    const pos = arwing?.shipRoot?.position;
    const posKey = pos
      ? `${Math.round(pos.x * 100)},${Math.round(pos.y * 100)},${Math.round(pos.z * 100)}`
      : 'none';
    return `${mode}|${Math.round(intensity * 1000)}|${Number(shadowsEnabled)}|${state.level || 1}|${Math.round((state.plateauY || 0) * 100)}|${posKey}`;
  }

  function update({ arwing, arenas, state, shadowsEnabled = false }) {
    const mode = Number.parseInt(settings?.aoMode ?? 2, 10);
    const intensity = Number.isFinite(settings?.aoIntensity) ? settings.aoIntensity : 1.0;
    const enabled = mode >= 2 && intensity > 0.01;
    const simFrozen = Boolean(state?.fsm && getStateCaps(state.fsm.current).simFrozen);
    if (enabled && simFrozen) {
      const fKey = buildFrozenCacheKey(mode, intensity, shadowsEnabled, state, arwing);
      if (frozenCacheValid && fKey === lastFrozenKey) return;
      lastFrozenKey = fKey;
      frozenCacheValid = true;
    } else {
      frozenCacheValid = false;
      lastFrozenKey = '';
    }
    inst.count = 0;
    stats.activeCount = 0;
    stats.arwingActive = false;
    stats.arwingAlt = 0;
    stats.arwingOpacity = 0;
    stats.enemyCount = 0;
    stats.bossCount = 0;

    if (!enabled) {
      inst.visible = false;
      stats.globalScale = 0;
      mat.uniforms.uGlobalScale.value = 0;
      return;
    }

    const globalScale = clamp(intensity, 0, 1.5);
    mat.uniforms.uGlobalScale.value = globalScale;
    stats.globalScale = globalScale;

    const surfaceY = state?.plateauY || 0;
    updateArwingBlob(arwing, state, surfaceY, shadowsEnabled);
    updateEnemyBlobs(arenas, surfaceY);

    stats.activeCount = inst.count;
    inst.visible = inst.count > 0;
    if (inst.count > 0) {
      inst.instanceMatrix.clearUpdateRanges?.();
      inst.instanceMatrix.addUpdateRange?.(0, inst.count * 16);
      inst.instanceMatrix.needsUpdate = true;
      metaAttr.clearUpdateRanges?.();
      metaAttr.addUpdateRange?.(0, inst.count * 4);
      metaAttr.needsUpdate = true;
    }
  }

  return {
    mesh: inst,
    compileTargets: [inst],
    update,
    getStats: () => ({ ...stats }),
  };
}
