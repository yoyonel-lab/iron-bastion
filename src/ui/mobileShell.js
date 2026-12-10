/** Mobile browser shell helpers: fullscreen, landscape lock, wake-lock & gesture suppression. */
export function createMobileShell({ win = globalThis.window, isTouchEnabled }) {
  const doc = win.document;
  let wakeLock = null;

  const tryAsync = async (fn) => {
    try {
      await fn();
      return true;
    } catch {
      return false;
    }
  };
  const tryFullscreen = () =>
    !doc.fullscreenElement && typeof doc.documentElement.requestFullscreen === 'function'
      ? tryAsync(() => doc.documentElement.requestFullscreen({ navigationUI: 'hide' }))
      : Promise.resolve(false);
  const tryLandscapeLock = () =>
    typeof win.screen?.orientation?.lock === 'function'
      ? tryAsync(() => win.screen.orientation.lock('landscape'))
      : Promise.resolve(false);
  const tryWakeLock = () =>
    typeof win.navigator?.wakeLock?.request === 'function'
      ? tryAsync(async () => {
          wakeLock = await win.navigator.wakeLock.request('screen');
        })
      : Promise.resolve(false);

  async function enterImmersive() {
    if (!isTouchEnabled()) return { fullscreen: false, orientationLock: false, wakeLock: false };
    return {
      fullscreen: await tryFullscreen(),
      orientationLock: await tryLandscapeLock(),
      wakeLock: await tryWakeLock(),
    };
  }

  async function toggleFullscreen() {
    if (doc.fullscreenElement) {
      await tryAsync(() => doc.exitFullscreen());
      return false;
    }
    const entered = await tryFullscreen();
    if (entered) await tryLandscapeLock();
    return entered;
  }

  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible' && wakeLock?.released) tryWakeLock();
  });

  return {
    enterImmersive,
    bindTriggers: (ids) => {
      for (const id of ids) doc.getElementById(id).addEventListener('click', () => enterImmersive());
    },
    suppressGestures: () => {
      const stop = (e) => e.preventDefault();
      for (const ev of ['gesturestart', 'gesturechange', 'dblclick']) doc.addEventListener(ev, stop);
    },
    toggleFullscreen,
    bindFullscreenButton: (id) => doc.getElementById(id).addEventListener('click', () => toggleFullscreen()),
  };
}
