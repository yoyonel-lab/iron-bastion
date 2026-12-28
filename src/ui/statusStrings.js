// @ts-check
/** Centralized HUD, Boss, Comms, and Contextual Hint status strings (D3 / P5). Pure data + helpers. */
import { getGamepadGlyphs } from '../core/gamepadProfile.js';
import { isValidSectorId, resolveNextSector, resolveSectorTitle } from './sectorCatalog.js';

const SHIELD_CRITICAL_PCT = 30;
const SHIELD_WARN_PCT = 70;
const AIRFRAME_CRITICAL_PCT = 40;
const NO_HIT_BONUS_PTS = 2000;
const NO_HIT_MIN_SCORE = 500;
const COMBO_BONUS_PER_MULT = 150;
const BOSS_DEFEAT_PTS = 5000;
const GEN_DESTROY_PTS = 500;

const fin = (v, fb = 0) => (Number.isFinite(v) ? v : fb);
const pad6 = (v) => String(Math.max(0, Math.floor(fin(v)))).padStart(6, '0');
const grp3 = (n) => String(Math.max(0, Math.floor(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const mkLvl = (
  sectorCode,
  sectorName,
  transitionDesc,
  bossName,
  bossFullTitle,
  p2Name,
  objectiveP1,
  objectiveApproach,
  phases,
  genLabel = 'SHIELD GENS',
  coreLabel = 'BRIDGE CORE'
) =>
  Object.freeze({
    sectorCode,
    sectorName,
    transitionDesc,
    bossName,
    bossFullTitle,
    bossEyebrow: 'HOSTILE CAPITAL SHIP DETECTED',
    p1Tag: `${sectorCode} // ${sectorName}`,
    p2Tag: `${sectorCode} // ${p2Name}`,
    objectiveP1,
    objectiveApproach,
    genLabel,
    coreLabel,
    phases: Object.freeze(phases),
    barricadeLabel: 'CORE BARRICADE',
  });

const CANYON_PHASES = Object.freeze(['P1 TURRETS', 'P2 GENERATORS', 'P3 CORE']);

/**
 * Authoritative per-sector HUD strings, boss phase labels, and objective copy keyed by sector level (`1..4`).
 * @type {Readonly<Record<number, Readonly<{ sectorCode: string, sectorName: string, transitionDesc: string, bossName: string, bossFullTitle: string, bossEyebrow: string, p1Tag: string, p2Tag: string, objectiveP1: string, objectiveApproach: string, genLabel: string, coreLabel: string, phases: readonly string[], barricadeLabel: string }>>>}
 */
export const LEVEL_HUD_META = Object.freeze({
  1: mkLvl(
    'SECTOR 01',
    'CORRIDOR',
    'Sunlit offshore oil-rig corridor · Interception run · Iron Bastion ahead',
    'IRON BASTION',
    'DREADNOUGHT IRON BASTION',
    'DREADNOUGHT',
    'INTERCEPT THE X-FOIL SQUADRONS',
    'INCOMING DREADNOUGHT IRON BASTION',
    ['P1 TURRETS', 'P2 WINGS', 'P3 CORE']
  ),
  2: mkLvl(
    'SECTOR 02',
    'RED CANYON',
    'Low-altitude canyon run · Crosswinds · Turret nests on the ridges',
    'GOLIATH',
    'GOLIATH COMMAND CRUISER',
    'GOLIATH',
    'CLEAR THE CANYON INTERCEPTORS',
    'INCOMING GOLIATH CRUISER',
    CANYON_PHASES
  ),
  3: mkLvl(
    'SECTOR 03',
    'GUIANA AMAZON',
    'Dense jungle canopy · Waterfall ascent · Mecha-Boa apex predator',
    'MECHA-BOA',
    'MECHA-BOA APEX LEVIATHAN',
    'MECHA-BOA',
    'BREACH THE CANOPY DEFENSES',
    'INCOMING MECHA-BOA',
    ['P1 BARBETTES', 'P2 COILS', 'P3 CORE'],
    'SPINE COILS',
    'VENOM CORE'
  ),
  4: mkLvl(
    'SECTOR 04',
    'BISHOP CANYON',
    'Curved 3D canyon rail · Dual forks · Canyon Goliath',
    'CANYON GOLIATH',
    'GOLIATH CANYON DREADNOUGHT',
    'GOLIATH',
    'NAVIGATE THE BISHOP CANYON FORKS',
    'INCOMING CANYON GOLIATH',
    CANYON_PHASES
  ),
});

const fmtBr = (s) =>
  String(s || '')
    .replace(/_/g, ' ')
    .trim()
    .toUpperCase();

/**
 * Formats a concise lane label for the Deep Flight `#hud-fork-guide` indicator.
 * @param {{ branchId?: string, label?: string } | null | undefined} gate Fork gate metadata.
 * @returns {string}
 */
export function formatForkLaneLabel(gate) {
  if (!gate) return '';
  const raw = String(gate.label || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return fmtBr(gate.branchId);
  const i = raw.indexOf('//');
  return (i >= 0 ? raw.slice(i + 2).trim() : raw).toUpperCase();
}

/**
 * Appends the active v2 branch tag onto the corridor sector header when traversing a fork branch.
 * Returns `baseTag` unchanged on `v1` sectors or trunk segments.
 * @param {string} baseTag Base sector phase tag.
 * @param {{ activeBranchId?: string | null } | null | undefined} rail Active v2 rail runtime.
 * @returns {string}
 */
export function formatV2ActTag(baseTag, rail) {
  const lbl = rail?.activeBranchId ? fmtBr(rail.activeBranchId) : '';
  return lbl ? `${baseTag} // ${lbl}` : baseTag;
}

/**
 * Formats simulation time in seconds as `MM:SS`.
 * @param {number} seconds Elapsed mission seconds.
 * @returns {string}
 */
export function formatMissionClock(seconds) {
  const total = Math.max(0, Math.floor(fin(seconds)));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

const SHIELD_STATUS_SAFE = Object.freeze({ level: 'safe', label: 'SAFE', visible: true });
const SHIELD_STATUS_CRIT = Object.freeze({ level: 'crit', label: 'CRITICAL', visible: true });
const SHIELD_STATUS_WARN = Object.freeze({ level: 'warn', label: 'CAUTION', visible: true });
const SHIELD_STATUS_NOMINAL = Object.freeze({ level: 'nominal', label: '', visible: false });

/**
 * Classifies shield percentage into HUD badge severity (`safe` / `crit` / `warn` / `nominal`).
 * @param {number} shieldPct Current shield percentage (`0..100`).
 * @param {boolean} [phaseSafe=false] True while post-transition invulnerability is active.
 * @returns {{ level: string, label: string, visible: boolean }}
 */
export function classifyShieldStatus(shieldPct, phaseSafe = false) {
  if (phaseSafe) return SHIELD_STATUS_SAFE;
  if (shieldPct <= SHIELD_CRITICAL_PCT) return SHIELD_STATUS_CRIT;
  return shieldPct < SHIELD_WARN_PCT ? SHIELD_STATUS_WARN : SHIELD_STATUS_NOMINAL;
}

/**
 * Returns `true` when shield (`<= 30%`) or airframe integrity (`<= 40%`) triggers D4 critical alert state.
 * @param {number} shieldPct Shield percentage (`0..100`).
 * @param {number} [airframePct=100] Airframe integrity percentage (`0..100`).
 * @returns {boolean}
 */
export const isCriticalVitals = (shieldPct, airframePct = 100) =>
  fin(shieldPct, 100) <= SHIELD_CRITICAL_PCT || fin(airframePct, 100) <= AIRFRAME_CRITICAL_PCT;

/**
 * Returns the critical alert banner message matching the failing subsystem, or `''` when nominal.
 * @param {number} shieldPct Shield percentage (`0..100`).
 * @param {number} [airframePct=100] Airframe integrity percentage (`0..100`).
 * @returns {string}
 */
export function formatCriticalBannerText(shieldPct, airframePct = 100) {
  if (fin(shieldPct, 100) <= SHIELD_CRITICAL_PCT) return 'G-DIFFUSER CRITICAL — FALL BACK';
  return fin(airframePct, 100) <= AIRFRAME_CRITICAL_PCT ? 'AIRFRAME CRITICAL — FALL BACK' : '';
}

/**
 * Formats the urgent tactical objective string shown while vitals are critical.
 * @param {object} [opts] Current phase and boss state.
 * @param {number} [opts.phase=1] Active mission phase (`1` corridor, `2` boss).
 * @param {number} [opts.phase1Duration=50] Corridor duration in seconds.
 * @param {number} [opts.phaseTimer=0] Elapsed corridor timer in seconds.
 * @param {number} [opts.worldSpeed=72] Forward flight speed (m/s).
 * @param {any} [opts.activeBoss=null] Active boss entity when `phase === 2`.
 * @returns {string}
 */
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
  const remSec = Math.max(0, fin(phase1Duration, 50) - fin(phaseTimer));
  return `REACH THE SECTOR GATE — ${Math.max(10, Math.round(remSec * Math.max(20, fin(worldSpeed, 72))))} M`;
}

function inferSectorLevel(rawTitle, fallbackLevel = 2) {
  const up = String(rawTitle || '').toUpperCase();
  if (/04|BISHOP|FORK/.test(up)) return 4;
  if (/03|AMAZON|BOA/.test(up)) return 3;
  if (/02|CANYON|GOLIATH/.test(up)) return 2;
  if (/01|CORRIDOR|BASTION/.test(up)) return 1;
  return LEVEL_HUD_META[fallbackLevel] ? fallbackLevel : 2;
}

/**
 * Resolves sector transition banner fields (`eyebrow`, `code`, `name`, `desc`) from raw transition text.
 * @param {string} [_rawEyebrow=''] Unused legacy eyebrow argument kept for call-site parity.
 * @param {string} [rawTitle=''] Raw sector title (e.g. `'SECTOR 02 // RED CANYON'`).
 * @param {number} [fallbackLevel=2] Fallback sector level when title does not match a sector keyword.
 * @returns {{ eyebrow: string, code: string, name: string, desc: string }}
 */
export function formatSectorTransition(_rawEyebrow = '', rawTitle = '', fallbackLevel = 2) {
  const meta = LEVEL_HUD_META[inferSectorLevel(rawTitle, fallbackLevel)] || LEVEL_HUD_META[2];
  const cleanTitle = String(rawTitle || '').trim();
  let code = meta.sectorCode,
    name = meta.sectorName;
  if (cleanTitle.includes('//')) {
    const [left, right] = cleanTitle.split('//').map((s) => s.trim());
    if (left) code = left;
    if (right) name = right;
  } else if (cleanTitle) name = cleanTitle;
  return { eyebrow: 'SECTOR TRANSITION', code, name, desc: meta.transitionDesc };
}

/**
 * Formats Screen 05 sector warp countdown label (`HUD RESUMES IN X.X S`).
 * @param {number} remainingSec Remaining warp duration in seconds.
 * @returns {string}
 */
export const formatTransitionCountdown = (remainingSec) =>
  `HUD RESUMES IN ${Math.max(0, fin(remainingSec)).toFixed(1)} S`;

/**
 * Formats the asymmetric wing-damage drift chip (`DRIFT L` / `DRIFT R`), or `null` when balanced.
 * @param {number} driftX Lateral drift force.
 * @returns {string|null}
 */
export const formatDriftChip = (driftX) =>
  !Number.isFinite(driftX) || Math.abs(driftX) < 0.5 ? null : driftX > 0 ? 'DRIFT R' : 'DRIFT L';

const HOSTILE_SPEAKER_RE = /COMMANDER|GOLIATH|VENOM|BOA|DREADNOUGHT/i;
const TACTICAL_ROLE_RE = /TECH|TACTIC|OPS|CONTROL|COMMAND/i;

/**
 * Parses a comms speaker descriptor (`NAME // ROLE`) and accent color into badge metadata.
 * @param {string} rawSpeaker Speaker string, optionally separated by `//`.
 * @param {string} [accentColor=''] Hex or CSS accent color used to detect urgent alerts.
 * @returns {{ name: string, tag: string, initial: string, tone: 'crit'|'tactical'|'ally' }}
 */
export function parseCommsSpeaker(rawSpeaker, accentColor = '') {
  const clean = String(rawSpeaker || 'FOX').trim();
  const [p0, p1] = clean.split('//').map((s) => s.trim());
  const name = (p0 || 'FOX').toUpperCase();
  const role = (p1 || '').toUpperCase();
  const initial = (name.match(/[A-Z0-9]/) || ['F'])[0];
  const isRed = /ff4c|ff4d|red/i.test(String(accentColor || ''));
  if (HOSTILE_SPEAKER_RE.test(clean)) return { name, tag: 'HOSTILE', initial, tone: 'crit' };
  if (isRed) return { name, tag: 'URGENT', initial, tone: 'crit' };
  if (TACTICAL_ROLE_RE.test(role)) return { name, tag: 'TACTICAL', initial, tone: 'tactical' };
  return { name, tag: 'WINGMAN', initial, tone: 'ally' };
}

/**
 * Collapses whitespace runs in radio comms text for single-stream typewriter rendering.
 * @param {string} text Raw comms message.
 * @returns {string}
 */
export const sanitizeCommsText = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Resolves contextual HUD control hints based on boss/critical phase, gamepad family, and AZERTY layout.
 * @param {object} [opts] Hint context flags.
 * @param {boolean} [opts.isBoss=false] Whether boss combat is active.
 * @param {boolean} [opts.isCoreExposed=false] Whether the boss central core is exposed.
 * @param {boolean} [opts.isCritical=false] Whether player vitals are critical.
 * @param {boolean} [opts.isGamepad=false] Whether gamepad input is active.
 * @param {string} [opts.gamepadFamily='xbox'] Active gamepad glyph family (`'xbox'` | `'playstation'`).
 * @param {boolean} [opts.isAzerty=false] Whether AZERTY keycaps should be shown.
 * @returns {Array<{ keys: string[], label: string }>}
 */
export function resolveFlightHints({
  isBoss = false,
  isCoreExposed = false,
  isCritical = false,
  isGamepad = false,
  gamepadFamily = 'xbox',
  isAzerty = false,
} = {}) {
  const g = getGamepadGlyphs(gamepadFamily);
  const rollKeys = isGamepad ? [g.lb, g.rb] : isAzerty ? ['A', 'E'] : ['Q', 'E'];
  if (isCritical) return [{ keys: [isGamepad ? g.lt : 'C'], label: 'hold — air brake regenerates shield' }];
  if (isBoss && isCoreExposed)
    return [
      { keys: [isGamepad ? g.bomb : 'B'], label: 'Nova bomb the exposed core' },
      { keys: rollKeys, label: 'Dodge the crossfire' },
    ];
  if (isBoss)
    return [
      { keys: [isGamepad ? g.lock : 'RMB'], label: 'hold = lock generators' },
      { keys: rollKeys, label: 'Deflect boss fire' },
    ];
  return [
    { keys: [isGamepad ? g.rt : 'SPACE'], label: 'Boost' },
    { keys: rollKeys, label: 'Barrel roll' },
    { keys: [isGamepad ? g.lock : 'RMB'], label: 'hold = lock' },
  ];
}

/**
 * Formats the Photo Mode banner control hint string for gamepad or AZERTY/QWERTY keyboard.
 * @param {object} [opts] Hint context flags.
 * @param {boolean} [opts.isGamepad=false] Whether gamepad input is active.
 * @param {string} [opts.gamepadFamily='xbox'] Active gamepad glyph family.
 * @param {boolean} [opts.isAzerty=false] Whether AZERTY layout is active.
 * @returns {string}
 */
export function formatPhotoBannerHint({ isGamepad = false, gamepadFamily = 'xbox', isAzerty = false } = {}) {
  if (isGamepad) {
    const g = getGamepadGlyphs(gamepadFamily);
    return `[L/R STICK] ORBIT · [${g.lt}/${g.rt}] ZOOM · [${g.alt}] TARGET · [${g.lock}] RESET · [${g.select}] HIDE UI · [${g.cancel}/${g.start}] RESUME`;
  }
  return `[LMB/${isAzerty ? 'ARROWS/ZQSD' : 'ARROWS/WASD'}] ORBIT · [SHIFT+LMB/MMB] PAN · [WHEEL/+/-] ZOOM · [TAB] TARGET · [R] RESET · [H] HIDE UI · [P/ESC] RESUME`;
}

/**
 * Maps boss sub-phase and remaining barbettes to HUD phase chip index (`1`..`3`).
 * @param {any} boss Active boss entity.
 * @returns {1|2|3}
 */
export function resolveBossPhaseIndex(boss) {
  if (!boss) return 1;
  if (boss.subPhase === 'B' || boss.subPhase === 'SINKING') return 3;
  const barbettes = Array.isArray(boss.barbettes) ? boss.barbettes : [];
  return barbettes.length > 0 && barbettes.filter((b) => b.alive).length > Math.ceil(barbettes.length / 2) ? 1 : 2;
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

/**
 * Formats a 6-digit zero-padded score grouped every 3 digits with spaces (e.g. `'012 340'`).
 * @param {number} score Mission score.
 * @returns {string}
 */
export const formatSpacedScore = (score) => pad6(score).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

/**
 * Formats the pause header mission status chip (`SECTOR // TAG · MM:SS · SCORE 000000`).
 * @param {object} [opts] Active mission state fields.
 * @param {number} [opts.level=1] Sector level (`1..3`).
 * @param {number} [opts.phase=1] Mission phase (`1` corridor, `2` boss).
 * @param {number} [opts.simTime=0] Elapsed mission clock in seconds.
 * @param {number} [opts.score=0] Current score.
 * @returns {string}
 */
export function formatPauseStatusChip({ level = 1, phase = 1, simTime = 0, score = 0 } = {}) {
  const meta = LEVEL_HUD_META[level] || LEVEL_HUD_META[1];
  return `${phase === 2 ? meta.p2Tag : meta.p1Tag} · ${formatMissionClock(simTime)} · SCORE ${pad6(score)}`;
}

/**
 * Picks a contextual survival tip matching failure cause, sector, and phase.
 * @param {string|null} [impactType=null] Last fatal damage source (`'terrain'`, `'boss_beam'`, `'boss_physical'`, `'boss_bolt'`, `'enemy'`).
 * @param {number} [level=1] Sector level (`1..3`).
 * @param {number} [phase=1] Mission phase (`1` corridor, `2` boss).
 * @returns {string}
 */
export function resolveDeathTip(impactType = null, level = 1, phase = 1) {
  const lvl = level === 2 || level === 3 ? level : 1;
  if (impactType === 'terrain') return TERRAIN_TIPS_BY_SECTOR[lvl];
  if (impactType && DEATH_TIPS_BY_CAUSE[impactType]) return DEATH_TIPS_BY_CAUSE[impactType];
  return phase === 2 ? DEATH_TIPS_BY_CAUSE.boss_bolt : DEFAULT_TIPS_BY_SECTOR[lvl];
}

/**
 * Computes end-of-mission pilot rank (`S`, `A`, `B`, or `C`) from accuracy, damage taken, and bombs lost.
 * @param {object} [opts] Combat efficiency metrics.
 * @param {number} [opts.accuracyPct=0] Shot accuracy percentage (`0..100`).
 * @param {number} [opts.damageTaken=0] Cumulative shield damage taken.
 * @param {number} [opts.bombsLost=0] Nova bombs expended.
 * @returns {{ letter: string, title: string, ratingLine: string }}
 */
export function classifyMissionRank({ accuracyPct = 0, damageTaken = 0, bombsLost = 0 } = {}) {
  const [letter, label] =
    accuracyPct >= 75 && damageTaken <= 50 && bombsLost === 0
      ? ['S', 'STAR ACE']
      : accuracyPct >= 60 && damageTaken <= 150 && bombsLost <= 1
        ? ['A', 'ACE']
        : accuracyPct >= 40 && damageTaken <= 300
          ? ['B', 'VETERAN']
          : ['C', 'PILOT'];
  return {
    letter,
    title: `RANK — ${label}`,
    ratingLine: `RATING — ACCURACY ${accuracyPct}% · DAMAGE TAKEN ${damageTaken} · BOMBS LOST ${bombsLost}`,
  };
}

function buildScoreBreakdown(total, kills, bestCombo, damageTaken, runStats) {
  const bossPts = Math.min(
    total,
    (runStats?.bossesDefeated || 0) * BOSS_DEFEAT_PTS + (runStats?.gensDestroyed || 0) * GEN_DESTROY_PTS
  );
  const remAfterBoss = total - bossPts;
  const noHitBonus = damageTaken === 0 && total >= NO_HIT_MIN_SCORE ? Math.min(remAfterBoss, NO_HIT_BONUS_PTS) : 0;
  const remAfterNoHit = remAfterBoss - noHitBonus;
  const comboBonus = bestCombo >= 2 ? Math.min(remAfterNoHit, bestCombo * COMBO_BONUS_PER_MULT) : 0;
  return {
    baseLabel: `Base score — ${kills} kills · structures`,
    baseText: grp3(Math.max(0, remAfterNoHit - comboBonus)),
    comboLabel: `Combo bonus (peak ×${Math.max(1, bestCombo)})`,
    comboText: `+${grp3(comboBonus)}`,
    noHitText: `+${grp3(noHitBonus)}`,
    bossText: `+${grp3(bossPts)}`,
    totalText: formatSpacedScore(total),
  };
}

/**
 * Computes the complete Screen 07/08 victory or defeat report payload.
 * @param {object} [opts] End-of-run summary inputs.
 * @param {boolean} [opts.victory=false] True on victory, false on defeat.
 * @param {number} [opts.level=1] Completed/failed sector level (`1..3`).
 * @param {number} [opts.retryLevel=0] Override sector level for Retry button.
 * @param {number} [opts.score=0] Final mission score.
 * @param {any} [opts.runStats=null] Per-run kill/structure counters.
 * @param {number} [opts.runTimeSec=0] Mission duration in seconds.
 * @param {number} [opts.bestCombo=1] Peak kill combo multiplier.
 * @param {number} [opts.shotsFired=0] Player shots fired.
 * @param {number} [opts.shotsHit=0] Player shots landed.
 * @param {number} [opts.damageTaken=0] Cumulative shield damage taken.
 * @param {number} [opts.bombsLeft=0] Remaining Nova bombs.
 * @param {string|null} [opts.impactType=null] Fatal impact cause for defeat tip selection.
 * @param {number} [opts.phase=1] Mission phase at end (`1` corridor, `2` boss).
 * @returns {object} Formatted report payload consumed by `createEndScreenController.show`.
 */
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
  const rawLvl = Number(level);
  const lvl = isValidSectorId(rawLvl) ? rawLvl : 1;
  const lvlPad = String(lvl).padStart(2, '0');
  const winMeta = VICTORY_REPORT_META[lvl] || {
    title: `${resolveSectorTitle(lvl)} CLEARED`,
    subtitle: `Sector ${lvlPad} secured — hostile command unit destroyed.`,
    nextLevel: null,
    nextLabel: '',
  };
  const nextSector = victory ? resolveNextSector(lvl) : null;
  const scoreInt = Math.max(0, Math.floor(fin(score)));
  const scoreStr = String(scoreInt).padStart(6, '0');
  const kills =
    (runStats?.enemiesKilled || 0) +
    (runStats?.barbettesDestroyed || 0) +
    (runStats?.gensDestroyed || 0) +
    (runStats?.bossesDefeated || 0);
  const accuracyPct =
    shotsFired > 0
      ? Math.min(100, Math.round((shotsHit / shotsFired) * 100))
      : (runStats?.enemiesSpawned || 0) > 0
        ? Math.min(100, Math.round(((runStats?.enemiesKilled || 0) / runStats.enemiesSpawned) * 100))
        : victory
          ? 100
          : 0;
  const dmgInt = Math.max(0, Math.round(fin(damageTaken)));
  const bombsLeftInt = Math.max(0, Math.floor(fin(bombsLeft)));
  const bombsLostInt = Math.max(0, runStats?.bombsUsed ?? Math.max(0, 3 - bombsLeftInt));
  const peakCombo = Math.max(1, Math.floor(fin(bestCombo, 1)));
  return {
    victory: Boolean(victory),
    eyebrow: victory ? 'MISSION COMPLETE' : 'ARWING CRITICAL',
    title: victory ? winMeta.title : 'MISSION FAILED',
    subtitle: victory ? winMeta.subtitle : `G-Diffuser offline in Sector ${lvlPad} · Score: ${scoreStr}`,
    rank: classifyMissionRank({ accuracyPct, damageTaken: dmgInt, bombsLost: bombsLostInt }),
    stats: {
      timeStr: formatMissionClock(runTimeSec),
      kills: String(kills),
      accuracyStr: `${accuracyPct}%`,
      damageStr: String(dmgInt),
      bombsLeftStr: String(bombsLeftInt),
      bombsLost: bombsLostInt,
      comboStr: `×${peakCombo}`,
      scoreStr,
      scoreSpaced: formatSpacedScore(scoreInt),
    },
    breakdown: buildScoreBreakdown(scoreInt, kills, peakCombo, dmgInt, runStats),
    tip: resolveDeathTip(impactType, lvl, phase),
    nextSector,
    retrySectorLabel: `RETRY SECTOR ${String(retryLevel || lvl).padStart(2, '0')}`,
  };
}
