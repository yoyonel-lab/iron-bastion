// @ts-check
/** Minimum interval between expensive full VRAM/shader audits (ms). */
const VRAM_AUDIT_INTERVAL_MS = 1000;
/** Kilobytes per mebibyte conversion divisor. */
const KIB_PER_MIB = 1024;
/** Triangle count threshold for compact `kt` suffix formatting. */
const TRIANGLES_KILO_THRESHOLD = 1000;
/** Hertz per kilohertz divisor for audio sample rate display. */
const HZ_PER_KHZ = 1000;

/** Nominal 60 Hz frame budget (ms). */
const FRAME_BUDGET_60HZ_MS = 16.67;
const NO_TIMER = 'N/A (no timer ext)';
const EMPTY_GPU = {};
const TAPS = ['1-tap', '4-tap', '8-tap'];
const f1 = (v) => v.toFixed(1);
const f2 = (v) => v.toFixed(2);
const fin = Number.isFinite;
const fin0 = (v) => (fin(v) ? v : 0);
const fmtMs = (v) => `${f2(fin0(v))} ms`;
const fmtGpu = (v) => (fin(v) ? fmtMs(v) : NO_TIMER);
const fmtRefl = (r, s) => {
  const w = r?.planarActive
    ? `${r.lastDrawCalls || 0} DC / ${fmtMs(r.lastPassMs || 0)} · ${r.width}x${r.height}${r.interval > 1 ? ' 1/2' : ''}`
    : 'OFF';
  return `${w}${s?.active ? ` · Ship ${s.size}px${s.interval > 1 ? ' 1/2' : ''}` : ''}`;
};

function sampleFrameBudgets(snap, g, cpuTot, workMs) {
  const { offscreen: o, scene: sc, bloom: bl, grade: gr } = g;
  snap.cpuWork = fin(workMs) ? `${fmtMs(workMs)} (Σ ${f2(cpuTot)})` : fmtMs(cpuTot);
  snap.gpuOff = fmtGpu(o);
  snap.gpuScene = fmtGpu(sc);
  snap.gpuBloom = fmtGpu(bl);
  snap.gpuGrade = fmtGpu(gr);
  const gt = fin(o) || fin(sc) || fin(bl) || fin(gr) ? fin0(o) + fin0(sc) + fin0(bl) + fin0(gr) : null;
  snap.gpuTot = gt !== null ? `${fmtMs(gt)} (${Math.round((gt / FRAME_BUDGET_60HZ_MS) * 100)}%)` : NO_TIMER;
  const bMs = gt !== null ? Math.max(cpuTot, gt) : cpuTot;
  const hrRaw = FRAME_BUDGET_60HZ_MS - bMs;
  const hr = Math.abs(hrRaw) < 0.05 ? 0 : hrRaw;
  snap.headroom =
    bMs > 0
      ? `${hr >= 0 ? '+' : ''}${f1(hr)}ms · ~${Math.round(1000 / bMs)}fps ${gt !== null && gt >= cpuTot ? 'GPU' : 'CPU'}`
      : '--';
}

/**
 * @typedef {Object} ProfilerSnapshot
 * @property {string} res
 * @property {string} draw
 * @property {string | null} mem
 * @property {string | null} vram
 * @property {string | null} arena
 * @property {string} fsm
 * @property {string} cpuSim
 * @property {string} cpuPrep
 * @property {string} cpuSub
 * @property {string} cpuWork
 * @property {string} gpuOff
 * @property {string} gpuScene
 * @property {string} gpuBloom
 * @property {string} gpuGrade
 * @property {string} gpuTot
 * @property {string} headroom
 * @property {string | null} shFrame
 * @property {string | null} shBake
 * @property {string | null} shCfg
 * @property {string | null} shVram
 * @property {string | null} wRefl
 * @property {string | null} wPen
 * @property {string | null} audState
 * @property {string | null} audLat
 * @property {string | null} audVoices
 * @property {string | null} audPeak
 */

/**
 * Creates a zero-GC profiler snapshot provider aggregating renderer, VRAM, shadow,
 * reflection, water penetration, arena pool, and WebAudio diagnostics for the HUD profiler.
 * Reuses a single `snap` object across reads; VRAM audit is throttled to 1 Hz.
 *
 * @param {Record<string, any>} cfg Graphics, simulation, and audio subsystem references.
 * @returns {{ read: (nowMs: number, cpuStats: { lastSimCpuMs: number, lastPrepCpuMs: number, lastSubCpuMs: number, lastMaxDtMs?: number | null, lastWorkCpuMs?: number | null }) => ProfilerSnapshot }} Profiler reader handle.
 */
export function createProfilerProvider(cfg) {
  const { renderer, postfx, arenas = null, state, sound = null, staticShadows = null } = cfg;
  const { waterReflections = null, shipReflections = null, waterPenetration = null, auditVram = null } = cfg;
  let lastVramUpdate = 0;
  const snap = /** @type {ProfilerSnapshot} */ ({ vram: null });

  function sampleShadows() {
    const s = staticShadows?.getStats?.();
    if (!s) return void (snap.shFrame = null);
    if (!s.enabled)
      return void Object.assign(snap, { shFrame: 'OFF', shCfg: 'OFF', shBake: '--', shVram: '0.0 MB' });
    const mode =
      s.lastBakeMode === 'periodic-355m' ? '355m' : s.lastBakeMode === 'arena-oneshot' ? 'arena' : 'none';
    const tris =
      s.lastBakeTriangles >= TRIANGLES_KILO_THRESHOLD
        ? `${f1(s.lastBakeTriangles / TRIANGLES_KILO_THRESHOLD)}kt`
        : `${s.lastBakeTriangles || 0}t`;
    const boss = s.bossShadowActive;
    snap.shFrame = `${s.frameDrawCalls || 0} DC / ${s.frameTriangles || 0}t / ${s.frameObjects || 0} obj`;
    snap.shBake = `${mode} #${s.bakesTotal} (${s.lastBakeDrawCalls}DC ${tris} ${s.lastBakeInstances}o)`;
    snap.shCfg = `${s.width}x${s.height} ${s.depth24 ? 'D24' : 'D16'} ${TAPS[s.pcf] || TAPS[0]}${boss ? `+B${s.bossShadowMapSize}` : ''}`;
    snap.shVram = `${f1((s.vramKB || 0) / KIB_PER_MIB)} MB · bake:${f1(s.lastBakeMs || 0)}ms${boss ? ` · B:${f2(s.bossShadowMs || 0)}ms` : ''}`;
  }

  function sampleVram(nowMs) {
    if (!auditVram || nowMs - lastVramUpdate < VRAM_AUDIT_INTERVAL_MS) return;
    lastVramUpdate = nowMs;
    const v = auditVram();
    if (!v) return;
    const pc = v.shaders?.total ?? v.counts?.programs;
    const dup = v.shaders?.duplicateCount > 0 ? `(${v.shaders.duplicateCount}dup)` : '';
    const warn = v.warnings.length > 0 ? ` · !${v.warnings.length}w` : ' · OK';
    snap.vram = `${f1(v.totalMB)} MB (RT:${f1(v.rtMB)} T:${f1(v.texMB)} G:${f1(v.geoMB)}${pc > 0 ? ` P:${pc}` : ''}${dup})${warn}`;
  }

  function sampleExtra() {
    sampleShadows();
    snap.wRefl =
      waterReflections?.getStats || shipReflections?.getStats
        ? fmtRefl(waterReflections?.getStats?.(), shipReflections?.getStats?.())
        : null;
    const p = waterPenetration?.getStats?.();
    snap.wPen = p
      ? `sub:${(p.debrisSubmergedActive || 0) + (p.arwingSubmergedVisible ? 1 : 0)} · rip:${p.ripplesActive || 0} · wing:${f2(Math.max(p.wingPenetrationL || 0, p.wingPenetrationR || 0))}m`
      : null;
    const a = sound?.getStats?.();
    if (a) {
      snap.audState = `${a.state} @ ${a.sampleRate ? `${f1(a.sampleRate / HZ_PER_KHZ)}kHz` : '--'}`;
      snap.audLat = a.state === 'uninit' ? '--' : `${a.latencyMs} ms${a.duckActive ? ' [DUCK]' : ''}`;
      snap.audVoices = `${a.activeVoices} / ${a.maxVoices}`;
      snap.audPeak = `${a.peakVoices} / ${a.droppedVoices}`;
    } else snap.audState = null;
  }

  function read(nowMs, { lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs, lastMaxDtMs = null, lastWorkCpuMs = null }) {
    const { width, height } = postfx.getInternalSize();
    const alloc = postfx.getAllocatedSize?.();
    const { render, memory } = renderer.info;
    snap.res = `${width}\u00d7${height}${alloc && (alloc.width !== width || alloc.height !== height) ? ` (DRS/${alloc.width})` : ''}`;
    snap.draw = `${render.calls} / ${render.triangles}`;
    snap.mem = memory ? `${memory.geometries} geo / ${memory.textures} tex` : null;
    sampleVram(nowMs);
    const st = arenas?.getStats?.();
    snap.arena = st
      ? `P:${st.projActive}/${st.projCap} E:${st.enemyActive}/${st.enemyCap} F:${st.fbActive}/${st.fbCap}`
      : null;
    snap.fsm = state.fsm.current;
    snap.cpuSim = fmtMs(lastSimCpuMs);
    snap.cpuPrep = fmtMs(lastPrepCpuMs);
    snap.cpuSub = `${fmtMs(lastSubCpuMs)}${fin(lastMaxDtMs) ? ` · max ${f1(lastMaxDtMs)}ms` : ''}`;
    sampleFrameBudgets(
      snap,
      postfx.gpuTimesMs || EMPTY_GPU,
      fin0(lastSimCpuMs) + fin0(lastPrepCpuMs) + fin0(lastSubCpuMs),
      lastWorkCpuMs
    );
    sampleExtra();
    return snap;
  }

  return { read };
}
