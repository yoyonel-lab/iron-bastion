// @ts-check
import * as THREE from 'three';
import { clamp } from '../core/math.js';

const POOL_SIZE = 3;
const LOOP_COUNT = 3;
const FLASH_DUR = 0.28;
const TOTAL_DUR = 0.78;
const LOOP_STAGGER = 0.065;
const LOOP_DUR = 0.62;
const INFUSION_DELAY_S = 0.22;

/**
 * @typedef {Object} RingInfusionState
 * @property {number} alpha - Shroud envelope alpha in `[0, 1]`.
 * @property {number} progress - Normalized infusion progress in `[0, 1]`.
 * @property {number} innerR - Linear HDR inner core red component.
 * @property {number} innerG - Linear HDR inner core green component.
 * @property {number} innerB - Linear HDR inner core blue component.
 * @property {number} outerR - Linear HDR outer shroud red component.
 * @property {number} outerG - Linear HDR outer shroud green component.
 * @property {number} outerB - Linear HDR outer shroud blue component.
 */

const PALETTE = Object.freeze({
  gold: Object.freeze({
    flash: [3.6, 2.35, 0.35],
    loopOuter: [2.6, 1.65, 0.22],
    loopInner: [3.4, 2.45, 0.55],
    shroudInner: [1.35, 1.02, 0.32],
    shroudOuter: [0.95, 0.62, 0.12],
  }),
  cyan: Object.freeze({
    flash: [0.45, 2.75, 3.85],
    loopOuter: [0.25, 1.75, 2.95],
    loopInner: [0.75, 2.65, 3.65],
    shroudInner: [0.55, 1.25, 1.55],
    shroudOuter: [0.18, 0.75, 1.35],
  }),
  repair: Object.freeze({
    loopInner: [0.42, 2.65, 1.25],
    shroudInner: [0.58, 1.38, 0.85],
    shroudOuter: [0.22, 0.92, 0.48],
  }),
});

const AURA_VERT = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`;
const AURA_FRAG = `uniform float uTime,uOpacity;uniform vec3 uColor;varying vec2 vUv;
void main(){float ang=vUv.x*6.2831853,a=clamp((0.52+0.48*(0.55+0.45*sin(ang*3.0-uTime*14.0))*(0.6+0.4*sin(ang*7.0+uTime*9.0)))*uOpacity,0.0,1.0);if(a<0.008)discard;gl_FragColor=vec4(uColor*a,a);}`;

function createAuraMaterial() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uOpacity: { value: 0 }, uColor: { value: new THREE.Color(1, 1, 1) } },
    vertexShader: AURA_VERT,
    fragmentShader: AURA_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => 'gring-aura-v1';
  return mat;
}

function createVfxSlot(flashGeo, loopGeo, rootGroup) {
  const group = new THREE.Group();
  group.visible = false;
  const flashMat = createAuraMaterial();
  const flashMesh = new THREE.Mesh(flashGeo, flashMat);
  flashMesh.renderOrder = 11; // Additive energy FX slot: strictly above waterfalls(-3..-1), waterVfx(3..5), pyro_cloud(10)
  group.add(flashMesh);
  const loops = Array.from({ length: LOOP_COUNT }, (_, i) => {
    const mat = createAuraMaterial();
    const mesh = new THREE.Mesh(loopGeo, mat);
    mesh.renderOrder = 11;
    group.add(mesh);
    return {
      mesh,
      mat,
      delay: i * LOOP_STAGGER,
      tiltX: (i - 1) * 0.52,
      tiltY: (i === 1 ? -1 : 1) * 0.44,
      zBias: (i - 1) * 0.85,
      spinDir: i % 2 === 0 ? 1 : -1,
    };
  });
  rootGroup.add(group);
  return {
    active: false,
    age: 0,
    isUpgrade: false,
    repairedCount: 0,
    origin: new THREE.Vector3(),
    group,
    flashMesh,
    flashMat,
    loops,
  };
}

function updateSlotVisuals(slot, age, targetPos) {
  if (age >= FLASH_DUR) slot.flashMesh.visible = false;
  else {
    const u = age / FLASH_DUR;
    const inv = 1 - u;
    slot.flashMesh.visible = true;
    slot.flashMesh.position.copy(slot.origin);
    slot.flashMesh.scale.setScalar(1.0 + u * 0.55);
    slot.flashMesh.rotation.z = age * 15.0;
    slot.flashMat.uniforms.uTime.value = age;
    slot.flashMat.uniforms.uOpacity.value = inv * inv * (0.72 + 0.28 * Math.sin(age * 68.0));
  }
  for (let i = 0; i < slot.loops.length; i++) {
    const lp = slot.loops[i];
    const localAge = age - lp.delay;
    if (localAge < 0 || localAge >= LOOP_DUR) {
      lp.mesh.visible = false;
      continue;
    }
    const u = localAge / LOOP_DUR;
    const inv = 1 - u;
    lp.mesh.visible = true;
    lp.mesh.position.lerpVectors(slot.origin, targetPos, 1 - inv * inv * inv);
    lp.mesh.position.z += lp.zBias * (1 - u * 0.65);
    lp.mesh.scale.setScalar(Math.max(0.28, 1.32 - 0.96 * Math.pow(u, 0.82)));
    lp.mesh.rotation.set(
      lp.tiltX * Math.sin(u * Math.PI * 1.4),
      lp.tiltY * Math.cos(u * Math.PI * 1.2),
      localAge * (7.5 + 9.0 * u) * lp.spinDir
    );
    lp.mat.uniforms.uTime.value = age;
    lp.mat.uniforms.uOpacity.value =
      clamp(u / 0.14, 0, 1) * clamp(inv / 0.22, 0, 1) * (0.78 + 0.22 * Math.sin(age * 46.0 + i * 2.1));
  }
}

function evalInfusionEnvelope(age) {
  if (age < INFUSION_DELAY_S || age > TOTAL_DUR) return 0;
  const u = (age - INFUSION_DELAY_S) / (TOTAL_DUR - INFUSION_DELAY_S);
  return Math.sin(u * Math.PI) * Math.pow(1 - u * 0.35, 0.6);
}

/**
 * Creates a pooled 3-slot additive G-Ring collection VFX system (`renderOrder = 11`, zero per-frame allocations).
 * Each slot animates an expanding flash torus and 3 staggered energy loops that converge onto the ship,
 * returning a reusable `RingInfusionState` object from `update()`.
 * @param {THREE.Object3D | null | undefined} parentGroup - Scene group receiving `gring-collect-vfx`.
 * @returns {{
 *   rootGroup: THREE.Group,
 *   slots: Array<any>,
 *   trigger: (x: number, y: number, z: number, isUpgrade?: boolean, repairedCount?: number) => void,
 *   clear: () => void,
 *   update: (dt: number, targetPos?: THREE.Vector3 | null) => RingInfusionState,
 *   dispose: () => void,
 * }}
 */
export function createRingCollectVfx(parentGroup) {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'gring-collect-vfx';
  parentGroup?.add(rootGroup);
  const flashGeo = new THREE.TorusGeometry(3.25, 0.26, 10, 32);
  const loopGeo = new THREE.TorusGeometry(2.9, 0.12, 8, 28);
  const slots = Array.from({ length: POOL_SIZE }, () => createVfxSlot(flashGeo, loopGeo, rootGroup));
  let nextSlot = 0;
  const infusion = { alpha: 0, progress: 0, innerR: 0, innerG: 0, innerB: 0, outerR: 0, outerG: 0, outerB: 0 };

  function trigger(x, y, z, isUpgrade = false, repairedCount = 0) {
    const slot = slots[nextSlot];
    nextSlot = (nextSlot + 1) % POOL_SIZE;
    slot.active = slot.group.visible = true;
    slot.age = 0;
    slot.isUpgrade = Boolean(isUpgrade);
    slot.repairedCount = repairedCount | 0;
    slot.origin.set(x, y, z);
    const pal = slot.isUpgrade ? PALETTE.cyan : PALETTE.gold;
    slot.flashMat.uniforms.uColor.value.setRGB(...pal.flash);
    for (let i = 0; i < slot.loops.length; i++) {
      const rgb =
        !slot.isUpgrade && slot.repairedCount > 0 && i === 2
          ? PALETTE.repair.loopInner
          : i === 0
            ? pal.loopOuter
            : pal.loopInner;
      slot.loops[i].mat.uniforms.uColor.value.setRGB(...rgb);
    }
  }

  function clear() {
    for (const s of slots) {
      s.active = s.group.visible = false;
      s.age = 0;
    }
    infusion.alpha = 0;
  }

  function update(dt, targetPos) {
    infusion.alpha = infusion.progress = 0;
    let bestEnv = 0;
    let bestSlot = null;
    for (const slot of slots) {
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= TOTAL_DUR) {
        slot.active = slot.group.visible = false;
        continue;
      }
      updateSlotVisuals(slot, slot.age, targetPos || slot.origin);
      const env = evalInfusionEnvelope(slot.age);
      if (env > bestEnv) {
        bestEnv = env;
        bestSlot = slot;
      }
    }
    if (bestSlot && bestEnv > 0.005) {
      const pal = bestSlot.isUpgrade ? PALETTE.cyan : bestSlot.repairedCount > 0 ? PALETTE.repair : PALETTE.gold;
      infusion.alpha = bestEnv;
      infusion.progress = clamp((bestSlot.age - INFUSION_DELAY_S) / (TOTAL_DUR - INFUSION_DELAY_S), 0, 1);
      [infusion.innerR, infusion.innerG, infusion.innerB] = pal.shroudInner;
      [infusion.outerR, infusion.outerG, infusion.outerB] = pal.shroudOuter;
    }
    return infusion;
  }

  function dispose() {
    clear();
    parentGroup?.remove(rootGroup);
    flashGeo.dispose();
    loopGeo.dispose();
    for (const s of slots) {
      s.flashMat.dispose();
      for (const lp of s.loops) lp.mat.dispose();
    }
  }

  return { rootGroup, slots, trigger, clear, update, dispose };
}
