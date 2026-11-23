import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic } from '../core/math.js';
import { nextGameplayRandom, nextVfxRandom } from '../core/rng.js';
import { SIM_EVENT } from '../core/outbox.js';
import { getStateCaps } from '../core/gameFsm.js';
import { stepBoaKinematics } from '../physics/boaKinematics.js';

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const SPREAD_ANGLES = [-0.14, 0, 0.14];

const BOA_ATK_FLOW = {
  STALK: { next: 'WINDUP', dur: 1.05, enrageDur: 0.88 },
  WINDUP: { next: 'LUNGE', dur: 0.72, enrageDur: 0.62 },
  LUNGE: { next: 'CONSTRICT', dur: 3.4, enrageDur: 3.8 },
  CONSTRICT: { next: 'STALK', dur: 3.4, enrageDur: 2.85 },
};

/**
 * Phase 2 Boss AI: barbette turrets, central plasma beam, core Phase B spread,
 * Mecha-Boa serpent attack state machine, and sinking collapse sequence.
 */
export function createBossSystem({
  state,
  kin,
  outbox,
  physicsEngine,
  getActiveBoss,
  getBossBackdrop = () => null,
  spawnEnemyBolt,
  spawnFireball,
  damagePlayer,
}) {
  function resetBossSubparts(b, lvl) {
    b.coreHitFlash = 0;
    b.coreSphere?.scale?.setScalar?.(1);
    const genHp = lvl === 3 ? 105 : lvl === 2 ? 120 : 100;
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      g.maxHp = genHp;
      g.alive = true;
      g.hp = genHp;
      g.hitFlash = 0;
      g.rotor.visible = true;
      g.dome.visible = true;
    }
    const barbHp = lvl >= 2 ? 95 : 75;
    for (let i = 0; i < b.barbettes.length; i++) {
      const bar = b.barbettes[i];
      bar.alive = true;
      bar.hp = barbHp;
      bar.hitFlash = 0;
      bar.recoil = 0;
      bar.fireCooldown = 1.4 + i * 0.55;
      if (bar.muzzle) bar.muzzle.visible = false;
      bar.group.visible = true;
    }
  }

  function pushBossIntroComms(lvl) {
    const bossIntro = {
      1: ['IRON COMMANDER', 'Welcome to Iron Bastion, Cornerian! Witness our dreadnought shields!'],
      2: ['CANYON COMMANDER', 'You made it through Red Canyon! Face the Goliath Crusher!'],
      3: ['BOA COMMANDER', 'You survived the Guiana falls... now be crushed by the Mecha-Boa Constrictor!'],
    };
    const [spk, msg] = bossIntro[lvl] || bossIntro[1];
    outbox.emit(SIM_EVENT.COMMS_PUSH, 200, 4.8, 0, 0, spk, msg, '#ff4c65');
  }

  function setBeamVis(b, orbVis, teleVis, fireVis) {
    const orbs = b.eyeChargeOrbs || (b.beamChargeOrb ? [b.beamChargeOrb] : []);
    const teles = b.eyeTelegraphs || (b.beamTelegraphPivot ? [b.beamTelegraphPivot] : []);
    const beams = b.eyeBeams || (b.beamGroup ? [b.beamGroup] : []);
    for (let i = 0; i < orbs.length; i++) orbs[i].visible = orbVis;
    for (let i = 0; i < teles.length; i++) teles[i].visible = teleVis;
    for (let i = 0; i < beams.length; i++) beams[i].visible = fireVis;
    for (let i = 0; i < b.finTips.length; i++) b.finTips[i].visible = orbVis;
  }

  function resetBossBeam(b) {
    if (!b.beamGroup) return;
    b.beamState = 'IDLE';
    if (b.isSerpentine) b.beamTimer = b.subPhase === 'B' ? 0.55 : 0.85;
    else b.beamTimer = b.subPhase === 'B' ? 3.6 : 4.8;
    b.beamHitCooldown = 0;
    setBeamVis(b, false, false, false);
  }

  function alignBeamsToTarget(b) {
    const beams = b.eyeBeams || [b.beamGroup];
    for (let i = 0; i < beams.length; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      b.root.worldToLocal(_vA.copy(orig));
      beams[i].position.copy(_vA);
      beams[i].lookAt(b.beamTarget);
    }
  }

  function checkBeamRayHit(b, count) {
    for (let i = 0; i < count; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      if (physicsEngine.intersectsBossBeamPlayer(orig, b.beamTarget, b.isSerpentine)) {
        damagePlayer.setNext?.('boss_beam', orig);
        damagePlayer(16);
        b.beamHitCooldown = 0.35;
        return;
      }
    }
  }

  function stepSingleBarbette(b, bar, dt) {
    if (bar.hitFlash > 0) bar.hitFlash = Math.max(0, bar.hitFlash - dt);
    bar.barrelPivot.scale?.setScalar?.(bar.hitFlash > 0 ? 1 + (bar.hitFlash / 0.09) * 0.2 : 1);
    bar.group.getWorldPosition(_vA);
    _vB.copy(kin.shipPos).sub(_vA);
    bar.group.lookAt(kin.shipPos);
    bar.recoil = Math.max(0, bar.recoil - 3.5 * dt);
    bar.barrelPivot.position.z = bar.recoil * 0.55;
    bar.fireCooldown -= dt;
    if (bar.muzzle) {
      const showTele = b.subPhase !== 'SINKING' && bar.fireCooldown > 0 && bar.fireCooldown <= 0.55;
      bar.muzzle.visible = showTele;
      if (showTele) bar.muzzle.scale.setScalar(0.35 + (1 - bar.fireCooldown / 0.55) * 1.15);
    }
    if (bar.fireCooldown <= 0 && b.subPhase !== 'SINKING') {
      const baseCd = state.level >= 2 ? 1.35 : 1.85;
      bar.fireCooldown = baseCd + nextGameplayRandom(state) * 0.9;
      bar.recoil = 1.0;
      _vA.y += 1.1;
      spawnEnemyBolt(_vA, _vB, state.level >= 2 ? 60 : 54);
    }
  }

  function stepBossBarbettes(b, dt) {
    for (let i = 0; i < b.barbettes.length; i++) {
      const bar = b.barbettes[i];
      if (bar.alive) stepSingleBarbette(b, bar, dt);
    }
  }

  function stepBossSink(b, dt) {
    b.sinkTimer += dt;
    b.carrierHull.position.y -= (b.isAerial ? 6.2 : 3.2) * dt;
    b.carrierHull.rotation.z = lerp(b.carrierHull.rotation.z, b.isAerial ? 1.15 : 0.31, 1 - Math.exp(-1.5 * dt));
    const expHz = b.sinkTimer > 1.5 ? 12 : 6;
    if (Math.floor(b.sinkTimer * expHz) !== Math.floor((b.sinkTimer - dt) * expHz)) {
      _vA.set(
        (nextVfxRandom(state) - 0.5) * 18,
        6 + nextVfxRandom(state) * 6,
        -58 + (nextVfxRandom(state) - 0.5) * 32
      );
      spawnFireball(_vA, b.sinkTimer > 1.8 ? 2.2 : 1.8, false);
    }
  }

  function stepBossCorePhaseB(b, dt) {
    b.shutterL.position.x = lerp(b.shutterL.position.x, -3.4, 1 - Math.exp(-4 * dt));
    b.shutterR.position.x = lerp(b.shutterR.position.x, 3.4, 1 - Math.exp(-4 * dt));
    b.coreSphere.rotation.y += 2.2 * dt;
    if (b.coreHitFlash > 0) b.coreHitFlash = Math.max(0, b.coreHitFlash - dt);
    b.coreSphere.scale.setScalar(b.coreHitFlash > 0 ? 1 + (b.coreHitFlash / 0.09) * 0.22 : 1);
    b.coreFireTimer -= dt;
    if (b.coreFireTimer > 0) return;
    b.coreFireTimer = b.isAerial ? 1.2 : 1.55;
    const emitters = b.isSerpentine && b.eyeSockets ? b.eyeSockets : [b.bridgeCoreGroup];
    for (let ei = 0; ei < emitters.length; ei++) {
      emitters[ei].getWorldPosition(_vA);
      _vB.copy(kin.shipPos).sub(_vA).normalize();
      for (let ai = 0; ai < SPREAD_ANGLES.length; ai++) {
        _vC.copy(_vB).applyAxisAngle(_up, SPREAD_ANGLES[ai]);
        spawnEnemyBolt(_vA, _vC, b.isAerial ? 64 : 58, ai !== 1);
      }
    }
  }

  function stepBossBeamCharge(b, dt) {
    if (b.beamTimer > 0.5) b.beamTarget.lerp(kin.shipPos, 1 - Math.exp(-4.2 * dt));
    const teles = b.eyeTelegraphs || [b.beamTelegraphPivot];
    const orbs = b.eyeChargeOrbs || [b.beamChargeOrb];
    for (let i = 0; i < teles.length; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      b.root.worldToLocal(_vA.copy(orig));
      teles[i].position.copy(_vA);
      teles[i].lookAt(b.beamTarget);
    }
    const s = 0.55 + (1.55 - b.beamTimer) * 0.9;
    for (let i = 0; i < orbs.length; i++) orbs[i].scale.setScalar(s);
    for (let i = 0; i < b.finTips.length; i++) b.finTips[i].scale.setScalar(0.6 + s * 0.55);
    if (b.beamTimer > 0) return;
    b.beamState = 'FIRE';
    b.beamTimer = b.isSerpentine ? 1.0 : 1.05;
    setBeamVis(b, Boolean(b.isSerpentine), false, true);
    alignBeamsToTarget(b);
    outbox.emit(SIM_EVENT.AUDIO_BOSS_BEAM_FIRE);
    state.trauma = clamp(state.trauma + 0.35, 0, 1);
  }

  function stepBossBeamFire(b, dt) {
    if (b.isSerpentine) alignBeamsToTarget(b);
    const pulse = 0.88 + Math.sin(state.phaseTimer * 44) * 0.18;
    const beams = b.eyeBeams || [b.beamGroup];
    for (let i = 0; i < beams.length; i++) beams[i].scale.set(pulse, pulse, 1);
    b.beamHitCooldown = Math.max(0, b.beamHitCooldown - dt);
    if (b.beamHitCooldown <= 0) checkBeamRayHit(b, beams.length);
    if (b.beamTimer <= 0) resetBossBeam(b);
  }

  function startBossBeamCharge(b) {
    b.beamState = 'CHARGE';
    const boaDur = b.subPhase === 'B' ? 1.15 : 1.25;
    b.beamTimer = b.isSerpentine ? boaDur : 1.55;
    b.beamTarget.copy(kin.shipPos);
    setBeamVis(b, true, true, false);
    outbox.emit(SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE);
  }

  function refreshBeamOrigins(b) {
    const sources = b.isSerpentine && b.eyeSockets ? b.eyeSockets : [b.bridgeCoreGroup];
    for (let i = 0; i < sources.length; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      sources[i].getWorldPosition(orig);
      if (i === 0) b.beamOrigin.copy(orig);
    }
  }

  function stepBossCentralBeam(b, dt) {
    if (!b.beamGroup || b.subPhase === 'SINKING') return;
    if (b.isSerpentine && b.atkState !== 'STALK') {
      if (b.beamState !== 'IDLE') resetBossBeam(b);
      return;
    }
    b.beamTimer -= dt;
    if (b.beamState === 'IDLE') {
      if (b.beamTimer <= 0) startBossBeamCharge(b);
      return;
    }
    refreshBeamOrigins(b);
    if (b.beamState === 'CHARGE') stepBossBeamCharge(b, dt);
    else stepBossBeamFire(b, dt);
  }

  function stepBoaCombatAI(b, dt) {
    if (!b.isSerpentine || b.subPhase === 'SINKING') return;
    b.atkTimer = (b.atkTimer || 0) - dt;
    if (b.atkTimer > 0) return;
    const spec = BOA_ATK_FLOW[b.atkState] || BOA_ATK_FLOW.CONSTRICT;
    b.atkState = spec.next;
    b.atkDur = b.subPhase === 'B' ? spec.enrageDur : spec.dur;
    b.atkTimer = b.atkDur;
    b.atkCycle = (b.atkCycle || 0) + 1;
    if (b.atkState === 'WINDUP') {
      b.strikeAimX = clamp(kin.shipPos.x, -21, 21);
      b.strikeAimY = clamp(kin.shipPos.y, 4.0, 18.0);
      outbox.emit(SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE);
      if (b.atkCycle === 1) {
        outbox.emit(
          SIM_EVENT.COMMS_PUSH,
          150,
          2.8,
          0,
          0,
          'PEPPY // ALERT',
          'Mecha-Boa coiling for a fang lunge! Bank hard!',
          '#ffbe4d'
        );
      }
    } else if (b.atkState === 'CONSTRICT' && b.atkCycle === 2) {
      outbox.emit(
        SIM_EVENT.COMMS_PUSH,
        150,
        2.8,
        0,
        0,
        'SLIPPY // TECH',
        'Dodge those constrictor coils sweeping the river!',
        '#44f59a'
      );
    }
  }

  function applyBoaBodyImpact(b, hitPos, dmg) {
    damagePlayer(dmg, false, 'boss_physical', hitPos);
    const dx = kin.shipPos.x - hitPos.x;
    const dy = kin.shipPos.y - hitPos.y;
    kin.shipVel.x += clamp((dx >= 0 ? 1 : -1) * Math.max(14, Math.abs(dx) * 4.5), -24, 24);
    kin.shipVel.y += clamp((dy >= 0 ? 1 : -1) * Math.max(8, Math.abs(dy) * 3.5), -16, 16);
    b.bodyHitCooldown = 0.55;
  }

  const _boaPhysHit = { hit: false, id: null, kind: null, cx: 0, cy: 0, cz: 0 };

  function checkBoaPhysicalHits(b, dt) {
    if (!b.isSerpentine || b.subPhase === 'SINKING') return;
    b.bodyHitCooldown = Math.max(0, (b.bodyHitCooldown || 0) - dt);
    if (b.bodyHitCooldown > 0) return;
    if (!physicsEngine.intersectsBoaPhysicalPlayer(b, _boaPhysHit)) return;
    _vA.set(_boaPhysHit.cx, _boaPhysHit.cy, _boaPhysHit.cz);
    const dmg = _boaPhysHit.kind === 'boa_head' ? (b.atkState === 'LUNGE' ? 20 : 14) : 15;
    applyBoaBodyImpact(b, _vA, dmg);
  }

  function stepBossRotors(b, dt) {
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      if (!g.alive) continue;
      if (g.hitFlash > 0) g.hitFlash = Math.max(0, g.hitFlash - dt);
      const flashMul = g.hitFlash > 0 ? 1 + (g.hitFlash / 0.09) * 0.22 : 1;
      g.rotor.rotation.y += 2.6 * dt;
      g.rotor.rotation.x += 1.4 * dt;
      if (b.isAerial) {
        g.dome.scale.setScalar((1.0 + 0.14 * Math.sin(state.phaseTimer * 7.5 + i * 1.4)) * flashMul);
        g.rotor.scale.setScalar((0.95 + 0.1 * Math.cos(state.phaseTimer * 9.0 + i)) * flashMul);
      } else {
        g.rotor.scale.setScalar(flashMul);
      }
    }
  }

  function syncAnchoredBossPosition(b) {
    const baseZ = b.baseRootZ ?? b.root.position.z;
    const rem = Math.max(0, state.bossApproachTargetScrollZ - state.worldScrollZ);
    b.currRootZ = baseZ - rem;
    b.root.position.z = b.currRootZ;
  }

  function applyBastionSwell(b, fade) {
    if (b.isAerial || b.isSerpentine || b.subPhase === 'SINKING') return;
    b.carrierHull.position.y = Math.sin(state.simTime * 1.15) * 0.16 * fade;
    b.carrierHull.rotation.z = Math.sin(state.simTime * 0.85 + 0.7) * 0.014 * fade;
  }

  function syncAnchoredBackdrop() {
    const bd = getBossBackdrop();
    if (!bd || !bd.visible || bd.userData.baseZ === undefined) return;
    const rem = Math.max(0, state.bossApproachTargetScrollZ - state.worldScrollZ);
    bd.userData.currZ = bd.userData.baseZ - rem;
    bd.position.z = bd.userData.currZ;
  }

  function stepAnchoredBossApproach(dt) {
    if (!state.bossApproachActive) return;
    if (state.level === 3) {
      syncAnchoredBackdrop();
      return;
    }
    const b = getActiveBoss();
    if (!b?.root?.visible) return;
    syncAnchoredBossPosition(b);
    b.root.scale.setScalar(1);
    if (b.isAerial && !b.isSerpentine) {
      b.carrierHull.position.x = Math.sin(state.phaseTimer * 0.85) * 4.5;
      b.carrierHull.position.y = 9.8 + Math.cos(state.phaseTimer * 1.1) * 1.0;
      b.carrierHull.rotation.z = Math.sin(state.phaseTimer * 0.45) * 0.16;
    } else {
      applyBastionSwell(b, 1);
    }
    stepBossRotors(b, dt);
  }

  function syncPhase2BossPose(b, revealReady) {
    if (state.bossApproachActive && !revealReady) {
      if (b.isSerpentine) {
        syncAnchoredBackdrop();
        b.root.scale.setScalar(lerp(0.84, 1.0, easeInOutCubic(state.bossRevealT ?? 1)));
        return;
      }
      syncAnchoredBossPosition(b);
      b.root.scale.setScalar(1);
      applyBastionSwell(b, 1 - clamp(state.bossRevealT ?? 1, 0, 1));
      return;
    }
    const sc = b.isSerpentine && !revealReady ? lerp(0.84, 1.0, easeInOutCubic(state.bossRevealT ?? 1)) : 1;
    b.root.scale.setScalar(sc);
  }

  function stepPhase2Boss(dt) {
    const b = getActiveBoss();
    state.phaseTimer += dt;
    const revealReady = getStateCaps(state.fsm.current).bossAiActive;
    syncPhase2BossPose(b, revealReady);
    if (b.isSerpentine && b.subPhase !== 'SINKING') {
      stepBoaCombatAI(b, dt);
      stepBoaKinematics(b, state.phaseTimer, kin.shipPos, dt);
      if (revealReady) checkBoaPhysicalHits(b, dt);
    } else if (b.isAerial && b.subPhase !== 'SINKING') {
      b.carrierHull.position.x = Math.sin(state.phaseTimer * 0.85) * 4.5;
      b.carrierHull.position.y = 9.8 + Math.cos(state.phaseTimer * 1.1) * 1.0;
      b.carrierHull.rotation.z = Math.sin(state.phaseTimer * 0.45) * 0.16;
    }
    stepBossRotors(b, dt);
    if (revealReady) {
      stepBossBarbettes(b, dt);
      stepBossCentralBeam(b, dt);
    }
    if (b.subPhase === 'B' && revealReady) stepBossCorePhaseB(b, dt);
    else if (b.subPhase === 'SINKING') stepBossSink(b, dt);
  }

  return {
    resetBossSubparts,
    pushBossIntroComms,
    resetBossBeam,
    stepAnchoredBossApproach,
    stepPhase2Boss,
  };
}
