// @ts-check
import { isWarmupTelemetryEnabled, recordWarmupEvent, setWarmupReadiness } from '../core/warmupTelemetry.js';

const DEFAULT_VEIL_ALPHA = 0.92;
const DEFAULT_VEIL_BG = '#050a12';

/**
 * Adaptive stage-entry policy keyed by hardware tier (mobile vs desktop).
 * @typedef {Object} AdaptiveStagePolicy
 * @property {'mobile' | 'desktop'} tier Active hardware tier.
 * @property {number} maxHoldMs Hard upper bound on staging hold duration (ms).
 * @property {number} bannerDelayMs Delay before surfacing the Screen 05 calibration banner (ms).
 * @property {number} livePhotoBudget Photogrammetry applies/frame during live gameplay.
 * @property {number} holdPhotoBudget Boosted photogrammetry applies/frame during staging hold.
 * @property {number} liveAoBudget Baked AO uploads/frame during live gameplay.
 * @property {number} holdAoBudget Boosted baked AO uploads/frame during staging hold.
 * @property {boolean} evictInactivePmrem Evicts distant PMREM cubemaps on constrained memory tiers.
 */

const MOBILE_POLICY = Object.freeze({
  tier: 'mobile',
  maxHoldMs: 3600,
  bannerDelayMs: 300,
  livePhotoBudget: 1,
  holdPhotoBudget: 2,
  liveAoBudget: 1,
  holdAoBudget: 2,
  evictInactivePmrem: true,
});

const DESKTOP_POLICY = Object.freeze({
  tier: 'desktop',
  maxHoldMs: 2400,
  bannerDelayMs: 300,
  livePhotoBudget: 2,
  holdPhotoBudget: 4,
  liveAoBudget: 2,
  holdAoBudget: 4,
  evictInactivePmrem: false,
});

const defaultNow = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
const normalizeSector = (v) => (v === 2 || v === 3 ? v : 1);

/**
 * Resolves adaptive staging-hold budgets, banner delay, timeout, and PMREM eviction policy.
 * @param {{ preset?: string, isMobile?: boolean }} [opts]
 * @returns {Readonly<AdaptiveStagePolicy>}
 */
export function resolveAdaptiveStagePolicy({ preset, isMobile } = {}) {
  return isMobile || preset === 'MOBILE' ? MOBILE_POLICY : DESKTOP_POLICY;
}

function computePhotoCheck(gfx, sector) {
  const ps = gfx?.getPhotogrammetryStats?.();
  if (!ps) return { ready: true, ratio: 1 };
  if (ps.activeSector !== sector) return { ready: false, ratio: 0 };
  if (ps.settled) return { ready: true, ratio: 1 };
  const expected = Math.max(0, Number(ps.expectedPacks) || 0);
  if (expected === 0) return { ready: false, ratio: 0 };
  const done = (Number(ps.loadedPacks) || 0) + (Number(ps.failedPacks) || 0);
  return { ready: false, ratio: Math.min(0.95, Math.max(0, done / expected)) };
}

function computeBakedAoCheck(gfx, sector) {
  const ao = gfx?.getBakedAoSectorStats?.();
  if (!ao) return { ready: true, ratio: 1 };
  if (ao.activeSector !== sector) return { ready: false, ratio: 0 };
  const pending = (Number(ao.inFlight) || 0) + (Number(ao.pendingUploads) || 0);
  if (pending === 0) return { ready: true, ratio: 1 };
  const resident = Math.max(0, Number(ao.residentCount) || 0);
  return { ready: false, ratio: Math.min(0.95, resident / (resident + pending)) };
}

/**
 * Evaluates all 5 stage-entry readiness checks for `sector` (`1..3`).
 * Offline/failed photogrammetry packs count as settled so a missing asset never deadlocks entry.
 * @param {any} gfx Graphics engine facade (nullable).
 * @param {number} sector Target sector (`1 | 2 | 3`).
 * @returns {{ sector: 1 | 2 | 3, ready: boolean, progressPct: number, checks: { photo: boolean, bakedAo: boolean, pmrem: boolean, lazyBiome: boolean, waterShadow: boolean } }}
 */
export function evaluateStageReadiness(gfx, sector) {
  const s = normalizeSector(sector);
  const photo = computePhotoCheck(gfx, s);
  const bakedAo = computeBakedAoCheck(gfx, s);
  const bm = gfx?.getBiomeRuntimeState?.();
  const pmrem = !bm || bm.pmremBiome === undefined || Number(bm.pmremBiome) === s || Number(bm.pmremBiome) > 3;
  const lazyBiome = s !== 3 || !gfx?.areS3FeaturesLoaded || Boolean(gfx.areS3FeaturesLoaded());
  const ws = gfx?.getStaticShadowStats?.()?.waterSoftShadow;
  const waterShadow =
    !ws ||
    ws.enabled === false ||
    ((ws.activeSector === undefined || ws.activeSector === s) && ws.ready !== false);
  const checks = { photo: photo.ready, bakedAo: bakedAo.ready, pmrem, lazyBiome, waterShadow };
  const ready = photo.ready && bakedAo.ready && pmrem && lazyBiome && waterShadow;
  const score = photo.ratio + bakedAo.ratio + (pmrem ? 1 : 0) + (lazyBiome ? 1 : 0) + (waterShadow ? 1 : 0);
  const progressPct = ready ? 100 : Math.min(99, Math.round((score / 5) * 100));
  return { sector: s, ready, progressPct, checks };
}

/**
 * Creates the bounded staging-hold controller that freezes simulation ticks while keeping
 * `renderFrame` running to drain GPU uploads behind a subtle Screen 05 calibration veil.
 * @param {{
 *   state: any,
 *   gfx: any,
 *   sectorBanner?: any,
 *   getLoop?: (() => any) | null,
 *   settings?: any,
 *   now?: () => number,
 * }} opts
 */
export function createStageReadinessController({
  state,
  gfx,
  sectorBanner = null,
  getLoop = null,
  settings = null,
  now = defaultNow,
}) {
  let active = false;
  let holdSector = 1;
  let holdStartMs = 0;
  let bannerShown = false;
  /** @type {Readonly<AdaptiveStagePolicy>} */
  let policy = DESKTOP_POLICY;

  const restoreLiveBudgets = () => {
    gfx?.setPhotoUploadBudget?.(policy.livePhotoBudget);
    gfx?.setBakedAoUploadBudget?.(policy.liveAoBudget);
  };

  function recordTerminalHold(startMs, endMs, sector, reason, extra = null) {
    if (!isWarmupTelemetryEnabled()) return;
    const holdMs = Math.max(0, Math.round(endMs - startMs));
    const meta = extra ? { sector, holdMs, reason, ...extra } : { sector, holdMs, reason };
    recordWarmupEvent('stageReadiness', startMs === endMs ? 'stageHold' : 'stageHoldEnd', startMs, endMs, meta);
    setWarmupReadiness('stageHold', {
      active: false,
      sector,
      holdMs,
      reason,
      ...(extra?.tier ? { tier: extra.tier } : {}),
    });
  }

  function cancelHold() {
    if (!active) return;
    const hadBanner = bannerShown;
    active = false;
    bannerShown = false;
    restoreLiveBudgets();
    if (hadBanner) sectorBanner?.hideStagingBanner?.();
    if (state?.fsm?.current === 'STAGE_INTRO') sectorBanner?.setTransitionVeil?.(0.85, DEFAULT_VEIL_BG);
    else sectorBanner?.setTransitionVeil?.(0, DEFAULT_VEIL_BG);
    if (state) state.stagingHold = false;
    if (isWarmupTelemetryEnabled()) {
      setWarmupReadiness('stageHold', { active: false, sector: holdSector, reason: 'cancelled' });
    }
  }

  function beginHold(level, { bypass = false } = {}) {
    cancelHold();
    const s = normalizeSector(level);
    if (bypass || state?.fixedVisualStep || state?.attractMode) {
      const t = now();
      recordTerminalHold(t, t, s, 'bypass');
      return false;
    }
    const snap = evaluateStageReadiness(gfx, s);
    if (snap.ready) {
      const t = now();
      recordTerminalHold(t, t, s, 'already_ready');
      return false;
    }
    policy = resolveAdaptiveStagePolicy({
      preset: settings?.preset,
      isMobile: gfx?.gpuProfile?.id === 'TBDR_MOBILE' || Boolean(gfx?.gpuProfile?.isMobile),
    });
    active = true;
    holdSector = s;
    holdStartMs = now();
    bannerShown = false;
    if (state) state.stagingHold = true;
    gfx?.setPhotoUploadBudget?.(policy.holdPhotoBudget);
    gfx?.setBakedAoUploadBudget?.(policy.holdAoBudget);
    sectorBanner?.setTransitionVeil?.(DEFAULT_VEIL_ALPHA, DEFAULT_VEIL_BG);
    if (isWarmupTelemetryEnabled()) {
      recordWarmupEvent('stageReadiness', 'stageHoldStart', holdStartMs, holdStartMs, {
        sector: holdSector,
        tier: policy.tier,
        checks: snap.checks,
      });
      setWarmupReadiness('stageHold', { active: true, sector: holdSector, tier: policy.tier });
    }
    return true;
  }

  function releaseHold(nowMs, snap) {
    const hadBanner = bannerShown;
    const startMs = holdStartMs;
    const sec = holdSector;
    const tier = policy.tier;
    const reason = snap.ready ? 'ready' : 'timeout';
    active = false;
    bannerShown = false;
    restoreLiveBudgets();
    if (snap.ready) gfx?.completeBakedAoBlends?.();
    if (hadBanner) sectorBanner?.hideStagingBanner?.();
    if (state?.fsm?.current === 'STAGE_INTRO') sectorBanner?.setTransitionVeil?.(0.85, DEFAULT_VEIL_BG);
    else sectorBanner?.setTransitionVeil?.(0, DEFAULT_VEIL_BG);
    if (state) state.stagingHold = false;
    getLoop?.()?.flushResumeClock?.();
    recordTerminalHold(startMs, nowMs, sec, reason, { tier, checks: snap.checks });
    return false;
  }

  function stepHold(nowMs = now()) {
    if (!active) return false;
    const elapsed = Math.max(0, nowMs - holdStartMs);
    const snap = evaluateStageReadiness(gfx, holdSector);
    if (elapsed >= policy.bannerDelayMs && !bannerShown) {
      sectorBanner?.showStagingBanner?.(holdSector, snap.progressPct);
      bannerShown = true;
    } else if (bannerShown) {
      sectorBanner?.updateStagingProgress?.(snap.progressPct);
    }
    if (snap.ready || elapsed >= policy.maxHoldMs) return releaseHold(nowMs, snap);
    if (!bannerShown) sectorBanner?.setTransitionVeil?.(DEFAULT_VEIL_ALPHA, DEFAULT_VEIL_BG);
    return true;
  }

  return {
    beginHold,
    stepHold,
    cancelHold,
    isHolding: () => active,
  };
}
