// @ts-check
/**
 * Dev-only Blender Studio FX & Post-FX live patch + 5-effect Sandbox controller (`0 B` in prod `dist/`).
 * Strictly isolated from IBR2 replays (`timeScale` and sandbox meshes never mutate active replay state).
 * @module app/studioFxSandbox
 */
import * as THREE from 'three';
import {
  ACTIVE_VFX,
  BUILTIN_FACTION_ENERGY_SPEC,
  BUILTIN_POSTFX_PACK,
  BUILTIN_PYRO_PACK,
  BUILTIN_PYRO_SMOKE,
  BUILTIN_WATER_PACK,
  DEFAULT_POSTFX_PROFILE,
} from '../core/vfxBuiltin.js';
import { FACTION_ENERGY, HDR_COLOR_BINDINGS, hdrColor } from '../graphics/palette.js';
import { PALETTE_COLORS, SHARED_BLAST_WAVE_STATE } from '../graphics/pyroVfx.js';

const FXAA_MODE_TO_DEBUG = { on: 0, edge: 1, split: 2, off: 3 };
const PYRO_KEY_IDX = { kerosene: 0, nova_cyan: 1, boss_crimson: 2 };
const WATER_KEYS = [
  'maxWakeAltitudeM',
  'peakWakeAltitudeM',
  'minWakeIntensity',
  'scrollResetDeltaM',
  'splashColLifeBase',
  'splashRingLifeBase',
  'sprayGravity',
  'mistAlphaMax',
];
const DEFAULT_FACTION_ENERGY = Object.freeze(
  Object.fromEntries(
    BUILTIN_FACTION_ENERGY_SPEC.trim()
      .split(/\s+/)
      .map((e) => {
        const [k, v] = e.split(':');
        return [k, Object.freeze(v.split(',').map(Number))];
      })
  )
);

const _fwd = new THREE.Vector3();
const _focusPos = new THREE.Vector3();
const _beamOrigin = new THREE.Vector3();
const _beamTarget = new THREE.Vector3();

const copy3 = (dst, off, src) => {
  dst[off] = src[0];
  dst[off + 1] = src[1];
  dst[off + 2] = src[2];
};

function unpackPostfx(a) {
  return {
    exposure: a[0],
    bloom: {
      kawaseGain: a[1],
      kawaseThreshold: a[2],
      kawaseWideWeight: a[3],
      fastBloomMul: a[4],
      unrealRadius: a[5],
      unrealThreshold: a[6],
    },
    grading: {
      coolTint: [a[7], a[8], a[9]],
      warmTint: [a[10], a[11], a[12]],
      contrast: a[13],
      desaturate: a[14],
    },
    lens: { vignette: a[15], ca: a[16], grain: a[17] },
    sunFlare: {
      oceanTint: [a[18], a[19], a[20]],
      canyonTint: [a[21], a[22], a[23]],
      amazonTint: [a[24], a[25], a[26]],
      intensity: a[27],
    },
    warps: { rollStrength: a[28], rcsStrength: a[29], blastWaveStrength: a[30] },
  };
}

function isReplayActive(api) {
  const fsm = api?.getFsmState?.() ?? api?.state?.fsm?.current ?? null;
  if (fsm === 'ATTRACT') return true;
  const rSt = api?.getReplayStatus?.() ?? null;
  if (rSt && (rSt.active || rSt.seeking || rSt.mode === 'replay')) return true;
  const recSt = api?.replayRecorder?.getStatus?.() ?? null;
  return Boolean(recSt && (recSt.mode === 'replay' || recSt.seeking || recSt.fixedVisualStep));
}

function syncEnergyKey(k, rgb) {
  const cur = FACTION_ENERGY[k];
  if (!cur) return false;
  copy3(cur, 0, rgb);
  const bound = HDR_COLOR_BINDINGS.get(cur);
  if (bound) for (let i = 0; i < bound.length; i++) bound[i].setRGB(rgb[0], rgb[1], rgb[2]);
  return true;
}

function syncPostfxUniforms(api, syncSettings) {
  const p = ACTIVE_VFX.p;
  if (syncSettings && api?.settings) {
    api.settings.exposure = p[0];
    api.settings.ca = p[16];
    api.settings.grain = p[17];
  }
  const bloom = api?.postfx?.getBloomPass?.();
  const mode = api?.postfx?.getBloomMode?.();
  if (mode === 'kawase' && bloom) {
    bloom.threshold = p[2];
    if (bloom.upMat?.uniforms?.uWideWeight) bloom.upMat.uniforms.uWideWeight.value = p[3];
  } else if (mode === 'unreal' && bloom) {
    bloom.radius = p[5];
    bloom.threshold = p[6];
  }
  const u = api?.postfx?.getCinematicPass?.()?.uniforms;
  if (!u) return;
  if (syncSettings) {
    u.uExposure.value = p[0];
    u.uChromaticAberration.value = p[16];
    u.uGrainIntensity.value = p[17];
  }
  u.uVignette.value = p[15];
  u.uDesaturate.value = p[14];
  u.uGrLo.value.set(p[7], p[8], p[9], p[13]);
  u.uGrHi.value.set(p[10], p[11], p[12]);
  u.uWpG.value.set(p[28], p[29], p[30], p[27]);
  const str = api?.settings?.bloomStr ?? 0.64;
  if (mode === 'kawase') u.uKawaseBloomStr.value = str * p[1];
  else if (mode === 'fast') u.uFastBloom.value = str * p[4];
}

const POSTFX_SCALAR_MAP = [
  ['bloom', 'kawaseGain', 1],
  ['bloom', 'kawaseThreshold', 2],
  ['bloom', 'kawaseWideWeight', 3],
  ['bloom', 'fastBloomMul', 4],
  ['bloom', 'unrealRadius', 5],
  ['bloom', 'unrealThreshold', 6],
  ['grading', 'contrast', 13],
  ['grading', 'desaturate', 14],
  ['lens', 'vignette', 15],
  ['lens', 'ca', 16],
  ['lens', 'grain', 17],
  ['sunFlare', 'intensity', 27],
  ['warps', 'rollStrength', 28],
  ['warps', 'rcsStrength', 29],
  ['warps', 'blastWaveStrength', 30],
];

const POSTFX_VEC3_MAP = [
  ['grading', 'coolTint', 7],
  ['grading', 'warmTint', 10],
  ['sunFlare', 'oceanTint', 18],
  ['sunFlare', 'canyonTint', 21],
  ['sunFlare', 'amazonTint', 24],
];

function patchPostfxFlat(pf) {
  const p = ACTIVE_VFX.p;
  if (pf.exposure !== undefined) p[0] = pf.exposure;
  for (const [sec, key, idx] of POSTFX_SCALAR_MAP) {
    if (pf[sec]?.[key] !== undefined) p[idx] = pf[sec][key];
  }
  for (const [sec, key, idx] of POSTFX_VEC3_MAP) {
    if (pf[sec]?.[key]) copy3(p, idx, pf[sec][key]);
  }
}

function computeSandboxAnchor(api, dist = 16) {
  const ship = api?.arwing?.shipRoot;
  const cam = api?.postfx?.getCamera?.() || api?.camera;
  if (cam?.getWorldDirection && cam?.position) {
    cam.getWorldDirection(_fwd);
    if (ship?.position) {
      const dShip = cam.position.distanceTo(ship.position);
      if (dShip > 4 && dShip < 80) {
        return _focusPos.copy(ship.position).addScaledVector(_fwd, Math.min(dist, 14));
      }
    }
    return _focusPos.copy(cam.position).addScaledVector(_fwd, dist);
  }
  if (ship?.position) return _focusPos.set(ship.position.x, ship.position.y, ship.position.z - dist);
  return _focusPos.set(0, 6, -dist);
}

function resolveTargetScene(api) {
  let obj = api?.scene || api?.arwing?.shipRoot || api?.boss?.root || null;
  while (obj?.parent) obj = obj.parent;
  return obj;
}

function createStudioBeamPreview(scene) {
  const group = new THREE.Group();
  group.name = 'studio_fx_boss_beam_preview';
  group.visible = false;
  const coreGeo = new THREE.CylinderGeometry(0.42, 0.42, 1, 12, 1, true);
  coreGeo.rotateX(Math.PI / 2);
  coreGeo.translate(0, 0, 0.5);
  const haloGeo = new THREE.CylinderGeometry(1.15, 1.15, 1, 12, 1, true);
  haloGeo.rotateX(Math.PI / 2);
  haloGeo.translate(0, 0, 0.5);
  const orbGeo = new THREE.SphereGeometry(1.85, 16, 12);
  const boundEntries = [];
  const mkMat = (rgb, opacity) => {
    const col = hdrColor(rgb);
    boundEntries.push([rgb, col]);
    return new THREE.MeshBasicMaterial({
      color: col,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false,
    });
  };
  const coreMat = mkMat(FACTION_ENERGY.bossMuzzle, 0.96);
  const haloMat = mkMat(FACTION_ENERGY.bossCoreCrimson, 0.58);
  const orbMat = mkMat(FACTION_ENERGY.bossBeacon, 0.92);
  const core = new THREE.Mesh(coreGeo, coreMat);
  const halo = new THREE.Mesh(haloGeo, haloMat);
  const orb = new THREE.Mesh(orbGeo, orbMat);
  group.add(core, halo, orb);
  scene?.add?.(group);
  return {
    group,
    core,
    halo,
    orb,
    dispose() {
      group.parent?.remove(group);
      for (const [rgb, col] of boundEntries) {
        const list = HDR_COLOR_BINDINGS.get(rgb);
        const idx = list ? list.indexOf(col) : -1;
        if (idx >= 0) list.splice(idx, 1);
      }
      boundEntries.length = 0;
      coreGeo.dispose();
      haloGeo.dispose();
      orbGeo.dispose();
      coreMat.dispose();
      haloMat.dispose();
      orbMat.dispose();
    },
  };
}

function spawnSandboxFireball(api, pos, scale, palette, big) {
  const pool = api?.arenas?.fireballPool;
  if (!pool) return false;
  const f = pool.acquire();
  if (!f) return false;
  f.studioOwned = true;
  f.group.position.copy(pos);
  f.group.scale.setScalar(scale);
  f.group.visible = true;
  f.age = 0;
  f.life = big ? 1.5 : 1.05;
  f.isRicochet = false;
  f.noShock = false;
  f.palette = palette;
  f.coreScale = 1.15;
  f.coreOpacity = 1.0;
  f.shockScale = 1.25;
  f.shockOpacity = 0.95;
  f.shockAge = 0;
  f.puffOpacity = 0.92;
  f.puffCount = Math.min(f.puffs?.length || 0, big ? 10 : 7);
  for (let i = 0; i < (f.puffs?.length || 0); i++) {
    const pf = f.puffs[i];
    pf.visible = i < f.puffCount;
    if (!pf.visible) continue;
    const ang = (i / Math.max(1, f.puffCount)) * Math.PI * 2;
    const r = 0.35 + (i % 3) * 0.28;
    pf.position.set(Math.cos(ang) * r, (i % 2 ? 0.35 : -0.15) + 0.1 * i, Math.sin(ang) * r);
    pf.scale = (pf.userData?.baseScale || 1.0) * (0.9 + (i % 3) * 0.2);
    pf.rot = ang;
    pf.rotVel = (i % 2 ? 1 : -1) * 0.9;
    pf.delay = i * 0.025;
    pf.heat = 1.0;
    pf.alphaMul = 0.92;
    pf.erosionScale = 0.9;
    pf.seed = (i * 0.173) % 1;
    if (pf.userData?.vel) pf.userData.vel.set(Math.cos(ang) * 4.5, 2.2 + (i % 3), Math.sin(ang) * 4.5);
  }
  return true;
}

function stepSingleFireballSlot(f, dt, pool, idx) {
  f.age = (f.age || 0) + dt;
  const fu = Math.min(1, f.age / Math.max(0.1, f.life || 1.1));
  f.coreOpacity = Math.max(0, 1 - fu * 1.15);
  f.coreScale = 1.0 + fu * 1.6;
  f.shockScale = 1.0 + fu * 3.8;
  f.shockOpacity = Math.max(0, (1 - fu) * 0.95);
  f.shockAge = fu;
  for (let pi = 0; pi < (f.puffCount || 0); pi++) {
    const pf = f.puffs[pi];
    if (pf?.visible && pf.userData?.vel) {
      pf.position.addScaledVector(pf.userData.vel, dt * 0.35);
      pf.rot += (pf.rotVel || 0) * dt;
    }
  }
  if (f.age >= f.life) {
    f.studioOwned = false;
    f.group.visible = false;
    pool.releaseSlotIndex?.(idx);
  }
}

function applyPyroPalettesPatch(palettes) {
  for (const [k, pv] of Object.entries(palettes)) {
    const idx = PYRO_KEY_IDX[k];
    if (idx === undefined) continue;
    if (pv.core) PALETTE_COLORS.core[idx].setRGB(pv.core[0], pv.core[1], pv.core[2]);
    if (pv.shock) PALETTE_COLORS.shock[idx].setRGB(pv.shock[0], pv.shock[1], pv.shock[2]);
    if (pv.lightRgb) copy3(PALETTE_COLORS.lightRgb[idx], 0, pv.lightRgb);
  }
}

function resetPyroPalettes() {
  for (let i = 0; i < BUILTIN_PYRO_PACK.p.length; i++) {
    const a = BUILTIN_PYRO_PACK.p[i];
    PALETTE_COLORS.core[i].setRGB(a[0], a[1], a[2]);
    PALETTE_COLORS.shock[i].setRGB(a[3], a[4], a[5]);
    copy3(PALETTE_COLORS.lightRgb[i], 0, [a[6], a[7], a[8]]);
  }
}

function applyWaterFlatPatch(water) {
  for (let i = 0; i < WATER_KEYS.length; i++) {
    const val = water[WATER_KEYS[i]];
    if (val !== undefined) ACTIVE_VFX.w[i] = val;
  }
}

function spawnWaterSplashesSandbox(api, scale) {
  const wy = api?.state?.altitudeFrame?.renderFloorY ?? api?.state?.altitudeFrame?.waterY ?? 0;
  const bm = api?.state?.biomeMix || 0;
  const sz = api?.state?.worldScrollZ || 0;
  const base = api?.arwing?.shipRoot?.position || _focusPos;
  api?.waterVfx?.spawnSplash?.(base.x, wy, base.z - 15, 2.8 * scale, 4.6 * scale, bm, sz);
  api?.waterVfx?.spawnSplash?.(base.x - 6.5, wy, base.z - 20, 2.2 * scale, 3.8 * scale, bm, sz);
  api?.waterVfx?.spawnSplash?.(base.x + 6.5, wy, base.z - 20, 2.2 * scale, 3.8 * scale, bm, sz);
  const curFsm = api?.getFsmState?.() ?? api?.state?.fsm?.current ?? null;
  const simFrozen = !curFsm || curFsm === 'PAUSED_PHOTO' || curFsm === 'PAUSED';
  if (!simFrozen) return;
  const playingState = api?.state ? { ...api.state, fsm: { current: 'PLAYING' } } : api?.state;
  for (let k = 0; k < 4; k++) {
    api?.waterVfx?.update?.({
      dt: 0.05,
      state: playingState,
      altitudeFrame: api.state?.altitudeFrame,
      arwing: api.arwing,
      arenas: api.arenas,
      renderScrollZ: sz,
    });
  }
}

/** Creates the dev-only Studio FX & Post-FX live patch + 5-effect Sandbox controller. */
export function createStudioFxSandbox(api) {
  let activeProfile = DEFAULT_POSTFX_PROFILE;
  let vfxVersion = 1;
  let smokeBrightness = BUILTIN_PYRO_SMOKE.sb;
  let smokeOpacity = BUILTIN_PYRO_SMOKE.so;
  let timeScale = 1.0;
  let fxaaMode = 'on';
  let activeEffect = null;
  let activeTimer = 0;
  let activeDuration = 1.2;
  let activeScale = 1.0;
  let triggerCount = 0;
  let lastApplyMs = 0;
  let rafId = null;
  let lastTickMs = 0;
  let beamPreview = null;
  let savedRollTimer = null;

  const stopPreviewLoop = () => {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    rafId = null;
  };

  const clearTransientFx = () => {
    stopPreviewLoop();
    activeEffect = null;
    activeTimer = 0;
    SHARED_BLAST_WAVE_STATE.active = false;
    SHARED_BLAST_WAVE_STATE.strength = 0;
    const pool = api?.arenas?.fireballPool;
    if (pool) {
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        const idx = pool.activeIndices[i];
        const f = pool.slots[idx];
        if (!f?.studioOwned) continue;
        f.studioOwned = false;
        if (f.group) f.group.visible = false;
        pool.releaseSlotIndex?.(idx);
      }
      const cam = api?.postfx?.getCamera?.() || api?.camera;
      const waterY = api?.state?.altitudeFrame?.waterY ?? 0;
      api?.arenas?.syncPyro?.(cam, waterY, api?.settings?.preset || 'HIGH', smokeBrightness, smokeOpacity);
    }
    if (beamPreview) beamPreview.group.visible = false;
    const u = api?.postfx?.getCinematicPass?.()?.uniforms;
    if (u?.uRollWarp?.value) u.uRollWarp.value.w = 0;
    if (u?.uBlastWave?.value) u.uBlastWave.value.w = 0;
    if (savedRollTimer !== null && api?.state) {
      api.state.rollTimer = savedRollTimer;
      api.state.rollFlash = 0;
      savedRollTimer = null;
    }
  };

  const stepPyroSandbox = (dt, u, cam, pass) => {
    const pool = api?.arenas?.fireballPool;
    if (pool) {
      for (let i = pool.activeCount - 1; i >= 0; i--) {
        const idx = pool.activeIndices[i];
        const f = pool.slots[idx];
        if (f?.studioOwned && f.group?.visible) stepSingleFireballSlot(f, dt, pool, idx);
      }
      const waterY = api?.state?.altitudeFrame?.waterY ?? 0;
      api?.arenas?.syncPyro?.(cam, waterY, api?.settings?.preset || 'HIGH', smokeBrightness, smokeOpacity);
    }
    if (activeEffect !== 'blast_wave') return;
    SHARED_BLAST_WAVE_STATE.active = u < 0.98;
    SHARED_BLAST_WAVE_STATE.x = _focusPos.x;
    SHARED_BLAST_WAVE_STATE.y = _focusPos.y;
    SHARED_BLAST_WAVE_STATE.z = _focusPos.z;
    SHARED_BLAST_WAVE_STATE.progress = u;
    SHARED_BLAST_WAVE_STATE.strength = Math.sin(u * Math.PI) * Math.min(1.8, activeScale * 0.45);
    pass?.uniforms?.uBlastWave?.value?.set(
      0.5,
      0.5,
      0.06 + Math.pow(u, 0.65) * 0.85,
      SHARED_BLAST_WAVE_STATE.strength
    );
  };

  const stepActiveEffect = (dtRaw) => {
    if (!activeEffect) return;
    const dt = Math.max(0.001, Math.min(0.05, dtRaw)) * timeScale;
    activeTimer += dt;
    const u = Math.min(1, activeTimer / Math.max(0.1, activeDuration));
    const cam = api?.postfx?.getCamera?.() || api?.camera;
    const pass = api?.postfx?.getCinematicPass?.();

    if (activeEffect === 'fireball' || activeEffect === 'blast_wave') {
      stepPyroSandbox(dt, u, cam, pass);
    } else if (activeEffect === 'roll_warp') {
      if (api?.state) {
        api.state.rollTimer = Math.max(0.05, (1 - u * 0.6) * 0.42);
        api.state.rollDir = 1;
        api.state.rollFlash = Math.max(0.25, Math.sin(u * Math.PI) * 0.95);
      }
      if (pass?.uniforms?.uRollWarp?.value && pass?.uniforms?.uRollWarpMeta?.value) {
        const amp = Math.sin(Math.max(0.18, u) * Math.PI) * Math.min(1.8, 1.15 * activeScale);
        pass.uniforms.uRollWarp.value.set(0.5, 0.5, 0.18 + u * 0.22, amp);
        pass.uniforms.uRollWarpMeta.value.set(1.0, 0.75, cam?.aspect || 16 / 9, 0);
      }
    } else if (activeEffect === 'boss_beam' && beamPreview) {
      const pulse = 0.85 + 0.15 * Math.sin(activeTimer * 24.0);
      const r = Math.max(0.55, activeScale * 0.65 * pulse);
      beamPreview.group.visible = u < 0.98;
      beamPreview.core.scale.set(r, r, 58);
      beamPreview.halo.scale.set(r * 1.85, r * 1.85, 58);
      beamPreview.orb.scale.setScalar(r * 1.6);
    } else if (activeEffect === 'water_splash') {
      const playingState = api?.state ? { ...api.state, fsm: { current: 'PLAYING' } } : api?.state;
      api?.waterVfx?.update?.({
        dt: Math.max(dt, 0.016),
        state: playingState,
        altitudeFrame: api.state?.altitudeFrame,
        arwing: api.arwing,
        arenas: api.arenas,
        renderScrollZ: api.state?.worldScrollZ || 0,
      });
    }

    api?.getLoopRef?.()?.requestPausedRender?.();
    if (activeTimer >= activeDuration) {
      clearTransientFx();
      api?.getLoopRef?.()?.requestPausedRender?.();
    }
  };

  const ensurePreviewLoop = () => {
    if (rafId !== null || typeof requestAnimationFrame !== 'function') return;
    lastTickMs = performance.now();
    const tick = (now) => {
      rafId = null;
      if (!activeEffect) return;
      const dtRaw = (now - lastTickMs) / 1000;
      lastTickMs = now;
      stepActiveEffect(dtRaw);
      if (activeEffect) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  };

  const syncSmokeSettings = () => {
    if (!api?.settings) return;
    api.settings.smokeBrightness = smokeBrightness;
    api.settings.smokeOpacity = smokeOpacity;
  };

  const applyPyroPatch = (pyro) => {
    if (pyro.smokeBrightness !== undefined) smokeBrightness = pyro.smokeBrightness;
    if (pyro.smokeOpacity !== undefined) smokeOpacity = pyro.smokeOpacity;
    if (pyro.palettes) applyPyroPalettesPatch(pyro.palettes);
    syncSmokeSettings();
  };

  const triggerBeamSandbox = () => {
    const targetScene = resolveTargetScene(api);
    if (!beamPreview && targetScene) beamPreview = createStudioBeamPreview(targetScene);
    if (!beamPreview) return;
    const base = api?.arwing?.shipRoot?.position || _focusPos;
    _beamOrigin.set(base.x - 16.0, base.y + 7.5, base.z - 34);
    _beamTarget.set(base.x + 12.0, base.y - 0.5, base.z + 4);
    beamPreview.group.position.copy(_beamOrigin);
    beamPreview.group.lookAt(_beamTarget);
    beamPreview.group.visible = true;
  };

  return {
    applyPatch(patch) {
      const t0 = performance.now();
      if (patch.profile && Object.hasOwn(BUILTIN_POSTFX_PACK, patch.profile)) {
        activeProfile = patch.profile;
        ACTIVE_VFX.p.splice(0, ACTIVE_VFX.p.length, ...BUILTIN_POSTFX_PACK[patch.profile]);
      }
      if (patch.postfx) patchPostfxFlat(patch.postfx);
      if (patch.factionEnergy) for (const [k, rgb] of Object.entries(patch.factionEnergy)) syncEnergyKey(k, rgb);
      if (patch.pyro) applyPyroPatch(patch.pyro);
      if (patch.water) applyWaterFlatPatch(patch.water);
      vfxVersion += 1;
      syncPostfxUniforms(api, Boolean(patch.profile || patch.postfx));
      api?.getLoopRef?.()?.requestPausedRender?.();
      lastApplyMs = +(performance.now() - t0).toFixed(2);
      return { activeProfile, vfxVersion, applyMs: lastApplyMs };
    },

    applyReset(scope = 'all') {
      const t0 = performance.now();
      const isAll = scope === 'all';
      if (isAll || scope === 'sandbox') {
        clearTransientFx();
        api?.waterVfx?.reset?.();
        timeScale = 1.0;
        if (api?.state && !isReplayActive(api)) api.state.fxTs = undefined;
      }
      if (isAll || scope === 'postfx') {
        activeProfile = DEFAULT_POSTFX_PROFILE;
        ACTIVE_VFX.p.splice(0, ACTIVE_VFX.p.length, ...BUILTIN_POSTFX_PACK[DEFAULT_POSTFX_PROFILE]);
      }
      if (isAll || scope === 'factionEnergy') {
        for (const [k, rgb] of Object.entries(DEFAULT_FACTION_ENERGY)) syncEnergyKey(k, rgb);
      }
      if (isAll || scope === 'pyro') {
        smokeBrightness = BUILTIN_PYRO_SMOKE.sb;
        smokeOpacity = BUILTIN_PYRO_SMOKE.so;
        resetPyroPalettes();
        syncSmokeSettings();
      }
      if (isAll || scope === 'water') ACTIVE_VFX.w.splice(0, ACTIVE_VFX.w.length, ...BUILTIN_WATER_PACK);
      if (isAll) {
        fxaaMode = 'on';
        api?.setAaDebug?.(0);
      }
      vfxVersion += 1;
      syncPostfxUniforms(api, isAll || scope === 'postfx');
      api?.getLoopRef?.()?.requestPausedRender?.();
      lastApplyMs = +(performance.now() - t0).toFixed(2);
      return { scope, activeProfile, vfxVersion, applyMs: lastApplyMs };
    },

    applyTimeScale(nextScale) {
      if (isReplayActive(api)) return { timeScale: 1.0, ignored: 'replay_active' };
      timeScale = Math.max(0.1, Math.min(1.0, Number(nextScale) || 1.0));
      if (api?.state) api.state.fxTs = timeScale < 0.999 ? timeScale : undefined;
      return { timeScale, ignored: null };
    },

    applyFxaaSplit({ enabled, mode }) {
      if (isReplayActive(api)) {
        return {
          fxaaMode,
          fxaaSplit: fxaaMode === 'split',
          aaDebugMode: FXAA_MODE_TO_DEBUG[fxaaMode] ?? 0,
          ignored: 'replay_active',
        };
      }
      const resolved = mode || (enabled ? 'split' : 'on');
      fxaaMode = resolved;
      const dbg = FXAA_MODE_TO_DEBUG[resolved] ?? 0;
      api?.setAaDebug?.(dbg);
      api?.getLoopRef?.()?.requestPausedRender?.();
      return { fxaaMode, fxaaSplit: fxaaMode === 'split', aaDebugMode: dbg };
    },

    triggerEffect({ effect, scale = 1.5, palette = 0, duration = 1.3 }) {
      if (isReplayActive(api)) return { effect, ignored: 'replay_active', timeScale: 1.0, triggerCount };
      clearTransientFx();
      activeEffect = effect;
      activeTimer = 0;
      activeScale = scale;
      activeDuration = duration;
      triggerCount += 1;
      computeSandboxAnchor(api, effect === 'water_splash' ? 22 : 16);

      const runners = {
        fireball: () => spawnSandboxFireball(api, _focusPos, scale, palette, false),
        blast_wave: () => spawnSandboxFireball(api, _focusPos, Math.max(2.2, scale), palette, true),
        roll_warp: () => {
          if (!api?.state) return;
          savedRollTimer = api.state.rollTimer || 0;
          api.state.rollTimer = 0.26;
          api.state.rollDir = 1;
          api.state.rollFlash = 1.0;
        },
        boss_beam: triggerBeamSandbox,
        water_splash: () => spawnWaterSplashesSandbox(api, scale),
      };
      runners[effect]?.();
      stepActiveEffect(0.016);
      ensurePreviewLoop();
      return { effect, scale, palette, duration, timeScale, triggerCount };
    },

    getState: () => ({
      activeProfile,
      postfx: unpackPostfx(ACTIVE_VFX.p),
      pyro: { smokeBrightness, smokeOpacity },
      water: Object.fromEntries(WATER_KEYS.map((k, i) => [k, ACTIVE_VFX.w[i]])),
      timeScale,
      fxaaMode,
      fxaaSplit: fxaaMode === 'split',
      activeEffect,
      triggerCount,
      vfxVersion,
      lastApplyMs,
    }),

    dispose() {
      clearTransientFx();
      if (api?.state && !isReplayActive(api)) api.state.fxTs = undefined;
      beamPreview?.dispose?.();
      beamPreview = null;
    },
  };
}
