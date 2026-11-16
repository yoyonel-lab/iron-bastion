/** Vibration feedback facade. Safe no-op where the Vibration API is missing (e.g. iOS Safari). */

export const NOOP_HAPTICS = Object.freeze({
  supported: false,
  damage() {},
  explosion() {},
  bomb() {},
  roll() {},
  lock() {},
});

export function createHaptics(settings, nav = globalThis.navigator) {
  const supported = typeof nav?.vibrate === 'function';
  const buzz = (pattern) => {
    if (supported && settings.haptics) nav.vibrate(pattern);
  };
  return {
    supported,
    damage: () => buzz([45, 30, 70]),
    explosion: () => buzz(35),
    bomb: () => buzz([30, 40, 110]),
    roll: () => buzz(18),
    lock: () => buzz(12),
  };
}
