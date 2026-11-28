import * as THREE from 'three';
import { PRESETS } from '../core/settings.js';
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

function classifyPartState(part) {
  if (part.detached) return 'af-lost';
  const ratio = part.maxHp > 0 ? part.hp / part.maxHp : 1;
  if (ratio < 0.3) return 'af-crit';
  if (ratio < 0.65) return 'af-worn';
  return 'af-intact';
}

function classifyAirframeFallback(perf, parts) {
  if (parts.core && parts.core.hp / parts.core.maxHp < 0.4) return 'CORE CRIT';
  if (perf.integrityPct <= 40) return 'CRITICAL';
  if (perf.integrityPct < 70) return 'CAUTION';
  return 'HULL WORN';
}

function formatAirframeStatus(perf, parts) {
  if (perf.detachedCount === 0 && perf.integrityPct >= 85) {
    return { text: 'NOMINAL', sev: 'af-ok', nominal: true };
  }
  const tags = [];
  if (Math.abs(perf.driftX) >= 0.5) tags.push(perf.driftX > 0 ? 'DRIFT R' : 'DRIFT L');
  if (perf.lostGdiffs > 0) tags.push(`G-DIFF -${perf.lostGdiffs}`);
  const lostGuns = Number(!perf.leftCannonOnline) + Number(!perf.rightCannonOnline);
  if (lostGuns > 0) tags.push(`GUN -${lostGuns}`);
  const text = tags.length > 0 ? tags.slice(0, 2).join(' · ') : classifyAirframeFallback(perf, parts);
  const sev = perf.lostGdiffs >= 2 || perf.integrityPct <= 40 ? 'af-crit' : 'af-warn';
  return { text, sev, nominal: false };
}

function stepDynamicResScale(fps, settings, applySettingsToEngine, cooldown) {
  const nextCd = Math.max(0, cooldown - 0.2);
  if (settings.fpsFloor <= 0 || nextCd > 0) return nextCd;
  const ceiling = settings.resCeiling ?? PRESETS[settings.preset]?.resScale ?? settings.resScale;
  let nextScale = settings.resScale;
  let wait = nextCd;
  if (fps < settings.fpsFloor - 4 && settings.resScale > 65) {
    nextScale = Math.max(65, settings.resScale - 5);
    wait = 1.5;
  } else if (fps >= settings.fpsFloor + 2 && settings.resScale < ceiling) {
    nextScale = Math.min(ceiling, settings.resScale + 5);
    wait = 2.5;
  }
  if (nextScale !== settings.resScale) {
    settings.resScale = nextScale;
    applySettingsToEngine(false);
  }
  return wait;
}

function formatShadowBakeSummary(s) {
  const modeShort =
    s.lastBakeMode === 'periodic-355m' ? '355m' : s.lastBakeMode === 'arena-oneshot' ? 'arena' : 'none';
  const trisK =
    s.lastBakeTriangles >= 1000 ? `${(s.lastBakeTriangles / 1000).toFixed(1)}kt` : `${s.lastBakeTriangles || 0}t`;
  return `${modeShort} #${s.bakesTotal} (${s.lastBakeDrawCalls}DC ${trisK} ${s.lastBakeInstances}o)`;
}

function formatShadowCfgSummary(s) {
  const taps = s.pcf === 2 ? '8-tap' : s.pcf === 1 ? '4-tap' : '1-tap';
  const bossTag = s.bossShadowActive ? `+B${s.bossShadowMapSize}` : '';
  return `${s.width}x${s.height} ${s.depth24 ? 'D24' : 'D16'} ${taps}${bossTag}`;
}

function formatShadowVramSummary(s) {
  const vramMb = ((s.vramKB || 0) / 1024).toFixed(1);
  const bossMs = s.bossShadowActive ? ` · B:${(s.bossShadowMs || 0).toFixed(2)}ms` : '';
  return `${vramMb} MB · bake:${(s.lastBakeMs || 0).toFixed(1)}ms${bossMs}`;
}

function sumAliveGenHp(shieldGens) {
  let genHp = 0;
  let genMax = 0;
  let aliveCount = 0;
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
  if (!container?.children) return;
  const pips = container.children;
  for (let i = 0; i < pips.length; i++) {
    const visible = i < totalCount;
    pips[i].style.display = visible ? '' : 'none';
    pips[i].classList?.toggle('off', i >= activeCount);
  }
}

/**
 * Updates HUD bars, score, mission clock, lock-on reticle, boss plate, off-screen chevrons,
 * 200ms telemetry (FPS, ms, 1% low), F2 Hardware Profiler DOM, and Auto-FPS Floor scaler.
 */
export function createHudController({
  state,
  boss,
  canyonBoss = null,
  boaBoss = null,
  arenas,
  camera,
  renderer,
  postfx,
  settings,
  sound = null,
  staticShadows = null,
  waterReflections = null,
  waterPenetration = null,
  auditVram = null,
  applySettingsToEngine,
  isProfilerOpen,
  isGamepadActive = () => false,
  onCriticalAlert = null,
  onCriticalChange = null,
}) {
  let lastTelUpdate = performance.now();
  let prevHudMs = lastTelUpdate;
  let lastVramUpdate = 0;
  let autoFpsCooldown = 0;
  const sortScratch = new Float64Array(120);
  const domCache = Object.create(null);

  const overlays = createHudOverlays({ isGamepadActive, onCriticalAlert, onCriticalChange });

  function setText(el, key, val) {
    setCachedText(domCache, el, key, val);
  }

  function setStyle(el, prop, key, val) {
    setCachedStyle(domCache, el, prop, key, val);
  }

  function setClass(el, key, cls, on) {
    setCachedClass(domCache, el, key, cls, on);
  }

  function setBarScale(el, key, ratio) {
    const clamped = Math.max(0, Math.min(1, ratio));
    setStyle(el, 'transform', key, `scaleX(${clamped.toFixed(3)})`);
  }

  function swapClass(el, cacheKey, nextCls, group) {
    if (!el || domCache[cacheKey] === nextCls) return;
    domCache[cacheKey] = nextCls;
    for (let i = 0; i < group.length; i++) {
      el.classList.toggle(group[i], group[i] === nextCls);
    }
  }

  const elShieldPct = document.getElementById('shield-pct');
  const elShieldBar = document.getElementById('shield-bar');
  const elShieldStatus = document.getElementById('shield-status');
  const elShieldStatusTxt = document.getElementById('shield-status-txt');
  const elBoostPct = document.getElementById('boost-pct');
  const elBoostBar = document.getElementById('boost-bar');
  const elAirframeBar = document.getElementById('airframe-bar');
  const elAirframeHud = document.getElementById('airframe-hud');
  const elAirframePct = document.getElementById('airframe-pct');
  const elAirframeStatus = document.getElementById('airframe-status');
  const elWeaponTier = document.getElementById('weapon-tier');
  const elBombPips = document.getElementById('bomb-pips');
  const elDriftChip = document.getElementById('drift-chip');
  const elScoreVal = document.getElementById('score-val');
  const elSectorScoreVal = document.getElementById('sector-score-val');
  const elSectorCountdown = document.getElementById('sector-countdown');
  const elMissionClock = document.getElementById('mission-clock');
  const elLockHud = document.getElementById('lock-hud');
  const elLockTag = document.getElementById('lock-tag');
  const elPhaseTag = document.getElementById('phase-tag');
  const elSectorObj = document.getElementById('sector-obj');
  const elBossPanel = document.getElementById('boss-panel');
  const elBossEyebrow = document.getElementById('boss-eyebrow');
  const elBossLabel = document.getElementById('boss-label');
  const elBossPct = document.getElementById('boss-pct');
  const elBossBar = document.getElementById('boss-bar');
  const elBossClock = document.getElementById('boss-clock');
  const elBossCoreChip = document.getElementById('boss-core-chip');
  const elBossBarricadePips = document.getElementById('boss-barricade-pips');
  const elBossPhaseChips = [
    document.getElementById('boss-p1'),
    document.getElementById('boss-p2'),
    document.getElementById('boss-p3'),
  ];
  const elTelFps = document.getElementById('tel-fps');
  const elTelMs = document.getElementById('tel-ms');
  const elTelLow = document.getElementById('tel-low');
  const elProfRes = document.getElementById('prof-res');
  const elProfDraw = document.getElementById('prof-draw');
  const elProfMem = document.getElementById('prof-mem');
  const elProfVram = document.getElementById('prof-vram');
  const elProfArena = document.getElementById('prof-arena');
  const elProfFsm = document.getElementById('prof-fsm');
  const elProfCpuSim = document.getElementById('prof-cpu-sim');
  const elProfCpuPrep = document.getElementById('prof-cpu-prep');
  const elProfCpuSub = document.getElementById('prof-cpu-sub');
  const elProfGpuScene = document.getElementById('prof-gpu-scene');
  const elProfGpuBloom = document.getElementById('prof-gpu-bloom');
  const elProfGpuGrade = document.getElementById('prof-gpu-grade');
  const elProfShFrame = document.getElementById('prof-sh-frame');
  const elProfShBake = document.getElementById('prof-sh-bake');
  const elProfShCfg = document.getElementById('prof-sh-cfg');
  const elProfShVram = document.getElementById('prof-sh-vram');
  const elProfWRefl = document.getElementById('prof-w-refl');
  const elProfWPen = document.getElementById('prof-w-pen');
  const elProfAudState = document.getElementById('prof-aud-state');
  const elProfAudLat = document.getElementById('prof-aud-lat');
  const elProfAudVoices = document.getElementById('prof-aud-voices');
  const elProfAudPeak = document.getElementById('prof-aud-peak');
  const elAirframeParts = Object.create(null);
  for (let i = 0; i < AIRFRAME_PART_IDS.length; i++) {
    const id = AIRFRAME_PART_IDS[i];
    elAirframeParts[id] = document.getElementById(`af-${id}`);
  }

  function updateShieldVitals() {
    const sh = Math.round(state.shield);
    const phaseSafe = (state.phaseInvulnTimer || 0) > 0;
    const st = classifyShieldStatus(sh, phaseSafe);
    setText(elShieldPct, 'shPct', `${sh}%`);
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

  function updateAirframeParts(parts) {
    for (let i = 0; i < AIRFRAME_PART_IDS.length; i++) {
      const id = AIRFRAME_PART_IDS[i];
      if (parts[id]) swapClass(elAirframeParts[id], `af_${id}`, classifyPartState(parts[id]), AF_CLASSES);
    }
  }

  function updateAirframeHud(shieldPulsing) {
    const ds = state.shipDamage;
    if (!ds) return;
    const { parts, perf } = ds;
    updateAirframeParts(parts);
    const pct = perf.integrityPct;
    const hideSchematic = perf.detachedCount === 0 && pct >= 100;
    setText(elAirframePct, 'afPct', `${pct}%`);
    swapClass(elAirframePct, 'afValSev', pct <= 40 ? 'is-crit' : pct < 70 ? 'is-warn' : '', VAL_SEV_CLASSES);
    setBarScale(elAirframeBar, 'afW', pct / 100);
    setClass(elAirframeBar, 'afBarHp', 'hp', pct >= 70);
    setClass(elAirframeBar, 'afBarFuel', 'fuel', pct > 40 && pct < 70);
    setClass(elAirframeBar, 'afBarLow', 'low', pct <= 40);
    setClass(elAirframeBar, 'afBarPulse', 'is-pulsing', pct <= 40 && !shieldPulsing);
    setClass(elAirframeHud, 'afHudHide', 'is-hidden', hideSchematic);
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

  function resolveActiveBoss() {
    if (state.level === 3 && boaBoss) return boaBoss;
    if (state.level === 2 && canyonBoss) return canyonBoss;
    return boss;
  }

  function updateLockHud() {
    const tgt = state.lockedTarget;
    if (
      !tgt ||
      !tgt.alive ||
      (tgt.genId || 0) !== state.lockedTargetGen ||
      !getStateCaps(state.fsm.current).canLock
    ) {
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
      const pNum = i + 1;
      setClass(chip, `bpOn_${i}`, 'on', pNum === phaseIdx);
      setClass(chip, `bpDone_${i}`, 'done', pNum < phaseIdx);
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
    const progressPct = Math.round((state.phaseTimer / state.phase1Duration) * 100) / 100;
    setBarScale(elBossBar, 'bossW', approaching ? 1 : progressPct);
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

  function computeBossUnifiedPct(activeBoss, genPct) {
    if (activeBoss.subPhase === 'A') return 50 + genPct * 0.5;
    const coreRatio = activeBoss.coreMaxHp > 0 ? Math.max(0, activeBoss.coreHp / activeBoss.coreMaxHp) : 0;
    return coreRatio * 50;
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
    const unifiedPct = computeBossUnifiedPct(activeBoss, genInfo.pct);
    setText(elBossLabel, 'bossLbl', meta.bossFullTitle);
    setText(elBossPct, 'bossPct', `${Math.ceil(unifiedPct)}%`);
    setBarScale(elBossBar, 'bossW', unifiedPct / 100);
    setClass(elBossCoreChip, 'bossCoreHide', 'is-hidden', !isCoreExposed);
    setClass(elBossCoreChip, 'bossCorePulse', 'is-pulsing', isCoreExposed && !shieldPulsing);
    return {
      sectorTagKey: meta.p2Tag,
      isBossUi: true,
      isBossCombat: true,
      isCoreExposed,
      activeBoss,
    };
  }

  function updateShadowProfilerDom() {
    if (!elProfShFrame || !staticShadows?.getStats) return;
    const s = staticShadows.getStats();
    if (!s.enabled) {
      elProfShFrame.textContent = 'OFF';
      if (elProfShBake) elProfShBake.textContent = '--';
      if (elProfShCfg) elProfShCfg.textContent = 'OFF';
      if (elProfShVram) elProfShVram.textContent = '0.0 MB';
      return;
    }
    elProfShFrame.textContent = `${s.frameDrawCalls || 0} DC / ${s.frameTriangles || 0}t / ${s.frameObjects || 0} obj`;
    if (elProfShBake) elProfShBake.textContent = formatShadowBakeSummary(s);
    if (elProfShCfg) elProfShCfg.textContent = formatShadowCfgSummary(s);
    if (elProfShVram) elProfShVram.textContent = formatShadowVramSummary(s);
  }

  function updateWaterProfilerDom() {
    if (elProfWRefl && waterReflections?.getStats) {
      const r = waterReflections.getStats();
      elProfWRefl.textContent = r.planarActive
        ? `${r.lastDrawCalls || 0} DC / ${(r.lastPassMs || 0).toFixed(2)} ms · ${r.width}x${r.height}${r.interval > 1 ? ' 1/2' : ''}`
        : 'OFF';
    }
    if (elProfWPen && waterPenetration?.getStats) {
      const p = waterPenetration.getStats();
      const subCount = (p.debrisSubmergedActive || 0) + (p.arwingSubmergedVisible ? 1 : 0);
      const wingMax = Math.max(p.wingPenetrationL || 0, p.wingPenetrationR || 0).toFixed(2);
      elProfWPen.textContent = `sub:${subCount} · rip:${p.ripplesActive || 0} · wing:${wingMax}m`;
    }
  }

  function updateVramProfilerDom(nowMs) {
    if (!elProfVram || !auditVram || nowMs - lastVramUpdate < 1000) return;
    lastVramUpdate = nowMs;
    const v = auditVram();
    if (!v) return;
    const progCount = v.shaders?.total ?? v.counts?.programs;
    const progTag = progCount > 0 ? ` P:${progCount}` : '';
    const dupTag = v.shaders?.duplicateCount > 0 ? `(${v.shaders.duplicateCount}dup)` : '';
    const warnTag = v.warnings.length > 0 ? ` · !${v.warnings.length}w` : ' · OK';
    elProfVram.textContent = `${v.totalMB.toFixed(1)} MB (RT:${v.rtMB.toFixed(1)} T:${v.texMB.toFixed(1)} G:${v.geoMB.toFixed(1)}${progTag}${dupTag})${warnTag}`;
  }

  function updateProfilerDom(nowMs, lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs) {
    const { width, height } = postfx.getInternalSize();
    elProfRes.textContent = `${width}\u00d7${height}`;
    elProfDraw.textContent = `${renderer.info.render.calls} / ${renderer.info.render.triangles}`;
    if (elProfMem) {
      elProfMem.textContent = `${renderer.info.memory.geometries} geo / ${renderer.info.memory.textures} tex`;
    }
    updateVramProfilerDom(nowMs);
    if (elProfArena && arenas) {
      const st = arenas.getStats();
      elProfArena.textContent = `P:${st.projActive}/${st.projCap} E:${st.enemyActive}/${st.enemyCap} F:${st.fbActive}/${st.fbCap}`;
    }
    if (elProfFsm) elProfFsm.textContent = state.fsm.current;
    elProfCpuSim.textContent = `${lastSimCpuMs.toFixed(2)} ms`;
    elProfCpuPrep.textContent = `${lastPrepCpuMs.toFixed(2)} ms`;
    elProfCpuSub.textContent = `${lastSubCpuMs.toFixed(2)} ms`;
    const fmtGpu = (v) => (v === null ? 'N/A (no timer ext)' : `${v.toFixed(2)} ms`);
    elProfGpuScene.textContent = fmtGpu(postfx.gpuTimesMs.scene);
    elProfGpuBloom.textContent = fmtGpu(postfx.gpuTimesMs.bloom);
    elProfGpuGrade.textContent = fmtGpu(postfx.gpuTimesMs.grade);
    updateShadowProfilerDom();
    updateWaterProfilerDom();
    if (elProfAudState && sound?.getStats) {
      const a = sound.getStats();
      const sr = a.sampleRate ? `${(a.sampleRate / 1000).toFixed(1)}kHz` : '--';
      elProfAudState.textContent = `${a.state} @ ${sr}`;
      elProfAudLat.textContent = a.state === 'uninit' ? '--' : `${a.latencyMs} ms${a.duckActive ? ' [DUCK]' : ''}`;
      elProfAudVoices.textContent = `${a.activeVoices} / ${a.maxVoices}`;
      elProfAudPeak.textContent = `${a.peakVoices} / ${a.droppedVoices}`;
    }
  }

  function updateTelemetryHud(nowMs, { frameHistoryMs, frameCount, lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs }) {
    if (nowMs - lastTelUpdate < 200) return;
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
    const p99Ms = slice[Math.max(0, n - 1 - Math.floor(n * 0.02))] || avgDt;
    const fps = Math.round(1000 / Math.max(0.5, avgDt));
    const low1 = Math.round(1000 / Math.max(0.5, p99Ms));
    const profOpen = isProfilerOpen();
    if (settings.showFps !== false || profOpen) {
      setText(elTelFps, 'telFps', `${fps} FPS`);
      setText(elTelMs, 'telMs', `${avgDt.toFixed(1)} ms`);
      setText(elTelLow, 'telLow', `1% ${low1}`);
    }

    if (profOpen) updateProfilerDom(nowMs, lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs);

    const caps = getStateCaps(state.fsm.current);
    if (caps.started && !caps.simFrozen) {
      autoFpsCooldown = stepDynamicResScale(fps, settings, applySettingsToEngine, autoFpsCooldown);
    }
    lastTelUpdate = nowMs;
  }

  function updateHud(nowMs, loopStats) {
    const shieldPulsing = updateShieldVitals();
    const bo = Math.round(state.boost);
    setText(elBoostPct, 'boPct', `${bo}%`);
    setBarScale(elBoostBar, 'boW', bo / 100);

    const weaponsHeld = !getStateCaps(state.fsm.current).canFire;
    const baseWpn = state.weaponTier === 1 ? 'SINGLE' : state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER';
    setText(elWeaponTier, 'wpn', weaponsHeld ? 'WEAPONS HOLD' : baseWpn);
    setStyle(elWeaponTier, 'opacity', 'wpnOp', weaponsHeld ? '0.55' : '1');
    if (domCache.bombs !== state.bombs) {
      domCache.bombs = state.bombs;
      syncPipStrip(elBombPips, Math.max(0, state.bombs | 0), 3);
    }

    const clockStr = formatMissionClock(state.simTime);
    const scoreStr = String(state.score).padStart(6, '0');
    setText(elScoreVal, 'score', scoreStr);
    setText(elMissionClock, 'mClock', clockStr);

    const fsmCur = state.fsm.current;
    const caps = getStateCaps(fsmCur);
    const inTransition = fsmCur === GAME_STATE.STAGE_WARP;
    if (inTransition) {
      setText(elSectorScoreVal, 'sectScore', scoreStr);
      const remSec = Math.max(0, (state.transition?.dur || 1.8) - (state.transition?.t || 0));
      setText(elSectorCountdown, 'sectCd', formatTransitionCountdown(remSec));
    }

    updateAirframeHud(shieldPulsing);
    updateLockHud();
    const airframePct = state.shipDamage?.perf?.integrityPct ?? 100;
    const isCritical =
      caps.started && !caps.ended && !inTransition && isCriticalVitals(Math.round(state.shield), airframePct);
    const bossCtx = updateBossHud(clockStr, shieldPulsing, isCritical);
    const visualDt = caps.simFrozen ? 0 : Math.min(0.06, Math.max(0, (nowMs - prevHudMs) / 1000));
    prevHudMs = nowMs;
    overlays.update({
      state,
      arenas,
      activeBoss: bossCtx.activeBoss,
      camera,
      sectorTagKey: bossCtx.sectorTagKey,
      isBossUi: bossCtx.isBossUi,
      isBossCombat: bossCtx.isBossCombat,
      isCoreExposed: bossCtx.isCoreExposed,
      isCritical,
      visualDt,
    });
    updateTelemetryHud(nowMs, loopStats);
  }

  return {
    updateHud,
    enqueueScorePop: (delta, x, y, z) => overlays.enqueueScorePop(delta, x, y, z),
    getRunMetrics: () => overlays.getRunMetrics(),
  };
}
