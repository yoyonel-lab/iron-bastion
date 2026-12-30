// @ts-check
/**
 * Runtime water surface VFX controller: player wingtip V-wakes & spray, enemy horizontal wakes,
 * pooled ballistic mist puffs, and splash columns/rings with zero per-frame allocations in hot loops.
 *
 * @module graphics/waterVfx
 */

import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { getStateCaps } from '../core/gameFsm.js';
import { evalWaterYAtZ, resolveAltitudeFrame } from '../core/altitudeContract.js';
import { computeWakeSpeedProfile, getWaterSurfaceFactor } from '../core/waterSurface.js';
import { ARWING_ANCHORS, ARWING_SCALE } from '../core/worldSpecs.js';
import { ACTIVE_VFX } from '../core/vfxBuiltin.js';
import {
  MAX_MIST_SLOTS,
  MAX_SPLASH_SLOTS,
  MAX_ENEMY_WAKES,
  ENEMY_WAKE_SPECS,
  uploadInstancedMeta,
  createWaterVfxMeshes,
} from './waterVfxMeshes.js';

const W = ACTIVE_VFX.w;
const set4 = (a, i, x, y, z, w) => {
  const o = i * 4;
  a[o] = x;
  a[o + 1] = y;
  a[o + 2] = z;
  a[o + 3] = w;
};
const smoothProx = (alt, maxA = W[0], peakA = W[1]) => {
  const t = clamp((maxA - alt) / Math.max(0.01, maxA - peakA), 0, 1);
  return t * t * (3 - 2 * t);
};
const evalTipInt = (activeOk, tip, alt, renderScrollZ, level, jungleMix, intensity) =>
  activeOk
    ? clamp(
        smoothProx(alt) * getWaterSurfaceFactor(tip.x, tip.z - renderScrollZ, level, jungleMix) * intensity,
        0,
        1
      )
    : 0;

const _qShip = /* @__PURE__ */ new THREE.Quaternion();
const _tipL = /* @__PURE__ */ new THREE.Vector3();
const _tipR = /* @__PURE__ */ new THREE.Vector3();
const _dummyMat = /* @__PURE__ */ new THREE.Matrix4();
const _posVec = /* @__PURE__ */ new THREE.Vector3();
const _scaleVec = /* @__PURE__ */ new THREE.Vector3();
const _scaleOne = /* @__PURE__ */ new THREE.Vector3(1, 1, 1);
const _identQuat = /* @__PURE__ */ new THREE.Quaternion();
const _yawQuat = /* @__PURE__ */ new THREE.Quaternion();
const _upAxis = /* @__PURE__ */ new THREE.Vector3(0, 1, 0);

/**
 * Computes the world-space wingtip anchor of `arwing`, falling back to inner kink or core stub when sheared.
 * @param {any} arwing - Arwing rig with `shipRoot`, `attitudePivot`, and `rollSpinPivot`.
 * @param {Record<string, any> | null} parts - Ship damage parts map.
 * @param {-1 | 1} side - Wing side (`-1` = left, `1` = right).
 * @param {THREE.Vector3} out - Output vector mutated in place.
 * @returns {THREE.Vector3} Mutated `out` vector.
 */
export function computeWingTipWorld(arwing, parts, side, out) {
  const s = side < 0 ? 'l' : 'r';
  const a = parts?.[`wing_inner_${s}`]?.detached
    ? ARWING_ANCHORS.coreStub
    : parts?.[`wing_tip_${s}`]?.detached
      ? ARWING_ANCHORS.wingInnerKink
      : ARWING_ANCHORS.wingTip;
  out.set(side * a[0], a[1], a[2]);
  _qShip.copy(arwing.attitudePivot.quaternion).multiply(arwing.rollSpinPivot.quaternion);
  return out.multiplyScalar(ARWING_SCALE).applyQuaternion(_qShip).add(arwing.shipRoot.position);
}

/**
 * Creates the pooled water VFX system managing Arwing V-wakes, enemy wakes, mist puffs, and splash columns/rings.
 *
 * @param {THREE.Scene} scene - Target Three.js scene.
 * @param {import('../core/types.js').TextureRegistry} textures - Texture registry providing `oceanFoamMap` / `oceanNormalMap`.
 * @param {import('../core/types.js').Settings | null} [settings=null] - Active user settings for quality scaling.
 * @returns {{
 *   wakeMesh: THREE.Mesh,
 *   enemyWakeInst: THREE.InstancedMesh,
 *   mistInst: THREE.InstancedMesh,
 *   splashColInst: THREE.InstancedMesh,
 *   splashRingInst: THREE.InstancedMesh,
 *   compileTargets: THREE.Object3D[],
 *   update: (args: { dt?: number, state: any, altitudeFrame?: import('../core/altitudeContract.js').AltitudeFrame | null, arwing: any, arenas?: any, renderScrollZ?: number }) => void,
 *   spawnMistPuff: (opts: { x: number, y: number, z: number, vx: number, vy: number, vz: number, scale0?: number, scale1?: number, life?: number, alphaMax?: number, gravity?: number, tint?: number }) => void,
 *   spawnSplash: (x: number, y: number, z: number, widthScale?: number, heightScale?: number, biomeMix?: number, scrollZ0?: number) => void,
 *   reset: () => void,
 *   getStats: () => Record<string, any>,
 * }} Water VFX controller.
 */
export function createWaterVfx(scene, textures, settings = null) {
  const foamTex = textures?.oceanFoamMap || textures?.oceanNormalMap || null;
  const { wakeMesh, wakeUniforms, enemyWake, mist, splashCol, splashRing } = createWaterVfxMeshes(scene, foamTex);

  const mistSlots = Array.from({ length: MAX_MIST_SLOTS }, () => ({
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
  }));
  const splashSlots = Array.from({ length: MAX_SPLASH_SLOTS }, () => ({
    active: false,
    x: 0,
    y: 0,
    z0: 0,
    z: 0,
    scrollZ0: 0,
    widthScale: 1,
    heightScale: 1,
    age: 0,
    colLife: 0.85,
    ringLife: 1.25,
    seed: 0,
    biome: 0,
  }));
  let mistCursor = 0;
  let splashCursor = 0;
  let emitAccumL = 0;
  let emitAccumR = 0;
  let enemySprayAccum = 0;
  let lastLevel = -1;
  let lastScrollZ = 0;
  let prng = 0x9e3779b9;
  const stats = {
    intensityL: 0,
    intensityR: 0,
    speedRatio: 0,
    wakeWidthMul: 0,
    wakeHeightMul: 0,
    altL: 99,
    altR: 99,
    tipL: [0, 0, 0],
    tipR: [0, 0, 0],
    wakeVisible: false,
    enemyWakeActive: 0,
    mistActive: 0,
    splashActive: 0,
    splashTotal: 0,
  };
  const _enemyWakeCtx = {
    count: 0,
    sprayCap: 2,
    sprayEmitted: 0,
    waterY: 0,
    relSpeedZ: 34,
    renderScrollZ: 0,
    level: 1,
    biomeMix: 0,
    jungleMix: 0,
    simDt: 0,
  };

  const isLowPreset = () => settings?.preset === 'MOBILE' || settings?.preset === 'PERFORMANCE';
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

  function spawnSplash(
    x,
    y,
    z,
    widthScale = 1.5,
    heightScale = widthScale * 1.4,
    biomeMix = 0,
    scrollZ0 = lastScrollZ
  ) {
    const wSc = clamp(widthScale || 1.5, 0.35, 18.0);
    const hSc = clamp(heightScale || wSc * 1.4, 0.65, 26.0);
    const s = splashSlots[splashCursor];
    splashCursor = (splashCursor + 1) % MAX_SPLASH_SLOTS;
    s.active = true;
    s.x = x;
    s.y = y;
    s.z0 = s.z = z;
    s.scrollZ0 = Number.isFinite(scrollZ0) ? scrollZ0 : lastScrollZ;
    s.widthScale = wSc;
    s.heightScale = hSc;
    s.age = 0;
    s.colLife = clamp(W[4] + Math.sqrt(hSc) * 0.14, 0.25, 2.5);
    s.ringLife = clamp(W[5] + Math.sqrt(wSc) * 0.2, 0.35, 3.0);
    s.seed = nextRand();
    s.biome = biomeMix;
    stats.splashTotal++;
    const droplets = isLowPreset() ? 3 : clamp(Math.round(3 + Math.sqrt(wSc) * 1.6), 3, 7);
    for (let i = 0; i < droplets; i++) {
      const ang = (i / droplets) * Math.PI * 2 + nextRand() * 0.72;
      const radSpd = (0.42 + nextRand() * 0.68) * wSc;
      spawnMistPuff({
        x: x + Math.cos(ang) * 0.22 * wSc,
        y: y + 0.12 + nextRand() * 0.24 * hSc,
        z: z + Math.sin(ang) * 0.22 * wSc,
        vx: Math.cos(ang) * radSpd,
        vy: (2.0 + nextRand() * 1.9) * Math.sqrt(hSc),
        vz: Math.sin(ang) * radSpd,
        scale0: (0.28 + nextRand() * 0.18) * wSc,
        scale1: (0.64 + nextRand() * 0.36) * wSc,
        life: clamp(0.22 + Math.sqrt(hSc) * 0.07, 0.22, 0.52),
        alphaMax: Math.min(1, W[7] * 0.5675),
        gravity: W[6],
        tint: biomeMix,
      });
    }
  }

  const resetMeshes = [mist, splashCol, splashRing, enemyWake];
  function reset() {
    for (let i = 0; i < MAX_MIST_SLOTS; i++) mistSlots[i].active = false;
    for (let i = 0; i < MAX_SPLASH_SLOTS; i++) splashSlots[i].active = false;
    for (let i = 0; i < resetMeshes.length; i++) uploadInstancedMeta(resetMeshes[i], 0);
    wakeMesh.visible = stats.wakeVisible = false;
    wakeUniforms.uIntensityL.value = wakeUniforms.uIntensityR.value = 0;
    emitAccumL = emitAccumR = enemySprayAccum = mistCursor = splashCursor = lastScrollZ = 0;
    prng = 0x9e3779b9;
    lastLevel = -1;
    stats.intensityL =
      stats.intensityR =
      stats.enemyWakeActive =
      stats.mistActive =
      stats.splashActive =
      stats.splashTotal =
        0;
  }

  function emitWingSpray(side, tip, intensity, waterY, forwardSpeed, speedProf, biomeMix, dt) {
    if (intensity <= 0.04 || speedProf.intensity <= 0.02 || dt <= 0) return 0;
    let accum =
      (side < 0 ? emitAccumL : emitAccumR) +
      (isLowPreset() ? 30 : 52) * intensity * (0.65 + 0.35 * speedProf.intensity) * dt;
    for (let emitted = 0; accum >= 1 && emitted < 4; emitted++) {
      accum -= 1;
      const sz = clamp(0.62 + 0.38 * speedProf.widthMul, 0.55, 1.35);
      spawnMistPuff({
        x: tip.x + side * (0.4 + nextRand() * 1.1) * speedProf.widthMul,
        y: waterY + 0.4 + nextRand() * 0.45 * speedProf.heightMul,
        z: tip.z - 2.1 + nextRand() * 2.4,
        vx: side * (8.2 + nextRand() * 9.5) * speedProf.widthMul,
        vy: (3.4 + nextRand() * 4.2) * (0.48 + intensity * 0.65) * speedProf.heightMul,
        vz: clamp(forwardSpeed * 0.34, 8, 42) + nextRand() * 8 * speedProf.lengthMul,
        scale0: (1.55 + nextRand() * 0.65) * sz,
        scale1: (4.4 + nextRand() * 2.2) * (0.68 + intensity * 0.42) * sz,
        life: 0.44 + nextRand() * 0.24,
        alphaMax: (0.58 + intensity * 0.32) * (0.86 + nextRand() * 0.18),
        gravity: 6.4,
        tint: biomeMix,
      });
    }
    return accum;
  }

  function stepMistPool(dt, frame) {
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
        const mWy = evalWaterYAtZ(frame, s.z);
        s.vy -= s.gravity * dt;
        s.x += s.vx * dt;
        s.y = Math.max(mWy + 0.12, s.y + s.vy * dt);
        s.z += s.vz * dt;
        s.rot += s.rotVel * dt;
      }
      const u = clamp(s.age / s.life, 0, 1);
      const sc = s.scale0 + (s.scale1 - s.scale0) * Math.pow(u, 0.72);
      _dummyMat.compose(_posVec.set(s.x, s.y, s.z), _identQuat, _scaleVec.set(sc, sc * 0.88, 1));
      mist.inst.setMatrixAt(count, _dummyMat);
      set4(mist.arr, count++, s.alphaMax * clamp(u / 0.14, 0, 1) * (1 - u * u), s.rot, s.seed, s.tint);
    }
    stats.mistActive = count;
    uploadInstancedMeta(mist, count);
  }

  function stepSplashPool(dt, renderScrollZ) {
    let colCount = 0;
    let ringCount = 0;
    let activeTotal = 0;
    for (let i = 0; i < MAX_SPLASH_SLOTS; i++) {
      const s = splashSlots[i];
      if (!s.active) continue;
      if (dt > 0) s.age += dt;
      s.z = s.z0 + (renderScrollZ - s.scrollZ0);
      if (s.age >= s.ringLife || s.z > 28) {
        s.active = false;
        continue;
      }
      activeTotal++;
      _dummyMat.compose(_posVec.set(s.x, s.y, s.z), _identQuat, _scaleOne);
      if (s.age < s.colLife) {
        splashCol.inst.setMatrixAt(colCount, _dummyMat);
        set4(splashCol.arr, colCount, clamp(s.age / s.colLife, 0, 1), s.widthScale, s.heightScale, s.seed);
        splashCol.biomeArr[colCount++] = s.biome;
      }
      splashRing.inst.setMatrixAt(ringCount, _dummyMat);
      set4(splashRing.arr, ringCount++, clamp(s.age / s.ringLife, 0, 1), s.widthScale, s.seed, s.biome);
    }
    stats.splashActive = activeTotal;
    uploadInstancedMeta(splashCol, colCount);
    uploadInstancedMeta(splashRing, ringCount);
  }

  function maybeEmitEnemySpray(p, halfSpan, intensity, spec, ctx, entityWaterY) {
    if (ctx.simDt <= 0 || intensity <= 0.22 || p.z <= -125 || ctx.sprayEmitted >= ctx.sprayCap) return;
    enemySprayAccum += spec.spray * intensity * ctx.simDt;
    if (enemySprayAccum < 1) return;
    enemySprayAccum -= 1;
    ctx.sprayEmitted++;
    const side = nextRand() < 0.5 ? -1 : 1;
    const mSc = clamp(halfSpan * 0.48, 0.65, 1.65);
    spawnMistPuff({
      x: p.x + side * (halfSpan * 0.68 + nextRand() * 0.45),
      y: entityWaterY + 0.16 + nextRand() * 0.22,
      z: p.z + halfSpan * 0.55 + nextRand() * 1.4,
      vx: side * (3.2 + nextRand() * 4.0) * (0.7 + intensity * 0.4),
      vy: (1.6 + nextRand() * 1.8) * (0.55 + intensity * 0.5),
      vz: clamp(ctx.relSpeedZ * 0.44, 10, 26) + nextRand() * 5,
      scale0: (0.68 + nextRand() * 0.34) * mSc,
      scale1: (1.65 + nextRand() * 0.85) * mSc,
      life: 0.28 + nextRand() * 0.16,
      alphaMax: (0.34 + intensity * 0.2) * (0.85 + nextRand() * 0.15),
      gravity: 13.5,
      tint: ctx.biomeMix,
    });
  }

  function processEnemyWakeSlot(e, ctx) {
    if (e.dying || !e.mesh?.visible) return;
    const spec =
      ENEMY_WAKE_SPECS[e.kind === 'wasp' ? (e.variant % 2 === 1 ? 'wasp_macaw' : 'wasp_toucan') : e.kind];
    if (!spec) return;
    const p = e.mesh.position;
    if (p.z < -195 || p.z > 20) return;
    const entityWaterY = ctx.altitudeFrame ? evalWaterYAtZ(ctx.altitudeFrame, p.z) : ctx.waterY;
    const alt = Math.max(0, p.y - entityWaterY);
    const prox = spec.surface ? clamp((3.2 - alt) / 2.2, 0, 1) : alt >= 6.5 ? 0 : smoothProx(alt, 6.5, 1.4) * 0.88;
    if (prox <= 0.03) return;
    const zW = p.z - ctx.renderScrollZ;
    const overC = getWaterSurfaceFactor(p.x, zW, ctx.level, ctx.jungleMix);
    const overT = ctx.level === 3 ? getWaterSurfaceFactor(p.x, zW + 6, ctx.level, ctx.jungleMix) : 1;
    const intensity = clamp(prox * Math.min(overC, overT), 0, 1);
    if (intensity <= 0.03) return;
    const sc = e.baseScale || 1;
    const halfSpan = spec.halfSpan * sc;
    const vx = e.prevPos && e.currPos ? (e.currPos.x - e.prevPos.x) * 60 : 0;
    _yawQuat.setFromAxisAngle(_upAxis, clamp(-Math.atan2(vx, ctx.relSpeedZ), -0.42, 0.42));
    _dummyMat.compose(_posVec.set(p.x, entityWaterY, p.z), _yawQuat, _scaleOne);
    enemyWake.inst.setMatrixAt(ctx.count, _dummyMat);
    set4(enemyWake.arr, ctx.count++, intensity, halfSpan, spec.length * (0.82 + 0.18 * sc), ctx.biomeMix);
    maybeEmitEnemySpray(p, halfSpan, intensity, spec, ctx, entityWaterY);
  }

  function stepEnemyWakes(arenas, state, frame, waterY, forwardSpeed, renderScrollZ, simDt) {
    const pools = arenas?.enemyPoolList;
    if (!pools?.length) {
      stats.enemyWakeActive = 0;
      return uploadInstancedMeta(enemyWake, 0);
    }
    const ctx = _enemyWakeCtx;
    ctx.count = ctx.sprayEmitted = 0;
    ctx.sprayCap = isLowPreset() ? 1 : 2;
    ctx.waterY = waterY;
    ctx.altitudeFrame = frame;
    ctx.relSpeedZ = Math.max(18, forwardSpeed > 4 ? forwardSpeed - 34 : 32);
    ctx.renderScrollZ = renderScrollZ;
    ctx.level = state.level || 1;
    ctx.biomeMix = state.biomeMix || 0;
    ctx.jungleMix = state.jungleMix || 0;
    ctx.simDt = simDt;
    for (let pi = 0; pi < pools.length && ctx.count < MAX_ENEMY_WAKES; pi++) {
      const pool = pools[pi];
      for (let i = 0; i < pool.activeCount && ctx.count < MAX_ENEMY_WAKES; i++) {
        processEnemyWakeSlot(pool.slots[pool.activeIndices[i]], ctx);
      }
    }
    enemySprayAccum = ctx.count === 0 ? 0 : Math.min(enemySprayAccum, 2);
    stats.enemyWakeActive = ctx.count;
    uploadInstancedMeta(enemyWake, ctx.count);
  }

  const r3 = (v) => Math.round(v * 1000) / 1000;
  const r2 = (v) => Math.round(v * 100) / 100;
  const setTip = (d, v) => ((d[0] = r2(v.x)), (d[1] = r2(v.y)), (d[2] = r2(v.z)));

  function update({ dt = 0, state, altitudeFrame = null, arwing, arenas = null, renderScrollZ = 0 }) {
    if (!state || !arwing?.shipRoot) return;
    const caps = state.fsm
      ? getStateCaps(state.fsm.current)
      : { shipVisible: true, simFrozen: false, ended: false };
    const level = state.level || 1;
    if (lastLevel !== -1 && (level !== lastLevel || Math.abs(renderScrollZ - lastScrollZ) > W[3])) reset();
    lastLevel = level;
    lastScrollZ = renderScrollZ;
    const frame = resolveAltitudeFrame(altitudeFrame || state);
    const waterY = frame.waterFloorY ?? frame.renderFloorY;
    const simDt = caps.simFrozen ? 0 : Math.min(Math.max(dt, 0), 0.05);
    const activeOk = Boolean(caps.shipVisible && !caps.ended && arwing.shipRoot.visible);
    const forwardSpeed = caps.phase === 2 ? 0 : Math.max(0, state.worldSpeed ?? 72);
    const speedProf = computeWakeSpeedProfile(forwardSpeed);
    const parts = state.shipDamage?.parts || null;

    computeWingTipWorld(arwing, parts, -1, _tipL);
    computeWingTipWorld(arwing, parts, 1, _tipR);
    const wyL = evalWaterYAtZ(frame, _tipL.z);
    const wyR = evalWaterYAtZ(frame, _tipR.z);
    const altL = Math.max(0, _tipL.y - wyL);
    const altR = Math.max(0, _tipR.y - wyR);
    const jMix = state.jungleMix || 0;
    const intL = evalTipInt(activeOk, _tipL, altL, renderScrollZ, level, jMix, speedProf.intensity);
    const intR = evalTipInt(activeOk, _tipR, altR, renderScrollZ, level, jMix, speedProf.intensity);

    wakeUniforms.uOriginL.value.set(_tipL.x, wyL, _tipL.z);
    wakeUniforms.uOriginR.value.set(_tipR.x, wyR, _tipR.z);
    wakeUniforms.uIntensityL.value = intL;
    wakeUniforms.uIntensityR.value = intR;
    wakeUniforms.uSpeedWidth.value = speedProf.widthMul;
    wakeUniforms.uSpeedHeight.value = speedProf.heightMul;
    wakeUniforms.uSpeedLength.value = speedProf.lengthMul;
    wakeMesh.visible = intL > W[2] || intR > W[2];
    if (simDt > 0 && activeOk) {
      const bMix = state.biomeMix || 0;
      emitAccumL = emitWingSpray(-1, _tipL, intL, wyL, forwardSpeed, speedProf, bMix, simDt);
      emitAccumR = emitWingSpray(1, _tipR, intR, wyR, forwardSpeed, speedProf, bMix, simDt);
    }
    stepEnemyWakes(arenas, state, frame, waterY, forwardSpeed, renderScrollZ, simDt);
    stepSplashPool(simDt, renderScrollZ);
    stepMistPool(simDt, frame);

    stats.intensityL = r3(intL);
    stats.intensityR = r3(intR);
    stats.speedRatio = r3(speedProf.ratio);
    stats.wakeWidthMul = r3(speedProf.widthMul);
    stats.wakeHeightMul = r3(speedProf.heightMul);
    stats.altL = r2(altL);
    stats.altR = r2(altR);
    stats.wakeVisible = wakeMesh.visible;
    setTip(stats.tipL, _tipL);
    setTip(stats.tipR, _tipR);
  }

  return {
    wakeMesh,
    enemyWakeInst: enemyWake.inst,
    mistInst: mist.inst,
    splashColInst: splashCol.inst,
    splashRingInst: splashRing.inst,
    compileTargets: [wakeMesh, enemyWake.inst, mist.inst, splashCol.inst, splashRing.inst],
    update,
    spawnMistPuff,
    spawnSplash,
    reset,
    getStats: () => ({ ...stats, tipL: [...stats.tipL], tipR: [...stats.tipR] }),
  };
}
