/**
 * Mobile browser shell helpers: immersive fullscreen, landscape lock, screen wake-lock,
 * and pinch-zoom / double-tap gesture suppression. Every capability is feature-detected and
 * fails soft (iOS Safari lacks Fullscreen API on iPhone and Screen Orientation lock).
 */
export function createMobileShell({ win = globalThis.window, isTouchEnabled }) {
  const doc = win.document;
  let wakeLock = null;

  async function tryFullscreen() {
    const el = doc.documentElement;
    if (doc.fullscreenElement || typeof el.requestFullscreen !== 'function') return false;
    try {
      await el.requestFullscreen({ navigationUI: 'hide' });
      return true;
    } catch (_) {
      return false;
    }
  }

  async function tryLandscapeLock() {
    const orientation = win.screen?.orientation;
    if (!orientation || typeof orientation.lock !== 'function') return false;
    try {
      await orientation.lock('landscape');
      return true;
    } catch (_) {
      return false;
    }
  }

  async function tryWakeLock() {
    const api = win.navigator?.wakeLock;
    if (!api || typeof api.request !== 'function') return false;
    try {
      wakeLock = await api.request('screen');
      return true;
    } catch (_) {
      return false;
    }
  }

  /** Must run inside a user gesture (tap on Launch / Replay). Returns capability report. */
  async function enterImmersive() {
    if (!isTouchEnabled()) return { fullscreen: false, orientationLock: false, wakeLock: false };
    const fullscreen = await tryFullscreen();
    const orientationLock = await tryLandscapeLock();
    const wake = await tryWakeLock();
    return { fullscreen, orientationLock, wakeLock: wake };
  }

  function bindTriggers(ids) {
    for (const id of ids) {
      doc.getElementById(id).addEventListener('click', () => {
        enterImmersive();
      });
    }
  }

  /** Manual fullscreen toggle (HUD button): recovers from an accidental swipe-out / Esc. */
  async function toggleFullscreen() {
    if (doc.fullscreenElement) {
      try {
        await doc.exitFullscreen();
      } catch (_) {}
      return false;
    }
    const entered = await tryFullscreen();
    if (entered) await tryLandscapeLock();
    return entered;
  }

  function bindFullscreenButton(id) {
    doc.getElementById(id).addEventListener('click', () => {
      toggleFullscreen();
    });
  }

  function suppressGestures() {
    const stop = (e) => e.preventDefault();
    doc.addEventListener('gesturestart', stop);
    doc.addEventListener('gesturechange', stop);
    doc.addEventListener('dblclick', stop);
  }

  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible' && wakeLock && wakeLock.released) tryWakeLock();
  });

  return { enterImmersive, bindTriggers, suppressGestures, toggleFullscreen, bindFullscreenButton };
}
