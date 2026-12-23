// @ts-check
/**
 * Vibration feedback facade. Safe no-op where the Vibration API is missing (e.g. iOS Safari).
 */

/**
 * @typedef {Object} HapticsFacade
 * @property {boolean} supported True when `navigator.vibrate` is available.
 * @property {() => void} damage
 * @property {() => void} impact
 * @property {() => void} shear
 * @property {() => void} explosion
 * @property {() => void} bomb
 * @property {() => void} roll
 * @property {() => void} lock
 *
 * @typedef {Object} HapticEffectSpec
 * @property {number | number[]} vibe `navigator.vibrate` pattern (ms).
 * @property {number} duration Gamepad dual-rumble duration (ms).
 * @property {number} weakMagnitude High-frequency motor strength in `[0, 1]`.
 * @property {number} strongMagnitude Low-frequency motor strength in `[0, 1]`.
 */

/**
 * Inert haptics facade used when haptics are disabled or in headless/test environments.
 * @type {Readonly<HapticsFacade>}
 */
export const NOOP_HAPTICS = Object.freeze({
  supported: false,
  damage() {},
  impact() {},
  shear() {},
  explosion() {},
  bomb() {},
  roll() {},
  lock() {},
});

const HAPTIC_EFFECTS = {
  damage: { vibe: [45, 30, 70], duration: 150, weakMagnitude: 0.45, strongMagnitude: 0.85 },
  impact: { vibe: [60, 25, 95], duration: 185, weakMagnitude: 0.65, strongMagnitude: 0.95 },
  shear: { vibe: [75, 25, 110], duration: 220, weakMagnitude: 0.75, strongMagnitude: 1.0 },
  explosion: { vibe: 35, duration: 90, weakMagnitude: 0.35, strongMagnitude: 0.65 },
  bomb: { vibe: [30, 40, 110], duration: 220, weakMagnitude: 0.65, strongMagnitude: 1.0 },
  roll: { vibe: 18, duration: 55, weakMagnitude: 0.4, strongMagnitude: 0.2 },
  lock: { vibe: 12, duration: 40, weakMagnitude: 0.28, strongMagnitude: 0.08 },
};

function rumblePads(nav, fx) {
  const pads = nav?.getGamepads?.();
  if (!pads) return;
  for (let i = 0; i < pads.length; i++) {
    const pad = pads[i];
    if (!pad || pad.connected === false) continue;
    const act = pad.vibrationActuator;
    if (typeof act?.playEffect === 'function') {
      try {
        const p = act.playEffect('dual-rumble', {
          startDelay: 0,
          duration: fx.duration,
          weakMagnitude: fx.weakMagnitude,
          strongMagnitude: fx.strongMagnitude,
        });
        p?.catch?.(() => {});
      } catch (_) {}
      continue;
    }
    const legacy = pad.hapticActuators?.[0];
    if (typeof legacy?.pulse === 'function') {
      try {
        const p = legacy.pulse(fx.strongMagnitude, fx.duration);
        p?.catch?.(() => {});
      } catch (_) {}
    }
  }
}

/**
 * Creates a haptics controller dispatching to `navigator.vibrate` (gated on user activation)
 * and connected W3C Gamepad vibration/haptic actuators when `settings.haptics` is enabled.
 * @param {{ haptics: boolean }} settings User settings object.
 * @param {any} [nav=globalThis.navigator] Navigator-like object providing `vibrate` and `getGamepads`.
 * @returns {HapticsFacade}
 */
export function createHaptics(settings, nav = globalThis.navigator) {
  const supported = typeof nav?.vibrate === 'function';
  const pulse = (key) => {
    if (!settings.haptics) return;
    const fx = HAPTIC_EFFECTS[key];
    if (supported && nav.userActivation?.hasBeenActive !== false) nav.vibrate(fx.vibe);
    rumblePads(nav, fx);
  };
  return {
    supported,
    damage: () => pulse('damage'),
    impact: () => pulse('impact'),
    shear: () => pulse('shear'),
    explosion: () => pulse('explosion'),
    bomb: () => pulse('bomb'),
    roll: () => pulse('roll'),
    lock: () => pulse('lock'),
  };
}
