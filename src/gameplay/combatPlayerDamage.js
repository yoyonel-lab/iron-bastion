import * as THREE from 'three';
import { clamp } from '../core/math.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_EVENT, getStateCaps } from '../core/gameFsm.js';
import { REPAIR_PRIORITY_ORDER, SHIP_PART_SPECS, applyShipPartDamage, repairShipParts } from './shipDamage.js';

const _vA = new THREE.Vector3();
const _vC = new THREE.Vector3();

const isPhaseInvuln = (s) => Boolean(getStateCaps(s.fsm.current).invulnerable || s.phaseInvulnTimer > 0);
const joltDir = (sc, hc, ph) => (hc !== null ? (sc >= hc ? 1 : -1) : Math.sin(ph) >= 0 ? 1 : -1);

const IMPACT_SPEC = {
  terrain: { trauma: 0.82, jolt: 0.28, haptic: SIM_EVENT.HAPTIC_IMPACT },
  enemy: { trauma: 0.76, jolt: 0.25, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_physical: { trauma: 0.88, jolt: 0.34, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_beam: { trauma: 0.8, jolt: 0.26, haptic: SIM_EVENT.HAPTIC_IMPACT },
  boss_bolt: { trauma: 0.68, jolt: 0.22, haptic: SIM_EVENT.HAPTIC_DAMAGE },
  projectile: { trauma: 0.58, jolt: 0.18, haptic: SIM_EVENT.HAPTIC_DAMAGE },
};

function resolveShearComms(detachedIds, parts) {
  const first = detachedIds[0];
  const side = SHIP_PART_SPECS[first]?.side < 0 ? 'Port' : 'Starboard';
  if (parts.gdiff_l.detached && parts.gdiff_r.detached)
    return [280, 'PEPPY // VETERAN', 'Both G-Diffusers offline! Counter-steer and hit a G-Ring!', '#ff4c65'];
  if (first === 'gdiff_l' || first === 'gdiff_r')
    return [460, 'SLIPPY // TECH', `${side} G-Diffuser sheared! Boost and side cannon degraded!`, '#ffbe4d'];
  if (parts.wing_inner_l.detached && parts.wing_inner_r.detached)
    return [380, 'FALCO // ACE', 'Both wings gone, Fox! Grab a G-Ring for field repair!', '#ffbe4d'];
  if (first === 'wing_inner_l' || first === 'wing_inner_r')
    return [460, 'SLIPPY // TECH', `${side} wing sheared off! Watch the lateral drift!`, '#ffbe4d'];
  return [380, 'FALCO // ACE', `${side} wingtip ripped off! Keep her steady!`, '#57e6ff'];
}

export function createCombatPlayerDamage({ state, kin, fsm, outbox, physicsEngine, vfx, debris }) {
  let damageVfxTimer = 0;
  let nextImpactKind = null;
  let nextImpactPartId = null;
  let nextImpactObsClass = null;
  const nextImpactPos = new THREE.Vector3();
  let hasNextImpactPos = false;

  const emitComms = (p, d, spk, txt, col) => outbox.emit(SIM_EVENT.COMMS_PUSH, p, d, 0, 0, spk, txt, col);

  function applyImpactFeedback(type, scale = 1.0, hitPos = null) {
    const spec = IMPACT_SPEC[type] || IMPACT_SPEC.projectile;
    state.trauma = clamp(state.trauma + spec.trauma * scale, 0, 1);
    if (kin.shipJolt) {
      const m = spec.jolt * scale;
      const dx = joltDir(kin.shipPos.x, hitPos ? hitPos.x : null, state.simTime * 37);
      const dy = joltDir(kin.shipPos.y, hitPos ? hitPos.y : null, state.simTime * 29);
      kin.shipJolt.x = clamp(kin.shipJolt.x + dx * m, -0.5, 0.5);
      kin.shipJolt.y = clamp(kin.shipJolt.y + dy * m * 0.85, -0.5, 0.5);
    }
    outbox.emit(spec.haptic);
  }

  function handleInvulnOrDeflect(isTerrain, kind, hitPos) {
    if (isPhaseInvuln(state) || state.invulnTimer > 5) return true;
    if (!isTerrain && (kind === 'projectile' || kind === 'boss_bolt') && state.rollTimer > 0) {
      state.rollDeflectFlash = 0.18;
      outbox.emit(SIM_EVENT.AUDIO_DEFLECT);
      vfx.spawnRicochet(hitPos || kin.shipPos);
      state.trauma = clamp(state.trauma + 0.18, 0, 1);
      outbox.emit(SIM_EVENT.HAPTIC_LOCK);
      return true;
    }
    if (isTerrain && state.terrainInvulnTimer > 0) return (applyImpactFeedback('terrain', 0.35, hitPos), true);
    if (!isTerrain && state.invulnTimer > 0) return (applyImpactFeedback(kind, 0.5, hitPos), true);
    return false;
  }

  function syncDetachedParts(detachedIds) {
    for (let i = 0; i < detachedIds.length; i++) {
      const id = detachedIds[i];
      physicsEngine?.setShipPartActive?.(id, false);
      debris.spawnShipDebris(id, 1.0);
      vfx.spawnFireball(vfx.computePartWorldPos(id, _vA), i === 0 ? 0.36 : 0.22, false, i > 0);
    }
    const primary = detachedIds[0];
    const heavy = detachedIds.length >= 2 || primary === 'gdiff_l' || primary === 'gdiff_r' ? 1 : 0;
    outbox.emit(SIM_EVENT.AUDIO_PART_SHEAR, (SHIP_PART_SPECS[primary]?.side || 0) * 0.72, heavy);
    outbox.emit(SIM_EVENT.HAPTIC_SHEAR);
    const ds = state.shipDamage;
    if (ds && ds.commsCooldown <= 0 && !getStateCaps(state.fsm.current).ended) {
      ds.commsCooldown = 5.5;
      const msg = resolveShearComms(detachedIds, ds.parts);
      emitComms(msg[0], 3.2, msg[1], msg[2], msg[3]);
    }
  }

  function explodeRemainingShipParts() {
    const parts = state.shipDamage?.parts;
    if (!parts) return;
    for (let i = 0; i < REPAIR_PRIORITY_ORDER.length; i++) {
      const id = REPAIR_PRIORITY_ORDER[i];
      if (!parts[id] || parts[id].detached) continue;
      parts[id].detached = true;
      parts[id].hp = 0;
      physicsEngine?.setShipPartActive?.(id, false);
      debris.spawnShipDebris(id, 1.45);
    }
  }

  function emitDamagedPartVfx(id, seam) {
    vfx.computePartWorldPos(id, _vA);
    vfx.spawnFireball(_vA, seam ? 0.15 : 0.11, false, true);
    vfx.emitSmoke(_vA, seam ? 0.62 : 0.44, 1.9, 0.72, seam ? 0.42 : 0.18, 0.62, 1.4, 0.9, 8.5);
    vfx.emitSparks(_vA, seam ? 6 : 3, 14, 2, 0.32, 0.52, 0.08, true);
  }

  function stepAirframeDamageVfx(dt) {
    const ds = state.shipDamage;
    if (!ds || (ds.perf.detachedCount === 0 && ds.perf.integrityPct > 65) || (damageVfxTimer -= dt) > 0) return;
    damageVfxTimer = 0.28;
    const parts = ds.parts;
    for (let i = 0; i < REPAIR_PRIORITY_ORDER.length; i++) {
      const id = REPAIR_PRIORITY_ORDER[i];
      const rec = parts[id];
      const parent = SHIP_PART_SPECS[id].parent;
      const seam = rec.detached && (!parent || !parts[parent]?.detached);
      if (seam || (!rec.detached && rec.hp / rec.maxHp < 0.4)) return emitDamagedPartVfx(id, seam);
    }
  }

  function damageShipPart(partId, amount, impactType = 'terrain', obsClass = null, hitPos = null) {
    if (!state.shipDamage) return [];
    const hitSide = hitPos ? Math.sign(hitPos.x - kin.shipPos.x) : 0;
    const { worldSpeed, shield: shieldPct, simTime } = state;
    const ctx = { partId, amount, impactType, obsClass, worldSpeed, shieldPct, simTime, hitSide };
    const detached = applyShipPartDamage(state.shipDamage, ctx);
    if (detached.length > 0) syncDetachedParts(detached);
    return detached;
  }

  function repairShipPartsAction(reattachCount = 1, hpRestore = 40) {
    if (!state.shipDamage) return [];
    const repaired = repairShipParts(state.shipDamage, reattachCount, hpRestore);
    for (let i = 0; i < repaired.length; i++) physicsEngine?.setShipPartActive?.(repaired[i], true);
    if (repaired.length > 0) outbox.emit(SIM_EVENT.AUDIO_PART_REPAIR);
    return repaired;
  }

  function triggerPlayerDeath() {
    if (state.runStats) state.runStats.deaths++;
    state.checkpoint = {
      level: state.level,
      score: Math.round(state.score * 0.85),
      weaponTier: state.weaponTier,
      bombs: Math.max(2, state.bombs),
    };
    state.fireHeld = state.rmbHeld = false;
    state.fireHoldTime = state.rmbHoldTime = state.lockedTargetGen = state.rollTimer = state.rollBufferTimer = 0;
    state.bankTapTimer = state.bankTapDir = state.rollDeflectFlash = 0;
    state.lockedTarget = null;
    state.trauma = 1.0;
    outbox.emit(SIM_EVENT.AUDIO_SILENCE_ENGINE);
    outbox.emit(SIM_EVENT.HAPTIC_EXPLOSION);
    vfx.spawnFireball(_vA.copy(kin.shipPos).add(_vC.set(1.1, 0.2, 1.6)), 0.28, false);
    emitComms(180, 2.4, 'FOX // CRITICAL', 'G-Diffuser destroyed! Losing altitude — ejecting!', '#ff4c65');
    fsm.dispatch(GAME_EVENT.SHIELD_DEPLETED);
  }

  function damagePlayer(amount, isTerrain = false, impactType = null, hitPos = null, impactScale = 1.0) {
    if (getStateCaps(state.fsm.current).ended) return false;
    const kind = impactType || nextImpactKind || (isTerrain ? 'terrain' : 'projectile');
    const pos = hitPos || (hasNextImpactPos ? nextImpactPos : null);
    const partId = nextImpactPartId || physicsEngine?.getLastHitPart?.()?.id || 'core';
    const obsClass = nextImpactObsClass;
    nextImpactKind = nextImpactPartId = nextImpactObsClass = null;
    hasNextImpactPos = false;
    if (handleInvulnOrDeflect(isTerrain, kind, pos)) return false;
    if (isTerrain) state.terrainInvulnTimer = 0.22;
    else state.invulnTimer = 0.65;
    state.shield = Math.max(0, state.shield - amount);
    if (state.runStats && state.shield < state.runStats.minShield) state.runStats.minShield = state.shield;
    damageShipPart(partId, amount, kind, obsClass, pos);
    applyImpactFeedback(kind, impactScale, pos);
    if (kind === 'terrain' && impactScale >= 0.4) vfx.spawnFireball(kin.shipPos, 0.72 * impactScale, false);
    state.damageFlashTimer = 0.14;
    outbox.emit(SIM_EVENT.DAMAGE_VIGNETTE, 1);
    outbox.emit(SIM_EVENT.AUDIO_DAMAGE);
    if (state.shield <= 0) triggerPlayerDeath();
    return true;
  }

  damagePlayer.setNext = (kind, pos = null) => {
    nextImpactKind = kind;
    hasNextImpactPos = Boolean(pos);
    if (pos) nextImpactPos.copy(pos);
  };
  damagePlayer.setNextMeta = (partId = null, obsClass = null) => {
    nextImpactPartId = partId;
    nextImpactObsClass = obsClass;
  };

  return {
    damagePlayer,
    damageShipPart,
    repairShipPartsAction,
    explodeRemainingShipParts,
    stepAirframeDamageVfx,
    getDamageVfxTimer: () => damageVfxTimer,
    setDamageVfxTimer: (val) => {
      damageVfxTimer = Number.isFinite(val) ? val : 0;
    },
    resetDamageState() {
      damageVfxTimer = 0;
      nextImpactKind = nextImpactPartId = nextImpactObsClass = null;
      hasNextImpactPos = false;
    },
  };
}
