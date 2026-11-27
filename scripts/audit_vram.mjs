#!/usr/bin/env node
/**
 * Live WebGL2 GPU / VRAM Resource Audit (`task audit:vram`).
 * Serves the game via `./scripts/serve.sh` (ISO with `task play`), audits every preset
 * (`MOBILE`, `BALANCED`, `HIGH`, `ULTRA`) + `F6` Micro-Patchs open/closed, and exits non-zero
 * if ANY VRAM waste anti-pattern, budget overrun, or GPU memory leak is detected.
 */
import { spawn } from 'node:child_process';
import { GPU_VRAM_BUDGET_MB, GPU_SHADER_BUDGET, GPU_STAGE_BUDGETS } from '../src/core/gpuBudgets.js';
import { getFreePort, openSession, waitForGame, waitFrames, sleep } from './lib/cdp.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const BUDGET_MB = GPU_VRAM_BUDGET_MB;

async function startServeSh(port) {
  const proc = spawn('./scripts/serve.sh', ['127.0.0.1', String(port)], { stdio: 'ignore' });
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return proc;
    } catch {
      // wait
    }
    await sleep(100);
  }
  proc.kill();
  throw new Error(`serve.sh failed on port ${port}`);
}

async function main() {
  const port = await getFreePort();
  const server = await startServeSh(port);
  let session = null;
  let failed = false;
  try {
    session = await openSession(
      `http://127.0.0.1:${port}/index.html?capture=1&noattract=1`,
      'VRAM_AUDIT',
      VIEWPORT,
      { gpu: 'vulkan' }
    );
    await waitForGame(session.evalJS);

    const results = [];
    for (const preset of ['MOBILE', 'BALANCED', 'HIGH', 'ULTRA']) {
      await session.evalJS(`(() => {
        const g = window.__IRON_BASTION__;
        const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
        if (btn) btn.click();
        else {
          g.settings.preset = '${preset}';
          g.applySettings(true);
        }
        g.enterPhase2Boss(2);
        g.renderCurrentFrame();
      })()`);
      await waitFrames(session.call, 2);
      const audit = await session.evalJS('window.__IRON_BASTION__.auditVram()');
      const limit = BUDGET_MB[preset];
      const dupProgs = audit.shaders?.duplicateCount ?? 0;
      const unkeyed = audit.shaders?.unkeyedCount ?? 0;
      const progsOk =
        (audit.shaders?.total || 0) <= GPU_SHADER_BUDGET.maxPrograms &&
        dupProgs <= GPU_SHADER_BUDGET.maxDuplicatePrograms &&
        unkeyed === 0;
      const ok = audit.ok && audit.wastedKB === 0 && audit.totalMB <= limit && progsOk;
      if (!ok) failed = true;
      results.push({
        preset,
        totalMB: audit.totalMB,
        budgetMB: limit,
        rtMB: audit.rtMB,
        texMB: audit.texMB,
        geoMB: audit.geoMB,
        progs: audit.shaders?.total ?? 0,
        dupProgs: audit.shaders?.duplicateCount ?? 0,
        unkeyed: audit.shaders?.unkeyedCount ?? 0,
        wastedKB: audit.wastedKB,
        warnings: audit.warnings.length,
        rts: audit.counts.rts,
        gpuTex: audit.counts.rendererTextures,
        gpuGeo: audit.counts.rendererGeometries,
        status: ok ? 'PASS' : 'FAIL',
      });
      if (preset === 'HIGH') {
        console.log('\n[HIGH] Top RenderTargets:', audit.renderTargets);
        console.log('[HIGH] Pass Contracts:', audit.passes);
        console.log('[HIGH] VRAM by Owner (KB):', audit.byOwner);
        console.log('[HIGH] Shaders:', audit.shaders);
      }
    }

    // Multi-stage campaign sweep (all 3 sectors + 3 bosses) on HIGH before F6 debug open
    const stageAudit = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.preset = 'HIGH';
      g.applySettings(true);
      const stages = [];
      const snap = (id) => {
        g.renderCurrentFrame();
        const info = g.renderer.info;
        stages.push({
          id,
          calls: info.render.calls,
          tris: info.render.triangles,
          progs: info.programs?.length || 0,
          geos: info.memory.geometries,
          texs: info.memory.textures,
        });
      };
      g.startMission({ startLevel: 1, jumpToBoss: false });
      for (let i = 0; i < 60; i++) g.stepDeterministicFrame(1, false);
      snap('S1_CORRIDOR');
      g.enterPhase2Boss(1);
      for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
      snap('S1_BOSS');
      g.enterLevel2();
      for (let i = 0; i < 60; i++) g.stepDeterministicFrame(1, false);
      snap('S2_CANYON');
      g.enterPhase2Boss(2);
      for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
      snap('S2_BOSS');
      g.enterLevel3();
      for (let i = 0; i < 60; i++) g.stepDeterministicFrame(1, false);
      snap('S3_AMAZON');
      g.enterPhase2Boss(3);
      for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
      snap('S3_BOSS');
      return { stages, finalVram: g.auditVram() };
    })()`);

    const stageRows = stageAudit.stages.map((s) => {
      const b = GPU_STAGE_BUDGETS[s.id];
      const ok = !b || (s.calls <= b.maxDrawCalls && s.tris <= b.maxTris);
      if (!ok) failed = true;
      return {
        stage: s.id,
        calls: s.calls,
        maxCalls: b?.maxDrawCalls ?? '-',
        tris: s.tris,
        maxTris: b?.maxTris ?? '-',
        progs: s.progs,
        status: ok ? 'PASS' : 'FAIL',
      };
    });
    const postSweepProgs = stageAudit.finalVram.shaders?.total ?? 0;
    const postSweepOk =
      stageAudit.finalVram.ok &&
      stageAudit.finalVram.wastedKB === 0 &&
      postSweepProgs <= GPU_SHADER_BUDGET.maxPrograms &&
      (stageAudit.finalVram.shaders?.duplicateCount ?? 0) <= GPU_SHADER_BUDGET.maxDuplicatePrograms &&
      (stageAudit.finalVram.shaders?.unkeyedCount ?? 0) === 0;
    if (!postSweepOk) failed = true;

    // Verify F6 open (Micro-Patchs) -> 0 waste, close -> 0 RT bytes kept, and 5 reopen cycles -> 0 tex/geo leak
    const f6Check = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.preset = 'HIGH';
      g.applySettings(true);
      g.enterPhase2Boss(2);
      g.renderCurrentFrame();
      const before = g.auditVram();
      // Warmup 1st lazy allocation of F6 wireframes/quads, then verify 0 leak across 5 cycles
      g.shadowInspector.setOpen(true);
      g.shadowDebugger.setOption('microPatchMode', 2);
      g.renderCurrentFrame();
      const open = g.auditVram();
      g.shadowInspector.setOpen(false);
      g.renderCurrentFrame();
      const afterFirst = g.auditVram();
      for (let i = 0; i < 5; i++) {
        g.shadowInspector.setOpen(true);
        g.shadowDebugger.setOption('microPatchMode', (i % 3) + 1);
        g.renderCurrentFrame();
        g.shadowInspector.setOpen(false);
        g.renderCurrentFrame();
      }
      const afterCycles = g.auditVram();
      return {
        openWarnings: open.warnings,
        openWastedKB: open.wastedKB,
        openRtDeltaKB: open.rtKB - before.rtKB,
        afterRtDeltaKB: afterCycles.rtKB - before.rtKB,
        texLeak: afterCycles.counts.rendererTextures - afterFirst.counts.rendererTextures,
        geoLeak: afterCycles.counts.rendererGeometries - afterFirst.counts.rendererGeometries,
      };
    })()`);

    console.table(results);
    console.table(stageRows);
    console.log(
      'Post-6-Stage Shader/Waste Audit:',
      JSON.stringify({
        progs: postSweepProgs,
        budget: GPU_SHADER_BUDGET.maxPrograms,
        dupProgs: stageAudit.finalVram.shaders?.duplicateCount ?? 0,
        unkeyed: stageAudit.finalVram.shaders?.unkeyedCount ?? 0,
        wastedKB: stageAudit.finalVram.wastedKB,
        warnings: stageAudit.finalVram.warnings,
        status: postSweepOk ? 'PASS' : 'FAIL',
      })
    );
    console.log('F6 Micro-Patchs VRAM & Anti-Leak check:', f6Check);

    if (
      session.errors.length > 0 ||
      f6Check.openWarnings.length > 0 ||
      f6Check.openWastedKB > 0 ||
      f6Check.afterRtDeltaKB !== 0 ||
      f6Check.texLeak > 0 ||
      f6Check.geoLeak > 0
    ) {
      failed = true;
    }

    if (failed) {
      console.error('VRAM Audit FAILED:', session.errors);
      process.exitCode = 1;
    }
  } finally {
    if (session) await session.close();
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
