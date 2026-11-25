/**
 * Zero-allocation fixed-bucket frame-time & CPU/GPU/draw-call accumulator for session telemetry.
 * Pure foundational module (zero DOM, zero Three.js) safe to import across core, app, and tests.
 */

export const FRAME_BUCKET_EDGES_MS = Object.freeze([8.5, 11.5, 14.5, 17.5, 20.5, 25, 34, 50, 80, 120, 200]);
export const FRAME_BUCKET_COUNT = FRAME_BUCKET_EDGES_MS.length + 1;

const BUCKET_LO_MS = Object.freeze([4, ...FRAME_BUCKET_EDGES_MS]);
const BUCKET_HI_MS = Object.freeze([...FRAME_BUCKET_EDGES_MS, 300]);

function round1(v) {
  return Math.round(v * 10) / 10;
}

function round2(v) {
  return Math.round(v * 100) / 100;
}

/** Resolves the bucket index [0..FRAME_BUCKET_COUNT-1] for a frame delta in milliseconds. */
export function bucketIndexForMs(dtMs) {
  for (let i = 0; i < FRAME_BUCKET_EDGES_MS.length; i++) {
    if (dtMs <= FRAME_BUCKET_EDGES_MS[i]) return i;
  }
  return FRAME_BUCKET_EDGES_MS.length;
}

/**
 * Estimates quantile `q` (in [0, 1]) in milliseconds via linear interpolation inside the target bucket.
 * For 1% Low FPS, pass `q = 0.99` (99th percentile frame time); for median pass `q = 0.5`.
 */
export function percentileFromBuckets(buckets, totalFrames, q) {
  if (!totalFrames || totalFrames <= 0) return 0;
  const target = Math.max(0, Math.min(1, q)) * totalFrames;
  let cum = 0;
  for (let i = 0; i < FRAME_BUCKET_COUNT; i++) {
    const count = buckets[i] || 0;
    if (cum + count >= target && count > 0) {
      const frac = Math.max(0, Math.min(1, (target - cum) / count));
      return BUCKET_LO_MS[i] + frac * (BUCKET_HI_MS[i] - BUCKET_LO_MS[i]);
    }
    cum += count;
  }
  return BUCKET_HI_MS[FRAME_BUCKET_COUNT - 1];
}

function dtToFps(ms) {
  return ms > 0.5 ? round1(1000 / ms) : 0;
}

function isValidMs(v) {
  return v >= 0 && v < 5000;
}

function isValidGpuMs(v) {
  return v !== null && Number.isFinite(v) && isValidMs(v);
}

/** Creates a zero-allocation per-frame telemetry accumulator backed by a Uint32Array histogram. */
export function createPerfAccumulator() {
  const buckets = new Uint32Array(FRAME_BUCKET_COUNT);
  let frames = 0;
  let sumDtMs = 0;
  let maxDtMs = 0;
  let spikes50ms = 0;
  let spikes100ms = 0;
  let sumSimMs = 0;
  let maxSimMs = 0;
  let sumPrepMs = 0;
  let sumSubMs = 0;
  let gpuSamples = 0;
  let sumGpuMs = 0;
  let maxGpuMs = 0;
  let sumDrawCalls = 0;
  let sumTriangles = 0;

  function recordFrame(dtMs, simMs = 0, prepMs = 0, subMs = 0, gpuTotalMs = null, drawCalls = 0, triangles = 0) {
    if (!(dtMs > 0) || dtMs > 5000) return;
    buckets[bucketIndexForMs(dtMs)]++;
    frames++;
    sumDtMs += dtMs;
    if (dtMs > maxDtMs) maxDtMs = dtMs;
    if (dtMs >= 50) spikes50ms++;
    if (dtMs >= 100) spikes100ms++;

    if (isValidMs(simMs)) {
      sumSimMs += simMs;
      if (simMs > maxSimMs) maxSimMs = simMs;
    }
    if (isValidMs(prepMs)) sumPrepMs += prepMs;
    if (isValidMs(subMs)) sumSubMs += subMs;

    if (isValidGpuMs(gpuTotalMs)) {
      gpuSamples++;
      sumGpuMs += gpuTotalMs;
      if (gpuTotalMs > maxGpuMs) maxGpuMs = gpuTotalMs;
    }
    if (drawCalls > 0) sumDrawCalls += drawCalls;
    if (triangles > 0) sumTriangles += triangles;
  }

  function reset() {
    buckets.fill(0);
    frames = 0;
    sumDtMs = 0;
    maxDtMs = 0;
    spikes50ms = 0;
    spikes100ms = 0;
    sumSimMs = 0;
    maxSimMs = 0;
    sumPrepMs = 0;
    sumSubMs = 0;
    gpuSamples = 0;
    sumGpuMs = 0;
    maxGpuMs = 0;
    sumDrawCalls = 0;
    sumTriangles = 0;
  }

  function summarize() {
    if (frames === 0) {
      return {
        frames: 0,
        fpsAvg: 0,
        fpsMedian: 0,
        fpsLow1: 0,
        fpsLow01: 0,
        avgDtMs: 0,
        maxDtMs: 0,
        spikes50ms: 0,
        spikes100ms: 0,
        cpuSimAvgMs: 0,
        cpuSimMaxMs: 0,
        cpuPrepAvgMs: 0,
        cpuSubAvgMs: 0,
        gpuAvgMs: null,
        gpuMaxMs: null,
        drawCallsAvg: 0,
        trianglesAvg: 0,
        buckets: Array.from(buckets),
      };
    }
    const avgDt = sumDtMs / frames;
    const p50 = percentileFromBuckets(buckets, frames, 0.5);
    const p99 = percentileFromBuckets(buckets, frames, 0.99);
    const p999 = percentileFromBuckets(buckets, frames, 0.999);
    return {
      frames,
      fpsAvg: dtToFps(avgDt),
      fpsMedian: dtToFps(p50),
      fpsLow1: dtToFps(p99),
      fpsLow01: dtToFps(p999),
      avgDtMs: round2(avgDt),
      maxDtMs: round1(maxDtMs),
      spikes50ms,
      spikes100ms,
      cpuSimAvgMs: round2(sumSimMs / frames),
      cpuSimMaxMs: round2(maxSimMs),
      cpuPrepAvgMs: round2(sumPrepMs / frames),
      cpuSubAvgMs: round2(sumSubMs / frames),
      gpuAvgMs: gpuSamples > 0 ? round2(sumGpuMs / gpuSamples) : null,
      gpuMaxMs: gpuSamples > 0 ? round2(maxGpuMs) : null,
      drawCallsAvg: round1(sumDrawCalls / frames),
      trianglesAvg: Math.round(sumTriangles / frames),
      buckets: Array.from(buckets),
    };
  }

  return {
    recordFrame,
    reset,
    summarize,
    getFrames: () => frames,
  };
}

/** Extracts compact numeric boot milestones from `bootSplash.marks`. */
export function summarizeBootMetrics(marks) {
  if (!marks || typeof marks !== 'object') return null;
  const num = (k) => (typeof marks[k] === 'number' && Number.isFinite(marks[k]) ? round1(marks[k]) : null);
  const gfxStart = num('gfxStartMs');
  const gfxEnd = num('gfxEndMs');
  const worldStart = num('worldStartMs');
  const worldEnd = num('worldEndMs');
  return {
    gfxMs: gfxStart !== null && gfxEnd !== null ? round1(Math.max(0, gfxEnd - gfxStart)) : null,
    worldMs: worldStart !== null && worldEnd !== null ? round1(Math.max(0, worldEnd - worldStart)) : null,
    menuRevealedMs: num('menuRevealedMs'),
    wave2CompileEndMs: num('wave2CompileEndMs'),
  };
}
