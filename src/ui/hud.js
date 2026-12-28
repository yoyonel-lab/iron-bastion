// @ts-check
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
  formatForkLaneLabel,
  formatV2ActTag,
  resolveBossPhaseIndex,
} from './statusStrings.js';
import { createHudOverlays } from './hudOverlays.js';
import { createReticleOverlay } from './reticleOverlay.js';
import { setCachedText, setCachedStyle, setCachedClass } from './domFast.js';

const _lockPos = new THREE.Vector3();
const SORT_SCRATCH_CAP = 120;
const TELEMETRY_UPDATE_MS = 200;
const MAX_BOMB_SLOTS = 3;
const AIRFRAME_PART_IDS = 'core gdiff_l gdiff_r wing_inner_l wing_inner_r wing_tip_l wing_tip_r'.split(' ');
const AF_CLASSES = 'af-intact af-worn af-crit af-lost'.split(' ');
const AF_STATUS_CLASSES = 'af-ok af-warn af-crit'.split(' ');
const SHIELD_CHIP_CLASSES = 'safe warn crit'.split(' ');
const VAL_SEV_CLASSES = 'is-warn is-crit'.split(' ');
const AIRFRAME_NOMINAL_STATUS = Object.freeze({ text: 'NOMINAL', sev: 'af-ok', nominal: true });
const parseProfPairs = (s) => s.split(' ').map((p) => p.split(':'));
const PROF_BASE_FIELDS = parseProfPairs(
  'prof-res:res prof-draw:draw prof-mem:mem prof-vram:vram prof-arena:arena prof-fsm:fsm prof-cpu-sim:cpuSim prof-cpu-prep:cpuPrep prof-cpu-sub:cpuSub prof-gpu-scene:gpuScene prof-gpu-bloom:gpuBloom prof-gpu-grade:gpuGrade prof-w-refl:wRefl prof-w-pen:wPen'
);
const PROF_SH_FIELDS = parseProfPairs(
  'prof-sh-frame:shFrame prof-sh-bake:shBake prof-sh-cfg:shCfg prof-sh-vram:shVram'
);
const PROF_AUD_FIELDS = parseProfPairs(
  'prof-aud-state:audState prof-aud-lat:audLat prof-aud-voices:audVoices prof-aud-peak:audPeak'
);

function classifyPartState(part) {
  if (part.detached) return 'af-lost';
  const r = part.maxHp > 0 ? part.hp / part.maxHp : 1;
  return r < 0.3 ? 'af-crit' : r < 0.65 ? 'af-worn' : 'af-intact';
}

const classifyAirframeFallback = (perf, parts) =>
  parts.core && parts.core.hp / parts.core.maxHp < 0.4
    ? 'CORE CRIT'
    : perf.integrityPct <= 40
      ? 'CRITICAL'
      : perf.integrityPct < 70
        ? 'CAUTION'
        : 'HULL WORN';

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
  for (const g of list) {
    genMax += g.maxHp;
    if (g.alive) {
      genHp += g.hp;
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

function pickForkGates(gates) {
  let l = gates[0],
    r = l;
  for (const g of gates) {
    const m = g.uRange[0] + g.uRange[1];
    if (m < l.uRange[0] + l.uRange[1]) l = g;
    if (m > r.uRange[0] + r.uRange[1]) r = g;
  }
  return [l, r];
}

function writeProfList(pairs, snap) {
  for (const [el, key] of pairs) if (el && snap[key] != null) el.textContent = snap[key];
}

/**
 * Updates HUD bars, score, mission clock, lock-on reticle, boss plate, off-screen chevrons, telemetry & F2 profiler.
 * Uses pre-allocated `Float64Array` scratch and `domCache` to keep hot frames zero-GC and zero-layout-thrash.
 * @param {object} opts HUD controller dependencies.
 * @param {any} opts.state Mutable simulation state.
 * @param {any} [opts.arwing=null] Player Arwing rig (for reticle/aim transforms).
 * @param {any} opts.boss Sector 1 boss instance.
 * @param {any} [opts.canyonBoss=null] Sector 2 boss instance.
 * @param {any} [opts.boaBoss=null] Sector 3 boss instance.
 * @param {any} opts.arenas Active sector arena slots.
 * @param {THREE.Camera} opts.camera Active Three.js render camera.
 * @param {Record<string, any>} opts.settings Live settings object.
 * @param {{ read?: (nowMs: number, loopStats: any) => any }|null} [opts.profilerProvider=null] F2 profiler snapshot provider.
 * @param {((fps: number, activePlay: boolean, low1: number) => void)|null} [opts.onFpsSample=null] Telemetry FPS callback.
 * @param {() => boolean} [opts.isProfilerOpen] Predicate returning whether F2 profiler is open.
 * @param {() => boolean} [opts.isGamepadActive] Predicate returning whether gamepad input is active.
 * @param {() => string} [opts.getGamepadFamily] Returns active gamepad glyph family.
 * @param {((kind: 'shield'|'airframe') => void)|null} [opts.onCriticalAlert=null] Throttled critical alert callback.
 * @param {((isCritical: boolean) => void)|null} [opts.onCriticalChange=null] Critical state change callback.
 * @returns {{ updateHud: (nowMs: number, loopStats: any) => void, enqueueScorePop: (delta: number, x: number, y: number, z: number) => void, getRunMetrics: () => { bestCombo: number, damageTaken: number } }}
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
  let lastTelUpdate = performance.now(),
    prevHudMs = lastTelUpdate;
  const sortScratch = new Float64Array(SORT_SCRATCH_CAP);
  /** @type {Record<string, any>} */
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
    for (const c of group) el.classList.toggle(c, c === nextCls);
  }

  const [
    elShieldPct,
    elShieldBar,
    elShieldStatus,
    elShieldStatusTxt,
    elBoostPct,
    elBoostBar,
    elAirframeBar,
    elAirframeHud,
    elAirframePct,
    elAirframeStatus,
    elWeaponTier,
    elBombPips,
    elDriftChip,
    elScoreVal,
    elSectorScoreVal,
    elSectorCountdown,
    elMissionClock,
    elLockHud,
    elLockTag,
    elPhaseTag,
    elSectorObj,
    elForkGuide,
    elForkLeft,
    elForkDist,
    elForkRight,
    elBossPanel,
    elBossEyebrow,
    elBossLabel,
    elBossPct,
    elBossBar,
    elBossClock,
    elBossCoreChip,
    elBossBarricadePips,
    elTelFps,
    elTelMs,
    elTelLow,
  ] =
    'shield-pct shield-bar shield-status shield-status-txt boost-pct boost-bar airframe-bar airframe-hud airframe-pct airframe-status weapon-tier bomb-pips drift-chip score-val sector-score-val sector-countdown mission-clock lock-hud lock-tag phase-tag sector-obj hud-fork-guide fork-left fork-dist fork-right boss-panel boss-eyebrow boss-label boss-pct boss-bar boss-clock boss-core-chip boss-barricade-pips tel-fps tel-ms tel-low'
      .split(' ')
      .map($);
  const elBossPhaseChips = ['boss-p1', 'boss-p2', 'boss-p3'].map($);
  const bindProf = (list) => list.map(([id, k]) => [$(id), k]);
  const [profBaseEls, profShEls, profAudEls] = [PROF_BASE_FIELDS, PROF_SH_FIELDS, PROF_AUD_FIELDS].map(bindProf);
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
    for (const id of AIRFRAME_PART_IDS)
      if (parts[id]) swapClass(elAirframeParts[id], `af_${id}`, classifyPartState(parts[id]), AF_CLASSES);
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

  const resolveActiveBoss = () => {
    if (boaBoss?.root?.visible) return boaBoss;
    if (canyonBoss?.root?.visible) return canyonBoss;
    if (boss?.root?.visible) return boss;
    return state.level === 3 && boaBoss ? boaBoss : state.level === 2 && canyonBoss ? canyonBoss : boss;
  };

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
    } else _lockPos.copy(tgt.mesh.position);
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
    elBossPhaseChips.forEach((chip, i) => {
      if (!chip) return;
      setText(chip, `bpTxt_${i}`, meta.phases[i] || `P${i + 1}`);
      setClass(chip, `bpOn_${i}`, 'on', i + 1 === phaseIdx);
      setClass(chip, `bpDone_${i}`, 'done', i + 1 < phaseIdx);
    });
  }

  function updateForkGuideHud() {
    const rail = state.v2Rail;
    const gates = rail && state.fsm.activePhase === 1 && rail.telegraphActive ? rail.telegraphGates : null;
    const show = Boolean(gates?.length);
    setClass(elForkGuide, 'fgH', 'is-hidden', !show);
    if (!show) return;
    const [l, r] = pickForkGates(gates);
    setText(elForkDist, 'fgD', `${Math.max(10, Math.ceil((rail.telegraphDistS || 0) / 10) * 10)}M`);
    const sid = rail.telegraphSegmentId;
    const brs = rail.segments?.find?.((s) => s.id === sid)?.branches;
    const cMap = rail.compiledBranches?.get?.(sid);
    const aimed = rail.telegraphAimedBranchId || '';
    for (const [el, pfx, g] of [
      [elForkLeft, 'fgL', l],
      [elForkRight, 'fgR', r],
    ]) {
      if (!el || !g) continue;
      const m = cMap?.get?.(g.branchId) || (brs && Object.hasOwn(brs, g.branchId) ? brs[g.branchId] : null);
      const rew = (m?.rewardBonus || 0) > 0;
      setText(el, `${pfx}T`, formatForkLaneLabel(g));
      setClass(el, `${pfx}A`, 'is-aimed', g.branchId === aimed);
      setClass(el, `${pfx}R`, 'is-reward', rew);
      setClass(el, `${pfx}F`, 'is-fast', !rew && (m?.speedMul || 1) > 1.05);
    }
  }

  function updateCorridorBossHud(meta, isCritical, clockStr) {
    const rail = state.v2Rail;
    const baseTag = state.level === 3 && state.plateauY > 1 ? `${meta.p1Tag} // PLATEAU` : meta.p1Tag;
    const plateauTag = rail ? formatV2ActTag(baseTag, rail) : baseTag;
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
        : rail?.activeBranchId
          ? formatV2ActTag('ACTIVE ROUTE', rail)
          : meta.objectiveP1;
    setText(elPhaseTag, 'phaseTag', approaching ? `${meta.p1Tag} // ALERT` : plateauTag);
    setText(elSectorObj, 'sectObj', objTxt);
    setText(elBossLabel, 'bossLbl', `${approaching ? 'INCOMING' : 'APPROACHING'} ${meta.bossName}`);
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
    const fallbackIdx = boaBoss?.root?.visible ? 3 : canyonBoss?.root?.visible ? 2 : 1;
    const meta =
      LEVEL_HUD_META[state.level] ||
      Object.assign({}, LEVEL_HUD_META[fallbackIdx], {
        sectorCode: `SECTOR ${String(state.level).padStart(2, '0')}`,
        sectorName: 'CUSTOM SECTOR',
        p1Tag: `S${state.level} // CORRIDOR`,
        p2Tag: `S${state.level} // BOSS`,
      });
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

  function updateTelemetryHud(nowMs, loopStats) {
    if (nowMs - lastTelUpdate < TELEMETRY_UPDATE_MS) return;
    const { frameHistoryMs, frameCount } = loopStats;
    let sum = 0;
    const n = frameCount || 1;
    for (let i = 0; i < n; i++) sum += sortScratch[i] = frameHistoryMs[i];
    const avgDt = frameCount > 0 ? sum / n : 16.67;
    const slice = sortScratch.subarray(0, n).sort();
    const k1 = Math.max(1, Math.ceil(n * 0.01));
    let slow1Sum = 0;
    for (let i = n - k1; i < n; i++) slow1Sum += slice[i];
    const fps = Math.round(1000 / Math.max(0.5, avgDt));
    const low1 = Math.round(1000 / Math.max(0.5, slow1Sum / k1 || avgDt));
    Object.assign(loopStats, { lastAvgDtMs: avgDt, lastLow1Fps: low1, lastMaxDtMs: slice[n - 1] || avgDt });
    const profOpen = isProfilerOpen();
    if (settings.showFps !== false || profOpen) {
      setText(elTelFps, 'telFps', `${fps} FPS`);
      setText(elTelMs, 'telMs', `${avgDt.toFixed(1)} ms`);
      setText(elTelLow, 'telLow', `1% ${low1}`);
    }
    if (profOpen) {
      const snap = profilerProvider?.read?.(nowMs, loopStats);
      if (snap) {
        writeProfList(profBaseEls, snap);
        if (snap.shFrame !== null) writeProfList(profShEls, snap);
        if (snap.audState !== null) writeProfList(profAudEls, snap);
      }
    }
    const caps = getStateCaps(state.fsm.current);
    onFpsSample?.(fps, Boolean(caps.started && !caps.simFrozen), low1);
    lastTelUpdate = nowMs;
  }

  function syncClockAndScore() {
    const clockSec = Math.max(0, Math.floor(Number.isFinite(state.simTime) ? state.simTime : 0));
    if (domCache.clockSec !== clockSec)
      setText(elMissionClock, 'mClock', (domCache.clockStr = formatMissionClock((domCache.clockSec = clockSec))));
    const scoreInt = state.score | 0;
    if (domCache.scoreInt !== scoreInt)
      (setText(elScoreVal, 'score', (domCache.scoreStr = String(state.score).padStart(6, '0'))),
        (domCache.scoreInt = scoreInt));
  }

  function updateHud(nowMs, loopStats) {
    const shieldPulsing = updateShieldVitals();
    const bo = Math.round(state.boost);
    setIntPctText(elBoostPct, 'boPct', 'boPctInt', bo);
    setBarScale(elBoostBar, 'boW', bo / 100);
    const fsmCur = state.fsm.current;
    const caps = getStateCaps(fsmCur);
    setText(
      elWeaponTier,
      'wpn',
      !caps.canFire
        ? 'WEAPONS HOLD'
        : state.weaponTier === 1
          ? 'SINGLE'
          : state.weaponTier === 2
            ? 'TWIN'
            : 'HYPER LASER'
    );
    setStyle(elWeaponTier, 'opacity', 'wpnOp', !caps.canFire ? '0.55' : '1');
    if (domCache.bombs !== state.bombs)
      syncPipStrip(elBombPips, Math.max(0, (domCache.bombs = state.bombs) | 0), MAX_BOMB_SLOTS);
    syncClockAndScore();
    const inTransition = fsmCur === GAME_STATE.STAGE_WARP;
    if (inTransition) {
      setText(elSectorScoreVal, 'sectScore', domCache.scoreStr || '000000');
      setText(
        elSectorCountdown,
        'sectCd',
        formatTransitionCountdown(Math.max(0, (state.transition?.dur || 1.8) - (state.transition?.t || 0)))
      );
    }
    updateAirframeHud(shieldPulsing);
    updateLockHud();
    updateForkGuideHud();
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
    Object.assign(overlayArgs, bossCtx, { isCritical, visualDt });
    overlays.update(overlayArgs);
    updateTelemetryHud(nowMs, loopStats);
  }

  return {
    updateHud,
    enqueueScorePop: (delta, x, y, z) => overlays.enqueueScorePop(delta, x, y, z),
    getRunMetrics: () => overlays.getRunMetrics(),
  };
}
