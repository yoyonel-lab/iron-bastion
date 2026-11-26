import * as THREE from 'three';
import { SUN_DIR, clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { SHARED_WATER_UNIFORMS } from './waterShaders.js';

const MAX_CONTACT_AO_SLOTS = 44;

const ENEMY_CONTACT_SPECS = {
  skimmer: { rx: 2.2, rz: 3.1, maxAlt: 10.0, peakOp: 0.56 },
  crawler: { rx: 2.7, rz: 3.1, maxAlt: 11.0, peakOp: 0.6 },
  piranha: { rx: 2.6, rz: 3.6, maxAlt: 10.0, peakOp: 0.58 },
  xfoil: { rx: 2.8, rz: 2.7, maxAlt: 13.5, peakOp: 0.48 },
  interceptor: { rx: 2.7, rz: 2.7, maxAlt: 13.5, peakOp: 0.48 },
  frigate: { rx: 4.8, rz: 5.4, maxAlt: 15.5, peakOp: 0.54 },
  gunship: { rx: 4.4, rz: 4.4, maxAlt: 14.5, peakOp: 0.52 },
  wasp: { rx: 3.2, rz: 3.1, maxAlt: 13.5, peakOp: 0.48 },
  cayman: { rx: 3.9, rz: 3.9, maxAlt: 14.0, peakOp: 0.54 },
};

const _mat4 = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _scale = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _worldPos = new THREE.Vector3();
const _upAxis = new THREE.Vector3(0, 1, 0);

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
 * the Arwing, low-altitude enemies, and all 3 bosses (essential on mobile where shadowMap = false).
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

  function updateArwingBlob(arwing, state, surfaceY, shadowsEnabled) {
    const caps = getStateCaps(state.fsm?.current);
    if (!arwing?.shipRoot?.visible || !caps.shipVisible) return;
    const sp = arwing.shipRoot.position;
    const alt = Math.max(0, sp.y - surfaceY);
    if (alt > 18.5) return;
    const atten = Math.exp(-alt * 0.13) * (1 - clamp((alt - 13.5) / 5.0, 0, 1));
    const spread = 1 + alt * 0.085;
    const shadowMul = shadowsEnabled ? 0.58 : 1.0;
    const op = clamp(0.68 * atten * shadowMul, 0, 0.7);
    if (pushBlob(sp.x + alt * sunShiftX, surfaceY, sp.z + alt * sunShiftZ, 3.55 * spread, 3.75 * spread, op)) {
      stats.arwingActive = true;
      stats.arwingAlt = alt;
      stats.arwingOpacity = op;
    }
  }

  function pushEnemyBlob(e, surfaceY) {
    if (!e?.mesh?.visible) return;
    const spec = ENEMY_CONTACT_SPECS[e.kind];
    if (!spec) return;
    const ep = e.mesh.position;
    if (ep.z < -240 || ep.z > 24) return;
    const alt = Math.max(0, ep.y - surfaceY);
    if (alt > spec.maxAlt) return;
    const atten = Math.exp(-alt * 0.17) * (1 - clamp((alt - spec.maxAlt * 0.72) / (spec.maxAlt * 0.28), 0, 1));
    const spread = 1 + alt * 0.07;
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
        if (inst.count >= MAX_CONTACT_AO_SLOTS - 12) return;
        pushEnemyBlob(pool.slots[pool.activeIndices[i]], surfaceY);
      }
    }
  }

  function pushWorldNodeBlob(node, surfaceY, baseRadius, peakOp, maxAlt = 18) {
    if (!node?.visible) return;
    node.getWorldPosition(_worldPos);
    const alt = Math.max(0, _worldPos.y - surfaceY);
    if (alt > maxAlt) return;
    const atten = Math.exp(-alt * 0.11);
    const r = baseRadius * (1 + alt * 0.05);
    if (
      pushBlob(_worldPos.x + alt * sunShiftX, surfaceY, _worldPos.z + alt * sunShiftZ, r, r * 1.15, peakOp * atten)
    ) {
      stats.bossCount++;
    }
  }

  function updateBoaBlobs(boaBoss, surfaceY) {
    if (!boaBoss?.root?.visible) return;
    pushWorldNodeBlob(boaBoss.headGroup, surfaceY, 4.4, 0.64, 18);
    const segs = boaBoss.spineSegments || boaBoss.segments;
    if (!Array.isArray(segs)) return;
    for (let i = 0; i < segs.length; i += 2) {
      const seg = segs[i];
      if (!seg?.group) continue;
      pushWorldNodeBlob(seg.group, surfaceY, 2.8 + (seg.girth || 0.8) * 1.7, 0.6, 18);
    }
  }

  function updateBossBlobs(boss, canyonBoss, boaBoss, surfaceY) {
    if (boss?.root?.visible && boss.carrierHull) {
      const bp = boss.root.position;
      const sinkY = boss.carrierHull.position.y || 0;
      const op = clamp(0.62 * (1 + sinkY * 0.04), 0, 0.62);
      if (pushBlob(bp.x, surfaceY, bp.z, 13.8, 30.5, op, boss.root.rotation.y || 0)) stats.bossCount++;
    }
    if (canyonBoss?.root?.visible && canyonBoss.carrierHull) {
      const bp = canyonBoss.root.position;
      const alt = Math.max(0, (canyonBoss.carrierHull.position.y || 9.8) - surfaceY);
      const atten = Math.exp(-alt * 0.075);
      const spread = 1 + alt * 0.045;
      const op = clamp(0.66 * atten, 0, 0.66);
      if (pushBlob(bp.x + alt * sunShiftX, surfaceY, bp.z + alt * sunShiftZ, 13.4 * spread, 12.6 * spread, op)) {
        stats.bossCount++;
      }
    }
    updateBoaBlobs(boaBoss, surfaceY);
  }

  function update({ arwing, arenas, boss, canyonBoss, boaBoss, state, shadowsEnabled = false }) {
    const mode = Number.parseInt(settings?.aoMode ?? 2, 10);
    const intensity = Number.isFinite(settings?.aoIntensity) ? settings.aoIntensity : 1.0;
    const enabled = mode >= 2 && intensity > 0.01;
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
    updateBossBlobs(boss, canyonBoss, boaBoss, surfaceY);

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
