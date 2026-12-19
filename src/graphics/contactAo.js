// @ts-check
import * as THREE from 'three';
import { SUN_DIR, clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { ARWING_ANCHORS, ARWING_SCALE, CORRIDOR_BOUNDS } from '../core/worldSpecs.js';
import { ENEMY_HITBOXES } from '../physics/enemyHitboxes.js';
import { SHARED_WATER_UNIFORMS } from './waterUniforms.js';

const MAX_SLOTS = 44;
const [_mat4, _pos, _scale] = [new THREE.Matrix4(), new THREE.Vector3(), new THREE.Vector3()];
const [_quat, _upAxis] = [new THREE.Quaternion(), new THREE.Vector3(0, 1, 0)];
/** @type {Array<[string, number, number]>} */
const SPEC_ROWS = [
  ['skimmer', 10, 0.56],
  ['crawler', 11, 0.6],
  ['piranha', 10, 0.58],
  ['xfoil', 13.5, 0.48],
  ['interceptor', 13.5, 0.48],
  ['frigate', 15.5, 0.54],
  ['gunship', 14.5, 0.52],
  ['wasp_toucan', 13.5, 0.48],
  ['wasp_macaw', 13.5, 0.48],
  ['cayman', 14, 0.54],
];
const ENEMY_CONTACT_SPECS = Object.fromEntries(
  SPEC_ROWS.map(([key, maxAlt, peakOp]) => {
    const hb = ENEMY_HITBOXES[key];
    let [mx, mz] = hb ? [0, 0] : [2.2, 2.6];
    for (const p of hb?.parts || [])
      [mx, mz] = [Math.max(mx, Math.abs(p.cx) + p.hx), Math.max(mz, Math.abs(p.cz) + p.hz)];
    return [key, { rx: +(mx * 1.12).toFixed(2), rz: +(mz * 1.12).toFixed(2), maxAlt, peakOp }];
  })
);
const subFadeOf = (a) => clamp((a + 0.6) / 0.8, 0, 1);
const CONTACT_AO_VERT = `attribute vec4 aContactMeta; varying vec2 vUv; varying float vOpacity; varying float vHorizonDist;
void main() { vUv = uv; vOpacity = aContactMeta.x; vec4 mv = viewMatrix * (modelMatrix * instanceMatrix * vec4(position, 1.0)); vHorizonDist = length(mv.xyz); gl_Position = projectionMatrix * mv; }`;
const CONTACT_AO_FRAG = `uniform sampler2D uContactMap; uniform float uGlobalScale; uniform vec3 uFogColor; uniform float uFogNear; uniform float uFogFar; varying vec2 vUv; varying float vOpacity; varying float vHorizonDist;
void main() { float op = vOpacity * uGlobalScale; if (op <= 0.008) discard; float a = clamp(texture2D(uContactMap, vUv).a * op, 0.0, 0.72); if (a <= 0.008) discard; float f = smoothstep(uFogNear, uFogFar, vHorizonDist); gl_FragColor = vec4(mix(vec3(0.015, 0.032, 0.055), uFogColor * 0.16, f), a * (1.0 - f * 0.92)); }`;

const arwingHalfSpanX = (parts) => {
  const s = (k) =>
    !parts?.[`wing_tip_${k}`]?.detached
      ? ARWING_ANCHORS.wingTip[0]
      : !parts[`wing_inner_${k}`]?.detached
        ? ARWING_ANCHORS.wingInnerKink[0]
        : ARWING_ANCHORS.coreStub[0];
  return Math.max(1.2, (s('l') + s('r')) * 0.5 * ARWING_SCALE);
};
const frozenKeyOf = (mode, intensity, shadows, state, arwing) => {
  const p = arwing?.shipRoot?.position;
  const pk = p ? `${Math.round(p.x * 100)},${Math.round(p.y * 100)},${Math.round(p.z * 100)}` : 'none';
  return `${mode}|${Math.round(intensity * 1000)}|${+shadows}|${state.level || 1}|${Math.round((state.plateauY || 0) * 100)}|${pk}`;
};

export function createContactAoSystem(scene, contactAoMap, settings) {
  const geo = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  const metaArray = new Float32Array(MAX_SLOTS * 4);
  const metaAttr = new THREE.InstancedBufferAttribute(metaArray, 4).setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aContactMeta', metaAttr);
  const { uFogColor, uFogNear, uFogFar } = SHARED_WATER_UNIFORMS;
  const uniforms = {
    uContactMap: { value: contactAoMap || null },
    uGlobalScale: { value: 1 },
    uFogColor,
    uFogNear,
    uFogFar,
  };
  const matOpts = {
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  };
  Object.assign(matOpts, { uniforms, vertexShader: CONTACT_AO_VERT, fragmentShader: CONTACT_AO_FRAG });
  const mat = Object.assign(new THREE.ShaderMaterial(matOpts), {
    customProgramCacheKey: () => 'world-contact-ao-v1',
  });
  const inst = Object.assign(new THREE.InstancedMesh(geo, mat, MAX_SLOTS), {
    count: 0,
    visible: false,
    frustumCulled: false,
    renderOrder: 1,
  });
  scene.add(inst);

  const sunSy = Math.max(0.45, SUN_DIR.y);
  const [shiftX, shiftZ] = [
    clamp(-SUN_DIR.x / sunSy, -0.75, 0.75) * 0.42,
    clamp(-SUN_DIR.z / sunSy, -0.75, 0.75) * 0.42,
  ];
  const stats = {
    activeCount: 0,
    arwingActive: false,
    arwingAlt: 0,
    arwingOpacity: 0,
    enemyCount: 0,
    bossCount: 0,
    globalScale: 1,
  };
  let [frozenValid, lastFrozenKey] = [false, ''];

  function pushBlob(x, sy, z, rx, rz, op, yaw = 0) {
    if (inst.count >= MAX_SLOTS || op <= 0.015) return false;
    const idx = inst.count++;
    inst.setMatrixAt(
      idx,
      _mat4.compose(_pos.set(x, sy + 0.06, z), _quat.setFromAxisAngle(_upAxis, yaw), _scale.set(rx, 1, rz))
    );
    metaArray.set([op, 0, 0, 0], idx * 4);
    return true;
  }
  function updateArwing(arwing, state, sy, shadows) {
    if (!arwing?.shipRoot?.visible || !getStateCaps(state.fsm?.current).shipVisible) return;
    const sp = arwing.shipRoot.position;
    const s3Top = CORRIDOR_BOUNDS.plateauY;
    const dropEdge = 2.2;
    const dropFade =
      state?.level === 3 && sy > 0.05 && sy < s3Top - 0.05
        ? Math.max(1 - clamp(sy / dropEdge, 0, 1), clamp((sy - (s3Top - dropEdge)) / dropEdge, 0, 1))
        : 1;
    if (dropFade <= 0.01) return;
    const raw = sp.y - sy;
    const sf = subFadeOf(raw);
    if (sf <= 0.01 || raw > 18.5) return;
    const alt = Math.max(0, raw);
    const spR = 1 + alt * 0.085;
    const atten = Math.exp(-alt * 0.13) * (1 - clamp((alt - 13.5) / 5, 0, 1)) * sf * dropFade;
    const op = clamp(0.68 * atten * (shadows ? 0.58 : 1), 0, 0.7);
    if (
      pushBlob(
        sp.x + alt * shiftX,
        sy,
        sp.z + alt * shiftZ,
        arwingHalfSpanX(state?.shipDamage?.parts) * spR,
        3.75 * spR,
        op
      )
    ) {
      Object.assign(stats, { arwingActive: true, arwingAlt: alt, arwingOpacity: op });
    }
  }
  function pushEnemy(e, sy) {
    if (!e?.mesh?.visible) return;
    const key = e.kind === 'wasp' ? (e.variant % 2 === 1 ? 'wasp_macaw' : 'wasp_toucan') : e.kind;
    const [spec, ep] = [ENEMY_CONTACT_SPECS[key], e.mesh.position];
    if (!spec || ep.z < -240 || ep.z > 24) return;
    const floorY = Number.isFinite(e.floorY) ? e.floorY : sy;
    const raw = ep.y - floorY;
    const sf = subFadeOf(raw);
    if (sf <= 0.01 || raw > spec.maxAlt) return;
    const alt = Math.max(0, raw);
    const spR = (1 + alt * 0.07) * (e.baseScale || 1);
    const atten =
      Math.exp(-alt * 0.17) * (1 - clamp((alt - spec.maxAlt * 0.72) / (spec.maxAlt * 0.28), 0, 1)) * sf;
    const op = clamp(spec.peakOp * atten, 0, 0.62);
    if (pushBlob(ep.x + alt * shiftX, floorY, ep.z + alt * shiftZ, spec.rx * spR, spec.rz * spR, op))
      stats.enemyCount++;
  }
  function update({ arwing, arenas, state, shadowsEnabled = false }) {
    const mode = Number.parseInt(settings?.aoMode ?? 2, 10);
    const intensity = Number.isFinite(settings?.aoIntensity) ? settings.aoIntensity : 1;
    const enabled = mode >= 2 && intensity > 0.01;
    if (enabled && state?.fsm && getStateCaps(state.fsm.current).simFrozen) {
      const fKey = frozenKeyOf(mode, intensity, shadowsEnabled, state, arwing);
      if (frozenValid && fKey === lastFrozenKey) return;
      [frozenValid, lastFrozenKey] = [true, fKey];
    } else [frozenValid, lastFrozenKey] = [false, ''];
    inst.count = 0;
    Object.assign(stats, {
      activeCount: 0,
      arwingActive: false,
      arwingAlt: 0,
      arwingOpacity: 0,
      enemyCount: 0,
      bossCount: 0,
    });
    if (!enabled) {
      inst.visible = false;
      stats.globalScale = mat.uniforms.uGlobalScale.value = 0;
      return;
    }
    stats.globalScale = mat.uniforms.uGlobalScale.value = clamp(intensity, 0, 1.5);
    const sy = state?.plateauY || 0;
    updateArwing(arwing, state, sy, shadowsEnabled);
    for (const pool of arenas?.enemyPoolList || []) {
      for (let i = 0; i < pool.activeCount && inst.count < MAX_SLOTS; i++)
        pushEnemy(pool.slots[pool.activeIndices[i]], sy);
    }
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
  return { mesh: inst, compileTargets: [inst], update, getStats: () => ({ ...stats }) };
}
