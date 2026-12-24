// @ts-check
/**
 * Inclusive upper bounds (ms) defining the 12 frame-duration histogram buckets.
 * Bucket `0` covers `[4, 8.5]` ms (120+ Hz), buckets `1..10` cover `<= 200` ms, and bucket `11` captures `> 200` ms stalls up to `300` ms.
 */
export const FRAME_BUCKET_EDGES_MS = Object.freeze([8.5, 11.5, 14.5, 17.5, 20.5, 25, 34, 50, 80, 120, 200]);

/**
 * Total histogram bucket count (`FRAME_BUCKET_EDGES_MS.length + 1` = `12`).
 */
export const FRAME_BUCKET_COUNT = FRAME_BUCKET_EDGES_MS.length + 1;

const MAX_FRAME_DT_MS = 5000;
const BUCKET_LO_MS = Object.freeze([4, ...FRAME_BUCKET_EDGES_MS]);
const BUCKET_HI_MS = Object.freeze([...FRAME_BUCKET_EDGES_MS, 300]);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const dtToFps = (ms) => (ms > 0.5 ? r1(1000 / ms) : 0);
const isValidMs = (v) => v >= 0 && v <= MAX_FRAME_DT_MS;

/**
 * Maps a frame delta time in milliseconds to its 0-based histogram bucket index in `[0, FRAME_BUCKET_COUNT - 1]`.
 * @param {number} dtMs Frame delta time in milliseconds.
 * @returns {number}
 */
export function bucketIndexForMs(dtMs) {
  for (let i = 0; i < FRAME_BUCKET_EDGES_MS.length; i++) if (dtMs <= FRAME_BUCKET_EDGES_MS[i]) return i;
  return FRAME_BUCKET_EDGES_MS.length;
}

/**
 * Estimates the `q`-th quantile frame duration (ms) from histogram counts using uniform linear interpolation
 * within the matching bucket's `[BUCKET_LO_MS[i], BUCKET_HI_MS[i]]` bounds (`[4, 300]` ms).
 * @param {ArrayLike<number>} buckets Per-bucket frame counts of length {@link FRAME_BUCKET_COUNT}.
 * @param {number} totalFrames Total recorded frame count.
 * @param {number} q Target quantile in `[0, 1]` (e.g. `0.5` for median, `0.99` for 1% low).
 * @returns {number}
 */
export function percentileFromBuckets(buckets, totalFrames, q) {
  if (!totalFrames || totalFrames <= 0) return 0;
  const target = Math.max(0, Math.min(1, q)) * totalFrames;
  for (let i = 0, cum = 0; i < FRAME_BUCKET_COUNT; i++) {
    const c = buckets[i] || 0;
    if (cum + c >= target && c > 0)
      return BUCKET_LO_MS[i] + Math.max(0, Math.min(1, (target - cum) / c)) * (BUCKET_HI_MS[i] - BUCKET_LO_MS[i]);
    cum += c;
  }
  return BUCKET_HI_MS[FRAME_BUCKET_COUNT - 1];
}

/**
 * @typedef {Object} PerfSummary
 * @property {number} frames Total accepted frames (`0 < dtMs <= 5000`).
 * @property {number} fpsAvg Mean FPS derived from `avgDtMs` (rounded to 0.1).
 * @property {number} fpsMedian Median FPS derived from the `q = 0.5` histogram bucket.
 * @property {number} fpsLow1 1% low FPS derived from the `q = 0.99` histogram bucket.
 * @property {number} fpsLow01 0.1% low FPS derived from the `q = 0.999` histogram bucket.
 * @property {number} avgDtMs Mean frame duration in ms (rounded to 0.01).
 * @property {number} maxDtMs Maximum observed frame duration in ms (rounded to 0.1).
 * @property {number} spikes50ms Count of frames with `dtMs >= 50` ms.
 * @property {number} spikes100ms Count of frames with `dtMs >= 100` ms.
 * @property {number} cpuSimAvgMs Mean simulation CPU time per frame in ms.
 * @property {number} cpuSimMaxMs Peak simulation CPU time in ms.
 * @property {number} cpuPrepAvgMs Mean render-preparation CPU time per frame in ms.
 * @property {number} cpuSubAvgMs Mean driver-submission CPU time per frame in ms.
 * @property {number | null} gpuAvgMs Mean GPU timer query duration in ms, or `null` if no GPU samples were recorded.
 * @property {number | null} gpuMaxMs Peak GPU timer query duration in ms, or `null` if no GPU samples were recorded.
 * @property {number} drawCallsAvg Mean WebGL draw calls per frame (rounded to 0.1).
 * @property {number} trianglesAvg Mean rendered triangles per frame (rounded integer).
 * @property {number[]} buckets Copy of the 12-bin frame-time histogram counts.
 */

/**
 * @typedef {Object} PerfAccumulator
 * @property {(dtMs: number, simMs?: number, prepMs?: number, subMs?: number, gpuTotalMs?: number | null, drawCalls?: number, triangles?: number) => void} recordFrame Records one frame's timings and draw stats (ignores `dtMs <= 0` or `> 5000`).
 * @property {() => void} reset Zeroes all histogram bins and running counters in place.
 * @property {() => PerfSummary} summarize Computes FPS percentiles and CPU/GPU/draw averages.
 * @property {() => number} getFrames Returns the total number of recorded frames.
 */

/**
 * Creates a zero-allocation frame-timing histogram and CPU/GPU telemetry accumulator.
 * @returns {PerfAccumulator}
 */
export function createPerfAccumulator() {
  const buckets = new Uint32Array(FRAME_BUCKET_COUNT);
  const s = {
    frames: 0,
    sumDtMs: 0,
    maxDtMs: 0,
    spikes50ms: 0,
    spikes100ms: 0,
    sumSimMs: 0,
    maxSimMs: 0,
    sumPrepMs: 0,
    sumSubMs: 0,
    gpuSamples: 0,
    sumGpuMs: 0,
    maxGpuMs: 0,
    sumDrawCalls: 0,
    sumTriangles: 0,
  };

  function recordFrame(dtMs, simMs = 0, prepMs = 0, subMs = 0, gpuTotalMs = null, drawCalls = 0, triangles = 0) {
    if (!(dtMs > 0) || dtMs > MAX_FRAME_DT_MS) return;
    buckets[bucketIndexForMs(dtMs)]++;
    s.frames++;
    s.sumDtMs += dtMs;
    if (dtMs > s.maxDtMs) s.maxDtMs = dtMs;
    if (dtMs >= 50) s.spikes50ms++;
    if (dtMs >= 100) s.spikes100ms++;
    if (isValidMs(simMs)) {
      s.sumSimMs += simMs;
      if (simMs > s.maxSimMs) s.maxSimMs = simMs;
    }
    if (isValidMs(prepMs)) s.sumPrepMs += prepMs;
    if (isValidMs(subMs)) s.sumSubMs += subMs;
    if (gpuTotalMs !== null && Number.isFinite(gpuTotalMs) && isValidMs(gpuTotalMs)) {
      s.gpuSamples++;
      s.sumGpuMs += gpuTotalMs;
      if (gpuTotalMs > s.maxGpuMs) s.maxGpuMs = gpuTotalMs;
    }
    if (drawCalls > 0) s.sumDrawCalls += drawCalls;
    if (triangles > 0) s.sumTriangles += triangles;
  }

  function summarize() {
    const f = s.frames;
    const avgDt = f ? s.sumDtMs / f : 0;
    return {
      frames: f,
      fpsAvg: f ? dtToFps(avgDt) : 0,
      fpsMedian: f ? dtToFps(percentileFromBuckets(buckets, f, 0.5)) : 0,
      fpsLow1: f ? dtToFps(percentileFromBuckets(buckets, f, 0.99)) : 0,
      fpsLow01: f ? dtToFps(percentileFromBuckets(buckets, f, 0.999)) : 0,
      avgDtMs: f ? r2(avgDt) : 0,
      maxDtMs: f ? r1(s.maxDtMs) : 0,
      spikes50ms: s.spikes50ms,
      spikes100ms: s.spikes100ms,
      cpuSimAvgMs: f ? r2(s.sumSimMs / f) : 0,
      cpuSimMaxMs: f ? r2(s.maxSimMs) : 0,
      cpuPrepAvgMs: f ? r2(s.sumPrepMs / f) : 0,
      cpuSubAvgMs: f ? r2(s.sumSubMs / f) : 0,
      gpuAvgMs: s.gpuSamples > 0 ? r2(s.sumGpuMs / s.gpuSamples) : null,
      gpuMaxMs: s.gpuSamples > 0 ? r2(s.maxGpuMs) : null,
      drawCallsAvg: f ? r1(s.sumDrawCalls / f) : 0,
      trianglesAvg: f ? Math.round(s.sumTriangles / f) : 0,
      buckets: Array.from(buckets),
    };
  }

  return {
    recordFrame,
    reset: () => {
      buckets.fill(0);
      for (const k of Object.keys(s)) s[k] = 0;
    },
    summarize,
    getFrames: () => s.frames,
  };
}

/**
 * Extracts key startup phase durations and milestone timestamps (rounded to `0.1` ms) from boot performance marks.
 * Returns `null` when `marks` is missing or not an object.
 * @param {Record<string, unknown> | null | undefined} marks Raw boot timing map (`gfxStartMs`, `gfxEndMs`, `worldStartMs`, `worldEndMs`, `menuRevealedMs`, `wave2CompileEndMs`).
 * @returns {{ gfxMs: number | null, worldMs: number | null, menuRevealedMs: number | null, wave2CompileEndMs: number | null, firstPlayClickMs?: number | null } | null}
 */
export function summarizeBootMetrics(marks) {
  if (!marks || typeof marks !== 'object') return null;
  const num = (k) => (typeof marks[k] === 'number' && Number.isFinite(marks[k]) ? r1(marks[k]) : null);
  const diff = (a, b) => {
    const va = num(a),
      vb = num(b);
    return va !== null && vb !== null ? r1(Math.max(0, vb - va)) : null;
  };
  return {
    gfxMs: diff('gfxStartMs', 'gfxEndMs'),
    worldMs: diff('worldStartMs', 'worldEndMs'),
    menuRevealedMs: num('menuRevealedMs'),
    wave2CompileEndMs: num('wave2CompileEndMs'),
  };
}
