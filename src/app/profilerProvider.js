function formatShadowBakeSummary(s) {
  const modeShort =
    s.lastBakeMode === 'periodic-355m' ? '355m' : s.lastBakeMode === 'arena-oneshot' ? 'arena' : 'none';
  const trisK =
    s.lastBakeTriangles >= 1000 ? `${(s.lastBakeTriangles / 1000).toFixed(1)}kt` : `${s.lastBakeTriangles || 0}t`;
  return `${modeShort} #${s.bakesTotal} (${s.lastBakeDrawCalls}DC ${trisK} ${s.lastBakeInstances}o)`;
}

function formatShadowCfgSummary(s) {
  const taps = s.pcf === 2 ? '8-tap' : s.pcf === 1 ? '4-tap' : '1-tap';
  const bossTag = s.bossShadowActive ? `+B${s.bossShadowMapSize}` : '';
  return `${s.width}x${s.height} ${s.depth24 ? 'D24' : 'D16'} ${taps}${bossTag}`;
}

function formatShadowVramSummary(s) {
  const vramMb = ((s.vramKB || 0) / 1024).toFixed(1);
  const bossMs = s.bossShadowActive ? ` · B:${(s.bossShadowMs || 0).toFixed(2)}ms` : '';
  return `${vramMb} MB · bake:${(s.lastBakeMs || 0).toFixed(1)}ms${bossMs}`;
}

function fmtGpu(v) {
  return v === null || v === undefined ? 'N/A (no timer ext)' : `${v.toFixed(2)} ms`;
}

/**
 * Hardware Profiler telemetry aggregator (`F2`).
 * Decouples `src/ui/hud.js` from Three.js `renderer`, `postfx`, `staticShadows`,
 * `waterReflections`, `waterPenetration`, `auditVram`, and `sound` internals.
 */
export function createProfilerProvider({
  renderer,
  postfx,
  arenas = null,
  state,
  sound = null,
  staticShadows = null,
  waterReflections = null,
  shipReflections = null,
  waterPenetration = null,
  auditVram = null,
}) {
  let lastVramUpdate = 0;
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

  function sampleVram(nowMs) {
    if (!auditVram || nowMs - lastVramUpdate < 1000) return;
    lastVramUpdate = nowMs;
    const v = auditVram();
    if (!v) return;
    const progCount = v.shaders?.total ?? v.counts?.programs;
    const progTag = progCount > 0 ? ` P:${progCount}` : '';
    const dupTag = v.shaders?.duplicateCount > 0 ? `(${v.shaders.duplicateCount}dup)` : '';
    const warnTag = v.warnings.length > 0 ? ` · !${v.warnings.length}w` : ' · OK';
    snap.vram = `${v.totalMB.toFixed(1)} MB (RT:${v.rtMB.toFixed(1)} T:${v.texMB.toFixed(1)} G:${v.geoMB.toFixed(1)}${progTag}${dupTag})${warnTag}`;
  }

  function sampleShadows() {
    if (!staticShadows?.getStats) {
      snap.shFrame = null;
      return;
    }
    const s = staticShadows.getStats();
    if (!s.enabled) {
      snap.shFrame = 'OFF';
      snap.shBake = '--';
      snap.shCfg = 'OFF';
      snap.shVram = '0.0 MB';
      return;
    }
    snap.shFrame = `${s.frameDrawCalls || 0} DC / ${s.frameTriangles || 0}t / ${s.frameObjects || 0} obj`;
    snap.shBake = formatShadowBakeSummary(s);
    snap.shCfg = formatShadowCfgSummary(s);
    snap.shVram = formatShadowVramSummary(s);
  }

  function formatReflSummary(r, s) {
    const wStr = r?.planarActive
      ? `${r.lastDrawCalls || 0} DC / ${(r.lastPassMs || 0).toFixed(2)} ms · ${r.width}x${r.height}${r.interval > 1 ? ' 1/2' : ''}`
      : 'OFF';
    const sStr = s?.active ? ` · Ship ${s.size}px${s.interval > 1 ? ' 1/2' : ''}` : '';
    return `${wStr}${sStr}`;
  }

  function sampleWater() {
    if (waterReflections?.getStats || shipReflections?.getStats) {
      snap.wRefl = formatReflSummary(waterReflections?.getStats?.(), shipReflections?.getStats?.());
    } else {
      snap.wRefl = null;
    }
    if (waterPenetration?.getStats) {
      const p = waterPenetration.getStats();
      const subCount = (p.debrisSubmergedActive || 0) + (p.arwingSubmergedVisible ? 1 : 0);
      const wingMax = Math.max(p.wingPenetrationL || 0, p.wingPenetrationR || 0).toFixed(2);
      snap.wPen = `sub:${subCount} · rip:${p.ripplesActive || 0} · wing:${wingMax}m`;
    } else {
      snap.wPen = null;
    }
  }

  function sampleAudio() {
    if (!sound?.getStats) {
      snap.audState = null;
      return;
    }
    const a = sound.getStats();
    if (!a) {
      snap.audState = null;
      return;
    }
    const sr = a.sampleRate ? `${(a.sampleRate / 1000).toFixed(1)}kHz` : '--';
    snap.audState = `${a.state} @ ${sr}`;
    snap.audLat = a.state === 'uninit' ? '--' : `${a.latencyMs} ms${a.duckActive ? ' [DUCK]' : ''}`;
    snap.audVoices = `${a.activeVoices} / ${a.maxVoices}`;
    snap.audPeak = `${a.peakVoices} / ${a.droppedVoices}`;
  }

  function read(nowMs, { lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs, lastMaxDtMs = null }) {
    const { width, height } = postfx.getInternalSize();
    const alloc = postfx.getAllocatedSize?.();
    const drsTag = alloc && (alloc.width !== width || alloc.height !== height) ? ` (DRS/${alloc.width})` : '';
    snap.res = `${width}\u00d7${height}${drsTag}`;
    snap.draw = `${renderer.info.render.calls} / ${renderer.info.render.triangles}`;
    snap.mem = renderer.info.memory
      ? `${renderer.info.memory.geometries} geo / ${renderer.info.memory.textures} tex`
      : null;
    sampleVram(nowMs);
    if (arenas?.getStats) {
      const st = arenas.getStats();
      snap.arena = `P:${st.projActive}/${st.projCap} E:${st.enemyActive}/${st.enemyCap} F:${st.fbActive}/${st.fbCap}`;
    } else {
      snap.arena = null;
    }
    snap.fsm = state.fsm.current;
    snap.cpuSim = `${lastSimCpuMs.toFixed(2)} ms`;
    snap.cpuPrep = `${lastPrepCpuMs.toFixed(2)} ms`;
    const maxTag = Number.isFinite(lastMaxDtMs) ? ` · max ${lastMaxDtMs.toFixed(1)}ms` : '';
    snap.cpuSub = `${lastSubCpuMs.toFixed(2)} ms${maxTag}`;
    snap.gpuScene = fmtGpu(postfx.gpuTimesMs.scene);
    snap.gpuBloom = fmtGpu(postfx.gpuTimesMs.bloom);
    snap.gpuGrade = fmtGpu(postfx.gpuTimesMs.grade);
    sampleShadows();
    sampleWater();
    sampleAudio();
    return snap;
  }

  return { read };
}
