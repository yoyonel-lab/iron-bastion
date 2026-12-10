import * as THREE from 'three';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';
import {
  LEVEL_HUD_META,
  formatMissionClock,
  classifyShieldStatus,
  isCriticalVitals,
  formatCriticalObjective,
  formatTransitionCountdown,
  formatDriftChip,
  resolveBossPhaseIndex,
} from './statusStrings.js';
import { createHudOverlays } from './hudOverlays.js';
import { createReticleOverlay } from './reticleOverlay.js';
import { setCachedText, setCachedStyle, setCachedClass } from './domFast.js';

const _lockPos = new THREE.Vector3();
const AIRFRAME_PART_IDS = [
  'core',
  'gdiff_l',
  'gdiff_r',
  'wing_inner_l',
  'wing_inner_r',
  'wing_tip_l',
  'wing_tip_r',
];
const AF_CLASSES = ['af-intact', 'af-worn', 'af-crit', 'af-lost'];
const AF_STATUS_CLASSES = ['af-ok', 'af-warn', 'af-crit'];
const SHIELD_CHIP_CLASSES = ['safe', 'warn', 'crit'];
const VAL_SEV_CLASSES = ['is-warn', 'is-crit'];
const AIRFRAME_NOMINAL_STATUS = Object.freeze({ text: 'NOMINAL', sev: 'af-ok', nominal: true });
const PROF_BASE_FIELDS = [
  ['prof-res', 'res'],
  ['prof-draw', 'draw'],
  ['prof-mem', 'mem'],
  ['prof-vram', 'vram'],
  ['prof-arena', 'arena'],
  ['prof-fsm', 'fsm'],
  ['prof-cpu-sim', 'cpuSim'],
  ['prof-cpu-prep', 'cpuPrep'],
  ['prof-cpu-sub', 'cpuSub'],
  ['prof-gpu-scene', 'gpuScene'],
  ['prof-gpu-bloom', 'gpuBloom'],
  ['prof-gpu-grade', 'gpuGrade'],
  ['prof-w-refl', 'wRefl'],
  ['prof-w-pen', 'wPen'],
];
const PROF_SH_FIELDS = [
  ['prof-sh-frame', 'shFrame'],
  ['prof-sh-bake', 'shBake'],
  ['prof-sh-cfg', 'shCfg'],
  ['prof-sh-vram', 'shVram'],
];
const PROF_AUD_FIELDS = [
  ['prof-aud-state', 'audState'],
  ['prof-aud-lat', 'audLat'],
  ['prof-aud-voices', 'audVoices'],
  ['prof-aud-peak', 'audPeak'],
];

function classifyPartState(part) {
  if (part.detached) return 'af-lost';
  const r = part.maxHp > 0 ? part.hp / part.maxHp : 1;
  return r < 0.3 ? 'af-crit' : r < 0.65 ? 'af-worn' : 'af-intact';
}

function classifyAirframeFallback(perf, parts) {
  if (parts.core && parts.core.hp / parts.core.maxHp < 0.4) return 'CORE CRIT';
  return perf.integrityPct <= 40 ? 'CRITICAL' : perf.integrityPct < 70 ? 'CAUTION' : 'HULL WORN';
}

function formatAirframeStatus(perf, parts) {
  if (perf.detachedCount === 0 && perf.integrityPct >= 85) return AIRFRAME_NOMINAL_STATUS;
  const tags = [];
  if (Math.abs(perf.driftX) >= 0.5) tags.push(perf.driftX > 0 ? 'DRIFT R' : 'DRIFT L');
  if (perf.lostGdiffs > 0) tags.push(`G-DIFF -${perf.lostGdiffs}`);
  const lostGuns = Number(!perf.leftCannonOnline) + Number(!perf.rightCannonOnline);
  if (lostGuns > 0) tags.push(`GUN -${lostGuns}`);
  return {
    text: tags.length > 0 ? tags.slice(0, 2).join(' · ') : classifyAirframeFallback(perf, parts),
    sev: perf.lostGdiffs >= 2 || perf.integrityPct <= 40 ? 'af-crit' : 'af-warn',
    nominal: false,
  };
}

function sumAliveGenHp(shieldGens) {
  let genHp = 0,
    genMax = 0,
    aliveCount = 0;
  const list = Array.isArray(shieldGens) ? shieldGens : [];
  for (let i = 0; i < list.length; i++) {
    genMax += list[i].maxHp;
    if (list[i].alive) {
      genHp += list[i].hp;
      aliveCount++;
    }
  }
  return { pct: genMax > 0 ? (genHp / genMax) * 100 : 0, aliveCount, total: list.length };
}

function syncPipStrip(container, activeCount, totalCount) {
  const pips = container?.children;
  if (!pips) return;
  for (let i = 0; i < pips.length; i++) {
    pips[i].style.display = i < totalCount ? '' : 'none';
    pips[i].classList?.toggle('off', i >= activeCount);
  }
}

function writeProfList(pairs, snap) {
  for (let i = 0; i < pairs.length; i++) {
    const [el, key] = pairs[i];
    const val = snap[key];
    if (el && val !== null && val !== undefined) el.textContent = val;
  }
}

/**
 * Updates HUD bars, score, mission clock, lock-on reticle, boss plate, off-screen chevrons,
 * 200ms telemetry (FPS, ms, 1% low), and F2 Hardware Profiler DOM via `profilerProvider`.
 */
export function createHudController({
  state,
  arwing = null,
  boss,
  canyonBoss = null,
  boaBoss = null,
  arenas,
  camera,
  settings,
  profilerProvider = null,
  onFpsSample = null,
  isProfilerOpen = () => false,
  isGamepadActive = () => false,
  getGamepadFamily = () => state?.gamepadFamily || 'xbox',
  onCriticalAlert = null,
  onCriticalChange = null,
}) {
  let lastTelUpdate = performance.now();
  let prevHudMs = lastTelUpdate;
  const sortScratch = new Float64Array(120);
  const domCache = Object.create(null);
  const overlayArgs = {
    state,
    arenas,
    activeBoss: null,
    camera,
    sectorTagKey: '',
    isBossUi: false,
    isBossCombat: false,
    isCoreExposed: false,
    isCritical: false,
    visualDt: 0,
  };
  const overlays = createHudOverlays({ isGamepadActive, getGamepadFamily, onCriticalAlert, onCriticalChange });
  const reticleOverlay = createReticleOverlay();

  const $ = (id) => document.getElementById(id);
  const setText = (el, k, v) => setCachedText(domCache, el, k, v);
  const setStyle = (el, p, k, v) => setCachedStyle(domCache, el, p, k, v);
  const setClass = (el, k, c, on) => setCachedClass(domCache, el, k, c, on);

  function setBarScale(el, key, ratio) {
    const q = Math.round(Math.max(0, Math.min(1, ratio)) * 1000);
    if (domCache[`${key}_q`] === q) return;
    domCache[`${key}_q`] = q;
    setStyle(el, 'transform', key, `scaleX(${(q / 1000).toFixed(3)})`);
  }

  function setIntPctText(el, key, intKey, val) {
    if (domCache[intKey] === val) return;
    domCache[intKey] = val;
    setText(el, key, `${val}%`);
  }

  function swapClass(el, cacheKey, nextCls, group) {
    if (!el || domCache[cacheKey] === nextCls) return;
    domCache[cacheKey] = nextCls;
    for (let i = 0; i < group.length; i++) el.classList.toggle(group[i], group[i] === nextCls);
  }

  const elShieldPct = $('shield-pct'),
    elShieldBar = $('shield-bar'),
    elShieldStatus = $('shield-status'),
    elShieldStatusTxt = $('shield-status-txt');
  const elBoostPct = $('boost-pct'),
    elBoostBar = $('boost-bar');
  const elAirframeBar = $('airframe-bar'),
    elAirframeHud = $('airframe-hud'),
    elAirframePct = $('airframe-pct'),
    elAirframeStatus = $('airframe-status');
  const elWeaponTier = $('weapon-tier'),
    elBombPips = $('bomb-pips'),
    elDriftChip = $('drift-chip');
  const elScoreVal = $('score-val'),
    elSectorScoreVal = $('sector-score-val'),
    elSectorCountdown = $('sector-countdown'),
    elMissionClock = $('mission-clock');
  const elLockHud = $('lock-hud'),
    elLockTag = $('lock-tag'),
    elPhaseTag = $('phase-tag'),
    elSectorObj = $('sector-obj');
  const elBossPanel = $('boss-panel'),
    elBossEyebrow = $('boss-eyebrow'),
    elBossLabel = $('boss-label'),
    elBossPct = $('boss-pct'),
    elBossBar = $('boss-bar'),
    elBossClock = $('boss-clock'),
    elBossCoreChip = $('boss-core-chip'),
    elBossBarricadePips = $('boss-barricade-pips');
  const elBossPhaseChips = [$('boss-p1'), $('boss-p2'), $('boss-p3')];
  const elTelFps = $('tel-fps'),
    elTelMs = $('tel-ms'),
    elTelLow = $('tel-low');
  const bindProf = (list) => list.map(([id, k]) => [$(id), k]);
  const profBaseEls = bindProf(PROF_BASE_FIELDS);
  const profShEls = bindProf(PROF_SH_FIELDS);
  const profAudEls = bindProf(PROF_AUD_FIELDS);
  const elAirframeParts = Object.fromEntries(AIRFRAME_PART_IDS.map((id) => [id, $(`af-${id}`)]));

  function updateShieldVitals() {
    const sh = Math.round(state.shield);
    const st = classifyShieldStatus(sh, (state.phaseInvulnTimer || 0) > 0);
    setIntPctText(elShieldPct, 'shPct', 'shPctInt', sh);
    swapClass(elShieldPct, 'shValSev', sh <= 30 ? 'is-crit' : sh < 70 ? 'is-warn' : '', VAL_SEV_CLASSES);
    setBarScale(elShieldBar, 'shW', sh / 100);
    setClass(elShieldBar, 'shBarFuel', 'fuel', st.level === 'warn');
    setClass(elShieldBar, 'shBarLow', 'low', st.level === 'crit');
    setClass(elShieldBar, 'shBarPulse', 'is-pulsing', st.level === 'crit');
    if (elShieldStatus) {
      setClass(elShieldStatus, 'shStHide', 'is-hidden', !st.visible);
      if (st.visible) {
        swapClass(elShieldStatus, 'shChip', st.level, SHIELD_CHIP_CLASSES);
        setText(elShieldStatusTxt, 'shChipTxt', st.label);
      }
    }
    return st.level === 'crit';
  }

  function updateAirframeHud(shieldPulsing) {
    const ds = state.shipDamage;
    if (!ds) return;
    const { parts, perf } = ds;
    for (let i = 0; i < AIRFRAME_PART_IDS.length; i++) {
      const id = AIRFRAME_PART_IDS[i];
      if (parts[id]) swapClass(elAirframeParts[id], `af_${id}`, classifyPartState(parts[id]), AF_CLASSES);
    }
    const pct = perf.integrityPct;
    setIntPctText(elAirframePct, 'afPct', 'afPctInt', pct);
    swapClass(elAirframePct, 'afValSev', pct <= 40 ? 'is-crit' : pct < 70 ? 'is-warn' : '', VAL_SEV_CLASSES);
    setBarScale(elAirframeBar, 'afW', pct / 100);
    setClass(elAirframeBar, 'afBarHp', 'hp', pct >= 70);
    setClass(elAirframeBar, 'afBarFuel', 'fuel', pct > 40 && pct < 70);
    setClass(elAirframeBar, 'afBarLow', 'low', pct <= 40);
    setClass(elAirframeBar, 'afBarPulse', 'is-pulsing', pct <= 40 && !shieldPulsing);
    setClass(elAirframeHud, 'afHudHide', 'is-hidden', perf.detachedCount === 0 && pct >= 100);
    if (elAirframeStatus) {
      const st = formatAirframeStatus(perf, parts);
      setText(elAirframeStatus, 'afSt', st.text);
      swapClass(elAirframeStatus, 'afSev', st.sev, AF_STATUS_CLASSES);
      setClass(elAirframeStatus, 'afStHide', 'is-hidden', st.nominal);
    }
    const driftLabel = formatDriftChip(perf.driftX);
    setClass(elDriftChip, 'driftHide', 'is-hidden', !driftLabel);
    if (driftLabel) setText(elDriftChip, 'driftTxt', driftLabel);
  }

  const resolveActiveBoss = () =>
    state.level === 3 && boaBoss ? boaBoss : state.level === 2 && canyonBoss ? canyonBoss : boss;

  function updateLockHud() {
    const tgt = state.lockedTarget;
    if (!tgt?.alive || (tgt.genId || 0) !== state.lockedTargetGen || !getStateCaps(state.fsm.current).canLock) {
      if (domCache.lockActive) {
        domCache.lockActive = false;
        elLockHud?.classList.remove('active');
      }
      return;
    }
    const activeBoss = resolveActiveBoss();
    let tag = 'LOCK';
    if (tgt.isBossGen) {
      tgt.gen.group.getWorldPosition(_lockPos);
      if (!activeBoss.isAerial) _lockPos.y += 2;
      tag = 'GEN LOCK';
    } else if (tgt.isBossCore) {
      activeBoss.bridgeCoreGroup.getWorldPosition(_lockPos);
      tag = 'CORE LOCK';
    } else {
      _lockPos.copy(tgt.mesh.position);
    }
    _lockPos.project(camera);
    const lx = Math.round((_lockPos.x * 0.5 + 0.5) * window.innerWidth);
    const ly = Math.round((-_lockPos.y * 0.5 + 0.5) * window.innerHeight);
    setStyle(elLockHud, 'transform', 'lockTf', `translate3d(${lx}px, ${ly}px, 0)`);
    setText(elLockTag, 'lockTag', tag);
    if (!domCache.lockActive) {
      domCache.lockActive = true;
      elLockHud?.classList.add('active');
    }
  }

  function updateBossPhaseChips(meta, phaseIdx) {
    const key = `${state.level}:${phaseIdx}`;
    if (domCache.bossPhaseKey === key) return;
    domCache.bossPhaseKey = key;
    for (let i = 0; i < elBossPhaseChips.length; i++) {
      const chip = elBossPhaseChips[i];
      if (!chip) continue;
      setText(chip, `bpTxt_${i}`, meta.phases[i] || `P${i + 1}`);
      setClass(chip, `bpOn_${i}`, 'on', i + 1 === phaseIdx);
      setClass(chip, `bpDone_${i}`, 'done', i + 1 < phaseIdx);
    }
  }

  function updateCorridorBossHud(meta, isCritical, clockStr) {
    const plateauTag = state.level === 3 && state.plateauY > 1 ? `${meta.p1Tag} // PLATEAU` : meta.p1Tag;
    const approaching = state.fsm.current === GAME_STATE.BOSS_APPROACH;
    const objTxt = isCritical
      ? formatCriticalObjective({
          phase: 1,
          phase1Duration: state.phase1Duration,
          phaseTimer: state.phaseTimer,
          worldSpeed: state.worldSpeed,
        })
      : approaching
        ? meta.objectiveApproach
        : meta.objectiveP1;
    setText(elPhaseTag, 'phaseTag', approaching ? `${meta.p1Tag} // ALERT` : plateauTag);
    setText(elSectorObj, 'sectObj', objTxt);
    setText(elBossLabel, 'bossLbl', approaching ? `INCOMING ${meta.bossName}` : `APPROACHING ${meta.bossName}`);
    setBarScale(
      elBossBar,
      'bossW',
      approaching ? 1 : Math.round((state.phaseTimer / state.phase1Duration) * 100) / 100
    );
    setClass(elBossPanel, 'bossHide', 'is-hidden', !approaching);
    setClass(elBossCoreChip, 'bossCoreHide', 'is-hidden', true);
    if (approaching) {
      setText(elBossEyebrow, 'bossEye', meta.bossEyebrow);
      setText(elBossClock, 'bossClk', clockStr);
      setText(elBossPct, 'bossPct', 'ALERT');
      updateBossPhaseChips(meta, 1);
    }
    return {
      sectorTagKey: `${state.level}:${plateauTag}:${approaching ? 1 : 0}`,
      isBossUi: approaching,
      isBossCombat: false,
      isCoreExposed: false,
      activeBoss: null,
    };
  }

  function updateBossHud(clockStr, shieldPulsing, isCritical) {
    const meta = LEVEL_HUD_META[state.level] || LEVEL_HUD_META[1];
    if (state.fsm.activePhase === 1) return updateCorridorBossHud(meta, isCritical, clockStr);
    setText(elBossEyebrow, 'bossEye', meta.bossEyebrow);
    setText(elBossClock, 'bossClk', clockStr);
    setText(elPhaseTag, 'phaseTag', meta.p2Tag);
    setClass(elBossPanel, 'bossHide', 'is-hidden', false);
    const activeBoss = resolveActiveBoss();
    const genInfo = sumAliveGenHp(activeBoss.shieldGens);
    updateBossPhaseChips(meta, resolveBossPhaseIndex(activeBoss));
    const isCoreExposed = activeBoss.subPhase === 'B';
    const barricadeAlive = isCoreExposed || activeBoss.subPhase === 'SINKING' ? 0 : genInfo.aliveCount;
    const barricadeTotal = Math.min(4, Math.max(3, genInfo.total));
    const barricadeKey = `${barricadeAlive}:${barricadeTotal}`;
    if (domCache.bossBarricadeKey !== barricadeKey) {
      domCache.bossBarricadeKey = barricadeKey;
      syncPipStrip(elBossBarricadePips, barricadeAlive, barricadeTotal);
    }
    const unifiedPct =
      activeBoss.subPhase === 'A'
        ? 50 + genInfo.pct * 0.5
        : (activeBoss.coreMaxHp > 0 ? Math.max(0, activeBoss.coreHp / activeBoss.coreMaxHp) : 0) * 50;
    setText(elBossLabel, 'bossLbl', meta.bossFullTitle);
    setText(elBossPct, 'bossPct', `${Math.ceil(unifiedPct)}%`);
    setBarScale(elBossBar, 'bossW', unifiedPct / 100);
    setClass(elBossCoreChip, 'bossCoreHide', 'is-hidden', !isCoreExposed);
    setClass(elBossCoreChip, 'bossCorePulse', 'is-pulsing', isCoreExposed && !shieldPulsing);
    return { sectorTagKey: meta.p2Tag, isBossUi: true, isBossCombat: true, isCoreExposed, activeBoss };
  }

  function updateProfilerDom(nowMs, loopStats) {
    const snap = profilerProvider?.read?.(nowMs, loopStats);
    if (!snap) return;
    writeProfList(profBaseEls, snap);
    if (snap.shFrame !== null) writeProfList(profShEls, snap);
    if (snap.audState !== null) writeProfList(profAudEls, snap);
  }

  function updateTelemetryHud(nowMs, loopStats) {
    if (nowMs - lastTelUpdate < 200) return;
    const { frameHistoryMs, frameCount } = loopStats;
    let sum = 0;
    const n = frameCount || 1;
    for (let i = 0; i < n; i++) {
      const v = frameHistoryMs[i];
      sum += v;
      sortScratch[i] = v;
    }
    const avgDt = frameCount > 0 ? sum / n : 16.67;
    const slice = sortScratch.subarray(0, n);
    slice.sort();
    const k1 = Math.max(1, Math.ceil(n * 0.01));
    let slow1Sum = 0;
    for (let i = n - k1; i < n; i++) slow1Sum += slice[i];
    const low1Ms = slow1Sum / k1 || avgDt;
    const fps = Math.round(1000 / Math.max(0.5, avgDt));
    const low1 = Math.round(1000 / Math.max(0.5, low1Ms));
    loopStats.lastAvgDtMs = avgDt;
    loopStats.lastLow1Fps = low1;
    loopStats.lastMaxDtMs = slice[n - 1] || avgDt;
    const profOpen = isProfilerOpen();
    if (settings.showFps !== false || profOpen) {
      setText(elTelFps, 'telFps', `${fps} FPS`);
      setText(elTelMs, 'telMs', `${avgDt.toFixed(1)} ms`);
      setText(elTelLow, 'telLow', `1% ${low1}`);
    }
    if (profOpen) updateProfilerDom(nowMs, loopStats);
    const caps = getStateCaps(state.fsm.current);
    onFpsSample?.(fps, Boolean(caps.started && !caps.simFrozen), low1);
    lastTelUpdate = nowMs;
  }

  function getCachedClockAndScore() {
    const clockSec = Math.max(0, Math.floor(Number.isFinite(state.simTime) ? state.simTime : 0));
    if (domCache.clockSec !== clockSec) {
      domCache.clockSec = clockSec;
      domCache.clockStr = formatMissionClock(clockSec);
      setText(elMissionClock, 'mClock', domCache.clockStr);
    }
    const scoreInt = state.score | 0;
    if (domCache.scoreInt !== scoreInt) {
      domCache.scoreInt = scoreInt;
      domCache.scoreStr = String(state.score).padStart(6, '0');
      setText(elScoreVal, 'score', domCache.scoreStr);
    }
  }

  function updateHud(nowMs, loopStats) {
    const shieldPulsing = updateShieldVitals();
    const bo = Math.round(state.boost);
    setIntPctText(elBoostPct, 'boPct', 'boPctInt', bo);
    setBarScale(elBoostBar, 'boW', bo / 100);
    const fsmCur = state.fsm.current;
    const caps = getStateCaps(fsmCur);
    const weaponsHeld = !caps.canFire;
    const baseWpn = state.weaponTier === 1 ? 'SINGLE' : state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER';
    setText(elWeaponTier, 'wpn', weaponsHeld ? 'WEAPONS HOLD' : baseWpn);
    setStyle(elWeaponTier, 'opacity', 'wpnOp', weaponsHeld ? '0.55' : '1');
    if (domCache.bombs !== state.bombs) {
      domCache.bombs = state.bombs;
      syncPipStrip(elBombPips, Math.max(0, state.bombs | 0), 3);
    }
    getCachedClockAndScore();
    const inTransition = fsmCur === GAME_STATE.STAGE_WARP;
    if (inTransition) {
      setText(elSectorScoreVal, 'sectScore', domCache.scoreStr || '000000');
      const remSec = Math.max(0, (state.transition?.dur || 1.8) - (state.transition?.t || 0));
      setText(elSectorCountdown, 'sectCd', formatTransitionCountdown(remSec));
    }
    updateAirframeHud(shieldPulsing);
    updateLockHud();
    reticleOverlay.update(arwing, camera, state);
    const isCritical =
      caps.started &&
      !caps.ended &&
      !inTransition &&
      isCriticalVitals(Math.round(state.shield), state.shipDamage?.perf?.integrityPct ?? 100);
    const bossCtx = updateBossHud(domCache.clockStr || '00:00', shieldPulsing, isCritical);
    if (nowMs < prevHudMs) prevHudMs = Math.max(0, nowMs - 16.6667);
    const visualDt = caps.simFrozen ? 0 : Math.min(0.06, Math.max(0, (nowMs - prevHudMs) / 1000));
    prevHudMs = nowMs;
    Object.assign(overlayArgs, bossCtx);
    overlayArgs.isCritical = isCritical;
    overlayArgs.visualDt = visualDt;
    overlays.update(overlayArgs);
    updateTelemetryHud(nowMs, loopStats);
  }

  return {
    updateHud,
    enqueueScorePop: (delta, x, y, z) => overlays.enqueueScorePop(delta, x, y, z),
    getRunMetrics: () => overlays.getRunMetrics(),
  };
}
