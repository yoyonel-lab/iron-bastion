/**
 * Centralized HUD, Boss, Comms, and Contextual Hint status strings (D3 / P5).
 * Pure data + formatting helpers with zero DOM side effects.
 */

export const LEVEL_HUD_META = Object.freeze({
  1: Object.freeze({
    sectorCode: 'SECTOR 01',
    sectorName: 'CORRIDOR',
    transitionDesc: 'Sunlit offshore oil-rig corridor · Interception run · Iron Bastion ahead',
    bossName: 'IRON BASTION',
    bossFullTitle: 'DREADNOUGHT IRON BASTION',
    bossEyebrow: 'HOSTILE CAPITAL SHIP DETECTED',
    p1Tag: 'SECTOR 01 // CORRIDOR',
    p2Tag: 'SECTOR 01 // DREADNOUGHT',
    objectiveP1: 'INTERCEPT THE X-FOIL SQUADRONS',
    objectiveApproach: 'INCOMING DREADNOUGHT IRON BASTION',
    genLabel: 'SHIELD GENS',
    coreLabel: 'BRIDGE CORE',
    phases: Object.freeze(['P1 TURRETS', 'P2 WINGS', 'P3 CORE']),
    barricadeLabel: 'CORE BARRICADE',
  }),
  2: Object.freeze({
    sectorCode: 'SECTOR 02',
    sectorName: 'RED CANYON',
    transitionDesc: 'Low-altitude canyon run · Crosswinds · Turret nests on the ridges',
    bossName: 'GOLIATH',
    bossFullTitle: 'GOLIATH COMMAND CRUISER',
    bossEyebrow: 'HOSTILE CAPITAL SHIP DETECTED',
    p1Tag: 'SECTOR 02 // RED CANYON',
    p2Tag: 'SECTOR 02 // GOLIATH',
    objectiveP1: 'CLEAR THE CANYON INTERCEPTORS',
    objectiveApproach: 'INCOMING GOLIATH CRUISER',
    genLabel: 'SHIELD GENS',
    coreLabel: 'BRIDGE CORE',
    phases: Object.freeze(['P1 TURRETS', 'P2 GENERATORS', 'P3 CORE']),
    barricadeLabel: 'CORE BARRICADE',
  }),
  3: Object.freeze({
    sectorCode: 'SECTOR 03',
    sectorName: 'GUIANA AMAZON',
    transitionDesc: 'Dense jungle canopy · Waterfall ascent · Mecha-Boa apex predator',
    bossName: 'MECHA-BOA',
    bossFullTitle: 'MECHA-BOA APEX LEVIATHAN',
    bossEyebrow: 'HOSTILE CAPITAL SHIP DETECTED',
    p1Tag: 'SECTOR 03 // GUIANA AMAZON',
    p2Tag: 'SECTOR 03 // MECHA-BOA',
    objectiveP1: 'BREACH THE CANOPY DEFENSES',
    objectiveApproach: 'INCOMING MECHA-BOA',
    genLabel: 'SPINE COILS',
    coreLabel: 'VENOM CORE',
    phases: Object.freeze(['P1 BARBETTES', 'P2 COILS', 'P3 CORE']),
    barricadeLabel: 'CORE BARRICADE',
  }),
});

/** Formats elapsed mission seconds as tabular MM:SS. */
export function formatMissionClock(seconds) {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

/** Classifies shield severity; nominal (>=70% without phase invuln) hides state chip. */
export function classifyShieldStatus(shieldPct, phaseSafe = false) {
  if (phaseSafe) return { level: 'safe', label: 'SAFE', visible: true };
  if (shieldPct <= 30) return { level: 'crit', label: 'CRITICAL', visible: true };
  if (shieldPct < 70) return { level: 'warn', label: 'CAUTION', visible: true };
  return { level: 'nominal', label: '', visible: false };
}

/** Returns true when D4 critical alert state should activate (shield <= 30% or airframe <= 40%). */
export function isCriticalVitals(shieldPct, airframePct = 100) {
  return (
    (Number.isFinite(shieldPct) ? shieldPct : 100) <= 30 ||
    (Number.isFinite(airframePct) ? airframePct : 100) <= 40
  );
}

/** Returns action-oriented critical banner copy (golden rule: action inside the alert). */
export function formatCriticalBannerText(shieldPct, airframePct = 100) {
  if ((Number.isFinite(shieldPct) ? shieldPct : 100) <= 30) {
    return 'G-DIFFUSER CRITICAL — FALL BACK';
  }
  if ((Number.isFinite(airframePct) ? airframePct : 100) <= 40) {
    return 'AIRFRAME CRITICAL — FALL BACK';
  }
  return '';
}

/** Formats survival-priority objective shown under top sector chip during critical state (Screen 03). */
export function formatCriticalObjective({
  phase = 1,
  phase1Duration = 50,
  phaseTimer = 0,
  worldSpeed = 72,
  activeBoss = null,
} = {}) {
  if (phase === 2 && activeBoss) {
    if (activeBoss.subPhase === 'B') {
      const pct =
        activeBoss.coreMaxHp > 0 ? Math.ceil(Math.max(0, activeBoss.coreHp / activeBoss.coreMaxHp) * 100) : 0;
      return `STRIKE EXPOSED CORE — ${pct}%`;
    }
    const gens = Array.isArray(activeBoss.shieldGens) ? activeBoss.shieldGens.filter((g) => g.alive).length : 0;
    return `BREACH CORE BARRICADE — ${gens} GENS`;
  }
  const remSec = Math.max(
    0,
    (Number.isFinite(phase1Duration) ? phase1Duration : 50) - (Number.isFinite(phaseTimer) ? phaseTimer : 0)
  );
  const speed = Math.max(20, Number.isFinite(worldSpeed) ? worldSpeed : 72);
  const meters = Math.max(10, Math.round(remSec * speed));
  return `REACH THE SECTOR GATE — ${meters} M`;
}

function inferSectorLevel(rawTitle, fallbackLevel = 2) {
  const up = String(rawTitle || '').toUpperCase();
  if (up.includes('03') || up.includes('AMAZON') || up.includes('BOA')) return 3;
  if (up.includes('02') || up.includes('CANYON') || up.includes('GOLIATH')) return 2;
  if (up.includes('01') || up.includes('CORRIDOR') || up.includes('BASTION')) return 1;
  return LEVEL_HUD_META[fallbackLevel] ? fallbackLevel : 2;
}

/** Parses sector transition banner payload into Screen 05 eyebrow, code, subtitle, and briefing line. */
export function formatSectorTransition(_rawEyebrow = '', rawTitle = '', fallbackLevel = 2) {
  const lvl = inferSectorLevel(rawTitle, fallbackLevel);
  const meta = LEVEL_HUD_META[lvl] || LEVEL_HUD_META[2];
  const cleanTitle = String(rawTitle || '').trim();
  let code = meta.sectorCode;
  let name = meta.sectorName;
  if (cleanTitle.includes('//')) {
    const [left, right] = cleanTitle.split('//').map((s) => s.trim());
    if (left) code = left;
    if (right) name = right;
  } else if (cleanTitle) {
    name = cleanTitle;
  }
  return {
    eyebrow: 'SECTOR TRANSITION',
    code,
    name,
    desc: meta.transitionDesc,
  };
}

/** Formats mono countdown shown below the Screen 05 transition shimmer bar. */
export function formatTransitionCountdown(remainingSec) {
  const s = Math.max(0, Number.isFinite(remainingSec) ? remainingSec : 0);
  return `HUD RESUMES IN ${s.toFixed(1)} S`;
}

/** Returns drift chip text when wing shear induces lateral drift, or null if nominal. */
export function formatDriftChip(driftX) {
  if (!Number.isFinite(driftX) || Math.abs(driftX) < 0.5) return null;
  return driftX > 0 ? 'DRIFT R' : 'DRIFT L';
}

const HOSTILE_SPEAKER_RE = /COMMANDER|GOLIATH|VENOM|BOA|DREADNOUGHT/i;
const TACTICAL_ROLE_RE = /TECH|TACTIC|OPS|CONTROL|COMMAND/i;

/** Parses raw speaker label ("FOX // LEADER") into Screen 02/04 avatar, name, role tag, and tone. */
export function parseCommsSpeaker(rawSpeaker, accentColor = '') {
  const clean = String(rawSpeaker || 'FOX').trim();
  const parts = clean.split('//').map((s) => s.trim());
  const name = (parts[0] || 'FOX').toUpperCase();
  const role = (parts[1] || '').toUpperCase();
  const initial = (name.match(/[A-Z0-9]/) || ['F'])[0];
  const colorLo = String(accentColor || '').toLowerCase();
  const isRedAccent = colorLo.includes('ff4c') || colorLo.includes('ff4d') || colorLo.includes('red');
  const isHostile = HOSTILE_SPEAKER_RE.test(clean);

  if (isHostile) {
    return { name, tag: 'HOSTILE', initial, tone: 'crit' };
  }
  if (isRedAccent) {
    return { name, tag: 'URGENT', initial, tone: 'crit' };
  }
  if (TACTICAL_ROLE_RE.test(role)) {
    return { name, tag: 'TACTICAL', initial, tone: 'tactical' };
  }
  return { name, tag: 'WINGMAN', initial, tone: 'ally' };
}

/** Normalizes radio text to avoid awkward mid-word line breaks or stray whitespace. */
export function sanitizeCommsText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Resolves contextual bottom-center hint items for current flight/boss/input mode. */
export function resolveFlightHints({
  isBoss = false,
  isCoreExposed = false,
  isCritical = false,
  isGamepad = false,
  isAzerty = false,
} = {}) {
  const rollKeys = isGamepad ? ['LB', 'RB'] : isAzerty ? ['A', 'E'] : ['Q', 'E'];
  if (isCritical) {
    return [{ keys: [isGamepad ? 'LT' : 'C'], label: 'hold — air brake regenerates shield' }];
  }
  if (isBoss && isCoreExposed) {
    return [
      { keys: [isGamepad ? 'B' : 'B'], label: 'Nova bomb the exposed core' },
      { keys: rollKeys, label: 'Dodge the crossfire' },
    ];
  }
  if (isBoss) {
    return [
      { keys: [isGamepad ? 'X' : 'RMB'], label: 'hold = lock generators' },
      { keys: rollKeys, label: 'Deflect boss fire' },
    ];
  }
  return [
    { keys: [isGamepad ? 'RT' : 'SPACE'], label: 'Boost' },
    { keys: rollKeys, label: 'Barrel roll' },
    { keys: [isGamepad ? 'X' : 'RMB'], label: 'hold = lock' },
  ];
}

/** Computes boss active phase index (1=Turrets/Barbettes, 2=Generators/Wings, 3=Core). */
export function resolveBossPhaseIndex(boss) {
  if (!boss) return 1;
  if (boss.subPhase === 'B' || boss.subPhase === 'SINKING') return 3;
  const barbettes = Array.isArray(boss.barbettes) ? boss.barbettes : [];
  const aliveBarbettes = barbettes.filter((b) => b.alive).length;
  if (barbettes.length > 0 && aliveBarbettes > Math.ceil(barbettes.length / 2)) {
    return 1;
  }
  return 2;
}

const VICTORY_REPORT_META = Object.freeze({
  1: Object.freeze({
    title: 'IRON BASTION SUNK',
    subtitle: 'Corridor secured — dreadnought destroyed, squadrons scattered.',
    nextLevel: 2,
    nextLabel: 'NEXT : SECTOR 02 — RED CANYON',
  }),
  2: Object.freeze({
    title: 'RED CANYON LIBERATED',
    subtitle: 'Canyon secured — Goliath command cruiser downed over the gorge.',
    nextLevel: 3,
    nextLabel: 'NEXT : SECTOR 03 — GUIANA AMAZON',
  }),
  3: Object.freeze({
    title: 'AMAZONIAN CANOPY LIBERATED',
    subtitle: 'All three sectors cleared — Mecha-Boa apex leviathan neutralized.',
    nextLevel: null,
    nextLabel: '',
  }),
});

const DEATH_TIPS_BY_CAUSE = Object.freeze({
  boss_beam:
    'Sweep laterally out of the boss beam telegraph and double-tap Q/E to barrel-roll clear of thermal glare.',
  boss_physical:
    'Keep wide lateral clearance during boss swoops — hold air-brake [C] to open safe firing windows.',
  boss_bolt: 'Double-tap Q/E to barrel-roll and deflect boss plasma volleys before they overload your G-Diffuser.',
  enemy: 'Avoid flying head-on into diving interceptors — strafe wide and charge homing locks with RMB hold.',
});

const TERRAIN_TIPS_BY_SECTOR = Object.freeze({
  1: 'Bank early around the offshore oil-rig legs and boost out of tight gaps to keep your wings intact.',
  2: 'Watch the sandstone spires and canyon ridges — hold air-brake [C] before threading narrow arches.',
  3: 'Stay clear of canopy snags and waterfall rock ledges — roll laterally through tight tree corridors.',
});

const DEFAULT_TIPS_BY_SECTOR = Object.freeze({
  1: 'Bank behind the rig legs to break missile lock, then boost out. Your shield recharges when you break line of sight.',
  2: 'Break canyon turret crossfire with lateral strafes and double-tap Q/E to deflect incoming cannon fire.',
  3: 'Prioritize flanking interceptors and thread gold G-Rings to restore both shield and airframe integrity.',
});

/** Formats a score integer into tabular grouped digits (e.g. 18250 -> "018 250"). */
export function formatSpacedScore(score) {
  const raw = String(Math.max(0, Math.floor(Number.isFinite(score) ? score : 0))).padStart(6, '0');
  return raw.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/** Formats the Screen 06 Pause header mission status chip. */
export function formatPauseStatusChip({ level = 1, phase = 1, simTime = 0, score = 0 } = {}) {
  const meta = LEVEL_HUD_META[level] || LEVEL_HUD_META[1];
  const tag = phase === 2 ? meta.p2Tag : meta.p1Tag;
  const clock = formatMissionClock(simTime);
  const scoreStr = String(Math.max(0, Math.floor(Number.isFinite(score) ? score : 0))).padStart(6, '0');
  return `${tag} · ${clock} · SCORE ${scoreStr}`;
}

/** Resolves a concrete, death-cause-specific tactical tip for Screen 08 (P5). */
export function resolveDeathTip(impactType = null, level = 1, phase = 1) {
  const lvl = level === 2 || level === 3 ? level : 1;
  if (impactType === 'terrain') {
    return TERRAIN_TIPS_BY_SECTOR[lvl] || TERRAIN_TIPS_BY_SECTOR[1];
  }
  if (impactType && DEATH_TIPS_BY_CAUSE[impactType]) {
    return DEATH_TIPS_BY_CAUSE[impactType];
  }
  if (phase === 2) {
    return DEATH_TIPS_BY_CAUSE.boss_bolt;
  }
  return DEFAULT_TIPS_BY_SECTOR[lvl] || DEFAULT_TIPS_BY_SECTOR[1];
}

/** Computes strict enemy kill completion percentage (100% only when every spawned enemy is destroyed). */
export function computeKillPct(runStats) {
  const spawned = Math.max(0, Math.floor(runStats?.enemiesSpawned || 0));
  if (spawned === 0) return 100;
  const killed = Math.max(0, Math.floor(runStats?.enemiesKilled || 0));
  if (killed >= spawned) return 100;
  return Math.min(99, Math.floor((killed / spawned) * 100));
}

function resolveRankDamageCaps(sectorsCleared) {
  const s = Math.max(1, Math.floor(Number.isFinite(sectorsCleared) ? sectorsCleared : 1));
  return {
    s: s <= 1 ? 50 : 50 + (s - 1) * 45,
    a: s <= 1 ? 100 : 100 + (s - 1) * 80,
    b: s <= 1 ? 160 : 160 + (s - 1) * 130,
  };
}

/** Classifies victory mission rank (S+/S/A/B/C) across kills, volley accuracy, sector-scaled damage, and bombs. */
export function classifyMissionRank({
  killPct = 100,
  accuracyPct = 0,
  damageTaken = 0,
  bombsLost = 0,
  sectorsCleared = 1,
} = {}) {
  const caps = resolveRankDamageCaps(sectorsCleared);
  const starAceEligible = accuracyPct >= 55 && damageTaken <= caps.s && bombsLost === 0;
  let letter = 'C';
  let label = 'PILOT';
  if (killPct >= 100 && starAceEligible) {
    letter = 'S+';
    label = 'STAR LEGEND';
  } else if (killPct >= 85 && starAceEligible) {
    letter = 'S';
    label = 'STAR ACE';
  } else if (killPct >= 70 && accuracyPct >= 40 && damageTaken <= caps.a && bombsLost <= 1) {
    letter = 'A';
    label = 'ACE';
  } else if (killPct >= 50 && accuracyPct >= 25 && damageTaken <= caps.b && bombsLost <= 2) {
    letter = 'B';
    label = 'VETERAN';
  }
  return {
    letter,
    title: `RANK — ${label}`,
    ratingLine: `RATING — KILLS ${killPct}% · ACCURACY ${accuracyPct}% · DAMAGE TAKEN ${damageTaken} · BOMBS LOST ${bombsLost}`,
  };
}

function buildScoreBreakdown(score, kills, bestCombo, damageTaken, runStats) {
  const total = Math.max(0, Math.floor(Number.isFinite(score) ? score : 0));
  const bossPts = Math.min(total, (runStats?.bossesDefeated || 0) * 5000 + (runStats?.gensDestroyed || 0) * 500);
  const remAfterBoss = total - bossPts;
  const noHitBonus = damageTaken === 0 && total >= 500 ? Math.min(remAfterBoss, 2000) : 0;
  const remAfterNoHit = remAfterBoss - noHitBonus;
  const comboBonus = bestCombo >= 2 ? Math.min(remAfterNoHit, bestCombo * 150) : 0;
  const baseScore = Math.max(0, remAfterNoHit - comboBonus);
  const fmt = (n) => String(Math.max(0, Math.floor(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return {
    baseLabel: `Base score — ${kills} kills · structures`,
    baseText: fmt(baseScore),
    comboLabel: `Combo bonus (peak ×${Math.max(1, bestCombo)})`,
    comboText: `+${fmt(comboBonus)}`,
    noHitText: `+${fmt(noHitBonus)}`,
    bossText: `+${fmt(bossPts)}`,
    totalText: formatSpacedScore(total),
  };
}

function resolveReportAccuracy(runStats, shotsFired, shotsHit, killPct, victory) {
  const hasSimShots = (runStats?.shotsFired || 0) > 0;
  const effFired = hasSimShots ? runStats.shotsFired : shotsFired;
  const effHit = hasSimShots ? runStats.shotsHit || 0 : shotsHit;
  if (effFired > 0) return Math.min(100, Math.round((effHit / effFired) * 100));
  if ((runStats?.enemiesSpawned || 0) > 0) return killPct;
  return victory ? 100 : 0;
}

/** Computes complete Screen 07 (Victory) or Screen 08 (Defeat) mission report data. */
export function computeMissionReport({
  victory = false,
  level = 1,
  retryLevel = 0,
  score = 0,
  runStats = null,
  runTimeSec = 0,
  bestCombo = 1,
  shotsFired = 0,
  shotsHit = 0,
  damageTaken = 0,
  bombsLeft = 0,
  impactType = null,
  phase = 1,
} = {}) {
  const lvl = level === 2 || level === 3 ? level : 1;
  const winMeta = VICTORY_REPORT_META[lvl] || VICTORY_REPORT_META[1];
  const scoreInt = Math.max(0, Math.floor(Number.isFinite(score) ? score : 0));
  const scoreStr = String(scoreInt).padStart(6, '0');
  const kills =
    (runStats?.enemiesKilled || 0) +
    (runStats?.barbettesDestroyed || 0) +
    (runStats?.gensDestroyed || 0) +
    (runStats?.bossesDefeated || 0);
  const killPct = computeKillPct(runStats);
  const accuracyPct = resolveReportAccuracy(runStats, shotsFired, shotsHit, killPct, victory);
  const rawDmg = (runStats?.damageTaken || 0) > 0 ? runStats.damageTaken : damageTaken;
  const dmgInt = Math.max(0, Math.round(Number.isFinite(rawDmg) ? rawDmg : 0));
  const bombsLeftInt = Math.max(0, Math.floor(Number.isFinite(bombsLeft) ? bombsLeft : 0));
  const bombsLostInt = Math.max(0, runStats?.bombsUsed ?? Math.max(0, 3 - bombsLeftInt));
  const sectorsCleared = Math.max(1, runStats?.bossesDefeated || 1);
  const peakCombo = Math.max(1, Math.floor(Number.isFinite(bestCombo) ? bestCombo : 1));
  const timeStr = formatMissionClock(runTimeSec);
  const rank = classifyMissionRank({
    killPct,
    accuracyPct,
    damageTaken: dmgInt,
    bombsLost: bombsLostInt,
    sectorsCleared,
  });
  const breakdown = buildScoreBreakdown(scoreInt, kills, peakCombo, dmgInt, runStats);
  const retryNum = retryLevel || lvl;

  return {
    victory: Boolean(victory),
    eyebrow: victory ? 'MISSION COMPLETE' : 'ARWING CRITICAL',
    title: victory ? winMeta.title : 'MISSION FAILED',
    subtitle: victory ? winMeta.subtitle : `G-Diffuser offline in Sector 0${lvl} · Score: ${scoreStr}`,
    rank,
    stats: {
      timeStr,
      kills: String(kills),
      accuracyStr: `${accuracyPct}%`,
      damageStr: String(dmgInt),
      bombsLeftStr: String(bombsLeftInt),
      bombsLost: bombsLostInt,
      comboStr: `×${peakCombo}`,
      scoreStr,
      scoreSpaced: formatSpacedScore(scoreInt),
    },
    breakdown,
    tip: resolveDeathTip(impactType, lvl, phase),
    nextSector: victory && winMeta.nextLevel ? { level: winMeta.nextLevel, label: winMeta.nextLabel } : null,
    retrySectorLabel: `RETRY SECTOR 0${retryNum}`,
  };
}
