import * as THREE from 'three';
import { clamp } from '../core/math.js';

const POOL_SIZE = 3;
const LOOP_COUNT = 3;
const FLASH_DUR = 0.28;
const TOTAL_DUR = 0.78;
const LOOP_STAGGER = 0.065;
const LOOP_DUR = 0.62;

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

const AURA_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const AURA_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uOpacity;
  uniform vec3 uColor;
  varying vec2 vUv;
  void main() {
    float ang = vUv.x * 6.2831853;
    float arcA = 0.55 + 0.45 * sin(ang * 3.0 - uTime * 14.0);
    float arcB = 0.6 + 0.4 * sin(ang * 7.0 + uTime * 9.0);
    float band = 0.52 + 0.48 * arcA * arcB;
    float a = clamp(band * uOpacity, 0.0, 1.0);
    if (a < 0.008) discard;
    gl_FragColor = vec4(uColor * a, a);
  }
`;

function createAuraMaterial(key) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uOpacity: { value: 0 },
      uColor: { value: new THREE.Color(1, 1, 1) },
    },
    vertexShader: AURA_VERT,
    fragmentShader: AURA_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  mat.customProgramCacheKey = () => key;
  return mat;
}

function createVfxSlot(flashGeo, loopGeo, rootGroup, slotIdx) {
  const group = new THREE.Group();
  group.visible = false;

  const flashMat = createAuraMaterial(`gring-flash-v1-${slotIdx}`);
  const flashMesh = new THREE.Mesh(flashGeo, flashMat);
  group.add(flashMesh);

  const loops = [];
  for (let i = 0; i < LOOP_COUNT; i++) {
    const mat = createAuraMaterial(`gring-loop-v1-${slotIdx}-${i}`);
    const mesh = new THREE.Mesh(loopGeo, mat);
    group.add(mesh);
    loops.push({
      mesh,
      mat,
      delay: i * LOOP_STAGGER,
      tiltX: (i - 1) * 0.52,
      tiltY: (i === 1 ? -1 : 1) * 0.44,
      zBias: (i - 1) * 0.85,
      spinDir: i % 2 === 0 ? 1 : -1,
    });
  }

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

function updateSlotFlash(slot, age) {
  if (age >= FLASH_DUR) {
    slot.flashMesh.visible = false;
    return;
  }
  const u = age / FLASH_DUR;
  const inv = 1 - u;
  const flicker = 0.72 + 0.28 * Math.sin(age * 68.0);
  slot.flashMesh.visible = true;
  slot.flashMesh.position.copy(slot.origin);
  slot.flashMesh.scale.setScalar(1.0 + u * 0.55);
  slot.flashMesh.rotation.z = age * 15.0;
  slot.flashMat.uniforms.uTime.value = age;
  slot.flashMat.uniforms.uOpacity.value = inv * inv * flicker;
}

function updateSlotLoops(slot, age, targetPos) {
  for (let i = 0; i < slot.loops.length; i++) {
    const lp = slot.loops[i];
    const localAge = age - lp.delay;
    if (localAge < 0 || localAge >= LOOP_DUR) {
      lp.mesh.visible = false;
      continue;
    }
    const u = localAge / LOOP_DUR;
    const inv = 1 - u;
    const chase = 1 - inv * inv * inv;
    const fadeIn = clamp(u / 0.14, 0, 1);
    const fadeOut = clamp(inv / 0.22, 0, 1);

    lp.mesh.visible = true;
    lp.mesh.position.lerpVectors(slot.origin, targetPos, chase);
    lp.mesh.position.z += lp.zBias * (1 - u * 0.65);

    const scale = 1.32 - 0.96 * Math.pow(u, 0.82);
    lp.mesh.scale.setScalar(Math.max(0.28, scale));
    lp.mesh.rotation.set(
      lp.tiltX * Math.sin(u * Math.PI * 1.4),
      lp.tiltY * Math.cos(u * Math.PI * 1.2),
      localAge * (7.5 + 9.0 * u) * lp.spinDir
    );
    lp.mat.uniforms.uTime.value = age;
    lp.mat.uniforms.uOpacity.value = fadeIn * fadeOut * (0.78 + 0.22 * Math.sin(age * 46.0 + i * 2.1));
  }
}

function evalInfusionEnvelope(age) {
  if (age < 0.22 || age > TOTAL_DUR) return 0;
  const u = (age - 0.22) / (TOTAL_DUR - 0.22);
  return Math.sin(u * Math.PI) * Math.pow(1 - u * 0.35, 0.6);
}

/**
 * Zero-allocation pre-allocated magnetic capture & energy infusion VFX for G-Rings.
 * Plays an HDR bloom flash at pickup, then sends 3 magnetic aura loops chasing and
 * tightening around the live target position (Arwing), outputting an energy-infusion
 * pulse for the ship shroud shader.
 */
export function createRingCollectVfx(parentGroup) {
  const rootGroup = new THREE.Group();
  rootGroup.name = 'gring-collect-vfx';
  parentGroup?.add(rootGroup);

  const flashGeo = new THREE.TorusGeometry(3.25, 0.26, 10, 32);
  const loopGeo = new THREE.TorusGeometry(2.9, 0.12, 8, 28);

  const slots = [];
  for (let i = 0; i < POOL_SIZE; i++) {
    slots.push(createVfxSlot(flashGeo, loopGeo, rootGroup, i));
  }
  let nextSlot = 0;

  const infusion = {
    alpha: 0,
    progress: 0,
    innerR: 0,
    innerG: 0,
    innerB: 0,
    outerR: 0,
    outerG: 0,
    outerB: 0,
  };

  function trigger(x, y, z, isUpgrade = false, repairedCount = 0) {
    const slot = slots[nextSlot];
    nextSlot = (nextSlot + 1) % POOL_SIZE;

    slot.active = true;
    slot.age = 0;
    slot.isUpgrade = Boolean(isUpgrade);
    slot.repairedCount = repairedCount | 0;
    slot.origin.set(x, y, z);
    slot.group.visible = true;

    const pal = slot.isUpgrade ? PALETTE.cyan : PALETTE.gold;
    slot.flashMat.uniforms.uColor.value.setRGB(pal.flash[0], pal.flash[1], pal.flash[2]);
    for (let i = 0; i < slot.loops.length; i++) {
      const lp = slot.loops[i];
      const useRepairTint = !slot.isUpgrade && slot.repairedCount > 0 && i === 2;
      const rgb = useRepairTint ? PALETTE.repair.loopInner : i === 0 ? pal.loopOuter : pal.loopInner;
      lp.mat.uniforms.uColor.value.setRGB(rgb[0], rgb[1], rgb[2]);
    }
  }

  function clear() {
    for (let i = 0; i < slots.length; i++) {
      slots[i].active = false;
      slots[i].age = 0;
      slots[i].group.visible = false;
    }
    infusion.alpha = 0;
  }

  function update(dt, targetPos) {
    infusion.alpha = 0;
    infusion.progress = 0;
    let bestEnv = 0;
    let bestSlot = null;

    for (let i = 0; i < slots.length; i++) {
      const slot = slots[i];
      if (!slot.active) continue;
      slot.age += dt;
      if (slot.age >= TOTAL_DUR) {
        slot.active = false;
        slot.group.visible = false;
        continue;
      }
      updateSlotFlash(slot, slot.age);
      updateSlotLoops(slot, slot.age, targetPos || slot.origin);

      const env = evalInfusionEnvelope(slot.age);
      if (env > bestEnv) {
        bestEnv = env;
        bestSlot = slot;
      }
    }

    if (bestSlot && bestEnv > 0.005) {
      const pal = bestSlot.isUpgrade ? PALETTE.cyan : bestSlot.repairedCount > 0 ? PALETTE.repair : PALETTE.gold;
      infusion.alpha = bestEnv;
      infusion.progress = clamp((bestSlot.age - 0.22) / (TOTAL_DUR - 0.22), 0, 1);
      infusion.innerR = pal.shroudInner[0];
      infusion.innerG = pal.shroudInner[1];
      infusion.innerB = pal.shroudInner[2];
      infusion.outerR = pal.shroudOuter[0];
      infusion.outerG = pal.shroudOuter[1];
      infusion.outerB = pal.shroudOuter[2];
    }
    return infusion;
  }

  function dispose() {
    clear();
    parentGroup?.remove(rootGroup);
    flashGeo.dispose();
    loopGeo.dispose();
    for (let i = 0; i < slots.length; i++) {
      slots[i].flashMat.dispose();
      for (let j = 0; j < slots[i].loops.length; j++) slots[i].loops[j].mat.dispose();
    }
  }

  return {
    rootGroup,
    slots,
    trigger,
    clear,
    update,
    dispose,
  };
}
