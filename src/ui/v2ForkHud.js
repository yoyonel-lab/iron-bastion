// @ts-check
/**
 * Lazy Deep Flight HUD fork-guide controller for `schemaVersion: 2` reconvergent `branch_split` gates.
 * Strictly dynamic-imported (`0 B` in static S1–S3 boot graph) and zero-GC per frame.
 *
 * @module ui/v2ForkHud
 */
import { setCachedText, setCachedClass } from './domFast.js';

const _forkPair = [null, null];
const _fgKeys = [
  ['lt', 'la', 'lr', 'lf', 'lb', 'll'],
  ['rt', 'ra', 'rr', 'rf', 'rb', 'rl'],
];

const fmtBr = (s) =>
  String(s || '')
    .replace(/_/g, ' ')
    .trim()
    .toUpperCase();

/**
 * Formats a concise lane label for the Deep Flight `#hud-fork-guide` indicator.
 * @param {{ branchId?: string, label?: string } | null | undefined} gate Fork gate metadata.
 * @returns {string}
 */
export function formatForkLaneLabel(gate) {
  if (!gate) return '';
  const raw = String(gate.label || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!raw) return fmtBr(gate.branchId);
  const i = raw.indexOf('//');
  return (i >= 0 ? raw.slice(i + 2).trim() : raw).toUpperCase();
}

/**
 * Appends the active v2 branch tag onto the corridor sector header when traversing a fork branch.
 * Returns `baseTag` unchanged on `v1` sectors or trunk segments.
 * @param {string} baseTag Base sector phase tag.
 * @param {{ activeBranchId?: string | null } | null | undefined} rail Active v2 rail runtime.
 * @returns {string}
 */
export function formatV2ActTag(baseTag, rail) {
  const lbl = rail?.activeBranchId ? fmtBr(rail.activeBranchId) : '';
  return lbl ? `${baseTag} // ${lbl}` : baseTag;
}

function pickForkGates(gates) {
  let l = gates[0],
    r = l;
  for (let i = 1; i < gates.length; i++) {
    const g = gates[i],
      m = g.uRange[0] + g.uRange[1];
    if (m < l.uRange[0] + l.uRange[1]) l = g;
    if (m > r.uRange[0] + r.uRange[1]) r = g;
  }
  _forkPair[0] = l;
  _forkPair[1] = r;
  return _forkPair;
}

function findForkBranches(rail, sid) {
  const segs = rail.segments;
  if (!Array.isArray(segs)) return null;
  for (let i = 0; i < segs.length; i++) if (segs[i].id === sid) return segs[i].branches;
  return null;
}

/**
 * Creates a zero-GC Deep Flight fork-guide HUD updater sharing the parent `domCache`.
 * @param {{ elForkGuide?: HTMLElement | null, elForkLeft?: HTMLElement | null, elForkRight?: HTMLElement | null, elForkDist?: HTMLElement | null, domCache: Record<string, any> }} opts
 * @returns {{ update: (state: any) => void, formatTag: (baseTag: string, rail: any) => string }}
 */
export function createV2ForkHud({ elForkGuide, elForkLeft, elForkRight, elForkDist, domCache }) {
  const q = (id) => document.getElementById(id);
  const fg = elForkGuide || q('hud-fork-guide');
  const fL = elForkLeft || q('fork-left');
  const fR = elForkRight || q('fork-right');
  const fD = elForkDist || q('fork-dist');
  const setText = (el, k, v) => setCachedText(domCache, el, k, v);
  const setClass = (el, k, c, on) => setCachedClass(domCache, el, k, c, on);

  function syncForkLane(el, k, g, cMap, brs, aimed) {
    if (!el || !g) return;
    const bid = g.branchId;
    const m = cMap?.get?.(bid) || (brs && Object.hasOwn(brs, bid) ? brs[bid] : null);
    const rew = (m?.rewardBonus || 0) > 0;
    if (domCache[k[4]] !== bid || domCache[k[5]] !== g.label) {
      domCache[k[4]] = bid;
      domCache[k[5]] = g.label;
      setText(el, k[0], formatForkLaneLabel(g));
    }
    setClass(el, k[1], 'is-aimed', bid === aimed);
    setClass(el, k[2], 'is-reward', rew);
    setClass(el, k[3], 'is-fast', !rew && (m?.speedMul || 1) > 1.05);
  }

  function update(state) {
    const rail = state.v2Rail;
    const gates = rail && state.fsm.activePhase === 1 && rail.telegraphActive ? rail.telegraphGates : null;
    const show = Boolean(gates?.length);
    setClass(fg, 'fgH', 'is-hidden', !show);
    if (!show) return;
    const pair = pickForkGates(gates);
    const distM = Math.max(10, Math.ceil((rail.telegraphDistS || 0) / 10) * 10);
    if (domCache.fgDistM !== distM) {
      domCache.fgDistM = distM;
      setText(fD, 'fgD', `${distM}M`);
    }
    const sid = rail.telegraphSegmentId;
    const brs = findForkBranches(rail, sid);
    const cMap = rail.compiledBranches?.get?.(sid);
    const aimed = rail.telegraphAimedBranchId || '';
    syncForkLane(fL, _fgKeys[0], pair[0], cMap, brs, aimed);
    syncForkLane(fR, _fgKeys[1], pair[1], cMap, brs, aimed);
  }

  return { update, formatTag: formatV2ActTag };
}
