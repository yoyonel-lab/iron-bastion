// @ts-check
/** Minimum interval between expensive full VRAM/shader audits (ms). */
const VRAM_AUDIT_INTERVAL_MS = 1000;
/** Kilobytes per mebibyte conversion divisor. */
const KIB_PER_MIB = 1024;
/** Triangle count threshold for compact `kt` suffix formatting. */
const TRIANGLES_KILO_THRESHOLD = 1000;
/** Hertz per kilohertz divisor for audio sample rate display. */
const HZ_PER_KHZ = 1000;

const fmtGpu = (v) => (v == null ? 'N/A (no timer ext)' : `${v.toFixed(2)} ms`);
const fmtRefl = (r, s) => {
  const w = r?.planarActive
    ? `${r.lastDrawCalls || 0} DC / ${(r.lastPassMs || 0).toFixed(2)} ms · ${r.width}x${r.height}${r.interval > 1 ? ' 1/2' : ''}`
    : 'OFF';
  return `${w}${s?.active ? ` · Ship ${s.size}px${s.interval > 1 ? ' 1/2' : ''}` : ''}`;
};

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
 * @property {string} gpuScene
 * @property {string} gpuBloom
 * @property {string} gpuGrade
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
 * @returns {{ read: (nowMs: number, cpuStats: { lastSimCpuMs: number, lastPrepCpuMs: number, lastSubCpuMs: number, lastMaxDtMs?: number | null }) => ProfilerSnapshot }} Profiler reader handle.
 */
export function createProfilerProvider(cfg) {
  const { renderer, postfx, arenas = null, state, sound = null, staticShadows = null } = cfg;
  const { waterReflections = null, shipReflections = null, waterPenetration = null, auditVram = null } = cfg;
  let lastVramUpdate = 0;
  /** @type {ProfilerSnapshot} */
  const snap = {
    res: '',
    draw: '',
    mem: null,
    vram: null,
    arena: null,
    fsm: '',
    cpuSim: '',
    cpuPrep: '',
    cpuSub: '',
    gpuScene: '',
    gpuBloom: '',
    gpuGrade: '',
    shFrame: null,
    shBake: null,
    shCfg: null,
    shVram: null,
    wRefl: null,
    wPen: null,
    audState: null,
    audLat: null,
    audVoices: null,
    audPeak: null,
  };

  function sampleShadows() {
    const s = staticShadows?.getStats?.();
    if (!s) return void (snap.shFrame = null);
    if (!s.enabled)
      return void Object.assign(snap, { shFrame: 'OFF', shCfg: 'OFF', shBake: '--', shVram: '0.0 MB' });
    const mode =
      s.lastBakeMode === 'periodic-355m' ? '355m' : s.lastBakeMode === 'arena-oneshot' ? 'arena' : 'none';
    const tris =
      s.lastBakeTriangles >= TRIANGLES_KILO_THRESHOLD
        ? `${(s.lastBakeTriangles / TRIANGLES_KILO_THRESHOLD).toFixed(1)}kt`
        : `${s.lastBakeTriangles || 0}t`;
    const taps = ['1-tap', '4-tap', '8-tap'][s.pcf] || '1-tap';
    snap.shFrame = `${s.frameDrawCalls || 0} DC / ${s.frameTriangles || 0}t / ${s.frameObjects || 0} obj`;
    snap.shBake = `${mode} #${s.bakesTotal} (${s.lastBakeDrawCalls}DC ${tris} ${s.lastBakeInstances}o)`;
    snap.shCfg = `${s.width}x${s.height} ${s.depth24 ? 'D24' : 'D16'} ${taps}${s.bossShadowActive ? `+B${s.bossShadowMapSize}` : ''}`;
    snap.shVram = `${((s.vramKB || 0) / KIB_PER_MIB).toFixed(1)} MB · bake:${(s.lastBakeMs || 0).toFixed(1)}ms${s.bossShadowActive ? ` · B:${(s.bossShadowMs || 0).toFixed(2)}ms` : ''}`;
  }

  function sampleVram(nowMs) {
    if (!auditVram || nowMs - lastVramUpdate < VRAM_AUDIT_INTERVAL_MS) return;
    lastVramUpdate = nowMs;
    const v = auditVram();
    if (!v) return;
    const pc = v.shaders?.total ?? v.counts?.programs;
    const dup = v.shaders?.duplicateCount > 0 ? `(${v.shaders.duplicateCount}dup)` : '';
    const warn = v.warnings.length > 0 ? ` · !${v.warnings.length}w` : ' · OK';
    snap.vram = `${v.totalMB.toFixed(1)} MB (RT:${v.rtMB.toFixed(1)} T:${v.texMB.toFixed(1)} G:${v.geoMB.toFixed(1)}${pc > 0 ? ` P:${pc}` : ''}${dup})${warn}`;
  }

  function sampleExtra() {
    sampleShadows();
    snap.wRefl =
      waterReflections?.getStats || shipReflections?.getStats
        ? fmtRefl(waterReflections?.getStats?.(), shipReflections?.getStats?.())
        : null;
    const p = waterPenetration?.getStats?.();
    snap.wPen = p
      ? `sub:${(p.debrisSubmergedActive || 0) + (p.arwingSubmergedVisible ? 1 : 0)} · rip:${p.ripplesActive || 0} · wing:${Math.max(p.wingPenetrationL || 0, p.wingPenetrationR || 0).toFixed(2)}m`
      : null;
    const a = sound?.getStats?.();
    if (a) {
      snap.audState = `${a.state} @ ${a.sampleRate ? `${(a.sampleRate / HZ_PER_KHZ).toFixed(1)}kHz` : '--'}`;
      snap.audLat = a.state === 'uninit' ? '--' : `${a.latencyMs} ms${a.duckActive ? ' [DUCK]' : ''}`;
      snap.audVoices = `${a.activeVoices} / ${a.maxVoices}`;
      snap.audPeak = `${a.peakVoices} / ${a.droppedVoices}`;
    } else snap.audState = null;
  }

  function read(nowMs, { lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs, lastMaxDtMs = null }) {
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
    snap.cpuSim = `${lastSimCpuMs.toFixed(2)} ms`;
    snap.cpuPrep = `${lastPrepCpuMs.toFixed(2)} ms`;
    snap.cpuSub = `${lastSubCpuMs.toFixed(2)} ms${Number.isFinite(lastMaxDtMs) ? ` · max ${lastMaxDtMs.toFixed(1)}ms` : ''}`;
    snap.gpuScene = fmtGpu(postfx.gpuTimesMs.scene);
    snap.gpuBloom = fmtGpu(postfx.gpuTimesMs.bloom);
    snap.gpuGrade = fmtGpu(postfx.gpuTimesMs.grade);
    sampleExtra();
    return snap;
  }

  return { read };
}
