// @ts-check
export const FRAME_BUCKET_EDGES_MS = Object.freeze([8.5, 11.5, 14.5, 17.5, 20.5, 25, 34, 50, 80, 120, 200]);
export const FRAME_BUCKET_COUNT = FRAME_BUCKET_EDGES_MS.length + 1;

const BUCKET_LO_MS = Object.freeze([4, ...FRAME_BUCKET_EDGES_MS]);
const BUCKET_HI_MS = Object.freeze([...FRAME_BUCKET_EDGES_MS, 300]);
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const dtToFps = (ms) => (ms > 0.5 ? r1(1000 / ms) : 0);
const isValidMs = (v) => v >= 0 && v < 5000;

export function bucketIndexForMs(dtMs) {
  for (let i = 0; i < FRAME_BUCKET_EDGES_MS.length; i++) if (dtMs <= FRAME_BUCKET_EDGES_MS[i]) return i;
  return FRAME_BUCKET_EDGES_MS.length;
}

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
    if (!(dtMs > 0) || dtMs > 5000) return;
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
