// @ts-check
/**
 * Single Source of Truth (SSOT) scene-transition lifecycle contract & audit engine.
 * Pure foundational module (zero Three.js, zero DOM, zero per-tick allocations) importable
 * across core, gameplay, app, input, and headless/CI verification scripts.
 *
 * Guarantees that every run (local, remote, human, replay) passes through every canonical
 * state and transition across S1, S2, and S3 with valid dwell durations and zero illegal bypasses.
 */

/**
 * Canonical run-mode classifications determining which lifecycle milestones are required by {@link auditTransitionLedger}.
 */
export const RUN_MODE = Object.freeze({
  CAMPAIGN: 'campaign',
  SECTOR: 'sector',
  BOSS_DIRECT: 'boss_direct',
  DEBUG: 'debug',
});

/**
 * 10-bit per-sector progression milestone bitmask (`0x3ff`) stored per sector in `ledger.levelMasks[0..2]`.
 */
export const LEVEL_MILESTONE = Object.freeze({
  STAGE_INTRO: 1 << 0,
  STAGE_WARP_IN: 1 << 1,
  CORRIDOR_PLAY: 1 << 2,
  BOSS_APPROACH: 1 << 3,
  BOSS_REVEAL: 1 << 4,
  BOSS_COMBAT_A: 1 << 5,
  BOSS_COMBAT_B: 1 << 6,
  BOSS_DEFEATED: 1 << 7,
  STAGE_EXIT_WARP: 1 << 8,
  FINAL_VICTORY: 1 << 9,
});

/**
 * Ordered `[bit, name]` lookup table for decoding 10-bit {@link LEVEL_MILESTONE} masks into readable names.
 * @type {readonly [number, string][]}
 */
export const LEVEL_MILESTONE_NAMES = Object.freeze([
  [LEVEL_MILESTONE.STAGE_INTRO, 'STAGE_INTRO'],
  [LEVEL_MILESTONE.STAGE_WARP_IN, 'STAGE_WARP_IN'],
  [LEVEL_MILESTONE.CORRIDOR_PLAY, 'CORRIDOR_PLAY'],
  [LEVEL_MILESTONE.BOSS_APPROACH, 'BOSS_APPROACH'],
  [LEVEL_MILESTONE.BOSS_REVEAL, 'BOSS_REVEAL'],
  [LEVEL_MILESTONE.BOSS_COMBAT_A, 'BOSS_COMBAT_A'],
  [LEVEL_MILESTONE.BOSS_COMBAT_B, 'BOSS_COMBAT_B'],
  [LEVEL_MILESTONE.BOSS_DEFEATED, 'BOSS_DEFEATED'],
  [LEVEL_MILESTONE.STAGE_EXIT_WARP, 'STAGE_EXIT_WARP'],
  [LEVEL_MILESTONE.FINAL_VICTORY, 'FINAL_VICTORY'],
]);

/**
 * 4-bit death-sequence milestone bitmask (`0xf`) tracked in `ledger.deathMask`.
 */
export const DEATH_MILESTONE = Object.freeze({
  DYING_DIVE: 1 << 0,
  DYING_DETONATE: 1 << 1,
  GAME_OVER: 1 << 2,
  RETRY_SECTOR: 1 << 3,
});

/**
 * Canonical transition-audit anomaly codes shared across `transitionContract`, FSM guards, and replay validators.
 * (`ILLEGAL_DISPATCH` and `META_MISMATCH` are emitted by external FSM/replay callers against this taxonomy.)
 */
export const TRANSITION_ANOMALY = Object.freeze({
  ILLEGAL_DISPATCH: 'ILLEGAL_DISPATCH',
  TRANSITION_SKIPPED: 'TRANSITION_SKIPPED',
  DEBUG_BYPASS: 'DEBUG_BYPASS',
  SHORT_DWELL: 'SHORT_DWELL',
  INVALID_LEVEL_STEP: 'INVALID_LEVEL_STEP',
  MISSING_MILESTONE: 'MISSING_MILESTONE',
  LEDGER_OVERFLOW: 'LEDGER_OVERFLOW',
  META_MISMATCH: 'META_MISMATCH',
});

/** Schema version integer (`1`) emitted in transition audit reports and `IBR2` metadata summaries. */
export const TRANSITION_AUDIT_SCHEMA = 1;

/** Fixed capacity (`96` slots) of the zero-GC transition ring in {@link createTransitionLedger}. */
export const LEDGER_CAP = 96;

/** Fixed capacity (`16` slots) of the pre-allocated anomaly ring in {@link createTransitionLedger}. */
export const ANOMALY_CAP = 16;

/**
 * Minimum dwell time (seconds) required before a timed cinematic state may complete normally.
 * Allows tiny float rounding tolerance below FSM_DURATIONS while catching premature cuts.
 * Note: DYING_DIVE can terminate early upon physical terrain/water floor impact (`hitFloor`).
 */
export const MIN_TRANSITION_DWELL_SEC = Object.freeze({
  STAGE_INTRO: 0.5,
  BOSS_APPROACH: 2.9,
  BOSS_REVEAL: 2.2,
  BOSS_DEFEATED: 2.7,
  STAGE_WARP: 1.7,
  DYING_DIVE: 0.01,
  DYING_DETONATE: 0.55,
});

/** Ordered progression milestones for a full sector from entry through boss defeat & exit. */
const FULL_SECTOR_ORDER = Object.freeze([
  LEVEL_MILESTONE.CORRIDOR_PLAY,
  LEVEL_MILESTONE.BOSS_APPROACH,
  LEVEL_MILESTONE.BOSS_REVEAL,
  LEVEL_MILESTONE.BOSS_COMBAT_A,
  LEVEL_MILESTONE.BOSS_COMBAT_B,
  LEVEL_MILESTONE.BOSS_DEFEATED,
]);

/** Ordered progression milestones for a Boss Direct Drop starting level. */
const BOSS_DIRECT_ORDER = Object.freeze([
  LEVEL_MILESTONE.BOSS_APPROACH,
  LEVEL_MILESTONE.BOSS_REVEAL,
  LEVEL_MILESTONE.BOSS_COMBAT_A,
  LEVEL_MILESTONE.BOSS_COMBAT_B,
  LEVEL_MILESTONE.BOSS_DEFEATED,
]);

const STATE_TO_MILESTONE = Object.freeze({
  STAGE_INTRO: LEVEL_MILESTONE.STAGE_INTRO,
  STAGE_WARP: LEVEL_MILESTONE.STAGE_WARP_IN,
  CORRIDOR_PLAY: LEVEL_MILESTONE.CORRIDOR_PLAY,
  BOSS_APPROACH: LEVEL_MILESTONE.BOSS_APPROACH,
  BOSS_REVEAL: LEVEL_MILESTONE.BOSS_REVEAL,
  BOSS_COMBAT: LEVEL_MILESTONE.BOSS_COMBAT_A,
  BOSS_DEFEATED: LEVEL_MILESTONE.BOSS_DEFEATED,
  VICTORY: LEVEL_MILESTONE.FINAL_VICTORY,
});

const DEATH_STATE_TO_MILESTONE = Object.freeze({
  DYING_DIVE: DEATH_MILESTONE.DYING_DIVE,
  DYING_DETONATE: DEATH_MILESTONE.DYING_DETONATE,
  GAME_OVER: DEATH_MILESTONE.GAME_OVER,
});

const NORMAL_COMPLETION_EVENTS = new Set([
  'INTRO_COMPLETE',
  'APPROACH_COMPLETE',
  'BOSS_ARMED',
  'BOSS_SUNK_NEXT_STAGE',
  'BOSS_SUNK_FINAL',
  'WARP_COMPLETE',
  'DEATH_IMPACT',
  'DEATH_COMPLETE',
]);

const BYPASS_EVENTS = new Set(['ENTER_BOSS_DIRECT', 'ENTER_SECTOR_DIRECT']);

/**
 * Clamps a sector number to an integer in `[1, 3]`.
 * @param {unknown} lvl Candidate sector index.
 * @returns {number} `1`, `2`, or `3`.
 */
export function clampLevel(lvl) {
  const n = Number(lvl) | 0;
  return n < 1 ? 1 : n > 3 ? 3 : n;
}

/**
 * Resolves the canonical {@link RUN_MODE} from launch options (`debugMode` > `jumpToBoss` > `startLevel === 1`).
 * @param {{ startLevel?: number, jumpToBoss?: boolean, debugMode?: boolean }} [opts] Launch configuration.
 * @returns {string} One of {@link RUN_MODE}.
 */
export function resolveRunMode({ startLevel = 1, jumpToBoss = false, debugMode = false } = {}) {
  if (debugMode) return RUN_MODE.DEBUG;
  if (jumpToBoss) return RUN_MODE.BOSS_DIRECT;
  return clampLevel(startLevel) === 1 ? RUN_MODE.CAMPAIGN : RUN_MODE.SECTOR;
}

/**
 * Pre-allocated zero-GC ledger container stored on `state.fsm.ledger`.
 * @returns {Record<string, any>}
 */
export function createTransitionLedger() {
  const entries = new Array(LEDGER_CAP);
  for (let i = 0; i < LEDGER_CAP; i++) {
    entries[i] = {
      from: null,
      to: null,
      event: null,
      fromLevel: 1,
      toLevel: 1,
      simTime: 0,
      dwellSec: 0,
      bossSubPhase: '',
    };
  }
  const anomalies = new Array(ANOMALY_CAP);
  for (let i = 0; i < ANOMALY_CAP; i++) {
    anomalies[i] = { code: '', detail: '', level: 1, simTime: 0 };
  }
  return {
    runMode: RUN_MODE.CAMPAIGN,
    startLevel: 1,
    maxLevel: 1,
    count: 0,
    overflowed: false,
    levelMasks: new Uint16Array(3),
    deathMask: 0,
    skippedCount: 0,
    debugBypassed: false,
    anomalyCount: 0,
    anomalies,
    entries,
    strictMode: false,
  };
}

/**
 * Resets a ledger in place without allocating new arrays or entry slots.
 * @param {Record<string, any> | null | undefined} ledger Ledger created by {@link createTransitionLedger}.
 * @param {{ runMode?: string, startLevel?: number, strictMode?: boolean }} [opts] Run initialization overrides.
 * @returns {void}
 */
export function resetTransitionLedger(
  ledger,
  { runMode = RUN_MODE.CAMPAIGN, startLevel = 1, strictMode = ledger?.strictMode ?? false } = {}
) {
  if (!ledger) return;
  const lvl = clampLevel(startLevel);
  ledger.runMode = runMode;
  ledger.startLevel = lvl;
  ledger.maxLevel = lvl;
  ledger.count = 0;
  ledger.overflowed = false;
  ledger.levelMasks[0] = 0;
  ledger.levelMasks[1] = 0;
  ledger.levelMasks[2] = 0;
  ledger.deathMask = 0;
  ledger.skippedCount = 0;
  ledger.debugBypassed = false;
  ledger.anomalyCount = 0;
  ledger.strictMode = Boolean(strictMode);
}

/**
 * Records a structured anomaly in the pre-allocated anomaly ring (throws in strictMode).
 * @param {Record<string, any> | null | undefined} ledger Target transition ledger.
 * @param {string} code Anomaly code from {@link TRANSITION_ANOMALY}.
 * @param {string} [detail=''] Diagnostic detail string.
 * @param {number} [level=1] Sector index (`1..3`).
 * @param {number} [simTime=0] Simulation timestamp in seconds.
 * @returns {void}
 */
export function recordTransitionAnomaly(ledger, code, detail = '', level = 1, simTime = 0) {
  if (!ledger) return;
  const idx = ledger.anomalyCount;
  if (idx < ANOMALY_CAP) {
    const slot = ledger.anomalies[idx];
    slot.code = code;
    slot.detail = detail;
    slot.level = clampLevel(level);
    slot.simTime = simTime;
  }
  ledger.anomalyCount++;
  if (ledger.strictMode) {
    throw new Error(`Transition invariant violation [${code}] L${clampLevel(level)}: ${detail}`);
  }
}

function appendLedgerEntry(ledger, from, to, event, fromLevel, toLevel, simTime, dwellSec, bossSubPhase) {
  if (ledger.count < LEDGER_CAP) {
    const slot = ledger.entries[ledger.count];
    slot.from = from;
    slot.to = to;
    slot.event = event;
    slot.fromLevel = fromLevel;
    slot.toLevel = toLevel;
    slot.simTime = simTime;
    slot.dwellSec = dwellSec;
    slot.bossSubPhase = bossSubPhase;
    ledger.count++;
    return;
  }
  if (!ledger.overflowed) {
    ledger.overflowed = true;
    recordTransitionAnomaly(
      ledger,
      TRANSITION_ANOMALY.LEDGER_OVERFLOW,
      `exceeded ${LEDGER_CAP}`,
      toLevel,
      simTime
    );
  }
}

function checkTransitionInvariants(ledger, from, to, event, fromLevel, toLevel, simTime, dwellSec) {
  if (event === 'SKIP_TRANSITION') {
    ledger.skippedCount++;
    recordTransitionAnomaly(ledger, TRANSITION_ANOMALY.TRANSITION_SKIPPED, `${from}->${to}`, toLevel, simTime);
  }
  if (BYPASS_EVENTS.has(event)) {
    ledger.debugBypassed = true;
    recordTransitionAnomaly(ledger, TRANSITION_ANOMALY.DEBUG_BYPASS, `${event}:${from}->${to}`, toLevel, simTime);
  }
  const minDwell = MIN_TRANSITION_DWELL_SEC[from];
  if (minDwell !== undefined && NORMAL_COMPLETION_EVENTS.has(event) && dwellSec + 1e-6 < minDwell) {
    recordTransitionAnomaly(
      ledger,
      TRANSITION_ANOMALY.SHORT_DWELL,
      `${from}(${dwellSec.toFixed(3)}s<${minDwell}s)`,
      fromLevel,
      simTime
    );
  }
  if (event === 'BOSS_SUNK_NEXT_STAGE' && toLevel !== fromLevel + 1) {
    recordTransitionAnomaly(
      ledger,
      TRANSITION_ANOMALY.INVALID_LEVEL_STEP,
      `L${fromLevel}->L${toLevel}`,
      toLevel,
      simTime
    );
  }
  if (event === 'BOSS_SUNK_FINAL' && fromLevel !== 3) {
    recordTransitionAnomaly(
      ledger,
      TRANSITION_ANOMALY.INVALID_LEVEL_STEP,
      `VICTORY@L${fromLevel}`,
      fromLevel,
      simTime
    );
  }
}

/**
 * Records a committed FSM transition into `ledger` (zero allocations).
 * @param {Record<string, any> | null | undefined} ledger Target transition ledger.
 * @param {{ from: string | null, to: string | null, event: string | null, fromLevel: number, toLevel: number, simTime: number, dwellSec: number }} tx Transition event payload.
 * @returns {void}
 */
export function recordLedgerTransition(ledger, { from, to, event, fromLevel, toLevel, simTime, dwellSec }) {
  if (!ledger) return;
  if (event === 'PAUSE_PHOTO' || event === 'RESUME_PHOTO') return;
  const fLvl = clampLevel(fromLevel);
  const tLvl = clampLevel(toLevel);
  if (tLvl > ledger.maxLevel) ledger.maxLevel = tLvl;

  const toBit = STATE_TO_MILESTONE[to];
  if (toBit) ledger.levelMasks[tLvl - 1] |= toBit;
  if (event === 'BOSS_SUNK_NEXT_STAGE' || (from === 'BOSS_DEFEATED' && to === 'STAGE_WARP')) {
    ledger.levelMasks[fLvl - 1] |= LEVEL_MILESTONE.STAGE_EXIT_WARP;
  }
  const deathBit = DEATH_STATE_TO_MILESTONE[to];
  if (deathBit) ledger.deathMask |= deathBit;
  if (event === 'RETRY_SECTOR') ledger.deathMask |= DEATH_MILESTONE.RETRY_SECTOR;

  appendLedgerEntry(ledger, from, to, event, fLvl, tLvl, simTime, dwellSec, '');
  checkTransitionInvariants(ledger, from, to, event, fLvl, tLvl, simTime, dwellSec);
}

/**
 * Records an internal boss combat sub-phase progression (`A` -> `B` -> `SINKING`).
 * @param {Record<string, any> | null | undefined} ledger Target transition ledger.
 * @param {number} level Sector index (`1..3`).
 * @param {string} subPhase Boss combat sub-phase (`'A'`, `'B'`, or `'SINKING'`).
 * @param {number} [simTime=0] Simulation timestamp in seconds.
 * @returns {void}
 */
export function recordBossSubPhaseTransition(ledger, level, subPhase, simTime = 0) {
  if (!ledger) return;
  const lvl = clampLevel(level);
  if (subPhase === 'A') ledger.levelMasks[lvl - 1] |= LEVEL_MILESTONE.BOSS_COMBAT_A;
  else if (subPhase === 'B') ledger.levelMasks[lvl - 1] |= LEVEL_MILESTONE.BOSS_COMBAT_B;
  appendLedgerEntry(
    ledger,
    'BOSS_COMBAT',
    'BOSS_COMBAT',
    `BOSS_SUBPHASE_${subPhase}`,
    lvl,
    lvl,
    simTime,
    0,
    subPhase
  );
}

/**
 * Expands a 10-bit {@link LEVEL_MILESTONE} bitmask into an ordered array of milestone name strings.
 * @param {number} mask Bitmask for a single sector.
 * @returns {string[]}
 */
export function decodeLevelMask(mask) {
  const names = [];
  for (let i = 0; i < LEVEL_MILESTONE_NAMES.length; i++) {
    const [bit, name] = LEVEL_MILESTONE_NAMES[i];
    if ((mask & bit) !== 0) names.push(name);
  }
  return names;
}

/**
 * Formats the 3-sector 10-bit milestone masks (`masks[0..2] & 0x3ff`) as a compact `XXX-YYY-ZZZ` hex string.
 * @param {ArrayLike<number> | null | undefined} masks Array or `Uint16Array` of length `>= 3`.
 * @returns {string}
 */
export function formatLevelMasksHex(masks) {
  const m0 = (masks?.[0] ?? 0) & 0x3ff;
  const m1 = (masks?.[1] ?? 0) & 0x3ff;
  const m2 = (masks?.[2] ?? 0) & 0x3ff;
  return `${m0.toString(16).padStart(3, '0')}-${m1.toString(16).padStart(3, '0')}-${m2.toString(16).padStart(3, '0')}`;
}

function getEntryBitForLevel(level, startLevel, runMode) {
  if (runMode === RUN_MODE.BOSS_DIRECT && level === startLevel) return 0;
  return level === startLevel ? LEVEL_MILESTONE.STAGE_INTRO : LEVEL_MILESTONE.STAGE_WARP_IN;
}

function computePrefixMask(order, mask, entryBit) {
  let furthestIdx = -1;
  for (let i = order.length - 1; i >= 0; i--) {
    if ((mask & order[i]) !== 0) {
      furthestIdx = i;
      break;
    }
  }
  let req = entryBit;
  for (let i = 0; i <= furthestIdx; i++) req |= order[i];
  return req;
}

/**
 * Computes the exact bitmask required for `level` given run mode, start level, and terminal state.
 * Returns `0` when `level` is outside `[startLevel, endLevel]` or equals `endLevel` for a non-`VICTORY` terminal state
 * (handled dynamically via prefix check in `auditSingleLevel`).
 * @param {number} level Target sector (`1..3`).
 * @param {{ runMode: string, startLevel: number, endLevel: number, endState: string }} ctx Run bounds & terminal state.
 * @returns {number} Required {@link LEVEL_MILESTONE} bitmask (`0` if deferred to prefix check).
 */
export function getRequiredLevelMask(level, { runMode, startLevel, endLevel, endState }) {
  const lvl = clampLevel(level);
  const sLvl = clampLevel(startLevel);
  const eLvl = clampLevel(endLevel);
  if (lvl < sLvl || lvl > eLvl) return 0;

  const isBossDirectStart = runMode === RUN_MODE.BOSS_DIRECT && lvl === sLvl;
  const order = isBossDirectStart ? BOSS_DIRECT_ORDER : FULL_SECTOR_ORDER;
  const entryBit = getEntryBitForLevel(lvl, sLvl, runMode);

  if (lvl < eLvl) {
    let full = entryBit | LEVEL_MILESTONE.STAGE_EXIT_WARP;
    for (let i = 0; i < order.length; i++) full |= order[i];
    return full;
  }

  if (endState === 'VICTORY') {
    let full = entryBit | (lvl === 3 ? LEVEL_MILESTONE.FINAL_VICTORY : LEVEL_MILESTONE.STAGE_EXIT_WARP);
    for (let i = 0; i < order.length; i++) full |= order[i];
    return full;
  }

  return 0; // Handled dynamically via prefix check in auditLevelMask
}

function auditSingleLevel(lvl, mask, ctx) {
  const { runMode, startLevel, endLevel, endState } = ctx;
  const isBossDirectStart = runMode === RUN_MODE.BOSS_DIRECT && lvl === startLevel;
  const order = isBossDirectStart ? BOSS_DIRECT_ORDER : FULL_SECTOR_ORDER;
  const entryBit = getEntryBitForLevel(lvl, startLevel, runMode);

  let required = getRequiredLevelMask(lvl, ctx);
  if (required === 0 && lvl === endLevel) {
    required = computePrefixMask(order, mask, entryBit);
    const endBit = STATE_TO_MILESTONE[endState] || 0;
    if (endBit) required |= endBit;
  }
  const missingMask = required & ~mask;
  return { level: lvl, mask, required, missingMask, missing: decodeLevelMask(missingMask) };
}

function collectLedgerAnomalies(ledger) {
  const count = Math.min(ledger.anomalyCount, ANOMALY_CAP);
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const a = ledger.anomalies[i];
    out[i] = { code: a.code, detail: a.detail, level: a.level, simTime: +a.simTime.toFixed(3) };
  }
  return out;
}

/**
 * Evaluates a transition ledger against the SSOT lifecycle contract across S1..S3.
 * Returns a complete audit report suitable for CI gates, replay metadata, and telemetry.
 * @param {Record<string, any> | null | undefined} ledger Transition ledger (returns failed report if falsy).
 * @param {{ endState?: string | null, endLevel?: number | null }} [opts] Terminal state/level overrides.
 * @returns {Record<string, any>}
 */
export function auditTransitionLedger(ledger, { endState = null, endLevel = null } = {}) {
  if (!ledger) {
    return {
      schema: TRANSITION_AUDIT_SCHEMA,
      ok: false,
      runMode: RUN_MODE.DEBUG,
      startLevel: 1,
      endLevel: 1,
      endState: endState || 'UNKNOWN',
      levelMasks: [0, 0, 0],
      masksHex: '000-000-000',
      deathMask: 0,
      transitionCount: 0,
      skippedCount: 0,
      debugBypassed: false,
      anomalyCount: 1,
      anomalies: [{ code: TRANSITION_ANOMALY.MISSING_MILESTONE, detail: 'no_ledger', level: 1, simTime: 0 }],
      missingByLevel: [],
      levels: [],
    };
  }

  const startLevel = clampLevel(ledger.startLevel);
  const resolvedEndLevel = clampLevel(endLevel ?? ledger.maxLevel);
  const resolvedEndState = endState || (ledger.count > 0 ? ledger.entries[ledger.count - 1].to : 'TITLE');
  const ctx = {
    runMode: ledger.runMode,
    startLevel,
    endLevel: resolvedEndLevel,
    endState: resolvedEndState,
  };

  const levels = [];
  const missingByLevel = [];
  const checkEnd = resolvedEndState === 'VICTORY' ? 3 : resolvedEndLevel;
  for (let lvl = startLevel; lvl <= checkEnd; lvl++) {
    const res = auditSingleLevel(lvl, ledger.levelMasks[lvl - 1] | 0, ctx);
    levels.push(res);
    if (res.missingMask !== 0) {
      missingByLevel.push({ level: lvl, missing: res.missing });
    }
  }

  const anomalies = collectLedgerAnomalies(ledger);
  if (resolvedEndState === 'GAME_OVER') {
    const reqDeath = DEATH_MILESTONE.DYING_DIVE | DEATH_MILESTONE.DYING_DETONATE | DEATH_MILESTONE.GAME_OVER;
    if ((ledger.deathMask & reqDeath) !== reqDeath) {
      anomalies.push({
        code: TRANSITION_ANOMALY.MISSING_MILESTONE,
        detail: `incomplete_death_sequence(0x${ledger.deathMask.toString(16)})`,
        level: resolvedEndLevel,
        simTime: 0,
      });
    }
  }

  const ok =
    ledger.runMode !== RUN_MODE.DEBUG &&
    ledger.skippedCount === 0 &&
    !ledger.debugBypassed &&
    ledger.anomalyCount === 0 &&
    anomalies.length === 0 &&
    missingByLevel.length === 0 &&
    ledger.count > 0;

  const masks = [ledger.levelMasks[0] | 0, ledger.levelMasks[1] | 0, ledger.levelMasks[2] | 0];
  return {
    schema: TRANSITION_AUDIT_SCHEMA,
    ok,
    runMode: ledger.runMode,
    startLevel,
    endLevel: resolvedEndLevel,
    endState: resolvedEndState,
    levelMasks: masks,
    masksHex: formatLevelMasksHex(masks),
    deathMask: ledger.deathMask | 0,
    transitionCount: ledger.count,
    skippedCount: ledger.skippedCount,
    debugBypassed: Boolean(ledger.debugBypassed),
    anomalyCount: Math.max(ledger.anomalyCount, anomalies.length),
    anomalies,
    missingByLevel,
    levels,
  };
}

/**
 * Compact JSON-safe summary embedded inside IBR2 replay metadata (~180 bytes).
 * @param {Record<string, any> | null | undefined} audit Output of {@link auditTransitionLedger}.
 * @returns {Record<string, any> | null}
 */
export function summarizeTransitionAuditForMeta(audit) {
  if (!audit) return null;
  return {
    schema: TRANSITION_AUDIT_SCHEMA,
    ok: Boolean(audit.ok),
    runMode: audit.runMode,
    startLevel: audit.startLevel,
    endLevel: audit.endLevel,
    endState: audit.endState,
    masksHex: audit.masksHex,
    deathMask: audit.deathMask | 0,
    transitionCount: audit.transitionCount | 0,
    skippedCount: audit.skippedCount | 0,
    debugBypassed: Boolean(audit.debugBypassed),
    anomalyCount: audit.anomalyCount | 0,
    ...(audit.anomalies?.length ? { firstAnomaly: audit.anomalies[0].code } : {}),
  };
}

/**
 * Cross-checks declared IBR2 metadata `transitionAudit` against the authoritative live audit
 * recomputed from deterministic 60 Hz playback. Detects tampered or desynced replay metadata.
 * @param {Record<string, any>} liveAudit Authoritative audit produced by replaying `IBR2` ticks.
 * @param {Record<string, any> | null | undefined} metaAudit Unverified audit summary from `IBR2.meta.transitionAudit`.
 * @returns {{ checked: boolean, ok: boolean, mismatches: string[] }}
 */
export function verifyTransitionMetaConsistency(liveAudit, metaAudit) {
  if (!metaAudit || typeof metaAudit !== 'object') {
    return { checked: false, ok: true, mismatches: [] };
  }
  const mismatches = [];
  if (typeof metaAudit.masksHex === 'string' && metaAudit.masksHex !== liveAudit.masksHex) {
    mismatches.push(`masksHex(meta=${metaAudit.masksHex},live=${liveAudit.masksHex})`);
  }
  if (typeof metaAudit.ok === 'boolean' && metaAudit.ok !== liveAudit.ok) {
    mismatches.push(`ok(meta=${metaAudit.ok},live=${liveAudit.ok})`);
  }
  if (typeof metaAudit.endState === 'string' && metaAudit.endState !== liveAudit.endState) {
    mismatches.push(`endState(meta=${metaAudit.endState},live=${liveAudit.endState})`);
  }
  if (typeof metaAudit.runMode === 'string' && metaAudit.runMode !== liveAudit.runMode) {
    mismatches.push(`runMode(meta=${metaAudit.runMode},live=${liveAudit.runMode})`);
  }
  return { checked: true, ok: mismatches.length === 0, mismatches };
}

/**
 * Minimum canonical tick count (at 60 Hz) required to legally reach VICTORY from `startLevel`
 * without skipping any transition or corridor (used by both JS and PHP server validators).
 * @param {number} [startLevel=1] Starting sector (`1..3`).
 * @param {string} [runMode=RUN_MODE.CAMPAIGN] Canonical {@link RUN_MODE}.
 * @returns {number} Minimum tick count at 60 Hz.
 */
export function getMinCanonicalVictoryTicks(startLevel = 1, runMode = RUN_MODE.CAMPAIGN) {
  const sLvl = clampLevel(startLevel);
  // Per full sector minimum: 47s corridor + 3.0s approach + 2.3s reveal + 2.8s defeated + 1.8s warp (except S3)
  // Plus minimal combat floor (1s) and S1/startLevel 0.55s intro. Conservative lower bound (90% margin):
  const fullSectors = runMode === RUN_MODE.BOSS_DIRECT ? 3 - sLvl : 4 - sLvl;
  const bossOnlySectors = runMode === RUN_MODE.BOSS_DIRECT ? 1 : 0;
  const minSec = fullSectors * 52 + bossOnlySectors * 8;
  return Math.round(minSec * 60);
}
