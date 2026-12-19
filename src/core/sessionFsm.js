// @ts-check
const enumObj = (s) => Object.freeze(Object.fromEntries(s.split(' ').map((n) => [n, n])));

export const SESSION_STATE = enumObj(
  'TITLE_IDLE TITLE_ATTRACT LIVE_PLAY LIVE_PAUSED REPLAY_PLAY REPLAY_PAUSED REPLAY_ENDED REPLAY_SEEKING PHOTO_INSPECT'
);
export const SESSION_EVENT = enumObj(
  'START_ATTRACT STOP_ATTRACT LAUNCH_MISSION START_REPLAY PAUSE RESUME PLAY RESTART_REPLAY REACH_END BEGIN_SEEK SEEK_DONE ENTER_PHOTO EXIT_PHOTO EXIT_REPLAY ABORT_TO_TITLE'
);

const S = SESSION_STATE;
const E = SESSION_EVENT;
export const VALID_PHOTO_RETURNS = Object.freeze(new Set([S.LIVE_PLAY, S.REPLAY_PLAY, S.REPLAY_PAUSED]));
const REPLAY_STATES = new Set([S.REPLAY_PLAY, S.REPLAY_PAUSED, S.REPLAY_ENDED, S.REPLAY_SEEKING]);

const BASE = {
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
};
const sp = (...parts) => Object.freeze(Object.assign({}, BASE, ...parts));
const DECK = { inputOwner: 'REPLAY_DECK', isReplay: true, showReplayDeck: true };
const INTERACT = { canOpenPause: true, canEnterPhoto: true };

export const SESSION_SPEC = Object.freeze({
  [S.TITLE_IDLE]: sp({ inputOwner: 'MENU' }),
  [S.TITLE_ATTRACT]: sp({ simClock: 'RUN', inputOwner: 'MENU', isAttract: true }),
  [S.LIVE_PLAY]: sp(INTERACT, {
    simClock: 'RUN',
    inputOwner: 'FLIGHT',
    showTouchFlight: true,
    allowTransitionVeil: true,
  }),
  [S.LIVE_PAUSED]: sp({ inputOwner: 'PAUSE', userPaused: true, showPauseModal: true }),
  [S.REPLAY_PLAY]: sp(DECK, INTERACT, { simClock: 'RUN', allowTransitionVeil: true }),
  [S.REPLAY_PAUSED]: sp(DECK, INTERACT, { userPaused: true }),
  [S.REPLAY_ENDED]: sp(DECK),
  [S.REPLAY_SEEKING]: sp({ isReplay: true, isSeeking: true, showReplayDeck: true }),
  [S.PHOTO_INSPECT]: sp({ inputOwner: 'PHOTO', isPhoto: true }),
});

const resolveSeekDone = (s, p) =>
  p?.atEnd
    ? S.REPLAY_ENDED
    : typeof p?.paused === 'boolean'
      ? p.paused
        ? S.REPLAY_PAUSED
        : S.REPLAY_PLAY
      : s.preSeekSession === S.REPLAY_PAUSED
        ? S.REPLAY_PAUSED
        : S.REPLAY_PLAY;
const photoReplayOnly = (t) => (s) => (REPLAY_STATES.has(s.returnSession) ? t : null);
const GLOBAL = {
  [E.LAUNCH_MISSION]: S.LIVE_PLAY,
  [E.START_REPLAY]: S.REPLAY_PLAY,
  [E.ABORT_TO_TITLE]: S.TITLE_IDLE,
};
const REPLAY_COMMON = [
  [E.RESTART_REPLAY, S.REPLAY_PLAY],
  [E.BEGIN_SEEK, S.REPLAY_SEEKING],
  [E.EXIT_REPLAY, S.TITLE_IDLE],
];
const tr = (pairs = []) => Object.freeze(Object.assign({}, GLOBAL, Object.fromEntries(pairs)));

export const SESSION_TRANSITIONS = Object.freeze({
  [S.TITLE_IDLE]: Object.freeze({
    [E.START_ATTRACT]: S.TITLE_ATTRACT,
    [E.LAUNCH_MISSION]: S.LIVE_PLAY,
    [E.START_REPLAY]: S.REPLAY_PLAY,
  }),
  [S.TITLE_ATTRACT]: tr([[E.STOP_ATTRACT, S.TITLE_IDLE]]),
  [S.LIVE_PLAY]: tr([
    [E.PAUSE, S.LIVE_PAUSED],
    [E.ENTER_PHOTO, S.PHOTO_INSPECT],
  ]),
  [S.LIVE_PAUSED]: tr([[E.RESUME, S.LIVE_PLAY]]),
  [S.REPLAY_PLAY]: tr([
    ...REPLAY_COMMON,
    [E.PAUSE, S.REPLAY_PAUSED],
    [E.REACH_END, S.REPLAY_ENDED],
    [E.ENTER_PHOTO, S.PHOTO_INSPECT],
  ]),
  [S.REPLAY_PAUSED]: tr([
    ...REPLAY_COMMON,
    [E.PLAY, S.REPLAY_PLAY],
    [E.RESUME, S.REPLAY_PLAY],
    [E.ENTER_PHOTO, S.PHOTO_INSPECT],
  ]),
  [S.REPLAY_ENDED]: tr([...REPLAY_COMMON, [E.PLAY, S.REPLAY_PLAY]]),
  [S.REPLAY_SEEKING]: tr([
    [E.SEEK_DONE, resolveSeekDone],
    [E.EXIT_REPLAY, S.TITLE_IDLE],
  ]),
  [S.PHOTO_INSPECT]: tr([
    [E.EXIT_PHOTO, (s) => (VALID_PHOTO_RETURNS.has(s.returnSession) ? s.returnSession : S.LIVE_PLAY)],
    [E.EXIT_REPLAY, S.TITLE_IDLE],
    [E.BEGIN_SEEK, photoReplayOnly(S.REPLAY_SEEKING)],
    [E.RESTART_REPLAY, photoReplayOnly(S.REPLAY_PLAY)],
  ]),
});

const HISTORY_CAP = 16;
export const getSessionCaps = (id) => SESSION_SPEC[id] || SESSION_SPEC[S.TITLE_IDLE];

export function createSessionState(initial = S.TITLE_IDLE) {
  const history = Array.from({ length: HISTORY_CAP }, () => ({ from: null, to: null, event: null, simTime: 0 }));
  return {
    current: SESSION_SPEC[initial] ? initial : S.TITLE_IDLE,
    prev: null,
    returnSession: null,
    preSeekSession: null,
    transitionCount: 0,
    history,
    historyHead: 0,
  };
}

export function syncStateFromSession(state) {
  if (!state?.session) return;
  const c = getSessionCaps(state.session.current);
  state.attractMode = c.isAttract;
  state.userPaused = c.userPaused;
  state.sessionFrozen = c.simClock === 'FROZEN';
}

/**
 * @param {import('./types.js').SimState | null | undefined} state
 * @param {{ userPaused?: boolean, attractMode?: boolean }} [flags]
 */
export function syncLegacySessionFlags(state, { userPaused, attractMode } = {}) {
  if (!state) return;
  if (typeof userPaused === 'boolean') state.userPaused = userPaused;
  if (typeof attractMode === 'boolean') state.attractMode = attractMode;
}

export function forceSessionState(state, nextState, { returnSession = null, preSeekSession = null } = {}) {
  const safeNext = SESSION_SPEC[nextState] ? nextState : S.TITLE_IDLE;
  state.session ||= createSessionState(safeNext);
  state.session.prev = state.session.current;
  state.session.current = safeNext;
  state.session.returnSession =
    safeNext === S.PHOTO_INSPECT ? (VALID_PHOTO_RETURNS.has(returnSession) ? returnSession : S.LIVE_PLAY) : null;
  state.session.preSeekSession = safeNext === S.REPLAY_SEEKING ? preSeekSession : null;
  syncStateFromSession(state);
}

const resolveTarget = (s, ev, p) => {
  const e = SESSION_TRANSITIONS[s.current]?.[ev];
  return !e ? null : typeof e === 'function' ? e(s, p) : e;
};

function updatePointers(session, from, to, payload) {
  const prevReturn = session.returnSession;
  if (to === S.PHOTO_INSPECT && from !== S.PHOTO_INSPECT)
    session.returnSession = VALID_PHOTO_RETURNS.has(from) ? from : S.LIVE_PLAY;
  else if (from === S.PHOTO_INSPECT && to !== S.PHOTO_INSPECT) session.returnSession = null;
  if (to === S.REPLAY_SEEKING) {
    const base = from === S.PHOTO_INSPECT ? prevReturn : from;
    session.preSeekSession = payload?.keepPaused || base === S.REPLAY_PAUSED ? S.REPLAY_PAUSED : S.REPLAY_PLAY;
  } else if (from === S.REPLAY_SEEKING && to !== S.REPLAY_SEEKING) session.preSeekSession = null;
}

export function createSessionFsm({ state, initial = S.TITLE_IDLE, onExit = null, onEnter = null }) {
  state.session ||= createSessionState(initial);
  syncStateFromSession(state);

  function dispatch(event, payload = null) {
    const session = state.session;
    const from = session.current;
    const to = resolveTarget(session, event, payload);
    if (!to) return false;
    const { returnSession: prevReturn, preSeekSession: prevPreSeek } = session;
    onExit?.(from, to, event, payload);
    updatePointers(session, from, to, payload);
    session.prev = from;
    session.current = to;
    Object.assign(session.history[session.historyHead], { from, to, event, simTime: state.simTime || 0 });
    session.historyHead = (session.historyHead + 1) % HISTORY_CAP;
    session.transitionCount++;
    syncStateFromSession(state);
    onEnter?.(to, from, event, { ...payload, prevReturn, prevPreSeek });
    return true;
  }

  return {
    dispatch,
    canDispatch: (ev, p = null) => resolveTarget(state.session, ev, p) !== null,
    getState: () => state.session.current,
    getCaps: () => getSessionCaps(state.session.current),
    getReturnSession: () => state.session.returnSession,
    getPreSeekSession: () => state.session.preSeekSession,
    isReplaySession: () =>
      getSessionCaps(state.session.current).isReplay ||
      (state.session.current === S.PHOTO_INSPECT && REPLAY_STATES.has(state.session.returnSession)),
    getHistory: () => {
      const s = state.session;
      const n = Math.min(s.transitionCount, HISTORY_CAP);
      const start = (s.historyHead - n + HISTORY_CAP) % HISTORY_CAP;
      return Array.from({ length: n }, (_, i) => ({ ...s.history[(start + i) % HISTORY_CAP] }));
    },
  };
}
