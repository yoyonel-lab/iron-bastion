#!/usr/bin/env node
/**
 * Live WebGL2 GPU / VRAM Resource Audit (`task audit:vram`).
 * Serves the game via `./scripts/serve.sh` (ISO with `task play`), audits every preset
 * (`MOBILE`, `BALANCED`, `HIGH`, `ULTRA`) + `F6` Micro-Patchs open/closed, and exits non-zero
 * if ANY VRAM waste anti-pattern, budget overrun, or GPU memory leak is detected.
 */
import { spawn } from 'node:child_process';
import { getFreePort, openSession, waitForGame, waitFrames, sleep } from './lib/cdp.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const BUDGET_MB = { MOBILE: 42, BALANCED: 55, HIGH: 72, ULTRA: 130 };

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
      const ok = audit.ok && audit.wastedKB === 0 && audit.totalMB <= limit;
      if (!ok) failed = true;
      results.push({
        preset,
        totalMB: audit.totalMB,
        budgetMB: limit,
        rtMB: audit.rtMB,
        texMB: audit.texMB,
        geoMB: audit.geoMB,
        wastedKB: audit.wastedKB,
        warnings: audit.warnings.length,
        rts: audit.counts.rts,
        gpuTex: audit.counts.rendererTextures,
        gpuGeo: audit.counts.rendererGeometries,
        status: ok ? 'PASS' : 'FAIL',
      });
      if (preset === 'HIGH') {
        console.log('\n[HIGH] Top RenderTargets:', audit.renderTargets);
      }
    }

    // Verify F6 open (Micro-Patchs) -> 0 waste, close -> 0 RT bytes kept, and 5 reopen cycles -> 0 tex/geo leak
    const f6Check = await session.evalJS(`(() => {
      const g = window.__IRON_BASTION__;
      g.settings.preset = 'HIGH';
      g.applySettings(true);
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
