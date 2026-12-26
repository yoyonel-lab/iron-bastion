// @ts-check
/**
 * Phase 2 boss AI, barbettes, central beams, Goliath/Mecha-Boa water interactions, and sinking sequences.
 * @module gameplay/bossSystem
 */
import * as THREE from 'three';
import { clamp, lerp, easeInOutCubic } from '../core/math.js';
import { nextGameplayRandom, nextVfxRandom } from '../core/rng.js';
import { SIM_EVENT } from '../core/outbox.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import { BOA_REVEAL_OFFSET } from '../core/bossApproach.js';
import { computeSplashProfile } from '../core/waterSurface.js';
import { resetBoaDeathState, stepBoaDeathCollapse, stepBoaKinematics } from '../physics/boaKinematics.js';
import { invalidateBossMatrices, syncBossMatrices } from '../physics/entityHitboxes.js';
import { getLevel } from './levelLoader.js';

/** Hit-flash decay duration (s) shared by boss shield generators, barbettes, and core. */
const BOSS_HIT_FLASH_DURATION_SEC = 0.09;
/** Cooldowns (s) between consecutive boss beam ticks and Mecha-Boa body ramming hits. */
const BEAM_HIT_COOLDOWN_SEC = 0.35;
const BOA_BODY_HIT_COOLDOWN_SEC = 0.55;
/** Goliath base airborne hover height in world units. */
const GOLIATH_BASE_HOVER_Y = 9.8;
/** Barbette muzzle telegraph window (s) prior to firing. */
const BARBETTE_TELEGRAPH_WINDOW_SEC = 0.55;

const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _vC = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const SPREAD_ANGLES = [-0.14, 0, 0.14];
const BOA_BREACH_SEGS = [2, 5, 8, 11, 14];
const BOA_DEATH_SEGS = [0, 2, 4, 6, 8, 10, 12, 14];
/** @type {Record<string, { next: string, dur: number, enrageDur: number }>} */
const BOA_ATK_FLOW = {
  STALK: { next: 'WINDUP', dur: 1.05, enrageDur: 0.88 },
  WINDUP: { next: 'LUNGE', dur: 0.72, enrageDur: 0.62 },
  LUNGE: { next: 'CONSTRICT', dur: 3.4, enrageDur: 3.8 },
  CONSTRICT: { next: 'STALK', dur: 3.4, enrageDur: 2.85 },
};
/** @type {Record<number, [string, string]>} */
const BOSS_INTRO = {
  1: ['IRON COMMANDER', 'Welcome to Iron Bastion, Cornerian! Witness our dreadnought shields!'],
  2: ['CANYON COMMANDER', 'You made it through Red Canyon! Face the Goliath Crusher!'],
  3: ['BOA COMMANDER', 'You survived the Guiana falls... now be crushed by the Mecha-Boa Constrictor!'],
};
const crossedHz = (t, prevT, hz) => Math.floor(t * hz) !== Math.floor(prevT * hz);
const setVis = (arr, v) => {
  for (let i = 0; i < arr.length; i++) arr[i].visible = v;
};
const stepFlash = (o, dt, amp) => {
  if (o.hitFlash > 0) o.hitFlash = Math.max(0, o.hitFlash - dt);
  return o.hitFlash > 0 ? 1 + (o.hitFlash / BOSS_HIT_FLASH_DURATION_SEC) * amp : 1;
};

/**
 * Boss combat subsystem public API.
 * @typedef {Object} BossSystem
 * @property {(b: Record<string, any>, lvl: number) => void} resetBossSubparts
 * @property {(lvl: number) => void} pushBossIntroComms
 * @property {(b: Record<string, any>) => void} resetBossBeam
 * @property {(dt: number) => void} stepAnchoredBossApproach
 * @property {(dt: number) => void} stepPhase2Boss
 */

/**
 * Creates the Phase 2 boss combat system controlling Bastion, Goliath, and Mecha-Boa encounters.
 * @param {Record<string, any>} cfg Boss system dependencies (`state`, `kin`, `outbox`, `physicsEngine`, `getActiveBoss`, `getBossBackdrop`, `spawnEnemyBolt`, `spawnFireball`, `damagePlayer`).
 * @returns {BossSystem}
 */
export function createBossSystem(cfg) {
  const { state, kin, outbox, physicsEngine, getActiveBoss, spawnEnemyBolt, spawnFireball, damagePlayer } = cfg;
  const getBossBackdrop = cfg.getBossBackdrop || (() => null);
  const emitComms = (p, d, spk, msg, c) => outbox.emit(SIM_EVENT.COMMS_PUSH, p, d, 0, 0, spk, msg, c);
  function resetBossSubparts(b, lvl) {
    b.coreHitFlash = 0;
    b.coreSphere?.scale?.setScalar?.(1);
    b._waterTrack = b._goliathWaterTrack = b._goliathSink = b._boaDeathSplashed = null;
    if (b.carrierHull) b.carrierHull.rotation.x = 0;
    resetBoaDeathState(b);
    const genHp = lvl === 3 ? 105 : lvl === 2 ? 120 : 100;
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      g.maxHp = g.hp = genHp;
      g.alive = g.rotor.visible = g.dome.visible = true;
      g.hitFlash = 0;
    }
    const barbHp = lvl >= 2 ? 95 : 75;
    for (let i = 0; i < b.barbettes.length; i++) {
      const bar = b.barbettes[i];
      bar.alive = bar.group.visible = true;
      bar.hp = barbHp;
      bar.hitFlash = bar.recoil = 0;
      bar.fireCooldown = 1.4 + i * 0.55;
      if (bar.muzzle) bar.muzzle.visible = false;
    }
  }
  function pushBossIntroComms(lvl) {
    const ba = getLevel(lvl)?.bossArena;
    const [spk, msg] = ba?.introSpeaker ? [ba.introSpeaker, ba.introMsg] : BOSS_INTRO[lvl] || BOSS_INTRO[1];
    emitComms(200, 4.8, spk, msg, '#ff4c65');
  }
  function setBeamVis(b, orb, tele, fire) {
    setVis(b.eyeChargeOrbs || (b.beamChargeOrb ? [b.beamChargeOrb] : []), orb);
    setVis(b.eyeTelegraphs || (b.beamTelegraphPivot ? [b.beamTelegraphPivot] : []), tele);
    setVis(b.eyeBeams || (b.beamGroup ? [b.beamGroup] : []), fire);
    setVis(b.finTips, orb);
  }
  function resetBossBeam(b) {
    if (!b.beamGroup) return;
    b.beamState = 'IDLE';
    b.beamTimer = b.isSerpentine ? (b.subPhase === 'B' ? 0.55 : 0.85) : b.subPhase === 'B' ? 3.6 : 4.8;
    b.beamHitCooldown = 0;
    setBeamVis(b, false, false, false);
  }
  function alignNodes(b, nodes) {
    for (let i = 0; i < nodes.length; i++) {
      nodes[i].position.copy(b.root.worldToLocal(_vA.copy(b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin)));
      nodes[i].lookAt(b.beamTarget);
    }
  }
  function checkBeamRayHit(b, count) {
    for (let i = 0; i < count; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      if (!physicsEngine.intersectsBossBeamPlayer(orig, b.beamTarget, b.isSerpentine)) continue;
      damagePlayer.setNext?.('boss_beam', orig);
      damagePlayer(16);
      b.beamHitCooldown = BEAM_HIT_COOLDOWN_SEC;
      return;
    }
  }
  function stepSingleBarbette(b, bar, dt) {
    bar.barrelPivot.scale?.setScalar?.(stepFlash(bar, dt, 0.2));
    bar.group.getWorldPosition(_vA);
    _vB.copy(kin.shipPos).sub(_vA);
    bar.group.lookAt(kin.shipPos);
    bar.recoil = Math.max(0, bar.recoil - 3.5 * dt);
    bar.barrelPivot.position.z = bar.recoil * 0.55;
    if (b._matricesSynced) bar.group.updateMatrixWorld(true);
    bar.fireCooldown -= dt;
    if (bar.muzzle) {
      const tele =
        b.subPhase !== 'SINKING' && bar.fireCooldown > 0 && bar.fireCooldown <= BARBETTE_TELEGRAPH_WINDOW_SEC;
      bar.muzzle.visible = tele;
      if (tele) bar.muzzle.scale.setScalar(0.35 + (1 - bar.fireCooldown / BARBETTE_TELEGRAPH_WINDOW_SEC) * 1.15);
    }
    if (bar.fireCooldown <= 0 && b.subPhase !== 'SINKING') {
      bar.fireCooldown = (state.level >= 2 ? 1.35 : 1.85) + nextGameplayRandom(state) * 0.9;
      bar.recoil = 1.0;
      _vA.y += 1.1;
      spawnEnemyBolt(_vA, _vB, state.level >= 2 ? 60 : 54);
    }
  }
  function splash(x, z, hx, hz, vy, dens, tag) {
    const p = computeSplashProfile(Math.sqrt(Math.max(0.1, hx * hz)), vy, dens);
    outbox.emit(SIM_EVENT.VFX_WATER_SPLASH, x, 0, z, p.width, tag, '', '', p.height, hx, hz);
    const sx = kin.shipPos.x;
    const d = Math.hypot(x - sx, kin.shipPos.y, z - kin.shipPos.z);
    outbox.emit(SIM_EVENT.AUDIO_WATER_SPLASH, clamp((x - sx) / 18, -1, 1), d, clamp(p.width / 2.2, 0.7, 3.6));
  }
  function stepBastionSink(b, dt, prevT) {
    b.carrierHull.position.y -= 3.2 * dt;
    b.carrierHull.rotation.z = lerp(b.carrierHull.rotation.z, 0.31, 1 - Math.exp(-1.5 * dt));
    invalidateBossMatrices(b);
    if (crossedHz(b.sinkTimer, prevT, b.sinkTimer > 1.5 ? 12 : 6)) {
      _vA.set(
        (nextVfxRandom(state) - 0.5) * 18,
        6 + nextVfxRandom(state) * 6,
        -58 + (nextVfxRandom(state) - 0.5) * 32
      );
      spawnFireball(_vA, b.sinkTimer > 1.8 ? 2.2 : 1.8, false);
    }
    if (crossedHz(b.sinkTimer, prevT, 5)) {
      const sx = Math.sin(b.sinkTimer * 17.3) * 14;
      const sz = -58 + Math.cos(b.sinkTimer * 11.7) * 18;
      splash(sx, sz, 9.6, 22, b.sinkTimer > 1.5 ? 24 : 18, 1.18, 'boss_s1');
    }
  }
  function stepGoliathSink(b, dt, prevT) {
    const gs = b._goliathSink || (b._goliathSink = { podHit: [false, false, false, false], hullHit: false });
    const vy = 5.5 + b.sinkTimer * 12.5;
    b.carrierHull.position.y -= vy * dt;
    b.carrierHull.rotation.z = lerp(b.carrierHull.rotation.z, 0.95, 1 - Math.exp(-1.6 * dt));
    b.carrierHull.rotation.x = lerp(b.carrierHull.rotation.x, 0.42, 1 - Math.exp(-1.4 * dt));
    syncBossMatrices(b, true);
    b.carrierHull.getWorldPosition(_vB);
    if (crossedHz(b.sinkTimer, prevT, b.sinkTimer > 1.3 ? 11 : 6)) {
      const rx = _vB.x + (nextVfxRandom(state) - 0.5) * 16;
      const ry = Math.max(1.2, _vB.y + (nextVfxRandom(state) - 0.5) * 10);
      const rz = _vB.z + (nextVfxRandom(state) - 0.5) * 12;
      spawnFireball(_vA.set(rx, ry, rz), b.sinkTimer > 1.4 ? 2.3 : 1.8, false);
    }
    for (let i = 0; i < b.shieldGens.length; i++) {
      if (gs.podHit[i] || b.shieldGens[i].group.getWorldPosition(_vA).y > 2.2) continue;
      gs.podHit[i] = true;
      splash(_vA.x, _vA.z, 2.8, 2.8, vy, 1.15, 'goliath_pod');
    }
    if (!gs.hullHit && _vB.y <= 4.2) {
      gs.hullHit = true;
      splash(_vB.x, _vB.z, 10.5, 8.5, Math.max(vy, 20), 1.28, 'boss_goliath');
    } else if (gs.hullHit && _vB.y > -12 && crossedHz(b.sinkTimer, prevT, 4.5)) {
      const a = b.sinkTimer * 9.3;
      splash(_vB.x + Math.cos(a) * 7.5, _vB.z + Math.sin(a) * 5.5, 5.2, 4.8, vy, 1.12, 'boss_goliath');
    }
  }
  function emitBoaDeathFb(b, segs) {
    const pick = Math.floor(nextVfxRandom(state) * (segs.length + 1));
    const node = pick === 0 ? b.headGroup : segs[pick - 1]?.group;
    if (!node || node.getWorldPosition(_vA).y < -1.5) return;
    _vA.y = Math.max(0.8, _vA.y);
    spawnFireball(_vA, b.sinkTimer > 1.4 ? 2.1 : 1.65, false, false, null, 2);
  }
  function stepBoaSink(b, dt, prevT) {
    stepBoaDeathCollapse(b, dt);
    syncBossMatrices(b, true);
    const st = b._deathCollapse;
    const hit =
      b._boaDeathSplashed || (b._boaDeathSplashed = { head: false, segs: new Uint8Array(BOA_DEATH_SEGS.length) });
    const segs = b.spineSegments || [];
    if (crossedHz(b.sinkTimer, prevT, b.sinkTimer > 1.3 ? 10 : 6)) emitBoaDeathFb(b, segs);
    if (!hit.head && b.headGroup && b.headGroup.getWorldPosition(_vA).y <= 1.4) {
      hit.head = true;
      splash(_vA.x, _vA.z, 2.8, 3.4, Math.max(Math.abs(st?.headVy || 18), 16), 1.22, 'boa_death_head');
    }
    for (let k = 0; k < BOA_DEATH_SEGS.length; k++) {
      const si = BOA_DEATH_SEGS[k];
      const seg = !hit.segs[k] && segs[si];
      if (!seg?.group || seg.group.getWorldPosition(_vA).y > 1.2) continue;
      hit.segs[k] = 1;
      const vy = Math.max(Math.abs(st?.segVy?.[si] || 15), 13);
      splash(_vA.x, _vA.z, 2.15 * (seg.girth || 1), 2.2, vy, 1.15, 'boa_death_coil');
    }
  }
  function stepBossSink(b, dt) {
    const prevT = b.sinkTimer;
    b.sinkTimer += dt;
    if (b.isSerpentine) stepBoaSink(b, dt, prevT);
    else if (b.isAerial) stepGoliathSink(b, dt, prevT);
    else stepBastionSink(b, dt, prevT);
  }
  function stepBossCorePhaseB(b, dt) {
    const k = 1 - Math.exp(-4 * dt);
    b.shutterL.position.x = lerp(b.shutterL.position.x, -3.4, k);
    b.shutterR.position.x = lerp(b.shutterR.position.x, 3.4, k);
    b.coreSphere.rotation.y += 2.2 * dt;
    if (b.coreHitFlash > 0) b.coreHitFlash = Math.max(0, b.coreHitFlash - dt);
    b.coreSphere.scale.setScalar(
      b.coreHitFlash > 0 ? 1 + (b.coreHitFlash / BOSS_HIT_FLASH_DURATION_SEC) * 0.22 : 1
    );
    if ((b.coreFireTimer -= dt) > 0) return;
    b.coreFireTimer = b.isAerial ? 1.2 : 1.55;
    const emitters = b.isSerpentine && b.eyeSockets ? b.eyeSockets : [b.bridgeCoreGroup];
    for (let ei = 0; ei < emitters.length; ei++) {
      emitters[ei].getWorldPosition(_vA);
      _vB.copy(kin.shipPos).sub(_vA).normalize();
      for (let ai = 0; ai < SPREAD_ANGLES.length; ai++) {
        spawnEnemyBolt(_vA, _vC.copy(_vB).applyAxisAngle(_up, SPREAD_ANGLES[ai]), b.isAerial ? 64 : 58, ai !== 1);
      }
    }
  }
  function stepBossBeamCharge(b, dt) {
    if (b.beamTimer > 0.5) b.beamTarget.lerp(kin.shipPos, 1 - Math.exp(-4.2 * dt));
    alignNodes(b, b.eyeTelegraphs || [b.beamTelegraphPivot]);
    const orbs = b.eyeChargeOrbs || [b.beamChargeOrb];
    const s = 0.55 + (1.55 - b.beamTimer) * 0.9;
    for (let i = 0; i < orbs.length; i++) orbs[i].scale.setScalar(s);
    for (let i = 0; i < b.finTips.length; i++) b.finTips[i].scale.setScalar(0.6 + s * 0.55);
    if (b.beamTimer > 0) return;
    b.beamState = 'FIRE';
    b.beamTimer = b.isSerpentine ? 1.0 : 1.05;
    setBeamVis(b, Boolean(b.isSerpentine), false, true);
    alignNodes(b, b.eyeBeams || [b.beamGroup]);
    outbox.emit(SIM_EVENT.AUDIO_BOSS_BEAM_FIRE);
    state.trauma = clamp(state.trauma + 0.35, 0, 1);
  }
  function stepBossBeamFire(b, dt) {
    const beams = b.eyeBeams || [b.beamGroup];
    if (b.isSerpentine) alignNodes(b, beams);
    const p = 0.88 + Math.sin(state.phaseTimer * 44) * 0.18;
    for (let i = 0; i < beams.length; i++) beams[i].scale.set(p, p, 1);
    b.beamHitCooldown = Math.max(0, b.beamHitCooldown - dt);
    if (b.beamHitCooldown <= 0) checkBeamRayHit(b, beams.length);
    if (b.beamTimer <= 0) resetBossBeam(b);
  }
  function startBeamCharge(b) {
    b.beamState = 'CHARGE';
    b.beamTimer = b.isSerpentine ? (b.subPhase === 'B' ? 1.15 : 1.25) : 1.55;
    b.beamTarget.copy(kin.shipPos);
    setBeamVis(b, true, true, false);
    outbox.emit(SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE);
  }
  function refreshBeamOrigins(b) {
    const src = b.isSerpentine && b.eyeSockets ? b.eyeSockets : [b.bridgeCoreGroup];
    for (let i = 0; i < src.length; i++) {
      const orig = b.beamOrigins ? b.beamOrigins[i] : b.beamOrigin;
      src[i].getWorldPosition(orig);
      if (i === 0) b.beamOrigin.copy(orig);
    }
  }
  function stepBossCentralBeam(b, dt) {
    if (!b.beamGroup || b.subPhase === 'SINKING') return;
    if (b.isSerpentine && b.atkState !== 'STALK') return void (b.beamState !== 'IDLE' && resetBossBeam(b));
    b.beamTimer -= dt;
    if (b.beamState === 'IDLE') return void (b.beamTimer <= 0 && startBeamCharge(b));
    refreshBeamOrigins(b);
    if (b.beamState === 'CHARGE') stepBossBeamCharge(b, dt);
    else stepBossBeamFire(b, dt);
  }
  function stepBoaCombatAI(b, dt) {
    if (!b.isSerpentine || b.subPhase === 'SINKING' || (b.atkTimer = (b.atkTimer || 0) - dt) > 0) return;
    const spec = BOA_ATK_FLOW[b.atkState] || BOA_ATK_FLOW.CONSTRICT;
    b.atkState = spec.next;
    b.atkDur = b.atkTimer = b.subPhase === 'B' ? spec.enrageDur : spec.dur;
    b.atkCycle = (b.atkCycle || 0) + 1;
    if (b.atkState === 'WINDUP') {
      b.strikeAimX = clamp(kin.shipPos.x, -21, 21);
      b.strikeAimY = clamp(kin.shipPos.y, 4.0, 18.0);
      outbox.emit(SIM_EVENT.AUDIO_BOSS_BEAM_CHARGE);
      if (b.atkCycle === 1)
        emitComms(150, 2.8, 'PEPPY // ALERT', 'Mecha-Boa coiling for a fang lunge! Bank hard!', '#ffbe4d');
    } else if (b.atkState === 'CONSTRICT' && b.atkCycle === 2) {
      emitComms(150, 2.8, 'SLIPPY // TECH', 'Dodge those constrictor coils sweeping the river!', '#44f59a');
    }
  }
  const _boaPhysHit = { hit: false, id: null, kind: null, cx: 0, cy: 0, cz: 0 };
  function checkBoaPhysicalHits(b, dt) {
    if (!b.isSerpentine || b.subPhase === 'SINKING') return;
    b.bodyHitCooldown = Math.max(0, (b.bodyHitCooldown || 0) - dt);
    if (b.bodyHitCooldown > 0 || !physicsEngine.intersectsBoaPhysicalPlayer(b, _boaPhysHit)) return;
    _vA.set(_boaPhysHit.cx, _boaPhysHit.cy, _boaPhysHit.cz);
    const dmg = _boaPhysHit.kind === 'boa_head' ? (b.atkState === 'LUNGE' ? 20 : 14) : 15;
    damagePlayer(dmg, false, 'boss_physical', _vA);
    const dx = kin.shipPos.x - _vA.x;
    const dy = kin.shipPos.y - _vA.y;
    kin.shipVel.x += clamp((dx >= 0 ? 1 : -1) * Math.max(14, Math.abs(dx) * 4.5), -24, 24);
    kin.shipVel.y += clamp((dy >= 0 ? 1 : -1) * Math.max(8, Math.abs(dy) * 3.5), -16, 16);
    b.bodyHitCooldown = BOA_BODY_HIT_COOLDOWN_SEC;
  }
  function stepBossRotors(b, dt) {
    for (let i = 0; i < b.shieldGens.length; i++) {
      const g = b.shieldGens[i];
      if (!g.alive) continue;
      const fm = stepFlash(g, dt, 0.22);
      g.rotor.rotation.y += 2.6 * dt;
      g.rotor.rotation.x += 1.4 * dt;
      if (b.isAerial) {
        g.dome.scale.setScalar((1.0 + 0.14 * Math.sin(state.phaseTimer * 7.5 + i * 1.4)) * fm);
        g.rotor.scale.setScalar((0.95 + 0.1 * Math.cos(state.phaseTimer * 9.0 + i)) * fm);
      } else g.rotor.scale.setScalar(fm);
    }
  }
  const syncBossZ = (b) => {
    const rem = Math.max(0, state.bossApproachTargetScrollZ - state.worldScrollZ);
    b.currRootZ = b.root.position.z = (b.baseRootZ ?? b.root.position.z) - rem;
  };
  function applyBastionSwell(b, fade) {
    if (b.isAerial || b.isSerpentine || b.subPhase === 'SINKING') return;
    b.carrierHull.position.y = Math.sin(state.simTime * 1.15) * 0.16 * fade;
    b.carrierHull.rotation.z = Math.sin(state.simTime * 0.85 + 0.7) * 0.014 * fade;
  }
  function syncAnchoredBackdrop() {
    const bd = getBossBackdrop();
    if (!bd?.visible || bd.userData.baseZ === undefined) return;
    bd.userData.currZ = bd.position.z =
      bd.userData.baseZ - Math.max(0, state.bossApproachTargetScrollZ - state.worldScrollZ);
  }
  function stepGoliathHover(b, dt) {
    b.carrierHull.position.x = Math.sin(state.phaseTimer * 0.85) * 4.5;
    b.carrierHull.position.y = GOLIATH_BASE_HOVER_Y + Math.cos(state.phaseTimer * 1.1) * 1.0;
    b.carrierHull.rotation.z = Math.sin(state.phaseTimer * 0.45) * 0.16;
    invalidateBossMatrices(b);
    stepGoliathWaterInteraction(b, dt);
  }
  function stepAnchoredBossApproach(dt) {
    if (!state.bossApproachActive) return;
    if (getLevel(state.level)?.bossArena?.anchoredBoss === false) return syncAnchoredBackdrop();
    const b = getActiveBoss();
    if (!b?.root?.visible) return;
    syncBossZ(b);
    b.root.scale.setScalar(1);
    if (b.isAerial && !b.isSerpentine) stepGoliathHover(b, dt);
    else {
      applyBastionSwell(b, 1);
      invalidateBossMatrices(b);
    }
    stepBossRotors(b, dt);
  }
  function syncPhase2BossPose(b, revReady) {
    const revT = state.bossRevealT ?? 1;
    if (state.bossApproachActive && !revReady) {
      if (b.isSerpentine) {
        syncAnchoredBackdrop();
        b.root.scale.setScalar(lerp(0.84, 1.0, easeInOutCubic(revT)));
      } else {
        syncBossZ(b);
        b.root.scale.setScalar(1);
        applyBastionSwell(b, 1 - clamp(revT, 0, 1));
      }
      return;
    }
    b.root.scale.setScalar(b.isSerpentine && !revReady ? lerp(0.84, 1.0, easeInOutCubic(revT)) : 1);
  }
  function boaWaterCk(s, wx, wy, wz, hx, hz, tag, dt, rev) {
    s.cd = Math.max(0, s.cd - dt);
    if (!s.init) return ((s.init = true), (s.px = wx), (s.py = wy), (s.pz = wz));
    const invDt = dt > 1e-4 ? 1 / dt : 60;
    const vy = Math.abs(wy - s.py) * invDt;
    const hSpd = Math.hypot(wx - s.px, wz - s.pz) * invDt;
    const br = s.py <= 2.0 !== wy <= 2.0;
    if (s.cd <= 0 && (br || (!rev && wy <= 3.8 && hSpd >= 7.0))) {
      s.cd = rev ? 0.24 : 0.44;
      const spd = br ? Math.max(vy, rev ? 24 : 18) : clamp(hSpd * 0.72, 11, 22);
      splash(wx, wz, hx, hz, spd, rev ? 1.42 : 1.15, tag);
    }
    s.px = wx;
    s.py = wy;
    s.pz = wz;
  }
  function stepBoaWaterBreach(b, dt) {
    if (!b.headGroup || dt <= 0) return;
    syncBossMatrices(b);
    const tr =
      b._waterTrack ||
      (b._waterTrack = Array.from({ length: 1 + BOA_BREACH_SEGS.length }, () => ({
        init: false,
        px: 0,
        py: 0,
        pz: 0,
        cd: 0,
      })));
    const rev = state.fsm?.current === GAME_STATE.BOSS_REVEAL && !state.debugBossIngressOff;
    const eRem = rev ? (1 - clamp(state.bossRevealT ?? 1, 0, 1)) ** 3 : 0;
    const oy = BOA_REVEAL_OFFSET.y * eRem;
    const oz = BOA_REVEAL_OFFSET.z * eRem;
    b.headGroup.getWorldPosition(_vA);
    boaWaterCk(tr[0], _vA.x, _vA.y + oy, _vA.z + oz, 2.6, 3.2, rev ? 'boa_reveal_head' : 'boa_head', dt, rev);
    const segs = b.spineSegments || [];
    for (let k = 0; k < BOA_BREACH_SEGS.length; k++) {
      const seg = segs[BOA_BREACH_SEGS[k]];
      if (!seg?.group) continue;
      seg.group.getWorldPosition(_vA);
      boaWaterCk(
        tr[k + 1],
        _vA.x,
        _vA.y + oy,
        _vA.z + oz,
        2.15 * (seg.girth || 1),
        2.2,
        rev ? 'boa_reveal_coil' : 'boa_coil',
        dt,
        rev
      );
    }
  }
  function evalGoliathWaterTip(s, wx, wy, wz, dt) {
    s.cd = Math.max(0, s.cd - dt);
    if (!s.init) return ((s.init = true), (s.py = wy));
    const br = s.py <= 1.0 !== wy <= 1.0;
    if (s.cd <= 0 && (br || wy <= 0.85)) {
      const vy = Math.abs(wy - s.py) * (dt > 1e-4 ? 1 / dt : 60);
      s.cd = br ? 0.34 : 0.42;
      const spd = br ? clamp(Math.max(vy, 16), 14, 22) : 13.5;
      splash(wx, wz, br ? 1.5 : 1.35, br ? 1.9 : 1.75, spd, br ? 1.15 : 1.05, 'goliath_blade');
    }
    s.py = wy;
  }
  function stepGoliathWaterInteraction(b, dt) {
    if (!b?.isAerial || b.isSerpentine || b.subPhase === 'SINKING' || dt <= 0 || b.root.position.z < -240) return;
    syncBossMatrices(b);
    b.carrierHull.getWorldPosition(_vB);
    const tips = b.finTips || [];
    const tr =
      b._goliathWaterTrack ||
      (b._goliathWaterTrack = Array.from({ length: tips.length + 1 }, () => ({ init: false, py: 20, cd: 0 })));
    for (let i = 0; i < tips.length; i++) {
      tips[i].getWorldPosition(_vA);
      const tHit = _vA.y < 0 && _vB.y > _vA.y + 0.1 ? clamp(_vB.y / (_vB.y - _vA.y), 0.25, 1) : 1;
      evalGoliathWaterTip(tr[i], lerp(_vB.x, _vA.x, tHit), _vA.y, lerp(_vB.z, _vA.z - 0.5, tHit), dt);
    }
    const lowPod = b.shieldGens?.[3];
    const slot = tr[tips.length];
    if (!lowPod?.alive || !slot) return;
    slot.cd = Math.max(0, slot.cd - dt);
    if (lowPod.group.getWorldPosition(_vA).y <= 3.0 && slot.cd <= 0) {
      slot.cd = 0.52;
      splash(_vA.x, _vA.z, 2.0, 2.0, 12.0, 0.95, 'goliath_pod_skim');
    }
  }
  function stepActiveBossMotion(b, dt, revealReady) {
    if (b.subPhase === 'SINKING') return;
    if (b.isSerpentine) {
      stepBoaCombatAI(b, dt);
      stepBoaKinematics(b, state.phaseTimer, kin.shipPos, dt);
      invalidateBossMatrices(b);
      stepBoaWaterBreach(b, dt);
      if (revealReady) checkBoaPhysicalHits(b, dt);
    } else if (b.isAerial) stepGoliathHover(b, dt);
  }
  function stepBossWeapons(b, dt) {
    if (b.barbettes?.length) syncBossMatrices(b);
    for (let i = 0; i < b.barbettes.length; i++)
      if (b.barbettes[i].alive) stepSingleBarbette(b, b.barbettes[i], dt);
    stepBossCentralBeam(b, dt);
  }
  function stepPhase2Boss(dt) {
    const b = getActiveBoss();
    state.phaseTimer += dt;
    const revReady = getStateCaps(state.fsm.current).bossAiActive;
    syncPhase2BossPose(b, revReady);
    invalidateBossMatrices(b);
    stepActiveBossMotion(b, dt, revReady);
    stepBossRotors(b, dt);
    if (revReady) stepBossWeapons(b, dt);
    if (b.subPhase === 'B' && revReady) stepBossCorePhaseB(b, dt);
    else if (b.subPhase === 'SINKING') stepBossSink(b, dt);
  }
  return { resetBossSubparts, pushBossIntroComms, resetBossBeam, stepAnchoredBossApproach, stepPhase2Boss };
}
