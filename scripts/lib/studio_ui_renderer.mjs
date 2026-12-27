// @ts-check
/**
 * Persistent Headless Chromium CDP Transparent DOM/CSS Rasterizer for Blender 5.3.0 UI/UX Studio.
 * Renders 100% real Iron Bastion HTML/CSS/SVG/Google Fonts at exact 1920x1080 (16:9) or 2400x1080 (20:9)
 * with `omitBackground: true` (alpha=0 where 3D WebGL canvas sits) and measures live `getBoundingClientRect()`
 * safe-zones for 1:1 pixel parity inside Blender Camera View.
 *
 * Pure library module: spawns nothing on import; reaps Chromium + loopback HTTP server on `dispose()`.
 */
import { getFreePort, openSession, startStaticServerReady, waitForGame, waitProcessExit } from './cdp.mjs';

function buildPageConfigureScript(cfg) {
  return `(() => {
    const cfg = ${JSON.stringify(cfg)};
    const doc = document;
    const root = doc.documentElement;

    // 1. Inject/update transparent capture stylesheet hiding 3D WebGL canvas & dev badges
    let st = doc.getElementById('ib-cdp-transparent-ui');
    if (!st) {
      st = doc.createElement('style');
      st.id = 'ib-cdp-transparent-ui';
      st.textContent = [
        'html, body { background: transparent !important; background-color: transparent !important; }',
        'canvas:not(#ship-preview-canvas):not(#ctrl-stage-canvas) { visibility: hidden !important; opacity: 0 !important; }',
        '#splash-screen, #ib-ui-studio-overlay, #ib-studio-safezone-frame, .hud-dev-bar, #telemetry-badge, #photo-banner, #st4d-debug-pill, #analysis-pill { display: none !important; }',
        '#hud, #hud * , .sector-chip, #hud-hints, #comms-box { transition: none !important; animation: none !important; }'
      ].join('\\n');
      doc.head.appendChild(st);
    }

    // 2. Halt 3D RAF loop once UI is initialized so idle CPU/GPU = 0%
    try {
      window.__IRON_BASTION__?.stopLoop?.();
    } catch {}

    // 3. Reset previous inline overrides & apply active theme + HUD layout tokens
    root.removeAttribute('style');
    const tokens = cfg.tokens || {};
    const hc = cfg.highContrastMap || {};
    for (const [k, v] of Object.entries(tokens)) root.style.setProperty(k, String(v));
    if (cfg.highContrast) {
      for (const [k, v] of Object.entries(hc)) root.style.setProperty(k, String(v));
    }
    const hudVars = cfg.hudCssVars || {};
    for (const [k, v] of Object.entries(hudVars)) root.style.setProperty(k, String(v));

    // 4. Configure exact realistic UI state (TITLE | CORRIDOR | BOSS | PAUSE | MOBILE)
    const state = cfg.previewState || 'CORRIDOR';
    const isMobile = state === 'MOBILE' || cfg.aspectPreset === '20:9';
    doc.body.classList.toggle('touch-mode', isMobile);
    doc.body.classList.remove('ib-studio-mobile-20-9', 'photo-mode');

    const startEl = doc.getElementById('start-screen');
    const hudEl = doc.getElementById('hud');
    const pauseEl = doc.getElementById('pause-screen');
    const endEl = doc.getElementById('end-screen');
    const bossEl = doc.getElementById('boss-panel');
    const secChip = doc.getElementById('hud-sector-chip');
    const critEl = doc.getElementById('crit-banner');
    const afEl = doc.getElementById('airframe-hud');
    const commsEl = doc.getElementById('comms-box');
    const hintsEl = doc.getElementById('hud-hints');
    const lockEl = doc.getElementById('lock-hud');
    const retLayer = doc.getElementById('hud-reticle-layer');

    endEl?.classList.remove('active', 'victory', 'defeat');
    startEl?.classList.toggle('active', state === 'TITLE');
    startEl?.setAttribute('aria-hidden', state === 'TITLE' ? 'false' : 'true');
    if (state === 'TITLE') {
      const s4 = doc.getElementById('btn-start-level4') || doc.getElementById('btn-start-level1');
      s4?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
      s4?.focus?.();
    }

    const showHud = state === 'CORRIDOR' || state === 'BOSS' || state === 'MOBILE' || state === 'PAUSE';
    if (hudEl) {
      hudEl.classList.remove('in-transition', 'chrome-hidden', 'is-hidden');
      hudEl.classList.toggle('visible', showHud);
      hudEl.style.opacity = showHud ? '1' : '0';
    }

    if (pauseEl) {
      pauseEl.classList.toggle('active', state === 'PAUSE');
      pauseEl.classList.toggle('is-hidden', state !== 'PAUSE');
      pauseEl.setAttribute('aria-hidden', state === 'PAUSE' ? 'false' : 'true');
    }

    if (showHud) {
      const setTxt = (id, t) => { const n = doc.getElementById(id); if (n) n.textContent = t; };
      setTxt('shield-pct', '86%');
      const sb = doc.getElementById('shield-bar');
      if (sb) sb.style.width = '86%';
      setTxt('boost-pct', '78%');
      const bb = doc.getElementById('boost-bar');
      if (bb) bb.style.width = '78%';
      setTxt('airframe-pct', '94%');
      const ab = doc.getElementById('airframe-bar');
      if (ab) ab.style.width = '94%';
      setTxt('score-val', '024850');
      setTxt('mission-clock', '01:42');
      const combo = doc.getElementById('score-combo');
      if (combo) {
        combo.textContent = '×4 COMBO';
        combo.classList.remove('is-hidden');
      }
      afEl?.classList.remove('is-hidden');
      if (commsEl) {
        commsEl.classList.add('active');
        setTxt('comms-speaker', state === 'BOSS' ? 'PEPPY' : 'FOX');
        setTxt('comms-tag', state === 'BOSS' ? 'TACTICAL' : 'LEADER');
        setTxt(
          'comms-text',
          state === 'BOSS'
            ? 'Shield generators exposed — concentrate fire on the Dreadnought domes!'
            : 'All-range wings locked. Skim low between the offshore oilrigs!'
        );
      }
      if (hintsEl) {
        hintsEl.classList.toggle('is-hidden', isMobile);
        hintsEl.classList.remove('is-faded');
      }
      if (secChip) {
        secChip.classList.toggle('is-hidden', state === 'BOSS');
        secChip.classList.remove('is-faded');
      }
      if (bossEl) {
        bossEl.classList.toggle('is-hidden', state !== 'BOSS');
        setTxt('boss-label', 'DREADNOUGHT IRON BASTION');
        setTxt('boss-pct', '74%');
        const bbar = doc.getElementById('boss-bar');
        if (bbar) bbar.style.width = '74%';
      }
      if (critEl) {
        critEl.classList.toggle('is-hidden', state !== 'BOSS');
        critEl.classList.toggle('in-boss', state === 'BOSS');
        setTxt('crit-banner-text', 'CORE BARRICADE ACTIVE — DESTROY SHIELD DOMES');
      }
      const vw = window.innerWidth || 1920;
      const vh = window.innerHeight || 1080;
      if (retLayer && retLayer.children.length >= 2) {
        const farEl = /** @type {HTMLElement} */ (retLayer.children[0]);
        const nearEl = /** @type {HTMLElement} */ (retLayer.children[1]);
        const showRet = state !== 'PAUSE';
        farEl.style.display = nearEl.style.display = showRet ? 'block' : 'none';
        farEl.style.transform = \`translate3d(\${Math.round(vw * 0.5)}px, \${Math.round(vh * 0.45)}px, 0)\`;
        nearEl.style.transform = \`translate3d(\${Math.round(vw * 0.5)}px, \${Math.round(vh * 0.48)}px, 0)\`;
        nearEl.style.opacity = '0.88';
        farEl.style.opacity = '0.75';
      }
      if (lockEl) {
        const showLock = state === 'CORRIDOR' || state === 'BOSS';
        lockEl.classList.toggle('active', showLock);
        lockEl.style.transform = showLock
          ? \`translate3d(\${Math.round(vw * 0.57)}px, \${Math.round(vh * 0.41)}px, 0)\`
          : 'translate3d(-200px, -200px, 0)';
      }
    }

    // 5. Measure exact live DOM getBoundingClientRect() normalized [0..1] safe-zones
    const vw = Math.max(1, window.innerWidth || 1920);
    const vh = Math.max(1, window.innerHeight || 1080);
    const clamp01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));
    const round4 = (n) => Math.round(n * 10000) / 10000;
    const normRect = (r, label, color) => {
      if (!r || r.width < 2 || r.height < 2) return null;
      const x = clamp01(r.left / vw);
      const y = clamp01(r.top / vh);
      const w = Math.min(1 - x, clamp01(r.width / vw));
      const h = Math.min(1 - y, clamp01(r.height / vh));
      if (w < 0.002 || h < 0.002) return null;
      return { x: round4(x), y: round4(y), w: round4(w), h: round4(h), label, color, visible: true };
    };
    const measureSel = (sel, label, color) => {
      const n = doc.querySelector(sel);
      if (!n) return null;
      const cs = getComputedStyle(n);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) < 0.05) return null;
      return normRect(n.getBoundingClientRect(), label, color);
    };
    const measureUnion = (sels, label, color) => {
      let minL = Infinity, minT = Infinity, maxR = -Infinity, maxB = -Infinity;
      for (const s of sels) {
        for (const n of doc.querySelectorAll(s)) {
          const cs = getComputedStyle(n);
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number.parseFloat(cs.opacity) < 0.05) continue;
          const r = n.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) continue;
          minL = Math.min(minL, r.left);
          minT = Math.min(minT, r.top);
          maxR = Math.max(maxR, r.right);
          maxB = Math.max(maxB, r.bottom);
        }
      }
      if (!Number.isFinite(minL)) return null;
      return normRect({ left: minL, top: minT, width: maxR - minL, height: maxB - minT }, label, color);
    };

    const widgets = {};
    const add = (id, box) => { if (box) widgets[id] = box; };
    if (state === 'TITLE') {
      add('briefCard', measureSel('.brief-card', 'MISSION BRIEFING', '#38d6ff'));
      add('missionsRow', measureSel('.missions-row', 'SECTOR CARDS S1-S4+', '#8debff'));
      add('bossRow', measureSel('.boss-row', 'DIRECT BOSS DROP', '#ff7a3d'));
      add('replayRow', measureSel('.replay-row', 'REPLAY BAR', '#3be8a8'));
    } else if (state === 'PAUSE') {
      add('pauseCard', measureSel('#settings-drawer', 'PAUSE // SETTINGS', '#38d6ff'));
    } else {
      add('vitals', measureSel('.hud-top-left.vitals', 'VITALS // G-DIFF', '#38d6ff'));
      add('airframe', measureSel('#airframe-hud', 'AIRFRAME SVG', '#ffb020'));
      add('sectorChip', measureSel('#hud-sector-chip', 'SECTOR CHIP', '#8debff'));
      add('bossBar', measureSel('#boss-panel', 'BOSS PLATE', '#ff7a3d'));
      add('banners', measureSel('#crit-banner', 'WARN BANNER', '#ff4d5e'));
      add('score', measureSel('.hud-top-right .score-box', 'SCORE // CLOCK', '#8debff'));
      add('reticle', measureUnion(['#hud-reticle-layer svg', '#lock-hud.active'], 'AIM RETICLE', '#3be8a8'));
      add('hints', measureSel('#hud-hints', 'FLIGHT HINTS', '#b9c9db'));
      add('comms', measureSel('#comms-box', 'COMMS // FOX', '#3be8a8'));
      if (isMobile) {
        add('touchLeft', measureSel('#touch-steer-zone', 'TOUCH STICK', '#3be8a8'));
        add('touchRight', measureUnion(['#touch-btn-fire', '#touch-btn-boost', '#touch-btn-brake', '#touch-btn-bank-l', '#touch-btn-bank-r', '#touch-btn-bomb'], 'TOUCH ACTIONS', '#ffb020'));
      }
    }
    return { vw, vh, state, isMobile, widgets };
  })()`;
}

const RECOVERABLE_CDP_RE = /WebSocket|closed|Execution context|Target closed|ECONN/i;

async function teardownPair(sess, srv) {
  await sess?.close?.().catch(() => {});
  if (srv) {
    try {
      srv.kill('SIGTERM');
    } catch {
      /* ignore */
    }
    await waitProcessExit(srv, { timeoutMs: 2000, forceSignal: 'SIGKILL' });
  }
}

function settleWaiters(waiters, isError, val) {
  for (const w of waiters) {
    if (isError) w.reject(val);
    else w.resolve(val);
  }
}

/**
 * Creates a lazy, single-flight headless CDP DOM rasterizer for Studio UI backdrops.
 * @param {{ repoRoot: string }} opts
 */
export function createStudioUiRenderer({ repoRoot }) {
  let staticSrv = null;
  let httpPort = 0;
  let session = null;
  let bootPromise = null;
  let inFlight = null;
  /** @type {{ opts: any, waiters: Array<{ resolve: Function, reject: Function }> }|null} */
  let pendingSlot = null;
  let disposed = false;

  async function bootWarmSession() {
    let localSrv = null;
    let localSess = null;
    try {
      httpPort = await getFreePort();
      localSrv = await startStaticServerReady(httpPort, repoRoot, { label: 'studio-ui-raster' });
      if (disposed) throw new Error('renderer_disposed');
      const url = `http://127.0.0.1:${httpPort}/index.html?preset=LOW`;
      localSess = await openSession(
        url,
        'STUDIO-UI-RASTER',
        { width: 1920, height: 1080, mobile: false, touch: false },
        { headless: true }
      );
      if (disposed) throw new Error('renderer_disposed');
      await waitForGame(localSess.evalJS);
      await localSess.evalJS(
        'new Promise(r => { if (document.getElementById("btn-start-level4")) return r(true); const t = Date.now(); const iv = setInterval(() => { if (document.getElementById("btn-start-level4") || Date.now() - t > 1200) { clearInterval(iv); r(true); } }, 30); })', // sleep-allow: frame-yield (wait dynamic S4 card mount)
        { awaitPromise: true }
      );
      await localSess.call('Emulation.setDefaultBackgroundColorOverride', {
        color: { r: 0, g: 0, b: 0, a: 0 },
      });
      // Wait briefly for Google Fonts / @font-face swap readiness (bounded 600ms)
      await localSess.evalJS(
        'Promise.race([document.fonts ? document.fonts.ready : Promise.resolve(), new Promise(r => setTimeout(r, 600))])', // sleep-allow: frame-yield (font readiness cap)
        { awaitPromise: true }
      );
      if (disposed) throw new Error('renderer_disposed');
      staticSrv = localSrv;
      session = localSess;
      return localSess;
    } catch (err) {
      await teardownPair(localSess, localSrv);
      throw err;
    }
  }

  async function ensureWarmSession() {
    if (disposed) throw new Error('renderer_disposed');
    if (session) return session;
    if (bootPromise) return bootPromise;
    bootPromise = bootWarmSession();
    try {
      return await bootPromise;
    } catch (err) {
      bootPromise = null;
      throw err;
    }
  }

  async function doRender({
    theme,
    hudLayout,
    previewState = 'CORRIDOR',
    aspectPreset = '16:9',
    highContrast = false,
  }) {
    const t0 = performance.now();
    const sess = await ensureWarmSession();
    const isMobile = previewState === 'MOBILE' || aspectPreset === '20:9';
    const effectiveAspect = isMobile ? '20:9' : '16:9';
    const width = effectiveAspect === '20:9' ? 2400 : 1920;
    const height = 1080;

    await sess.call('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: isMobile,
    });
    await sess.call('Emulation.setEmulatedMedia', {
      features: [{ name: 'prefers-contrast', value: highContrast ? 'more' : 'no-preference' }],
    });
    await sess.call('Emulation.setDefaultBackgroundColorOverride', {
      color: { r: 0, g: 0, b: 0, a: 0 },
    });

    const domRes = await sess.evalJS(
      buildPageConfigureScript({
        tokens: theme?.tokens || {},
        highContrastMap: theme?.highContrast || {},
        highContrast: Boolean(highContrast),
        hudCssVars: hudLayout?.cssVars || {},
        previewState,
        aspectPreset: effectiveAspect,
      })
    );

    // One layout/paint frame yield inside browser before screenshot
    await sess.evalJS('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))', {
      awaitPromise: true,
    });

    const shot = await sess.call('Page.captureScreenshot', {
      format: 'png',
      omitBackground: true,
      captureBeyondViewport: false,
    });
    const pngBuf = Buffer.from(shot.data, 'base64');
    const renderMs = Math.round((performance.now() - t0) * 10) / 10;
    return {
      pngBuf,
      width,
      height,
      aspectPreset: effectiveAspect,
      previewState,
      measuredWidgets: domRes?.widgets || {},
      renderMs,
    };
  }

  async function renderWithRetry(opts) {
    try {
      return await doRender(opts);
    } catch (err) {
      if (disposed || !RECOVERABLE_CDP_RE.test(String(err?.message || err))) throw err;
      const ds = session;
      const dv = staticSrv;
      session = null;
      staticSrv = null;
      bootPromise = null;
      await teardownPair(ds, dv);
      return doRender(opts);
    }
  }

  function pump(initialBatch) {
    inFlight = (async () => {
      let cur = initialBatch;
      while (cur) {
        try {
          settleWaiters(cur.waiters, false, await renderWithRetry(cur.opts));
        } catch (err) {
          settleWaiters(cur.waiters, true, err);
        }
        cur = pendingSlot;
        pendingSlot = null;
      }
    })().finally(() => {
      inFlight = null;
    });
  }

  function renderBackdrop(opts) {
    if (disposed) return Promise.reject(new Error('renderer_disposed'));
    if (inFlight && pendingSlot && pendingSlot.waiters.length >= 16) {
      return Promise.reject(Object.assign(new Error('ui_render_queue_full'), { status: 429 }));
    }
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject };
      if (!inFlight) {
        pump({ opts, waiters: [waiter] });
        return;
      }
      if (!pendingSlot) pendingSlot = { opts, waiters: [waiter] };
      else {
        pendingSlot.opts = opts;
        pendingSlot.waiters.push(waiter);
      }
    });
  }

  async function dispose() {
    disposed = true;
    if (pendingSlot) {
      const stale = pendingSlot.waiters;
      pendingSlot = null;
      settleWaiters(stale, true, new Error('renderer_disposed'));
    }
    await bootPromise?.catch(() => {});
    await inFlight?.catch(() => {});
    const ds = session;
    const dv = staticSrv;
    session = null;
    staticSrv = null;
    bootPromise = null;
    await teardownPair(ds, dv);
  }

  return { renderBackdrop, dispose };
}
