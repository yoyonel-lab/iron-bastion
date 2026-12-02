/**
 * Single Source of Truth (SSOT) Application Session & Mode Finite State Machine (`AppSessionFSM`).
 * Pure foundational module (zero Three.js, zero DOM, zero per-tick allocations) governing
 * the 9 mutually exclusive top-level application modes orthogonally to `MissionFSM` (`gameFsm.js`).
 *
 * Eliminates the 15,600 implicit flag combinations by construction and serves as the sole write
 * point for session-derived flags (`state.attractMode`, `state.userPaused`, `state.sessionFrozen`).
 */

export const SESSION_STATE = Object.freeze({
  TITLE_IDLE: 'TITLE_IDLE',
  TITLE_ATTRACT: 'TITLE_ATTRACT',
  LIVE_PLAY: 'LIVE_PLAY',
  LIVE_PAUSED: 'LIVE_PAUSED',
  REPLAY_PLAY: 'REPLAY_PLAY',
  REPLAY_PAUSED: 'REPLAY_PAUSED',
  REPLAY_ENDED: 'REPLAY_ENDED',
  REPLAY_SEEKING: 'REPLAY_SEEKING',
  PHOTO_INSPECT: 'PHOTO_INSPECT',
});

export const SESSION_EVENT = Object.freeze({
  START_ATTRACT: 'START_ATTRACT',
  STOP_ATTRACT: 'STOP_ATTRACT',
  LAUNCH_MISSION: 'LAUNCH_MISSION',
  START_REPLAY: 'START_REPLAY',
  PAUSE: 'PAUSE',
  RESUME: 'RESUME',
  PLAY: 'PLAY',
  RESTART_REPLAY: 'RESTART_REPLAY',
  REACH_END: 'REACH_END',
  BEGIN_SEEK: 'BEGIN_SEEK',
  SEEK_DONE: 'SEEK_DONE',
  ENTER_PHOTO: 'ENTER_PHOTO',
  EXIT_PHOTO: 'EXIT_PHOTO',
  EXIT_REPLAY: 'EXIT_REPLAY',
  ABORT_TO_TITLE: 'ABORT_TO_TITLE',
});

export const VALID_PHOTO_RETURNS = Object.freeze(
  new Set([SESSION_STATE.LIVE_PLAY, SESSION_STATE.REPLAY_PLAY, SESSION_STATE.REPLAY_PAUSED])
);

const REPLAY_STATES = new Set([
  SESSION_STATE.REPLAY_PLAY,
  SESSION_STATE.REPLAY_PAUSED,
  SESSION_STATE.REPLAY_ENDED,
  SESSION_STATE.REPLAY_SEEKING,
]);

function spec(overrides) {
  return Object.freeze({
    simClock: 'FROZEN',
    inputOwner: 'NONE',
    isReplay: false,
    isAttract: false,
    isPhoto: false,
    isSeeking: false,
    userPaused: false,
    showReplayDeck: false,
    showPauseModal: false,
    showTouchFlight: false,
    allowTransitionVeil: false,
    canOpenPause: false,
    canEnterPhoto: false,
    ...overrides,
  });
}

export const SESSION_SPEC = Object.freeze({
  [SESSION_STATE.TITLE_IDLE]: spec({
    simClock: 'FROZEN',
    inputOwner: 'MENU',
  }),
  [SESSION_STATE.TITLE_ATTRACT]: spec({
    simClock: 'RUN',
    inputOwner: 'MENU',
    isAttract: true,
  }),
  [SESSION_STATE.LIVE_PLAY]: spec({
    simClock: 'RUN',
    inputOwner: 'FLIGHT',
    showTouchFlight: true,
    allowTransitionVeil: true,
    canOpenPause: true,
    canEnterPhoto: true,
  }),
  [SESSION_STATE.LIVE_PAUSED]: spec({
    simClock: 'FROZEN',
    inputOwner: 'PAUSE',
    userPaused: true,
    showPauseModal: true,
  }),
  [SESSION_STATE.REPLAY_PLAY]: spec({
    simClock: 'RUN',
    inputOwner: 'REPLAY_DECK',
    isReplay: true,
    showReplayDeck: true,
    allowTransitionVeil: true,
    canOpenPause: true,
    canEnterPhoto: true,
  }),
  [SESSION_STATE.REPLAY_PAUSED]: spec({
    simClock: 'FROZEN',
    inputOwner: 'REPLAY_DECK',
    isReplay: true,
    userPaused: true,
    showReplayDeck: true,
    canOpenPause: true,
    canEnterPhoto: true,
  }),
  [SESSION_STATE.REPLAY_ENDED]: spec({
    simClock: 'FROZEN',
    inputOwner: 'REPLAY_DECK',
    isReplay: true,
    showReplayDeck: true,
  }),
  [SESSION_STATE.REPLAY_SEEKING]: spec({
    simClock: 'FROZEN',
    inputOwner: 'NONE',
    isReplay: true,
    isSeeking: true,
    showReplayDeck: true,
  }),
  [SESSION_STATE.PHOTO_INSPECT]: spec({
    simClock: 'FROZEN',
    inputOwner: 'PHOTO',
    isPhoto: true,
  }),
});

function resolveSeekDone(session, payload) {
  if (payload?.atEnd) return SESSION_STATE.REPLAY_ENDED;
  if (typeof payload?.paused === 'boolean') {
    return payload.paused ? SESSION_STATE.REPLAY_PAUSED : SESSION_STATE.REPLAY_PLAY;
  }
  return session.preSeekSession === SESSION_STATE.REPLAY_PAUSED
    ? SESSION_STATE.REPLAY_PAUSED
    : SESSION_STATE.REPLAY_PLAY;
}

function resolvePhotoReplayOnly(targetState) {
  return (session) => (REPLAY_STATES.has(session.returnSession) ? targetState : null);
}

const GLOBAL_ENTRY_TRANSITIONS = Object.freeze({
  [SESSION_EVENT.LAUNCH_MISSION]: SESSION_STATE.LIVE_PLAY,
  [SESSION_EVENT.START_REPLAY]: SESSION_STATE.REPLAY_PLAY,
  [SESSION_EVENT.ABORT_TO_TITLE]: SESSION_STATE.TITLE_IDLE,
});

export const SESSION_TRANSITIONS = Object.freeze({
  [SESSION_STATE.TITLE_IDLE]: Object.freeze({
    [SESSION_EVENT.START_ATTRACT]: SESSION_STATE.TITLE_ATTRACT,
    [SESSION_EVENT.LAUNCH_MISSION]: SESSION_STATE.LIVE_PLAY,
    [SESSION_EVENT.START_REPLAY]: SESSION_STATE.REPLAY_PLAY,
  }),
  [SESSION_STATE.TITLE_ATTRACT]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.STOP_ATTRACT]: SESSION_STATE.TITLE_IDLE,
  }),
  [SESSION_STATE.LIVE_PLAY]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.PAUSE]: SESSION_STATE.LIVE_PAUSED,
    [SESSION_EVENT.ENTER_PHOTO]: SESSION_STATE.PHOTO_INSPECT,
  }),
  [SESSION_STATE.LIVE_PAUSED]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.RESUME]: SESSION_STATE.LIVE_PLAY,
  }),
  [SESSION_STATE.REPLAY_PLAY]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.PAUSE]: SESSION_STATE.REPLAY_PAUSED,
    [SESSION_EVENT.REACH_END]: SESSION_STATE.REPLAY_ENDED,
    [SESSION_EVENT.RESTART_REPLAY]: SESSION_STATE.REPLAY_PLAY,
    [SESSION_EVENT.BEGIN_SEEK]: SESSION_STATE.REPLAY_SEEKING,
    [SESSION_EVENT.ENTER_PHOTO]: SESSION_STATE.PHOTO_INSPECT,
    [SESSION_EVENT.EXIT_REPLAY]: SESSION_STATE.TITLE_IDLE,
  }),
  [SESSION_STATE.REPLAY_PAUSED]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.PLAY]: SESSION_STATE.REPLAY_PLAY,
    [SESSION_EVENT.RESUME]: SESSION_STATE.REPLAY_PLAY,
    [SESSION_EVENT.RESTART_REPLAY]: SESSION_STATE.REPLAY_PLAY,
    [SESSION_EVENT.BEGIN_SEEK]: SESSION_STATE.REPLAY_SEEKING,
    [SESSION_EVENT.ENTER_PHOTO]: SESSION_STATE.PHOTO_INSPECT,
    [SESSION_EVENT.EXIT_REPLAY]: SESSION_STATE.TITLE_IDLE,
  }),
  [SESSION_STATE.REPLAY_ENDED]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.PLAY]: SESSION_STATE.REPLAY_PLAY,
    [SESSION_EVENT.RESTART_REPLAY]: SESSION_STATE.REPLAY_PLAY,
    [SESSION_EVENT.BEGIN_SEEK]: SESSION_STATE.REPLAY_SEEKING,
    [SESSION_EVENT.EXIT_REPLAY]: SESSION_STATE.TITLE_IDLE,
  }),
  [SESSION_STATE.REPLAY_SEEKING]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.SEEK_DONE]: resolveSeekDone,
    [SESSION_EVENT.EXIT_REPLAY]: SESSION_STATE.TITLE_IDLE,
  }),
  [SESSION_STATE.PHOTO_INSPECT]: Object.freeze({
    ...GLOBAL_ENTRY_TRANSITIONS,
    [SESSION_EVENT.EXIT_PHOTO]: (session) =>
      VALID_PHOTO_RETURNS.has(session.returnSession) ? session.returnSession : SESSION_STATE.LIVE_PLAY,
    [SESSION_EVENT.EXIT_REPLAY]: SESSION_STATE.TITLE_IDLE,
    [SESSION_EVENT.BEGIN_SEEK]: resolvePhotoReplayOnly(SESSION_STATE.REPLAY_SEEKING),
    [SESSION_EVENT.RESTART_REPLAY]: resolvePhotoReplayOnly(SESSION_STATE.REPLAY_PLAY),
  }),
});

const HISTORY_CAP = 16;

/** O(1) capability lookup for a given SESSION_STATE (falls back to TITLE_IDLE if invalid). */
export function getSessionCaps(stateId) {
  return SESSION_SPEC[stateId] || SESSION_SPEC[SESSION_STATE.TITLE_IDLE];
}

/** Pre-allocated session FSM runtime container stored at `state.session`. */
export function createSessionState(initial = SESSION_STATE.TITLE_IDLE) {
  const history = new Array(HISTORY_CAP);
  for (let i = 0; i < HISTORY_CAP; i++) {
    history[i] = { from: null, to: null, event: null, simTime: 0 };
  }
  const safeInit = SESSION_SPEC[initial] ? initial : SESSION_STATE.TITLE_IDLE;
  return {
    current: safeInit,
    prev: null,
    returnSession: null,
    preSeekSession: null,
    transitionCount: 0,
    history,
    historyHead: 0,
  };
}

/**
 * Single write point synchronizing derived legacy session flags from `state.session.current`.
 * Keeps V8 monomorphic plain-property reads while preserving full compatibility with E2E probes.
 */
export function syncStateFromSession(state) {
  if (!state?.session) return;
  const caps = getSessionCaps(state.session.current);
  state.attractMode = caps.isAttract;
  state.userPaused = caps.userPaused;
  state.sessionFrozen = caps.simClock === 'FROZEN';
}

/**
 * Controlled legacy fallback adapter for isolated unit tests that instantiate UI/replay controllers
 * against bare `state` objects without attaching `createSessionFsm`.
 */
export function syncLegacySessionFlags(state, { userPaused, attractMode } = {}) {
  if (!state) return;
  if (typeof userPaused === 'boolean') state.userPaused = userPaused;
  if (typeof attractMode === 'boolean') state.attractMode = attractMode;
}

/** Helper primarily for isolated unit tests to place `state.session` into a valid state atomically. */
export function forceSessionState(state, nextState, { returnSession = null, preSeekSession = null } = {}) {
  const safeNext = SESSION_SPEC[nextState] ? nextState : SESSION_STATE.TITLE_IDLE;
  if (!state.session) state.session = createSessionState(safeNext);
  state.session.prev = state.session.current;
  state.session.current = safeNext;
  state.session.returnSession =
    safeNext === SESSION_STATE.PHOTO_INSPECT && VALID_PHOTO_RETURNS.has(returnSession)
      ? returnSession
      : safeNext === SESSION_STATE.PHOTO_INSPECT
        ? SESSION_STATE.LIVE_PLAY
        : null;
  state.session.preSeekSession = safeNext === SESSION_STATE.REPLAY_SEEKING ? preSeekSession : null;
  syncStateFromSession(state);
}

function recordHistory(session, from, to, event, simTime) {
  const slot = session.history[session.historyHead];
  slot.from = from;
  slot.to = to;
  slot.event = event;
  slot.simTime = simTime;
  session.historyHead = (session.historyHead + 1) % HISTORY_CAP;
  session.transitionCount++;
}

function resolveTarget(session, event, payload) {
  const row = SESSION_TRANSITIONS[session.current];
  if (!row) return null;
  const entry = row[event];
  if (!entry) return null;
  return typeof entry === 'function' ? entry(session, payload) : entry;
}

function updateContextPointers(session, from, to, payload) {
  const prevReturn = session.returnSession;
  if (to === SESSION_STATE.PHOTO_INSPECT && from !== SESSION_STATE.PHOTO_INSPECT) {
    session.returnSession = VALID_PHOTO_RETURNS.has(from) ? from : SESSION_STATE.LIVE_PLAY;
  } else if (from === SESSION_STATE.PHOTO_INSPECT && to !== SESSION_STATE.PHOTO_INSPECT) {
    session.returnSession = null;
  }

  if (to === SESSION_STATE.REPLAY_SEEKING) {
    const base = from === SESSION_STATE.PHOTO_INSPECT ? prevReturn : from;
    if (payload?.keepPaused) session.preSeekSession = SESSION_STATE.REPLAY_PAUSED;
    else if (base === SESSION_STATE.REPLAY_PAUSED) session.preSeekSession = SESSION_STATE.REPLAY_PAUSED;
    else session.preSeekSession = SESSION_STATE.REPLAY_PLAY;
  } else if (from === SESSION_STATE.REPLAY_SEEKING && to !== SESSION_STATE.REPLAY_SEEKING) {
    session.preSeekSession = null;
  }
}

/**
 * Creates a deterministic, zero-allocation Application Session FSM bound to `state.session`.
 */
export function createSessionFsm({ state, initial = SESSION_STATE.TITLE_IDLE, onExit = null, onEnter = null }) {
  if (!state.session) state.session = createSessionState(initial);
  syncStateFromSession(state);

  function canDispatch(event, payload = null) {
    return resolveTarget(state.session, event, payload) !== null;
  }

  function dispatch(event, payload = null) {
    const session = state.session;
    const from = session.current;
    const to = resolveTarget(session, event, payload);
    if (!to) return false;

    const prevReturn = session.returnSession;
    const prevPreSeek = session.preSeekSession;
    onExit?.(from, to, event, payload);

    updateContextPointers(session, from, to, payload);
    session.prev = from;
    session.current = to;
    recordHistory(session, from, to, event, state.simTime || 0);
    syncStateFromSession(state);

    onEnter?.(to, from, event, { ...payload, prevReturn, prevPreSeek });
    return true;
  }

  function getHistory() {
    const session = state.session;
    const count = Math.min(session.transitionCount, HISTORY_CAP);
    const out = new Array(count);
    const start = (session.historyHead - count + HISTORY_CAP) % HISTORY_CAP;
    for (let i = 0; i < count; i++) {
      const s = session.history[(start + i) % HISTORY_CAP];
      out[i] = { from: s.from, to: s.to, event: s.event, simTime: s.simTime };
    }
    return out;
  }

  return {
    dispatch,
    canDispatch,
    getState: () => state.session.current,
    getCaps: () => getSessionCaps(state.session.current),
    getReturnSession: () => state.session.returnSession,
    getPreSeekSession: () => state.session.preSeekSession,
    isReplaySession: () =>
      getSessionCaps(state.session.current).isReplay ||
      (state.session.current === SESSION_STATE.PHOTO_INSPECT && REPLAY_STATES.has(state.session.returnSession)),
    getHistory,
  };
}
