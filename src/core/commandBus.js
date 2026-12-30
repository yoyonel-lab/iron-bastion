// @ts-check
/**
 * 1-based integer command identifiers routed through {@link createCommandBus}.
 * Values start at `1` (never `0`) so truthy command checks stay unambiguous across UI, input, and replay bridges.
 */
export const CMD = Object.freeze(
  Object.fromEntries(
    (
      'MISSION_START MISSION_RETRY MISSION_ABORT MISSION_NEXT_SECTOR PAUSE_TOGGLE SETTINGS_TOGGLE ' +
      'PHOTO_TOGGLE PHOTO_NEXT_TARGET PHOTO_RESET_VIEW PHOTO_TOGGLE_CHROME PHOTO_CAPTURE PHOTO_STEP_FRAME PHOTO_ADJUST_FOCAL PHOTO_ADJUST_ROLL AUDIO_TOGGLE_BGM AUDIO_TOGGLE_MUTE ' +
      'INPUT_TOGGLE_MOUSE_AIM COMMS_DISMISS DEBUG_TOGGLE_PROFILER DEBUG_TOGGLE_ST4D DEBUG_TOGGLE_ANALYSIS ' +
      'DEBUG_TOGGLE_SHADOWS DEBUG_TOGGLE_GI UI_PAUSE_CYCLE_TAB UI_DIALOG_KEY UI_START_NAV_KEY TRANSITION_SKIP ' +
      'REPLAY_WATCH_LAST REPLAY_SAVE_IBR2 REPLAY_IMPORT_BYTES REPLAY_EXIT REPLAY_OPEN_HISTORY REPLAY_PLAY_CLOUD ' +
      'REPLAY_CHALLENGE_GHOST REPLAY_COPY_CHALLENGE ' +
      'UI_OPEN_CONTROLS_SHOWCASE UI_OPEN_CONTROLS_REMAP'
    )
      .split(' ')
      .map((k, i) => [k, i + 1])
  )
);

/**
 * @typedef {Object} CommandBus
 * @property {(cmd: number, fn: (payload?: any) => any) => () => void} handle Registers the single exclusive handler for `cmd` and returns an idempotent unregister callback.
 * @property {(cmd: number, fn: (payload?: any, result?: any) => void) => () => void} on Subscribes a post-dispatch listener invoked after the primary handler and returns an unsubscribe callback.
 * @property {(cmd: number, payload?: any) => any} dispatch Executes the registered handler (if any), notifies all listeners with `(payload, result)`, and returns the handler result.
 * @property {(cmd: number) => boolean} hasHandler Returns `true` when an exclusive handler is currently registered for `cmd`.
 */

/**
 * Creates an in-process command bus separating single-owner command handlers (`handle`)
 * from broadcast observers (`on`) across decoupled HUD, input, audio, and simulation modules.
 * @returns {CommandBus}
 */
export function createCommandBus() {
  const handlers = new Map();
  const listeners = new Map();

  function handle(cmd, fn) {
    if (typeof fn !== 'function') return () => {};
    handlers.set(cmd, fn);
    return () => handlers.get(cmd) === fn && handlers.delete(cmd);
  }

  function on(cmd, fn) {
    if (typeof fn !== 'function') return () => {};
    let list = listeners.get(cmd);
    if (!list) listeners.set(cmd, (list = []));
    list.push(fn);
    return () => {
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    };
  }

  function dispatch(cmd, payload) {
    const result = handlers.get(cmd)?.(payload);
    const list = listeners.get(cmd);
    if (list && list.length) {
      const snap = list.length === 1 ? [list[0]] : list.slice();
      for (let i = 0; i < snap.length; i++) snap[i](payload, result);
    }
    return result;
  }

  return { handle, on, dispatch, hasHandler: (cmd) => handlers.has(cmd) };
}
