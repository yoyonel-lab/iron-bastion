#!/usr/bin/env node
/**
 * Live WebGL2 GPU / VRAM Resource Audit (`task audit:vram`).
 * Serves the game via `./scripts/serve.sh` (ISO with `task play`), audits every preset
 * (`MOBILE`, `BALANCED`, `HIGH`, `ULTRA`) + `F6` Micro-Patchs open/closed, and exits non-zero
 * if ANY VRAM waste anti-pattern, budget overrun, or GPU memory leak is detected.
 */
import { spawn } from 'node:child_process';
import { GPU_VRAM_BUDGET_MB, GPU_SHADER_BUDGET, GPU_STAGE_BUDGETS } from '../src/core/gpuBudgets.js';
import { AO_ATLAS_LAYOUT, BAKED_AO_MIP_LEVELS, getSectorAoAtlases } from '../src/core/aoAtlasLayout.js';
import { getFreePort, openSession, waitForGame, waitFrames, sleep } from './lib/cdp.mjs';
import { GPU_AO_MIP_READPIXELS_EXPR } from './lib/gpu_ao_mip_probe.mjs';

const VIEWPORT = { width: 1280, height: 720, mobile: false, touch: false };
const evalAsync = async (session, expression) =>
  (await session.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }))?.result?.value;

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
      await evalAsync(
        session,
        `(async () => {
        const g = window.__IRON_BASTION__;
        const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
        if (btn) btn.click();
        else {
          g.settings.preset = '${preset}';
          g.applySettings(true);
        }
        g.enterPhase2Boss(2);
        g.renderCurrentFrame();
        await g.whenBakedAoReady?.();
        g.renderCurrentFrame();
      })()`
      );
      await waitFrames(session.call, 2);
      const audit = await session.evalJS('window.__IRON_BASTION__.auditVram()');
      const limit = GPU_VRAM_BUDGET_MB[preset];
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
    const stageAudit = await evalAsync(
      session,
      `(async () => {
      const g = window.__IRON_BASTION__;
      g.stopLoop?.();
      try {
        const btn = document.querySelector('.preset-btn[data-preset="HIGH"]');
        if (btn) btn.click();
        else {
          g.settings.preset = 'HIGH';
          g.applySettings(true);
        }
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
        await g.whenBakedAoReady?.();
        for (let i = 0; i < 60; i++) g.stepDeterministicFrame(1, false);
        snap('S1_CORRIDOR');
        g.enterPhase2Boss(1);
        for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
        snap('S1_BOSS');
        g.enterLevel2();
        await g.whenBakedAoReady?.();
        for (let i = 0; i < 60; i++) g.stepDeterministicFrame(1, false);
        snap('S2_CANYON');
        g.enterPhase2Boss(2);
        for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
        snap('S2_BOSS');
        g.enterLevel3();
        await g.whenBakedAoReady?.();
        g.stepDeterministicFrame(1, true);
        await new Promise((r) => setTimeout(r, 150));
        for (let i = 0; i < 60; i++) g.stepDeterministicFrame(1, false);
        snap('S3_AMAZON');
        g.enterPhase2Boss(3);
        for (let i = 0; i < 40; i++) g.stepDeterministicFrame(1, false);
        snap('S3_BOSS');
        return { stages, finalVram: g.auditVram() };
      } finally {
        g.startLoop?.();
      }
    })()`
    );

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
    const f6Check = await evalAsync(
      session,
      `(async () => {
      const g = window.__IRON_BASTION__;
      g.settings.preset = 'HIGH';
      g.applySettings(true);
      g.enterPhase2Boss(2);
      g.renderCurrentFrame();
      await g.whenBakedAoReady?.();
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
    })()`
    );

    // Sector AO Swap & Anti-Leak check on MOBILE preset (S1 -> S2 -> S3 -> S1 twice)
    const sectorSwapCheck = await evalAsync(
      session,
      `(async () => {
      const g = window.__IRON_BASTION__;
      g.stopLoop?.();
      try {
        const btn = document.querySelector('.preset-btn[data-preset="MOBILE"]');
        if (btn) btn.click();
        else {
          g.settings.preset = 'MOBILE';
          g.applySettings(true);
        }
        // Node-side SSOT snapshot injected into browser eval (keeps audit counts locked to aoAtlasLayout.js)
        const expectedResident = ${JSON.stringify({
          1: getSectorAoAtlases(1).length,
          2: getSectorAoAtlases(2).length,
          3: getSectorAoAtlases(3).length,
        })};
        const expectedMipLevelsByAtlasId = ${JSON.stringify(
          Object.fromEntries(AO_ATLAS_LAYOUT.map((a) => [a.atlasId, a.mipmaps ? BAKED_AO_MIP_LEVELS : 1]))
        )};
        const inspectLiveAoMipCaps = () => {
          const gl = g.renderer?.getContext?.();
          const props = g.renderer?.properties;
          const seen = new Map();
          const collectMat = (m) => {
            const tex = m?.userData?.bakedAoUniforms?.uBakedAoMap?.value;
            if (tex?.isTexture && tex.name && expectedMipLevelsByAtlasId[tex.name]) {
              seen.set(tex.name, tex);
            }
          };
          const roots = [g.arwing, g.boss, g.canyonBoss, g.boaBoss, ...(g.sceneryList || []), ...(g.canyonSceneryList || []), ...(g.jungleSceneryList || []), ...(g.enemies || [])];
          for (const r of roots) {
            const obj = r?.mesh || r?.group || r;
            obj?.traverse?.((n) => {
              if (!n?.material) return;
              if (Array.isArray(n.material)) n.material.forEach(collectMat);
              else collectMat(n.material);
            });
          }
          const checks = [];
          const prevTex = gl ? gl.getParameter(gl.TEXTURE_BINDING_2D) : null;
          for (const [name, tex] of seen.entries()) {
            const expectedLevels = expectedMipLevelsByAtlasId[name];
            const expectedArrLen = expectedLevels > 1 ? expectedLevels : 0;
            const glTex = props?.get?.(tex)?.__webglTexture || null;
            let glImmutableLevels = null;
            if (gl && glTex && gl.TEXTURE_IMMUTABLE_LEVELS) {
              gl.bindTexture(gl.TEXTURE_2D, glTex);
              glImmutableLevels = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_IMMUTABLE_LEVELS);
            }
            checks.push({
              name,
              expectedLevels,
              mipArrLen: tex.mipmaps?.length ?? 0,
              generateMipmaps: tex.generateMipmaps,
              glImmutableLevels,
              ok:
                tex.generateMipmaps === false &&
                (tex.mipmaps?.length ?? 0) === expectedArrLen &&
                (glTex && gl?.TEXTURE_IMMUTABLE_LEVELS ? glImmutableLevels === expectedLevels : true),
            });
          }
          if (gl) gl.bindTexture(gl.TEXTURE_2D, prevTex);
          return checks;
        };
        const tables = [];
        const runCycle = async (lvl, record = true) => {
          if (lvl === 1) g.startMission({ startLevel: 1, jumpToBoss: false });
          else if (lvl === 2) g.enterLevel2();
          else if (lvl === 3) g.enterLevel3();
          g.renderCurrentFrame();
          await g.whenBakedAoReady?.();
          g.renderCurrentFrame();
          const stats = g.getBakedAoSectorStats();
          const vram = g.auditVram();
          const mipChecks = record ? inspectLiveAoMipCaps() : [];
          const row = {
            sector: lvl,
            totalMB: vram.totalMB,
            texMB: vram.texMB,
            gpuTex: vram.counts.rendererTextures,
            residentCount: stats.residentCount,
            expected: expectedResident[lvl],
            disposes: stats.disposes,
            mipChecked: mipChecks.length,
            mipCapOk: mipChecks.every((c) => c.ok),
          };
          if (record) tables.push(row);
          return { row, mipChecks };
        };

        // Warmup full S1 -> S2 -> S3 -> S1 pass so all non-AO sector textures/shaders are initialized
        await runCycle(1, false);
        await runCycle(2, false);
        await runCycle(3, false);
        const s1Base = (await runCycle(1, true)).row;
        const s2Res = await runCycle(2, true);
        const s3Res = await runCycle(3, true);
        const s1FinalRes = await runCycle(1, true);
        const s2Row = s2Res.row;
        const s3Row = s3Res.row;
        const s1Final = s1FinalRes.row;
        const allMipChecks = [...s2Res.mipChecks, ...s3Res.mipChecks, ...s1FinalRes.mipChecks];
        const mipCapOk = tables.every((r) => r.mipCapOk) && allMipChecks.some((c) => c.expectedLevels === ${BAKED_AO_MIP_LEVELS} && c.glImmutableLevels === ${BAKED_AO_MIP_LEVELS});

        const gpuTexLeak = s1Final.gpuTex - s1Base.gpuTex;
        const residentOk = tables.every((r) => r.residentCount === r.expected);
        const disposesOk = s1Final.disposes > s1Base.disposes;
        return {
          tables,
          texLeak: gpuTexLeak,
          residentOk,
          disposesOk,
          mipCapOk,
          mipCheckedCount: allMipChecks.length,
          s1BaseGpuTex: s1Base.gpuTex,
          s1FinalGpuTex: s1Final.gpuTex,
          s2TotalMB: s2Row.totalMB,
          s3TotalMB: s3Row.totalMB,
        };
      } finally {
        g.startLoop?.();
      }
    })()`
    );

    const gpuMipBleedCheck = await evalAsync(session, GPU_AO_MIP_READPIXELS_EXPR);

    console.table(results);
    console.table(stageRows);
    console.table(sectorSwapCheck.tables);
    console.log('GPU R8 Mip-Cap readPixels Anti-Bleed (LOD 0/1/2/4/6):', JSON.stringify(gpuMipBleedCheck));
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
    console.log(
      'Sector AO Swap & Anti-Leak check:',
      JSON.stringify({
        texLeak: sectorSwapCheck.texLeak,
        residentOk: sectorSwapCheck.residentOk,
        disposesOk: sectorSwapCheck.disposesOk,
        mipCapOk: sectorSwapCheck.mipCapOk,
        mipCheckedCount: sectorSwapCheck.mipCheckedCount,
        s1BaseGpuTex: sectorSwapCheck.s1BaseGpuTex,
        s1FinalGpuTex: sectorSwapCheck.s1FinalGpuTex,
      })
    );

    if (
      session.errors.length > 0 ||
      f6Check.openWarnings.length > 0 ||
      f6Check.openWastedKB > 0 ||
      f6Check.afterRtDeltaKB !== 0 ||
      f6Check.texLeak > 0 ||
      f6Check.geoLeak > 0 ||
      !sectorSwapCheck.residentOk ||
      !sectorSwapCheck.disposesOk ||
      !sectorSwapCheck.mipCapOk ||
      !gpuMipBleedCheck?.ok ||
      sectorSwapCheck.texLeak > 0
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
