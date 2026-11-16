import * as THREE from 'three';

/**
 * Updates HUD bars, score, lock-on diamond, boss gauge, 200ms telemetry (FPS, ms, 1% low),
 * F2 Hardware Profiler DOM, and Auto-FPS Floor scaler.
 */
export function createHudController({
  state,
  boss,
  camera,
  renderer,
  postfx,
  settings,
  applySettingsToEngine,
  isProfilerOpen,
}) {
  let lastTelUpdate = performance.now();
  let autoFpsCooldown = 0;

  function updateHud(nowMs, { frameHistoryMs, lastSimCpuMs, lastPrepCpuMs, lastSubCpuMs }) {
    document.getElementById('shield-pct').textContent = `${Math.round(state.shield)}%`;
    document.getElementById('shield-bar').style.width = `${state.shield}%`;
    document.getElementById('shield-bar').style.background =
      state.shield < 30 ? 'linear-gradient(90deg, #ff4c65, #ff9248)' : 'linear-gradient(90deg, #27d7ff, #44f59a)';

    document.getElementById('boost-pct').textContent = `${Math.round(state.boost)}%`;
    document.getElementById('boost-bar').style.width = `${state.boost}%`;

    document.getElementById('weapon-tier').textContent =
      state.weaponTier === 1 ? 'SINGLE' : state.weaponTier === 2 ? 'TWIN' : 'HYPER LASER';
    document.getElementById('bombs-pill').textContent = `BOMBS: ${state.bombs}`;
    document.getElementById('score-val').textContent = String(state.score).padStart(6, '0');

    const lockEl = document.getElementById('lock-hud');
    if (state.lockedTarget && state.lockedTarget.alive && !state.simPaused) {
      const lp = new THREE.Vector3();
      if (state.lockedTarget.isBossGen) state.lockedTarget.gen.group.getWorldPosition(lp).add(new THREE.Vector3(0, 2, 0));
      else if (state.lockedTarget.isBossCore) boss.bridgeCoreGroup.getWorldPosition(lp);
      else lp.copy(state.lockedTarget.mesh.position);
      lp.project(camera);
      lockEl.style.left = `${(lp.x * 0.5 + 0.5) * window.innerWidth}px`;
      lockEl.style.top = `${(-lp.y * 0.5 + 0.5) * window.innerHeight}px`;
      lockEl.classList.add('active');
    } else {
      lockEl.classList.remove('active');
    }

    if (state.phase === 1) {
      const rem = Math.max(0, Math.ceil(state.phase1Duration - state.phaseTimer));
      document.getElementById('phase-tag').textContent = 'SECTOR 01 // CORRIDOR';
      document.getElementById('boss-label').textContent = 'APPROACHING IRON BASTION';
      document.getElementById('boss-pct').textContent = `00:${String(rem).padStart(2, '0')}`;
      document.getElementById('boss-bar').style.width = `${(state.phaseTimer / state.phase1Duration) * 100}%`;
    } else {
      document.getElementById('phase-tag').textContent = 'SECTOR 02 // DREADNOUGHT';
      if (boss.subPhase === 'A') {
        const genHp = boss.shieldGens.reduce((a, g) => a + (g.alive ? g.hp : 0), 0);
        const pct = (genHp / 300) * 100;
        document.getElementById('boss-label').textContent = 'IRON BASTION // SHIELD GENS';
        document.getElementById('boss-pct').textContent = `${Math.ceil(pct)}%`;
        document.getElementById('boss-bar').style.width = `${pct}%`;
      } else {
        const pct = (boss.coreHp / boss.coreMaxHp) * 100;
        document.getElementById('boss-label').textContent = 'IRON BASTION // BRIDGE CORE';
        document.getElementById('boss-pct').textContent = `${Math.ceil(pct)}%`;
        document.getElementById('boss-bar').style.width = `${pct}%`;
      }
    }

    if (nowMs - lastTelUpdate >= 200) {
      const avgDt = frameHistoryMs.length > 0
        ? frameHistoryMs.reduce((a, b) => a + b, 0) / frameHistoryMs.length
        : 16.67;
      const sorted = [...frameHistoryMs].sort((a, b) => b - a);
      const p99Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.02))] || avgDt;
      const fps = Math.round(1000 / Math.max(0.5, avgDt));
      const low1 = Math.round(1000 / Math.max(0.5, p99Ms));
      document.getElementById('tel-fps').textContent = `${fps} FPS`;
      document.getElementById('tel-ms').textContent = `${avgDt.toFixed(1)} ms`;
      document.getElementById('tel-low').textContent = `1% ${low1}`;

      if (isProfilerOpen()) {
        const { width, height } = postfx.getInternalSize();
        document.getElementById('prof-res').textContent = `${width}\u00d7${height}`;
        document.getElementById('prof-draw').textContent = `${renderer.info.render.calls} / ${renderer.info.render.triangles}`;
        document.getElementById('prof-cpu-sim').textContent = `${lastSimCpuMs.toFixed(2)} ms`;
        document.getElementById('prof-cpu-prep').textContent = `${lastPrepCpuMs.toFixed(2)} ms`;
        document.getElementById('prof-cpu-sub').textContent = `${lastSubCpuMs.toFixed(2)} ms`;
        const fmtGpu = (v) => (v === null ? 'N/A (no timer ext)' : `${v.toFixed(2)} ms`);
        document.getElementById('prof-gpu-scene').textContent = fmtGpu(postfx.gpuTimesMs.scene);
        document.getElementById('prof-gpu-bloom').textContent = fmtGpu(postfx.gpuTimesMs.bloom);
        document.getElementById('prof-gpu-grade').textContent = fmtGpu(postfx.gpuTimesMs.grade);
      }

      if (settings.fpsFloor > 0 && state.started && !state.simPaused) {
        autoFpsCooldown = Math.max(0, autoFpsCooldown - 0.20);
        if (fps < settings.fpsFloor - 4 && autoFpsCooldown <= 0 && settings.resScale > 65) {
          settings.resScale = Math.max(65, settings.resScale - 5);
          autoFpsCooldown = 1.5;
          applySettingsToEngine(false);
        }
      }
      lastTelUpdate = nowMs;
    }
  }

  return { updateHud };
}
