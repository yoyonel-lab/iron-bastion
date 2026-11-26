import * as THREE from 'three';
import { PRESETS } from '../core/settings.js';
import { GAME_STATE, getStateCaps } from '../core/gameFsm.js';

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

function classifyPartState(part) {
  if (part.detached) return 'af-lost';
  const ratio = part.maxHp > 0 ? part.hp / part.maxHp : 1;
  if (ratio < 0.3) return 'af-crit';
  if (ratio < 0.65) return 'af-worn';
  return 'af-intact';
}

function formatAirframeStatus(perf, parts) {
  if (perf.detachedCount === 0 && perf.integrityPct >= 85) {
    return { text: 'NOMINAL', sev: 'af-ok' };
  }
  const tags = [];
  if (Math.abs(perf.driftX) >= 0.5) tags.push(perf.driftX > 0 ? 'DRIFT R' : 'DRIFT L');
  if (perf.lostGdiffs > 0) tags.push(`G-DIFF -${perf.lostGdiffs}`);
  const lostGuns = Number(!perf.leftCannonOnline) + Number(!perf.rightCannonOnline);
  if (lostGuns > 0) tags.push(`GUN -${lostGuns}`);
  const fallback = parts.core && parts.core.hp / parts.core.maxHp < 0.4 ? 'CORE CRIT' : 'HULL WORN';
  const text = tags.length > 0 ? tags.slice(0, 2).join(' · ') : fallback;
  const sev = perf.lostGdiffs >= 2 || perf.integrityPct < 45 ? 'af-crit' : 'af-warn';
  return { text, sev };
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

const LEVEL_HUD_META = {
  1: {
    bossName: 'IRON BASTION',
    p1Tag: 'SECTOR 01 // CORRIDOR',
    p2Tag: 'SECTOR 01 // DREADNOUGHT',
    genLabel: 'SHIELD GENS',
    coreLabel: 'BRIDGE CORE',
  },
  2: {
    bossName: 'GOLIATH',
    p1Tag: 'SECTOR 02 // RED CANYON',
    p2Tag: 'SECTOR 02 // GOLIATH',
    genLabel: 'SHIELD GENS',
    coreLabel: 'BRIDGE CORE',
  },
  3: {
    bossName: 'MECHA-BOA',
    p1Tag: 'SECTOR 03 // GUIANA AMAZON',
    p2Tag: 'SECTOR 03 // MECHA-BOA',
    genLabel: 'SPINE COILS',
    coreLabel: 'VENOM CORE',
  },
};

/**
 * Updates HUD bars, score, lock-on diamond, boss gauge, 200ms telemetry (FPS, ms, 1% low),
 * F2 Hardware & Arena Memory Profiler DOM, and Auto-FPS Floor scaler with zero allocations.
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
}) {
  let lastTelUpdate = performance.now();
  let lastVramUpdate = 0;
  let autoFpsCooldown = 0;
  const sortScratch = new Float64Array(120);
  const domCache = Object.create(null);

  function setText(el, key, val) {
    if (domCache[key] !== val) {
      domCache[key] = val;
      el.textContent = val;
    }
  }

  function setStyle(el, prop, key, val) {
    if (domCache[key] !== val) {
      domCache[key] = val;
      el.style[prop] = val;
    }
  }

  function setBarScale(el, key, ratio) {
    const clamped = Math.max(0, Math.min(1, ratio));
    setStyle(el, 'transform', key, `scaleX(${clamped.toFixed(3)})`);
  }

  const elShieldPct = document.getElementById('shield-pct');
  const elShieldBar = document.getElementById('shield-bar');
  const elBoostPct = document.getElementById('boost-pct');
  const elBoostBar = document.getElementById('boost-bar');
  const elWeaponTier = document.getElementById('weapon-tier');
  const elBombsPill = document.getElementById('bombs-pill');
  const elScoreVal = document.getElementById('score-val');
  const elLockHud = document.getElementById('lock-hud');
  const elPhaseTag = document.getElementById('phase-tag');
  const elBossLabel = document.getElementById('boss-label');
  const elBossPct = document.getElementById('boss-pct');
  const elBossBar = document.getElementById('boss-bar');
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
  const elAirframePct = document.getElementById('airframe-pct');
  const elAirframeStatus = document.getElementById('airframe-status');
  const elAirframeParts = Object.create(null);
  for (let i = 0; i < AIRFRAME_PART_IDS.length; i++) {
    const id = AIRFRAME_PART_IDS[i];
    elAirframeParts[id] = document.getElementById(`af-${id}`);
  }

  function swapClass(el, cacheKey, nextCls, group) {
    if (!el || domCache[cacheKey] === nextCls) return;
    domCache[cacheKey] = nextCls;
    for (let i = 0; i < group.length; i++) {
      el.classList.toggle(group[i], group[i] === nextCls);
    }
  }

  function updateAirframeHud() {
    const ds = state.shipDamage;
    if (!ds) return;
    const { parts, perf } = ds;
    for (let i = 0; i < AIRFRAME_PART_IDS.length; i++) {
      const id = AIRFRAME_PART_IDS[i];
      const part = parts[id];
      if (!part) continue;
      swapClass(elAirframeParts[id], `af_${id}`, classifyPartState(part), AF_CLASSES);
    }
    if (elAirframePct) setText(elAirframePct, 'afPct', `${perf.integrityPct}%`);
    if (elAirframeStatus) {
      const st = formatAirframeStatus(perf, parts);
      setText(elAirframeStatus, 'afSt', st.text);
      swapClass(elAirframeStatus, 'afSev', st.sev, AF_STATUS_CLASSES);
    }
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
        elLockHud.classList.remove('active');
      }
      return;
    }
    const activeBoss = resolveActiveBoss();
    if (tgt.isBossGen) {
      tgt.gen.group.getWorldPosition(_lockPos);
      if (!activeBoss.isAerial) _lockPos.y += 2;
    } else if (tgt.isBossCore) {
      activeBoss.bridgeCoreGroup.getWorldPosition(_lockPos);
    } else {
      _lockPos.copy(tgt.mesh.position);
    }
    _lockPos.project(camera);
    setStyle(elLockHud, 'left', 'lockL', `${Math.round((_lockPos.x * 0.5 + 0.5) * window.innerWidth)}px`);
    setStyle(elLockHud, 'top', 'lockT', `${Math.round((-_lockPos.y * 0.5 + 0.5) * window.innerHeight)}px`);
    if (!domCache.lockActive) {
      domCache.lockActive = true;
      elLockHud.classList.add('active');
    }
  }

  function sumAliveGenHp(shieldGens) {
    let genHp = 0;
    let genMax = 0;
    for (let i = 0; i < shieldGens.length; i++) {
      genMax += shieldGens[i].maxHp;
      if (shieldGens[i].alive) genHp += shieldGens[i].hp;
    }
    return genMax > 0 ? (genHp / genMax) * 100 : 0;
  }

  function updateBossHud() {
    const meta = LEVEL_HUD_META[state.level] || LEVEL_HUD_META[1];
    if (state.fsm.activePhase === 1) {
      const rem = Math.max(0, Math.ceil(state.phase1Duration - state.phaseTimer));
      const plateauTag = state.level === 3 && state.plateauY > 1 ? `${meta.p1Tag} // PLATEAU` : meta.p1Tag;
      const approaching = state.fsm.current === GAME_STATE.BOSS_APPROACH;
      setText(elPhaseTag, 'phaseTag', approaching ? `${meta.p1Tag} // ALERT` : plateauTag);
      setText(elBossLabel, 'bossLbl', approaching ? `INCOMING ${meta.bossName}` : `APPROACHING ${meta.bossName}`);
      setText(elBossPct, 'bossPct', approaching ? 'ALERT' : `00:${String(rem).padStart(2, '0')}`);
      setBarScale(elBossBar, 'bossW', approaching ? 1 : state.phaseTimer / state.phase1Duration);
      return;
    }
    setText(elPhaseTag, 'phaseTag', meta.p2Tag);
    const activeBoss = resolveActiveBoss();
    if (activeBoss.subPhase === 'A') {
      const pct = sumAliveGenHp(activeBoss.shieldGens);
      setText(elBossLabel, 'bossLbl', `${meta.bossName} // ${meta.genLabel}`);
      setText(elBossPct, 'bossPct', `${Math.ceil(pct)}%`);
      setBarScale(elBossBar, 'bossW', pct / 100);
      return;
    }
    const pct = (activeBoss.coreHp / activeBoss.coreMaxHp) * 100;
    setText(elBossLabel, 'bossLbl', `${meta.bossName} // ${meta.coreLabel}`);
    setText(elBossPct, 'bossPct', `${Math.ceil(pct)}%`);
    setBarScale(elBossBar, 'bossW', pct / 100);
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
    elTelFps.textContent = `${fps} FPS`;
    elTelMs.textContent = `${avgDt.toFixed(1)} ms`;
    elTelLow.textContent = `1% ${low1}`;

    if (isProfilerOpen()) updateProfilerDom(nowMs, lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs);

    const caps = getStateCaps(state.fsm.current);
    if (caps.started && !caps.simFrozen) {
      autoFpsCooldown = stepDynamicResScale(fps, settings, applySettingsToEngine, autoFpsCooldown);
    }
    lastTelUpdate = nowMs;
  }

  function updateHud(nowMs, loopStats) {
    const sh = Math.round(state.shield);
    const phaseSafe = (state.phaseInvulnTimer || 0) > 0;
    setText(elShieldPct, 'shPct', phaseSafe ? `${sh}% · SAFE` : `${sh}%`);
    setBarScale(elShieldBar, 'shW', sh / 100);
    const shBg = phaseSafe
      ? 'linear-gradient(90deg, #57e6ff, #d4fcff)'
      : sh < 30
        ? 'linear-gradient(90deg, #ff4c65, #ff9248)'
        : 'linear-gradient(90deg, #27d7ff, #44f59a)';
    setStyle(elShieldBar, 'background', 'shBg', shBg);
    const bo = Math.round(state.boost);
    setText(elBoostPct, 'boPct', `${bo}%`);
    setBarScale(elBoostBar, 'boW', bo / 100);
    const weaponsHeld = !getStateCaps(state.fsm.current).canFire;
    const baseWpn = state.weaponTier === 1 ? 'SINGLE' : state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER';
    setText(elWeaponTier, 'wpn', weaponsHeld ? 'WEAPONS HOLD' : baseWpn);
    setStyle(elWeaponTier, 'opacity', 'wpnOp', weaponsHeld ? '0.55' : '1');
    setText(elBombsPill, 'bombs', `BOMBS: ${state.bombs}`);
    setText(elScoreVal, 'score', String(state.score).padStart(6, '0'));

    updateAirframeHud();
    updateLockHud();
    updateBossHud();
    updateTelemetryHud(nowMs, loopStats);
  }

  return { updateHud };
}
