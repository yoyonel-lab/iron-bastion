// @ts-check
import {
  auditTransitionLedger,
  createTransitionLedger,
  recordBossSubPhaseTransition,
  recordLedgerTransition,
  resetTransitionLedger,
  resolveRunMode,
} from './transitionContract.js';

/**
 * @typedef {Object} GameStateCapabilities
 * @property {1 | 2 | null} phase Active mission phase (`1` = corridor, `2` = boss, `null` = preserve/ended).
 * @property {boolean} started True once a mission has started.
 * @property {boolean} ended True in terminal or dying states (`DYING_*`, `GAME_OVER`, `VICTORY`).
 * @property {boolean} dying True during `DYING_DIVE` and `DYING_DETONATE`.
 * @property {boolean} shipVisible Whether the player Arwing mesh is rendered.
 * @property {boolean} plumeVisible Whether engine thruster plumes are rendered.
 * @property {boolean} hudVisible Whether the flight HUD is visible.
 * @property {boolean} simFrozen True when simulation time is paused (`PAUSED_PHOTO`).
 * @property {'IDLE' | 'PLAY' | 'DYING' | 'ENDED_AMBIENT' | 'FROZEN'} worldTick World scroll/tick mode.
 * @property {'CHASE' | 'ORBIT_BOSS' | 'DEATH_CAM' | 'ENDED_AMBIENT' | 'PHOTO_ORBIT'} cameraMode Active camera rig mode.
 * @property {boolean} canSteer Whether player flight steering input is accepted.
 * @property {boolean} canFire Whether primary laser firing is permitted.
 * @property {boolean} canRoll Whether barrel rolls/banking are permitted.
 * @property {boolean} canBomb Whether Nova Bomb deployment is permitted.
 * @property {boolean} canLock Whether homing target lock-on is permitted.
 * @property {boolean} canPausePhoto Whether toggling Photo Mode is permitted.
 * @property {boolean} canSkipTransition Reserved for unit tests/probes (`sim.skipTransition()`); never player-bound.
 * @property {boolean} canRetrySector Whether sector retry is permitted (`GAME_OVER`).
 * @property {boolean} invulnerable Whether player hull damage is suppressed.
 * @property {boolean} freezePhaseInvuln Preserves invulnerability during `TITLE`/`STAGE_INTRO`.
 * @property {boolean} bossAiActive Whether boss combat AI updates.
 * @property {boolean} bossVulnerable Whether boss hitboxes take damage.
 * @property {boolean} isTransition True for timed transition/cinematic states.
 * @property {string | null} transitionSeqId Transition sequence identifier (`'missionIntro'`, `'bossApproach'`, `'bossVictory'`, `'playerDeath'`, or `null`).
 * @property {number} duration Nominal duration in seconds (`0` for non-timed states).
 */

/**
 * @typedef {import('./types.js').FsmHistoryEntry} FsmHistoryEntry
 * @typedef {import('./types.js').GameFsmState} GameFsmInternalState
 */

const enumObj = (s) => Object.freeze(Object.fromEntries(s.split(' ').map((n) => [n, n])));

/**
 * Top-level gameplay Finite State Machine (FSM) state identifiers:
 * `TITLE`, `STAGE_INTRO`, `CORRIDOR_PLAY`, `BOSS_APPROACH`, `BOSS_REVEAL`, `BOSS_COMBAT`,
 * `BOSS_DEFEATED`, `STAGE_WARP`, `DYING_DIVE`, `DYING_DETONATE`, `GAME_OVER`, `VICTORY`, `PAUSED_PHOTO`.
 * @type {Readonly<Record<string, string>>}
 */
export const GAME_STATE = enumObj(
  'TITLE STAGE_INTRO CORRIDOR_PLAY BOSS_APPROACH BOSS_REVEAL BOSS_COMBAT BOSS_DEFEATED STAGE_WARP DYING_DIVE DYING_DETONATE GAME_OVER VICTORY PAUSED_PHOTO'
);

/**
 * Gameplay FSM transition trigger event identifiers:
 * `START_MISSION`, `RETRY_SECTOR`, `INTRO_COMPLETE`, `PHASE1_COMPLETE`, `APPROACH_COMPLETE`,
 * `BOSS_ARMED`, `BOSS_CORE_DESTROYED`, `BOSS_SUNK_NEXT_STAGE`, `BOSS_SUNK_FINAL`, `WARP_COMPLETE`,
 * `SHIELD_DEPLETED`, `DEATH_IMPACT`, `DEATH_COMPLETE`, `PAUSE_PHOTO`, `RESUME_PHOTO`,
 * `SKIP_TRANSITION`, `ENTER_BOSS_DIRECT`, `ENTER_SECTOR_DIRECT`.
 * @type {Readonly<Record<string, string>>}
 */
export const GAME_EVENT = enumObj(
  'START_MISSION RETRY_SECTOR INTRO_COMPLETE PHASE1_COMPLETE APPROACH_COMPLETE BOSS_ARMED BOSS_CORE_DESTROYED BOSS_SUNK_NEXT_STAGE BOSS_SUNK_FINAL WARP_COMPLETE SHIELD_DEPLETED DEATH_IMPACT DEATH_COMPLETE PAUSE_PHOTO RESUME_PHOTO SKIP_TRANSITION ENTER_BOSS_DIRECT ENTER_SECTOR_DIRECT'
);

const S = GAME_STATE;
const E = GAME_EVENT;

/**
 * Nominal dwell durations in seconds (`s`) for each timed transition and death state.
 * Must stay synchronized with `MIN_TRANSITION_DWELL_SEC` in `transitionContract.js` (`task st4d:sync`).
 * @type {Readonly<Record<string, number>>}
 */
export const FSM_DURATIONS = Object.freeze({
  [S.STAGE_INTRO]: 0.55,
  [S.BOSS_APPROACH]: 3.0,
  [S.BOSS_REVEAL]: 2.3,
  [S.BOSS_DEFEATED]: 2.8,
  [S.STAGE_WARP]: 1.8,
  [S.DYING_DIVE]: 1.65,
  [S.DYING_DETONATE]: 0.6,
});

const BASE = {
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
  canPausePhoto: true,
  canSkipTransition: false, // Reserved for unit tests/probes via sim.skipTransition(); never bound to player inputs (ADR-0018 Policy 1A).
  canRetrySector: false,
  invulnerable: true,
  freezePhaseInvuln: false,
  bossAiActive: false,
  bossVulnerable: false,
  isTransition: false,
  transitionSeqId: null,
  duration: 0,
};
const sp = (...parts) => Object.freeze(Object.assign({}, BASE, ...parts));
const COMBAT = {
  canFire: true,
  canRoll: true,
  canBomb: true,
  canLock: true,
  canPausePhoto: true,
  invulnerable: false,
};
const TRANS = (id, dur) => ({ canSkipTransition: true, isTransition: true, transitionSeqId: id, duration: dur });
const DYING = (dur, extra) =>
  sp(
    {
      phase: null,
      ended: true,
      dying: true,
      plumeVisible: false,
      worldTick: 'DYING',
      cameraMode: 'DEATH_CAM',
      canSteer: false,
      isTransition: true,
      transitionSeqId: 'playerDeath',
      duration: dur,
    },
    extra
  );
const ENDED = {
  phase: null,
  ended: true,
  hudVisible: false,
  worldTick: 'ENDED_AMBIENT',
  cameraMode: 'ENDED_AMBIENT',
  canSteer: false,
};

/**
 * Capability and presentation matrix keyed by `GAME_STATE`.
 * @type {Readonly<Record<string, GameStateCapabilities>>}
 */
export const STATE_SPEC = Object.freeze({
  [S.TITLE]: sp({
    started: false,
    hudVisible: false,
    worldTick: 'IDLE',
    canSteer: false,
    canPausePhoto: false,
    freezePhaseInvuln: true,
  }),
  [S.STAGE_INTRO]: sp(TRANS('missionIntro', FSM_DURATIONS[S.STAGE_INTRO]), { freezePhaseInvuln: true }),
  [S.CORRIDOR_PLAY]: sp(COMBAT),
  [S.BOSS_APPROACH]: sp(TRANS('bossApproach', FSM_DURATIONS[S.BOSS_APPROACH]), { canRoll: true }),
  [S.BOSS_REVEAL]: sp(TRANS('bossApproach', FSM_DURATIONS[S.BOSS_REVEAL]), {
    phase: 2,
    cameraMode: 'ORBIT_BOSS',
    canRoll: true,
  }),
  [S.BOSS_COMBAT]: sp(COMBAT, { phase: 2, bossAiActive: true, bossVulnerable: true }),
  [S.BOSS_DEFEATED]: sp(TRANS('bossVictory', FSM_DURATIONS[S.BOSS_DEFEATED]), { phase: 2 }),
  [S.STAGE_WARP]: sp(TRANS('bossVictory', FSM_DURATIONS[S.STAGE_WARP])),
  [S.DYING_DIVE]: DYING(FSM_DURATIONS[S.DYING_DIVE]),
  [S.DYING_DETONATE]: DYING(FSM_DURATIONS[S.DYING_DETONATE], { shipVisible: false }),
  [S.GAME_OVER]: sp(ENDED, { shipVisible: false, plumeVisible: false, canRetrySector: true }),
  [S.VICTORY]: sp(ENDED),
  [S.PAUSED_PHOTO]: sp({
    phase: null,
    simFrozen: true,
    worldTick: 'FROZEN',
    cameraMode: 'PHOTO_ORBIT',
    canSteer: false,
    canPausePhoto: true,
  }),
});

const GLOBAL_RESET = {
  [E.START_MISSION]: (_f, p) => (p?.jumpToBoss ? S.BOSS_APPROACH : S.STAGE_INTRO),
  [E.RETRY_SECTOR]: S.STAGE_INTRO,
  [E.ENTER_BOSS_DIRECT]: S.BOSS_COMBAT,
  [E.ENTER_SECTOR_DIRECT]: S.CORRIDOR_PLAY,
};
const tr = (pairs = []) => Object.freeze(Object.assign({}, GLOBAL_RESET, Object.fromEntries(pairs)));

/**
 * Gameplay FSM transition table mapping `[fromState][event]` to a target `GAME_STATE` or
 * `(fsm, payload) => nextState`. Every state inherits global reset/direct-entry events.
 * @type {Readonly<Record<string, Readonly<Record<string, string | ((fsm: GameFsmInternalState, payload: any) => string)>>>>}
 */
export const TRANSITIONS = Object.freeze({
  [S.TITLE]: tr(),
  [S.STAGE_INTRO]: tr([
    [E.INTRO_COMPLETE, S.CORRIDOR_PLAY],
    [E.SKIP_TRANSITION, S.CORRIDOR_PLAY],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.CORRIDOR_PLAY]: tr([
    [E.PHASE1_COMPLETE, S.BOSS_APPROACH],
    [E.SHIELD_DEPLETED, S.DYING_DIVE],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.BOSS_APPROACH]: tr([
    [E.APPROACH_COMPLETE, S.BOSS_REVEAL],
    [E.SKIP_TRANSITION, S.BOSS_REVEAL],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.BOSS_REVEAL]: tr([
    [E.BOSS_ARMED, S.BOSS_COMBAT],
    [E.SKIP_TRANSITION, S.BOSS_COMBAT],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.BOSS_COMBAT]: tr([
    [E.BOSS_CORE_DESTROYED, S.BOSS_DEFEATED],
    [E.SHIELD_DEPLETED, S.DYING_DIVE],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.BOSS_DEFEATED]: tr([
    [E.BOSS_SUNK_NEXT_STAGE, S.STAGE_WARP],
    [E.BOSS_SUNK_FINAL, S.VICTORY],
    [E.SKIP_TRANSITION, (_f, p) => (p?.hasNextStage ? S.STAGE_WARP : S.VICTORY)],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.STAGE_WARP]: tr([
    [E.WARP_COMPLETE, S.CORRIDOR_PLAY],
    [E.SKIP_TRANSITION, S.CORRIDOR_PLAY],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.DYING_DIVE]: tr([
    [E.DEATH_IMPACT, S.DYING_DETONATE],
    [E.SKIP_TRANSITION, S.DYING_DETONATE],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.DYING_DETONATE]: tr([
    [E.DEATH_COMPLETE, S.GAME_OVER],
    [E.SKIP_TRANSITION, S.GAME_OVER],
    [E.PAUSE_PHOTO, S.PAUSED_PHOTO],
  ]),
  [S.GAME_OVER]: tr([[E.PAUSE_PHOTO, S.PAUSED_PHOTO]]),
  [S.VICTORY]: tr([[E.PAUSE_PHOTO, S.PAUSED_PHOTO]]),
  [S.PAUSED_PHOTO]: tr([[E.RESUME_PHOTO, (fsm) => fsm.returnState || S.CORRIDOR_PLAY]]),
});

/**
 * @typedef {Omit<import('./types.js').SimState, 'fsm'> & { fsm?: GameFsmInternalState, [k: string]: any }} GameSimState
 */

const HISTORY_CAP = 16;

/**
 * Returns the `GameStateCapabilities` descriptor for `id`, falling back to `STATE_SPEC.TITLE`.
 * @param {string} id `GAME_STATE` identifier.
 * @returns {any} Frozen `GameStateCapabilities` specification.
 */
export const getStateCaps = (id) => STATE_SPEC[id] || STATE_SPEC[S.TITLE];

/**
 * Allocates an initial `GameFsmInternalState` with a pre-allocated 16-slot ring buffer
 * and a `transitionContract` audit ledger.
 * @param {string} [initial=GAME_STATE.TITLE] Initial `GAME_STATE`.
 * @returns {GameFsmInternalState} Mutable FSM state container attached to `state.fsm`.
 */
export function createFsmState(initial = S.TITLE) {
  const history = Array.from({ length: HISTORY_CAP }, () => ({ from: null, to: null, event: null, simTime: 0 }));
  return {
    current: initial,
    prev: null,
    returnState: null,
    returnStateTime: 0,
    activePhase: getStateCaps(initial).phase ?? 1,
    stateTime: 0,
    transitionCount: 0,
    history,
    historyHead: 0,
    ledger: createTransitionLedger(),
  };
}

/**
 * Synchronizes legacy flat properties on `state` (`started`, `ended`, `dying`, `shipDestroyed`,
 * `canRetrySector`, `phase`, `simPaused`, `weaponsHold`, `cinematicCam`) and `state.transition`
 * from `state.fsm.current` capabilities.
 * @param {GameSimState} state Simulation state owning `state.fsm`.
 * @returns {void}
 */
export function syncStateFromFsm(state) {
  const fsm = state.fsm;
  const c = getStateCaps(fsm.current);
  if (c.phase !== null) fsm.activePhase = c.phase;
  const shipVisible =
    fsm.current === S.PAUSED_PHOTO && fsm.returnState ? getStateCaps(fsm.returnState).shipVisible : c.shipVisible;
  Object.assign(state, {
    started: c.started,
    ended: c.ended,
    dying: c.dying,
    shipDestroyed: !shipVisible,
    canRetrySector: c.canRetrySector,
    phase: fsm.activePhase,
    simPaused: c.simFrozen,
    weaponsHold: c.started && !c.canFire,
    cinematicCam: c.cameraMode === 'ORBIT_BOSS' || c.cameraMode === 'DEATH_CAM' ? c.cameraMode : 'CHASE',
  });
  if (state.transition) {
    Object.assign(state.transition, {
      active: c.isTransition,
      seqId: c.transitionSeqId,
      t: c.isTransition ? fsm.stateTime : 0,
      dur: c.duration,
    });
  }
}

/**
 * Imperatively forces `state.fsm` into `nextState` (resetting `stateTime = 0`), optionally
 * overriding `activePhase` (`1` or `2`) or `returnState`, and re-syncs flat flags on `state`.
 * @param {GameSimState} state Simulation state.
 * @param {string} nextState Target `GAME_STATE` identifier.
 * @param {{ activePhase?: 1 | 2 | null, returnState?: string | null }} [options] Optional overrides.
 * @returns {void}
 */
export function forceGameState(state, nextState, { activePhase = null, returnState = null } = {}) {
  const safeNext = Object.hasOwn(STATE_SPEC, nextState) ? nextState : S.TITLE;
  state.fsm ||= createFsmState(safeNext);
  state.fsm.prev = state.fsm.current;
  state.fsm.current = safeNext;
  state.fsm.stateTime = 0;
  state.fsm.returnStateTime = 0;
  if (activePhase === 1 || activePhase === 2) state.fsm.activePhase = activePhase;
  if (returnState !== null) {
    state.fsm.returnState = Object.hasOwn(STATE_SPEC, returnState) ? returnState : null;
  }
  syncStateFromFsm(state);
}

const resolveTarget = (fsm, ev, p) => {
  const e = TRANSITIONS[fsm.current]?.[ev];
  return !e ? null : typeof e === 'function' ? e(fsm, p) : e;
};

/**
 * Creates the gameplay FSM controller bound to `state.fsm` with transition lifecycle hooks
 * and automatic `transitionContract` ledger auditing.
 * @param {Object} params Controller configuration.
 * @param {GameSimState} params.state Mutable simulation state.
 * @param {((from: string, to: string, event: string, payload: any) => void) | null} [params.onExit=null] Hook invoked immediately before state change.
 * @param {((to: string, from: string, event: string, payload: any) => void) | null} [params.onEnter=null] Hook invoked immediately after state change and flat-flag sync.
 */
export function createGameFsm({ state, onExit = null, onEnter = null }) {
  state.fsm ||= createFsmState(S.TITLE);
  state.fsm.ledger ||= createTransitionLedger();
  syncStateFromFsm(state);

  function dispatch(event, payload = null) {
    const fsm = state.fsm;
    const from = fsm.current;
    const to = resolveTarget(fsm, event, payload);
    if (!to) return false;
    const fromLevel = state.level || 1;
    const dwellSec = fsm.stateTime;
    if (event === E.START_MISSION && fsm.ledger) {
      const runMode =
        payload?.runMode ||
        resolveRunMode({
          startLevel: fromLevel,
          jumpToBoss: Boolean(payload?.jumpToBoss),
          debugMode: Boolean(payload?.debugMode),
        });
      resetTransitionLedger(fsm.ledger, { runMode, startLevel: fromLevel });
    }
    let nextStateTime = 0;
    if (to === S.PAUSED_PHOTO && from !== S.PAUSED_PHOTO) {
      fsm.returnState = from;
      fsm.returnStateTime = fsm.stateTime;
    } else if (from === S.PAUSED_PHOTO && to !== S.PAUSED_PHOTO) {
      nextStateTime = event === E.RESUME_PHOTO ? fsm.returnStateTime || 0 : 0;
      fsm.returnState = null;
      fsm.returnStateTime = 0;
    }
    onExit?.(from, to, event, payload);
    const toLevel = state.level || fromLevel;
    fsm.prev = from;
    fsm.current = to;
    fsm.stateTime = nextStateTime;
    Object.assign(fsm.history[fsm.historyHead], { from, to, event, simTime: state.simTime || 0 });
    fsm.historyHead = (fsm.historyHead + 1) % HISTORY_CAP;
    fsm.transitionCount++;
    recordLedgerTransition(fsm.ledger, {
      from,
      to,
      event,
      fromLevel,
      toLevel,
      simTime: state.simTime || 0,
      dwellSec,
    });
    syncStateFromFsm(state);
    onEnter?.(to, from, event, payload);
    return true;
  }

  const recordBossSubPhase = (subPhase) =>
    recordBossSubPhaseTransition(state.fsm.ledger, state.level || 1, subPhase, state.simTime || 0);
  const getTransitionAudit = () =>
    auditTransitionLedger(state.fsm.ledger, {
      endState: state.fsm.current,
      endLevel: state.level || 1,
    });
  const setStrictTransitions = (enabled) => {
    if (state.fsm.ledger) state.fsm.ledger.strictMode = Boolean(enabled);
  };
  return {
    dispatch,
    canDispatch: (ev, p = null) => resolveTarget(state.fsm, ev, p) !== null,
    step: (dt) => {
      const fsm = state.fsm;
      const caps = getStateCaps(fsm.current);
      if (caps.simFrozen) return fsm.stateTime;
      fsm.stateTime += dt;
      if (caps.isTransition && state.transition) state.transition.t = fsm.stateTime;
      return fsm.stateTime;
    },
    getState: () => state.fsm.current,
    getCaps: () => getStateCaps(state.fsm.current),
    getStateTime: () => state.fsm.stateTime,
    getHistory: () => {
      const fsm = state.fsm;
      const n = Math.min(fsm.transitionCount, HISTORY_CAP);
      const start = (fsm.historyHead - n + HISTORY_CAP) % HISTORY_CAP;
      return Array.from({ length: n }, (_, i) => ({ ...fsm.history[(start + i) % HISTORY_CAP] }));
    },
    recordBossSubPhase,
    getTransitionAudit,
    getLedger: () => state.fsm.ledger,
    setStrictTransitions,
  };
}
