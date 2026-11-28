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
  if (shieldPct < 70) return { level: 'warn', label: 'BOUCLIER FAIBLE', visible: true };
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

/** Returns localized drift chip text when wing shear induces lateral drift, or null if nominal. */
export function formatDriftChip(driftX) {
  if (!Number.isFinite(driftX) || Math.abs(driftX) < 0.5) return null;
  return driftX > 0 ? 'DÉRIVE D' : 'DÉRIVE G';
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
