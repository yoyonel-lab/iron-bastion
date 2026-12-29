// @ts-check
/**
 * Tiny zero-overhead static bridge for `schemaVersion: 2` Bishop 3D rail support.
 * Keeps `src/core/corridorSpline.js` (~26 KB) and `src/gameplay/v2RailRuntime.js` (~13 KB)
 * out of the S1-S3 static boot bundle while preserving strict DAG layer boundaries
 * (`src/core` never imports `src/gameplay`).
 * @module core/v2RailBridge
 */
import { CORRIDOR_BOUNDS } from './worldSpecs.js';

/** Canonical twist-free rail frame mode mandated by ADR-0024 §6.2. */
export const BISHOP_FRAME_MODE = 'bishop_parallel_transport';
/** Minimum branch telegraph lead distance (`>= 2.5 s` at `MAX_BOOST_SPEED = 126 u/s`). */
export const MIN_BRANCH_TELEGRAPH_LEAD_S = 315;
/** Canonical numeric level ID for the built-in `schemaVersion: 2` demo sector. */
export const V2_RAIL_DEMO_LEVEL_ID = 4;
/** Prototype-pollution-prone keys rejected for v2 branch identifiers. */
export const DANGEROUS_BRANCH_KEYS = (() => {
  const s = new Set(['__proto__', 'constructor', 'prototype']);
  const deny = () => {
    throw new TypeError('immutable');
  };
  for (const k of ['add', 'delete', 'clear']) Object.defineProperty(s, k, { value: deny });
  return Object.freeze(s);
})();

/** @type {Record<string, any> | null} */
let v2SplineCore = null;
/** @type {Record<string, any> | null} */
let v2RailRuntime = null;
/** @type {((levelId: number, curveId: string) => any) | null} */
let v2CurveLookup = null;

/**
 * Allocates a reusable mutable CorridorFrame for zero-GC evaluation.
 * @returns {import('./corridorSpline.js').CorridorFrame}
 */
export function createCorridorFrameOut() {
  return {
    s: 0,
    px: 0,
    py: 0,
    pz: 0,
    tx: 0,
    ty: 0,
    tz: -1,
    rx: 1,
    ry: 0,
    rz: 0,
    ux: 0,
    uy: 1,
    uz: 0,
    rollRad: 0,
    halfWidth: CORRIDOR_BOUNDS.boundX,
    minY: CORRIDOR_BOUNDS.minY,
    maxY: CORRIDOR_BOUNDS.maxY,
    speedMul: 1,
    floorY: 0,
    _hintIdx: 0,
  };
}

/**
 * Registers the lazily loaded `corridorSpline` core implementation.
 * @param {Record<string, any> | null} api
 * @returns {void}
 */
export function registerV2SplineCore(api) {
  v2SplineCore = api;
}

/**
 * Returns the registered `corridorSpline` core implementation, or `null` before lazy load.
 * @returns {Record<string, any> | null}
 */
export function getV2SplineCore() {
  return v2SplineCore;
}

/**
 * Registers the lazily loaded `v2RailRuntime` implementation.
 * @param {Record<string, any> | null} api
 * @returns {void}
 */
export function registerV2RailRuntime(api) {
  v2RailRuntime = api;
}

/**
 * Returns the registered `v2RailRuntime` implementation, or `null` before lazy load.
 * @returns {Record<string, any> | null}
 */
export function getV2RailRuntime() {
  return v2RailRuntime;
}

/**
 * Registers the compiled Bézier curve resolver used by `v2RailRuntime` without a cyclic import.
 * @param {((levelId: number, curveId: string) => any) | null} fn
 * @returns {void}
 */
export function registerV2CurveLookup(fn) {
  v2CurveLookup = fn;
}

/**
 * Returns the registered compiled Bézier curve resolver, or `null` if unset.
 * @returns {((levelId: number, curveId: string) => any) | null}
 */
export function getV2CurveLookup() {
  return v2CurveLookup;
}
