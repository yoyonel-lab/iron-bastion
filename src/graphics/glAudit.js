// @ts-check

const HISTORY_LEN = 60;

/** @type {ReadonlyArray<readonly [string, number, boolean]>} */
const GL_METHOD_SPECS = Object.freeze([
  // category: 0=useProgram, 1=bindTexture, 2=bindVertexArray, 3=uniform, 4=draw
  ['useProgram', 0, false],
  ['bindTexture', 1, false],
  ['bindVertexArray', 2, false],
  ['drawElements', 4, false],
  ['drawElementsInstanced', 4, false],
  ['drawArrays', 4, false],
  ['drawArraysInstanced', 4, false],
  ['drawRangeElements', 4, false],
  ['uniform1f', 3, false],
  ['uniform2f', 3, false],
  ['uniform3f', 3, false],
  ['uniform4f', 3, false],
  ['uniform1i', 3, false],
  ['uniform2i', 3, false],
  ['uniform3i', 3, false],
  ['uniform4i', 3, false],
  ['uniform1ui', 3, false],
  ['uniform2ui', 3, false],
  ['uniform3ui', 3, false],
  ['uniform4ui', 3, false],
  ['uniform1fv', 3, false],
  ['uniform2fv', 3, false],
  ['uniform3fv', 3, false],
  ['uniform4fv', 3, false],
  ['uniform1iv', 3, false],
  ['uniform2iv', 3, false],
  ['uniform3iv', 3, false],
  ['uniform4iv', 3, false],
  ['uniform1uiv', 3, false],
  ['uniform2uiv', 3, false],
  ['uniform3uiv', 3, false],
  ['uniform4uiv', 3, false],
  ['uniformMatrix2fv', 3, true],
  ['uniformMatrix3fv', 3, true],
  ['uniformMatrix4fv', 3, true],
  ['uniformMatrix2x3fv', 3, true],
  ['uniformMatrix3x2fv', 3, true],
  ['uniformMatrix2x4fv', 3, true],
  ['uniformMatrix4x2fv', 3, true],
  ['uniformMatrix3x4fv', 3, true],
  ['uniformMatrix4x3fv', 3, true],
]);

function readSearchParam(paramName, search) {
  const raw = search ?? globalThis.window?.location?.search ?? '';
  if (!raw) return null;
  try {
    return new URLSearchParams(raw).get(paramName);
  } catch {
    return null;
  }
}

/**
 * Returns `true` when the WebGL2 call/uniform audit probe is explicitly enabled via `opts.enabled`
 * or `?glAudit=1` query parameter. Disabled by default so production incurs zero wrapper overhead.
 * @param {{ enabled?: boolean, search?: string }} [opts]
 * @returns {boolean}
 */
export function isGlAuditEnabled(opts) {
  if (opts?.enabled === false) return false;
  if (opts?.enabled === true) return true;
  return readSearchParam('glAudit', opts?.search) === '1';
}

function summarizeUint32(buf, count, scratch) {
  if (count <= 0) return { avg: 0, p95: 0 };
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const v = buf[i];
    scratch[i] = v;
    sum += v;
  }
  const view = scratch.subarray(0, count);
  view.sort();
  const p95Idx = Math.min(count - 1, Math.floor(count * 0.95));
  return { avg: Number((sum / count).toFixed(2)), p95: view[p95Idx] };
}

function summarizeFloat64(buf, count, scratch) {
  if (count <= 0) return { avg: 0, p95: 0 };
  let sum = 0;
  for (let i = 0; i < count; i++) {
    const v = buf[i];
    scratch[i] = v;
    sum += v;
  }
  const view = scratch.subarray(0, count);
  view.sort();
  const p95Idx = Math.min(count - 1, Math.floor(count * 0.95));
  return {
    avg: Number((sum / count).toFixed(4)),
    p95: Number(view[p95Idx].toFixed(4)),
  };
}

function buildMethodBreakdown(counts) {
  /** @type {Record<string, number>} */
  const out = {};
  for (let i = 0; i < GL_METHOD_SPECS.length; i++) {
    const v = counts[i];
    if (v > 0) out[GL_METHOD_SPECS[i][0]] = v;
  }
  return out;
}

/**
 * @typedef {Object} GlAuditSnapshotMetrics
 * @property {number} useProgram
 * @property {number} bindTexture
 * @property {number} bindVertexArray
 * @property {number} uniform
 * @property {number} uniformMatrix
 * @property {number} uniformScalar
 * @property {number} draw
 * @property {number} uniformMs - Measured uniform upload CPU time in ms (when `timeUniforms` is enabled).
 * @property {number} frameCpuMs - Total `beginFrame..endFrame` CPU duration in ms.
 */

/**
 * Create a per-frame WebGL2 call & uniform audit probe attached to a single `gl` instance.
 * Returns `null` (pure no-op, zero wrapper, zero prod overhead) unless `?glAudit=1` or `{ enabled: true }`.
 * Hot-loop counters use pre-allocated typed arrays and scalar counters (zero per-frame heap allocations).
 * @param {any} gl
 * @param {{ enabled?: boolean, search?: string, timeUniforms?: boolean, now?: () => number }} [opts]
 * @returns {{
 *   beginFrame: () => void,
 *   endFrame: () => void,
 *   getSnapshot: () => {
 *     enabled: boolean,
 *     active: boolean,
 *     timeUniforms: boolean,
 *     windowSize: number,
 *     samples: number,
 *     totalFrames: number,
 *     last: GlAuditSnapshotMetrics,
 *     avg: GlAuditSnapshotMetrics,
 *     p95: GlAuditSnapshotMetrics,
 *     lastByMethod: Record<string, number>,
 *   },
 *   setTimeUniforms: (enabled: boolean) => boolean,
 *   dispose: () => void,
 * } | null}
 */
export function createGlAuditController(gl, opts = undefined) {
  if (!isGlAuditEnabled(opts) || !gl || typeof gl !== 'object') return null;

  const now = typeof opts?.now === 'function' ? opts.now : () => performance.now();
  let timeUniforms = Boolean(opts?.timeUniforms) || readSearchParam('glAuditTiming', opts?.search) === '1';
  let disposed = false;
  let inFrame = false;
  let frameStartMs = 0;
  let histIdx = 0;
  let sampleCount = 0;
  let totalFrames = 0;

  // Current-frame scalar counters (zero heap allocations in hot loops)
  let curUseProgram = 0;
  let curBindTexture = 0;
  let curBindVertexArray = 0;
  let curUniform = 0;
  let curUniformMatrix = 0;
  let curUniformScalar = 0;
  let curDraw = 0;
  let curUniformMs = 0;

  // Last completed frame counters
  let lastUseProgram = 0;
  let lastBindTexture = 0;
  let lastBindVertexArray = 0;
  let lastUniform = 0;
  let lastUniformMatrix = 0;
  let lastUniformScalar = 0;
  let lastDraw = 0;
  let lastUniformMs = 0;
  let lastFrameMs = 0;

  const curCounts = new Uint32Array(GL_METHOD_SPECS.length);
  const lastCounts = new Uint32Array(GL_METHOD_SPECS.length);
  const histUseProgram = new Uint32Array(HISTORY_LEN);
  const histBindTexture = new Uint32Array(HISTORY_LEN);
  const histBindVertexArray = new Uint32Array(HISTORY_LEN);
  const histUniform = new Uint32Array(HISTORY_LEN);
  const histUniformMatrix = new Uint32Array(HISTORY_LEN);
  const histUniformScalar = new Uint32Array(HISTORY_LEN);
  const histDraw = new Uint32Array(HISTORY_LEN);
  const histUniformMs = new Float64Array(HISTORY_LEN);
  const histFrameMs = new Float64Array(HISTORY_LEN);
  const scratchU32 = new Uint32Array(HISTORY_LEN);
  const scratchF64 = new Float64Array(HISTORY_LEN);

  /** @type {Array<{ name: string, hadOwn: boolean, ownDesc: PropertyDescriptor | undefined }>} */
  const wrapped = [];

  function countCall(idx, cat, isMatrix) {
    curCounts[idx]++;
    if (cat === 3) {
      curUniform++;
      if (isMatrix) curUniformMatrix++;
      else curUniformScalar++;
    } else if (cat === 4) curDraw++;
    else if (cat === 0) curUseProgram++;
    else if (cat === 1) curBindTexture++;
    else if (cat === 2) curBindVertexArray++;
  }

  for (let idx = 0; idx < GL_METHOD_SPECS.length; idx++) {
    const [name, cat, isMatrix] = GL_METHOD_SPECS[idx];
    const orig = gl[name];
    if (typeof orig !== 'function') continue;
    const hadOwn = Object.prototype.hasOwnProperty.call(gl, name);
    const ownDesc = hadOwn ? Object.getOwnPropertyDescriptor(gl, name) : undefined;
    wrapped.push({ name, hadOwn, ownDesc });
    gl[name] = function glAuditWrapper() {
      countCall(idx, cat, isMatrix);
      if (cat === 3 && timeUniforms) {
        const t0 = now();
        const res = orig.apply(this, arguments);
        curUniformMs += now() - t0;
        return res;
      }
      return orig.apply(this, arguments);
    };
  }

  function beginFrame() {
    if (disposed) return;
    curUseProgram = 0;
    curBindTexture = 0;
    curBindVertexArray = 0;
    curUniform = 0;
    curUniformMatrix = 0;
    curUniformScalar = 0;
    curDraw = 0;
    curUniformMs = 0;
    curCounts.fill(0);
    frameStartMs = now();
    inFrame = true;
  }

  function endFrame() {
    if (disposed || !inFrame) return;
    inFrame = false;
    const frameMs = Math.max(0, now() - frameStartMs);

    lastUseProgram = curUseProgram;
    lastBindTexture = curBindTexture;
    lastBindVertexArray = curBindVertexArray;
    lastUniform = curUniform;
    lastUniformMatrix = curUniformMatrix;
    lastUniformScalar = curUniformScalar;
    lastDraw = curDraw;
    lastUniformMs = curUniformMs;
    lastFrameMs = frameMs;
    lastCounts.set(curCounts);

    histUseProgram[histIdx] = curUseProgram;
    histBindTexture[histIdx] = curBindTexture;
    histBindVertexArray[histIdx] = curBindVertexArray;
    histUniform[histIdx] = curUniform;
    histUniformMatrix[histIdx] = curUniformMatrix;
    histUniformScalar[histIdx] = curUniformScalar;
    histDraw[histIdx] = curDraw;
    histUniformMs[histIdx] = curUniformMs;
    histFrameMs[histIdx] = frameMs;

    histIdx = (histIdx + 1) % HISTORY_LEN;
    if (sampleCount < HISTORY_LEN) sampleCount++;
    totalFrames++;
  }

  function getSnapshot() {
    const up = summarizeUint32(histUseProgram, sampleCount, scratchU32);
    const bt = summarizeUint32(histBindTexture, sampleCount, scratchU32);
    const bv = summarizeUint32(histBindVertexArray, sampleCount, scratchU32);
    const un = summarizeUint32(histUniform, sampleCount, scratchU32);
    const um = summarizeUint32(histUniformMatrix, sampleCount, scratchU32);
    const us = summarizeUint32(histUniformScalar, sampleCount, scratchU32);
    const dr = summarizeUint32(histDraw, sampleCount, scratchU32);
    const ums = summarizeFloat64(histUniformMs, sampleCount, scratchF64);
    const fms = summarizeFloat64(histFrameMs, sampleCount, scratchF64);

    return {
      enabled: true,
      active: !disposed,
      timeUniforms,
      windowSize: HISTORY_LEN,
      samples: sampleCount,
      totalFrames,
      last: {
        useProgram: lastUseProgram,
        bindTexture: lastBindTexture,
        bindVertexArray: lastBindVertexArray,
        uniform: lastUniform,
        uniformMatrix: lastUniformMatrix,
        uniformScalar: lastUniformScalar,
        draw: lastDraw,
        uniformMs: Number(lastUniformMs.toFixed(4)),
        frameCpuMs: Number(lastFrameMs.toFixed(4)),
      },
      avg: {
        useProgram: up.avg,
        bindTexture: bt.avg,
        bindVertexArray: bv.avg,
        uniform: un.avg,
        uniformMatrix: um.avg,
        uniformScalar: us.avg,
        draw: dr.avg,
        uniformMs: ums.avg,
        frameCpuMs: fms.avg,
      },
      p95: {
        useProgram: up.p95,
        bindTexture: bt.p95,
        bindVertexArray: bv.p95,
        uniform: un.p95,
        uniformMatrix: um.p95,
        uniformScalar: us.p95,
        draw: dr.p95,
        uniformMs: ums.p95,
        frameCpuMs: fms.p95,
      },
      lastByMethod: buildMethodBreakdown(lastCounts),
    };
  }

  function setTimeUniforms(enabled) {
    timeUniforms = Boolean(enabled);
    return timeUniforms;
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    inFrame = false;
    for (let i = 0; i < wrapped.length; i++) {
      const rec = wrapped[i];
      if (rec.hadOwn && rec.ownDesc) Object.defineProperty(gl, rec.name, rec.ownDesc);
      else delete gl[rec.name];
    }
    wrapped.length = 0;
  }

  return {
    beginFrame,
    endFrame,
    getSnapshot,
    setTimeUniforms,
    dispose,
  };
}
