// @ts-check
/**
 * Dev-only Blender Studio Live-Sync hot-rebuild for `schemaVersion: 2` 3D Bishop rail runtime.
 * Imported exclusively by `src/app/studioLiveBridge.js` (stubbed noop in `scripts/build_prod.mjs`)
 * so `0 B` leaks into production `dist/`.
 * @module gameplay/studioV2RailHotRebuild
 */
import { clamp } from '../core/math.js';
import { evaluateCorridorSpline, resolveBranchGate } from '../core/corridorSpline.js';
import { copyCorridorFrame, createV2RailRuntime, getSegmentEndS, updateTelegraphState } from './v2RailRuntime.js';

function preserveHotRebuildProgress(prevRail, nextRail) {
  nextRail.telegraphedSegments = new Set(prevRail.telegraphedSegments);
  nextRail.reconvergedSegments = new Set(prevRail.reconvergedSegments);
  nextRail.branchChoices = Array.isArray(prevRail.branchChoices) ? [...prevRail.branchChoices] : [];
  nextRail.bossApproachTriggered = Boolean(prevRail.bossApproachTriggered);
  if (nextRail.activeSegmentId && nextRail.activeSegmentId === prevRail.activeSegmentId) {
    nextRail.segTimer = Number.isFinite(prevRail.segTimer) ? prevRail.segTimer : 0;
    nextRail.waveFired.set(prevRail.waveFired);
    nextRail.ringFired.set(prevRail.ringFired);
  }
}

function resolvePrevLocalV(state, kin, prevRail) {
  if (prevRail && Number.isFinite(prevRail.shipV)) return prevRail.shipV;
  const worldY = Number.isFinite(kin?.shipPos?.y) ? kin.shipPos.y : 6.5;
  const baseFloor = Number.isFinite(state?.plateauY) ? state.plateauY : 0;
  return worldY - baseFloor;
}

function syncHotRebuildShip(kin, nextRail, s, rawPrevV) {
  if (!kin?.shipPos) return;
  const { minY, maxY, halfWidth, floorY } = nextRail.frame;
  const v = clamp(Number.isFinite(rawPrevV) ? rawPrevV : 6.5, minY, maxY);
  const u = clamp(Number.isFinite(kin.shipPos.x) ? kin.shipPos.x : 0, -halfWidth, halfWidth);
  kin.shipPos.x = u;
  kin.shipPos.y = floorY + v;
  if (kin.shipPrevPos) {
    kin.shipPrevPos.x = u;
    kin.shipPrevPos.y = kin.shipPos.y;
  }
  nextRail.shipS = s;
  nextRail.shipU = u;
  nextRail.shipV = v;
  if (kin.shipLocal) {
    kin.shipLocal.s = s;
    kin.shipLocal.u = u;
    kin.shipLocal.v = v;
  }
}

/**
 * Rebuilds `state.v2Rail` in place after a live `level.patch` or `replace` without emitting
 * duplicate comms, preserving `worldScrollZ` (`s`), still-valid `activeBranchId`, and unconditionally
 * keeping `telegraphedSegments`, `reconvergedSegments`, `branchChoices`, and `bossApproachTriggered`
 * (unless `resetProgress` is set on seek). Per-segment pacing (`waveFired`, `ringFired`, `segTimer`)
 * is preserved when `activeSegmentId` is unchanged; re-segmenting the active segment intentionally
 * resets per-segment wave/ring pacing. Clears `state.v2Rail = null` when switching to a
 * `schemaVersion: 1` level.
 * @param {Record<string, any>} state
 * @param {Record<string, any>} kin
 * @param {Record<string, any> | null | undefined} lvlDef
 * @param {{ resetProgress?: boolean }} [opts]
 * @returns {boolean}
 */
export function hotRebuildV2RailRuntime(state, kin, lvlDef, { resetProgress = false } = {}) {
  if (!lvlDef || lvlDef.schemaVersion !== 2 || !lvlDef.compiledCorridorSpline) {
    state.v2Rail = null;
    return false;
  }
  const prevRail = state.v2Rail;
  const prevBranchId = prevRail?.activeBranchId ?? null;
  const rawPrevV = resolvePrevLocalV(state, kin, prevRail);
  const nextRail = /** @type {Record<string, any>} */ (createV2RailRuntime(lvlDef));
  const segs = nextRail.segments;
  const s = clamp(Number.isFinite(state.worldScrollZ) ? state.worldScrollZ : 0, 0, nextRail.spline.totalLength);
  state.worldScrollZ = state.prevWorldScrollZ = s;

  while (nextRail.segIndex < segs.length - 1 && s >= getSegmentEndS(segs[nextRail.segIndex])) {
    nextRail.segIndex++;
  }
  const cur = segs[nextRail.segIndex];
  nextRail.activeSegmentId = cur?.id || '';
  if (!resetProgress && prevRail && prevRail.levelId === lvlDef.id) preserveHotRebuildProgress(prevRail, nextRail);
  evaluateCorridorSpline(nextRail.spline, s, nextRail.frame, null);

  if (cur?.kind === 'branch_split' && s >= cur.startS && s < cur.reconvergeS) {
    const branchMap = nextRail.compiledBranches?.get(cur.id);
    const shipU = Number.isFinite(kin?.shipPos?.x) ? kin.shipPos.x : 0;
    const keepPrevBranch =
      !resetProgress && prevRail && prevRail.levelId === lvlDef.id && prevRail.activeBranchSegId === cur.id;
    const chosen =
      keepPrevBranch && prevBranchId && branchMap?.has(prevBranchId)
        ? prevBranchId
        : resolveBranchGate(cur, shipU, rawPrevV);
    nextRail.activeBranchId = chosen;
    nextRail.activeBranchSegId = cur.id;
    nextRail.activeBranchDelta = branchMap?.get(chosen) || null;
  }

  updateTelegraphState(nextRail, s, null, true);
  evaluateCorridorSpline(nextRail.spline, s, nextRail.frame, nextRail.activeBranchDelta);
  copyCorridorFrame(nextRail.prevFrame, nextRail.frame);
  nextRail._evalS = NaN;
  nextRail._evalBranch = null;
  nextRail.appliedFloorY = nextRail.frame.floorY;
  state.plateauY = state.prevPlateauY = nextRail.frame.floorY;
  syncHotRebuildShip(kin, nextRail, s, rawPrevV);
  state.v2Rail = nextRail;
  return true;
}
