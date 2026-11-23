/**
 * Single Source of Truth (SSOT) Finite State Machine for Iron Bastion player & mission lifecycle.
 * Pure foundational module (zero Three.js, zero DOM, zero per-tick allocations) importable
 * across core, gameplay, input, graphics, ui, and app layers without violating ESLint boundaries.
 */

export const GAME_STATE = Object.freeze({
  TITLE: 'TITLE',
  STAGE_INTRO: 'STAGE_INTRO',
  CORRIDOR_PLAY: 'CORRIDOR_PLAY',
  BOSS_APPROACH: 'BOSS_APPROACH',
  BOSS_REVEAL: 'BOSS_REVEAL',
  BOSS_COMBAT: 'BOSS_COMBAT',
  BOSS_DEFEATED: 'BOSS_DEFEATED',
  STAGE_WARP: 'STAGE_WARP',
  DYING_DIVE: 'DYING_DIVE',
  DYING_DETONATE: 'DYING_DETONATE',
  GAME_OVER: 'GAME_OVER',
  VICTORY: 'VICTORY',
  PAUSED_PHOTO: 'PAUSED_PHOTO',
});

export const GAME_EVENT = Object.freeze({
  START_MISSION: 'START_MISSION',
  RETRY_SECTOR: 'RETRY_SECTOR',
  INTRO_COMPLETE: 'INTRO_COMPLETE',
  PHASE1_COMPLETE: 'PHASE1_COMPLETE',
  APPROACH_COMPLETE: 'APPROACH_COMPLETE',
  BOSS_ARMED: 'BOSS_ARMED',
  BOSS_CORE_DESTROYED: 'BOSS_CORE_DESTROYED',
  BOSS_SUNK_NEXT_STAGE: 'BOSS_SUNK_NEXT_STAGE',
  BOSS_SUNK_FINAL: 'BOSS_SUNK_FINAL',
  WARP_COMPLETE: 'WARP_COMPLETE',
  SHIELD_DEPLETED: 'SHIELD_DEPLETED',
  DEATH_IMPACT: 'DEATH_IMPACT',
  DEATH_COMPLETE: 'DEATH_COMPLETE',
  PAUSE_PHOTO: 'PAUSE_PHOTO',
  RESUME_PHOTO: 'RESUME_PHOTO',
  SKIP_TRANSITION: 'SKIP_TRANSITION',
  ENTER_BOSS_DIRECT: 'ENTER_BOSS_DIRECT',
  ENTER_SECTOR_DIRECT: 'ENTER_SECTOR_DIRECT',
});

export const FSM_DURATIONS = Object.freeze({
  [GAME_STATE.STAGE_INTRO]: 0.55,
  [GAME_STATE.BOSS_APPROACH]: 3.0,
  [GAME_STATE.BOSS_REVEAL]: 2.3,
  [GAME_STATE.BOSS_DEFEATED]: 2.8,
  [GAME_STATE.STAGE_WARP]: 1.8,
  [GAME_STATE.DYING_DIVE]: 1.65,
  [GAME_STATE.DYING_DETONATE]: 0.6,
});

function spec(overrides) {
  return Object.freeze({
    phase: 1,
    started: true,
    ended: false,
    dying: false,
    shipVisible: true,
    plumeVisible: true,
    hudVisible: true,
    simFrozen: false,
    worldTick: 'PLAY',
    cameraMode: 'CHASE',
    canSteer: true,
    canFire: false,
    canRoll: false,
    canBomb: false,
    canLock: false,
    canPausePhoto: false,
    canSkipTransition: false,
    canRetrySector: false,
    invulnerable: true,
    freezePhaseInvuln: false,
    bossAiActive: false,
    bossVulnerable: false,
    isTransition: false,
    transitionSeqId: null,
    duration: 0,
    ...overrides,
  });
}

export const STATE_SPEC = Object.freeze({
  [GAME_STATE.TITLE]: spec({
    phase: 1,
    started: false,
    hudVisible: false,
    worldTick: 'IDLE',
    canSteer: false,
    freezePhaseInvuln: true,
  }),
  [GAME_STATE.STAGE_INTRO]: spec({
    phase: 1,
    canSkipTransition: true,
    freezePhaseInvuln: true,
    isTransition: true,
    transitionSeqId: 'missionIntro',
    duration: FSM_DURATIONS[GAME_STATE.STAGE_INTRO],
  }),
  [GAME_STATE.CORRIDOR_PLAY]: spec({
    phase: 1,
    canFire: true,
    canRoll: true,
    canBomb: true,
    canLock: true,
    canPausePhoto: true,
    invulnerable: false,
  }),
  [GAME_STATE.BOSS_APPROACH]: spec({
    phase: 1,
    canRoll: true,
    canSkipTransition: true,
    isTransition: true,
    transitionSeqId: 'bossApproach',
    duration: FSM_DURATIONS[GAME_STATE.BOSS_APPROACH],
  }),
  [GAME_STATE.BOSS_REVEAL]: spec({
    phase: 2,
    cameraMode: 'ORBIT_BOSS',
    canRoll: true,
    canSkipTransition: true,
    isTransition: true,
    transitionSeqId: 'bossApproach',
    duration: FSM_DURATIONS[GAME_STATE.BOSS_REVEAL],
  }),
  [GAME_STATE.BOSS_COMBAT]: spec({
    phase: 2,
    canFire: true,
    canRoll: true,
    canBomb: true,
    canLock: true,
    canPausePhoto: true,
    invulnerable: false,
    bossAiActive: true,
    bossVulnerable: true,
  }),
  [GAME_STATE.BOSS_DEFEATED]: spec({
    phase: 2,
    canSkipTransition: true,
    isTransition: true,
    transitionSeqId: 'bossVictory',
    duration: FSM_DURATIONS[GAME_STATE.BOSS_DEFEATED],
  }),
  [GAME_STATE.STAGE_WARP]: spec({
    phase: 1,
    canSkipTransition: true,
    isTransition: true,
    transitionSeqId: 'bossVictory',
    duration: FSM_DURATIONS[GAME_STATE.STAGE_WARP],
  }),
  [GAME_STATE.DYING_DIVE]: spec({
    phase: null,
    ended: true,
    dying: true,
    plumeVisible: false,
    worldTick: 'DYING',
    cameraMode: 'DEATH_CAM',
    canSteer: false,
    isTransition: true,
    transitionSeqId: 'playerDeath',
    duration: FSM_DURATIONS[GAME_STATE.DYING_DIVE],
  }),
  [GAME_STATE.DYING_DETONATE]: spec({
    phase: null,
    ended: true,
    dying: true,
    shipVisible: false,
    plumeVisible: false,
    worldTick: 'DYING',
    cameraMode: 'DEATH_CAM',
    canSteer: false,
    isTransition: true,
    transitionSeqId: 'playerDeath',
    duration: FSM_DURATIONS[GAME_STATE.DYING_DETONATE],
  }),
  [GAME_STATE.GAME_OVER]: spec({
    phase: null,
    ended: true,
    shipVisible: false,
    plumeVisible: false,
    hudVisible: false,
    worldTick: 'ENDED_AMBIENT',
    cameraMode: 'ENDED_AMBIENT',
    canSteer: false,
    canRetrySector: true,
  }),
  [GAME_STATE.VICTORY]: spec({
    phase: null,
    ended: true,
    hudVisible: false,
    worldTick: 'ENDED_AMBIENT',
    cameraMode: 'ENDED_AMBIENT',
    canSteer: false,
  }),
  [GAME_STATE.PAUSED_PHOTO]: spec({
    phase: null,
    simFrozen: true,
    worldTick: 'FROZEN',
    cameraMode: 'PHOTO_ORBIT',
    canSteer: false,
    canPausePhoto: true,
  }),
});

const GLOBAL_RESET_TRANSITIONS = Object.freeze({
  [GAME_EVENT.START_MISSION]: (_fsm, payload) =>
    payload?.jumpToBoss ? GAME_STATE.BOSS_COMBAT : GAME_STATE.STAGE_INTRO,
  [GAME_EVENT.RETRY_SECTOR]: GAME_STATE.STAGE_INTRO,
  [GAME_EVENT.ENTER_BOSS_DIRECT]: GAME_STATE.BOSS_COMBAT,
  [GAME_EVENT.ENTER_SECTOR_DIRECT]: GAME_STATE.CORRIDOR_PLAY,
});

export const TRANSITIONS = Object.freeze({
  [GAME_STATE.TITLE]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
  }),
  [GAME_STATE.STAGE_INTRO]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.INTRO_COMPLETE]: GAME_STATE.CORRIDOR_PLAY,
    [GAME_EVENT.PHASE1_COMPLETE]: GAME_STATE.BOSS_APPROACH,
    [GAME_EVENT.SKIP_TRANSITION]: GAME_STATE.CORRIDOR_PLAY,
  }),
  [GAME_STATE.CORRIDOR_PLAY]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.PHASE1_COMPLETE]: GAME_STATE.BOSS_APPROACH,
    [GAME_EVENT.SHIELD_DEPLETED]: GAME_STATE.DYING_DIVE,
    [GAME_EVENT.PAUSE_PHOTO]: GAME_STATE.PAUSED_PHOTO,
  }),
  [GAME_STATE.BOSS_APPROACH]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.APPROACH_COMPLETE]: GAME_STATE.BOSS_REVEAL,
    [GAME_EVENT.SKIP_TRANSITION]: GAME_STATE.BOSS_REVEAL,
  }),
  [GAME_STATE.BOSS_REVEAL]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.BOSS_ARMED]: GAME_STATE.BOSS_COMBAT,
    [GAME_EVENT.SKIP_TRANSITION]: GAME_STATE.BOSS_COMBAT,
  }),
  [GAME_STATE.BOSS_COMBAT]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.BOSS_CORE_DESTROYED]: GAME_STATE.BOSS_DEFEATED,
    [GAME_EVENT.SHIELD_DEPLETED]: GAME_STATE.DYING_DIVE,
    [GAME_EVENT.PAUSE_PHOTO]: GAME_STATE.PAUSED_PHOTO,
  }),
  [GAME_STATE.BOSS_DEFEATED]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.BOSS_SUNK_NEXT_STAGE]: GAME_STATE.STAGE_WARP,
    [GAME_EVENT.BOSS_SUNK_FINAL]: GAME_STATE.VICTORY,
    [GAME_EVENT.SKIP_TRANSITION]: (_fsm, payload) =>
      payload?.hasNextStage ? GAME_STATE.STAGE_WARP : GAME_STATE.VICTORY,
  }),
  [GAME_STATE.STAGE_WARP]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.WARP_COMPLETE]: GAME_STATE.CORRIDOR_PLAY,
    [GAME_EVENT.SKIP_TRANSITION]: GAME_STATE.CORRIDOR_PLAY,
  }),
  [GAME_STATE.DYING_DIVE]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.DEATH_IMPACT]: GAME_STATE.DYING_DETONATE,
    [GAME_EVENT.SKIP_TRANSITION]: GAME_STATE.DYING_DETONATE,
  }),
  [GAME_STATE.DYING_DETONATE]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.DEATH_COMPLETE]: GAME_STATE.GAME_OVER,
    [GAME_EVENT.SKIP_TRANSITION]: GAME_STATE.GAME_OVER,
  }),
  [GAME_STATE.GAME_OVER]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
  }),
  [GAME_STATE.VICTORY]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
  }),
  [GAME_STATE.PAUSED_PHOTO]: Object.freeze({
    ...GLOBAL_RESET_TRANSITIONS,
    [GAME_EVENT.RESUME_PHOTO]: (fsm) => fsm.returnState || GAME_STATE.CORRIDOR_PLAY,
  }),
});

const HISTORY_CAP = 16;

/** O(1) capability lookup for a given GAME_STATE (falls back to TITLE if invalid). */
export function getStateCaps(stateId) {
  return STATE_SPEC[stateId] || STATE_SPEC[GAME_STATE.TITLE];
}

/** Pre-allocated FSM runtime state container stored at `state.fsm`. */
export function createFsmState(initial = GAME_STATE.TITLE) {
  const history = new Array(HISTORY_CAP);
  for (let i = 0; i < HISTORY_CAP; i++) {
    history[i] = { from: null, to: null, event: null, simTime: 0 };
  }
  const initCaps = getStateCaps(initial);
  return {
    current: initial,
    prev: null,
    returnState: null,
    activePhase: initCaps.phase ?? 1,
    stateTime: 0,
    transitionCount: 0,
    history,
    historyHead: 0,
  };
}

/**
 * Single write point synchronizing derived legacy state projections from `state.fsm.current`.
 * Preserves full compatibility with window.__IRON_BASTION__, E2E probes, ST4D, and ADB benchmarks
 * while keeping V8 monomorphic plain-property reads (zero getter overhead).
 */
export function syncStateFromFsm(state) {
  const fsm = state.fsm;
  const caps = getStateCaps(fsm.current);
  if (caps.phase !== null) fsm.activePhase = caps.phase;

  state.started = caps.started;
  state.ended = caps.ended;
  state.dying = caps.dying;
  state.shipDestroyed = !caps.shipVisible;
  state.canRetrySector = caps.canRetrySector;
  state.phase = fsm.activePhase;
  state.simPaused = caps.simFrozen;
  state.weaponsHold = caps.started && !caps.canFire;
  state.cinematicCam =
    caps.cameraMode === 'ORBIT_BOSS' ? 'ORBIT_BOSS' : caps.cameraMode === 'DEATH_CAM' ? 'DEATH_CAM' : 'CHASE';

  if (state.transition) {
    state.transition.active = caps.isTransition;
    state.transition.seqId = caps.transitionSeqId;
    state.transition.t = caps.isTransition ? fsm.stateTime : 0;
    state.transition.dur = caps.duration;
  }
}

/** Helper primarily for isolated unit tests to place `state.fsm` into a valid state atomically. */
export function forceGameState(state, nextState, { activePhase = null, returnState = null } = {}) {
  if (!state.fsm) state.fsm = createFsmState(nextState);
  state.fsm.prev = state.fsm.current;
  state.fsm.current = nextState;
  state.fsm.stateTime = 0;
  if (activePhase === 1 || activePhase === 2) state.fsm.activePhase = activePhase;
  if (returnState !== null) state.fsm.returnState = returnState;
  syncStateFromFsm(state);
}

function recordHistory(fsm, from, to, event, simTime) {
  const slot = fsm.history[fsm.historyHead];
  slot.from = from;
  slot.to = to;
  slot.event = event;
  slot.simTime = simTime;
  fsm.historyHead = (fsm.historyHead + 1) % HISTORY_CAP;
  fsm.transitionCount++;
}

function resolveTarget(fsm, event, payload) {
  const row = TRANSITIONS[fsm.current];
  if (!row) return null;
  const entry = row[event];
  if (!entry) return null;
  return typeof entry === 'function' ? entry(fsm, payload) : entry;
}

/**
 * Creates a deterministic, zero-allocation Finite State Machine controller bound to `state.fsm`.
 */
export function createGameFsm({ state, onExit = null, onEnter = null }) {
  if (!state.fsm) state.fsm = createFsmState(GAME_STATE.TITLE);
  syncStateFromFsm(state);

  function canDispatch(event, payload = null) {
    return resolveTarget(state.fsm, event, payload) !== null;
  }

  function dispatch(event, payload = null) {
    const fsm = state.fsm;
    const from = fsm.current;
    const to = resolveTarget(fsm, event, payload);
    if (!to) return false;

    if (to === GAME_STATE.PAUSED_PHOTO && from !== GAME_STATE.PAUSED_PHOTO) {
      fsm.returnState = from;
    } else if (from === GAME_STATE.PAUSED_PHOTO && to !== GAME_STATE.PAUSED_PHOTO) {
      fsm.returnState = null;
    }

    onExit?.(from, to, event, payload);

    fsm.prev = from;
    fsm.current = to;
    fsm.stateTime = 0;
    recordHistory(fsm, from, to, event, state.simTime || 0);
    syncStateFromFsm(state);

    onEnter?.(to, from, event, payload);
    return true;
  }

  function step(dt) {
    const fsm = state.fsm;
    const caps = getStateCaps(fsm.current);
    if (caps.simFrozen) return fsm.stateTime;
    fsm.stateTime += dt;
    if (caps.isTransition && state.transition) {
      state.transition.t = fsm.stateTime;
    }
    return fsm.stateTime;
  }

  function getHistory() {
    const fsm = state.fsm;
    const count = Math.min(fsm.transitionCount, HISTORY_CAP);
    const out = new Array(count);
    const start = (fsm.historyHead - count + HISTORY_CAP) % HISTORY_CAP;
    for (let i = 0; i < count; i++) {
      const s = fsm.history[(start + i) % HISTORY_CAP];
      out[i] = { from: s.from, to: s.to, event: s.event, simTime: s.simTime };
    }
    return out;
  }

  return {
    dispatch,
    canDispatch,
    step,
    getState: () => state.fsm.current,
    getCaps: () => getStateCaps(state.fsm.current),
    getStateTime: () => state.fsm.stateTime,
    getHistory,
  };
}
