#!/usr/bin/env node
/**
 * Live Headless WebGL2 GL-Call & Uniform CPU Audit (`task audit:gl-calls`).
 * Measures empirical per-frame GL state/uniform/draw calls (`?glAudit=1`) across
 * S1, S2, S3 (corridor + boss) on `MOBILE` and `HIGH` presets in headless Chromium Vulkan,
 * and evaluates the N2 UBO GO/NO-GO gate (`>= 2%` of measured submit CPU time).
 */
import fs from 'node:fs';
import { getFreePort, startStaticServer, openSession, waitForGame, sleep } from './lib/cdp.mjs';

const DEFAULT_PORT = Number(process.env.GL_AUDIT_PORT || 8091);
const N2_THRESHOLD_PCT = 2.0;

const PROFILES = Object.freeze([
  Object.freeze({
    preset: 'HIGH',
    viewport: Object.freeze({ width: 1920, height: 1080, dpr: 1, mobile: false, touch: false }),
  }),
  Object.freeze({
    preset: 'MOBILE',
    viewport: Object.freeze({ width: 904, height: 407, dpr: 3, mobile: true, touch: true }),
  }),
]);

async function waitForHttpReady(port, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await sleep(100);
  }
  throw new Error(`serve.sh failed on port ${port}`);
}

async function evalStrict(session, expr) {
  const res = await session.call('Runtime.evaluate', {
    expression: expr,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res?.exceptionDetails) {
    throw new Error(`Page eval error: ${JSON.stringify(res.exceptionDetails)}`);
  }
  return res?.result?.value;
}

async function calibrateUniformDriverCost(evalJS) {
  return evalJS(`(() => {
    const tP0 = performance.now();
    let acc = 0;
    for (let i = 0; i < 100000; i++) acc += performance.now() - performance.now();
    const perfNowPairMs = Math.max(0, (performance.now() - tP0) / 100000);

    const c = document.createElement('canvas');
    c.width = 4;
    c.height = 4;
    const gl = c.getContext('webgl2');
    if (!gl) return { perfNowPairMs, matrixCallUs: 0, scalarCallUs: 0, guard: acc };
    const vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, '#version 300 es\\nuniform mat4 uM;uniform vec4 uV;void main(){gl_Position=uM*uV;}');
    gl.compileShader(vs);
    const fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, '#version 300 es\\nprecision mediump float;out vec4 o;void main(){o=vec4(1.0);}');
    gl.compileShader(fs);
    const p = gl.createProgram();
    gl.attachShader(p, vs);
    gl.attachShader(p, fs);
    gl.linkProgram(p);
    gl.useProgram(p);
    const locM = gl.getUniformLocation(p, 'uM');
    const locV = gl.getUniformLocation(p, 'uV');
    const mat = new Float32Array(16);
    mat[0] = mat[5] = mat[10] = mat[15] = 1;

    const N = 100000;
    for (let i = 0; i < 1000; i++) gl.uniformMatrix4fv(locM, false, mat);
    const tM0 = performance.now();
    for (let i = 0; i < N; i++) {
      mat[12] = i * 0.0001;
      gl.uniformMatrix4fv(locM, false, mat);
    }
    const matrixCallUs = ((performance.now() - tM0) * 1000) / N;

    for (let i = 0; i < 1000; i++) gl.uniform4f(locV, 0, 0, 0, 1);
    const tS0 = performance.now();
    for (let i = 0; i < N; i++) gl.uniform4f(locV, i * 0.0001, 0.5, 0.25, 1.0);
    const scalarCallUs = ((performance.now() - tS0) * 1000) / N;

    gl.deleteProgram(p);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return {
      perfNowPairMs: Number(perfNowPairMs.toFixed(7)),
      matrixCallUs: Number(matrixCallUs.toFixed(4)),
      scalarCallUs: Number(scalarCallUs.toFixed(4)),
      guard: acc,
    };
  })()`);
}

async function applyPresetAndMetrics(session, profile) {
  const { preset, viewport } = profile;
  await session.call('Emulation.setDeviceMetricsOverride', {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: viewport.dpr,
    mobile: Boolean(viewport.mobile),
  });
  await evalStrict(
    session,
    `(() => {
    const g = window.__IRON_BASTION__;
    const btn = document.querySelector('.preset-btn[data-preset="${preset}"]');
    if (btn) btn.click();
    else {
      g.settings.preset = '${preset}';
      g.applySettings(true);
    }
    if ('${preset}' === 'HIGH') {
      g.settings.fpsFloor = 0;
      g.settings.resScale = 100;
      g.applySettings(true);
    }
    document.getElementById('btn-play')?.click();
  })()`
  );
  await sleep(500);
}

async function sampleFrames(session, count) {
  return evalStrict(
    session,
    `new Promise((resolve) => {
    const g = window.__IRON_BASTION__;
    const subMs = [];
    const renderStart = g.getLoopStats()?.renderCount ?? 0;
    const auditStart = g.getGlAuditStats()?.totalFrames ?? 0;
    let lastRc = renderStart;
    let ticks = 0;
    function step() {
      ticks++;
      const ls = g.getLoopStats();
      const rc = ls?.renderCount ?? 0;
      if (rc > lastRc) {
        lastRc = rc;
        if (typeof ls?.lastSubCpuMs === 'number') subMs.push(ls.lastSubCpuMs);
      }
      if (subMs.length >= ${count} || ticks >= ${count * 4}) {
        const sorted = [...subMs].sort((a, b) => a - b);
        const avg = subMs.length ? subMs.reduce((a, b) => a + b, 0) / subMs.length : 0;
        const p95 = sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] : 0;
        const sz = g.postfx.getInternalSize();
        const audit = g.getGlAuditStats();
        resolve({
          renderedFrames: subMs.length,
          auditFramesDelta: (audit?.totalFrames ?? 0) - auditStart,
          subAvgMs: Number(avg.toFixed(3)),
          subP95Ms: Number(p95.toFixed(3)),
          internalW: sz.width,
          internalH: sz.height,
          audit,
        });
        return;
      }
      requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  })`
  );
}

async function measureStage(session, stage, driverCost) {
  await evalStrict(
    session,
    `(async () => {
    const g = window.__IRON_BASTION__;
    g.setGlAuditTiming?.(false);
    await ${stage.setupJs};
    await g.whenBakedAoReady?.();
  })()`
  );

  // Warmup 60 frames so the 60-frame circular window only contains this stage (post shader compile)
  await sampleFrames(session, 60);
  const countPass = await sampleFrames(session, 60);
  if (countPass.auditFramesDelta < 50) {
    throw new Error(
      `Stage ${stage.id} rendered only ${countPass.auditFramesDelta} audited frames (expected >= 50)`
    );
  }

  // Separate pass with per-uniform timing enabled (does not pollute Phase 1 lastSubCpuMs)
  await evalStrict(session, 'window.__IRON_BASTION__.setGlAuditTiming?.(true)');
  const timingPass = await sampleFrames(session, 65);
  await evalStrict(session, 'window.__IRON_BASTION__.setGlAuditTiming?.(false)');

  const a = countPass.audit?.avg || {};
  const p95 = countPass.audit?.p95 || {};
  const rawUniformMs = timingPass.audit?.avg?.uniformMs ?? 0;
  const selfCostMs = (a.uniform || 0) * driverCost.perfNowPairMs;
  const calUniformMs = Math.max(0, rawUniformMs - selfCostMs);
  const microEstMs =
    ((a.uniformMatrix || 0) * driverCost.matrixCallUs + (a.uniformScalar || 0) * driverCost.scalarCallUs) / 1000;
  const subMs = Math.max(0.001, countPass.subAvgMs || a.frameCpuMs || 0.001);
  const shareCalPct = (calUniformMs / subMs) * 100;
  const shareMicroPct = (microEstMs / subMs) * 100;

  return {
    stage: stage.id,
    frames: countPass.renderedFrames,
    internalSize: `${countPass.internalW}x${countPass.internalH}`,
    useProgram: Math.round(a.useProgram || 0),
    bindTexture: Math.round(a.bindTexture || 0),
    bindVertexArray: Math.round(a.bindVertexArray || 0),
    uniform: Math.round(a.uniform || 0),
    uniformP95: Math.round(p95.uniform || 0),
    uniformMatrix: Math.round(a.uniformMatrix || 0),
    uniformScalar: Math.round(a.uniformScalar || 0),
    draw: Math.round(a.draw || 0),
    subAvgMs: Number(countPass.subAvgMs.toFixed(3)),
    subP95Ms: Number(countPass.subP95Ms.toFixed(3)),
    uniformCalMs: Number(calUniformMs.toFixed(4)),
    uniformMicroMs: Number(microEstMs.toFixed(4)),
    shareCalPct: Number(shareCalPct.toFixed(2)),
    shareMicroPct: Number(shareMicroPct.toFixed(2)),
  };
}

async function measureStageUniformShareAbba(session, stage, liveSubAvgMs) {
  await evalStrict(
    session,
    `(async () => {
      const g = window.__IRON_BASTION__;
      await ${stage.setupJs};
      await g.whenBakedAoReady?.();
    })()`
  );
  // Deterministic frozen-frame ABBA (1x vs 10x idempotent gl.uniform* calls on identical scene state,
  // 9x amplified signal across short 5-frame bursts with rAF yields to prevent 1080p Vulkan queue stalls).
  return evalStrict(
    session,
    `(async () => {
      const g = window.__IRON_BASTION__;
      const gl = g.renderer.getContext();
      const uMethods = [
        'uniform1f','uniform2f','uniform3f','uniform4f',
        'uniform1i','uniform2i','uniform3i','uniform4i',
        'uniform1ui','uniform2ui','uniform3ui','uniform4ui',
        'uniform1fv','uniform2fv','uniform3fv','uniform4fv',
        'uniform1iv','uniform2iv','uniform3iv','uniform4iv',
        'uniform1uiv','uniform2uiv','uniform3uiv','uniform4uiv',
        'uniformMatrix2fv','uniformMatrix3fv','uniformMatrix4fv',
        'uniformMatrix2x3fv','uniformMatrix3x2fv','uniformMatrix2x4fv',
        'uniformMatrix4x2fv','uniformMatrix3x4fv','uniformMatrix4x3fv',
      ];
      let multiplier = 1;
      const saved = [];
      for (const name of uMethods) {
        if (typeof gl[name] !== 'function') continue;
        const hadOwn = Object.prototype.hasOwnProperty.call(gl, name);
        const ownDesc = hadOwn ? Object.getOwnPropertyDescriptor(gl, name) : null;
        const orig = gl[name];
        saved.push({ name, hadOwn, ownDesc });
        gl[name] = function uniformAbbaWrap() {
          for (let k = 1; k < multiplier; k++) orig.apply(this, arguments);
          return orig.apply(this, arguments);
        };
      }
      g.stopLoop?.();
      const legData = { 1: [], 10: [] };
      const FRAMES_PER_LEG = 5;
      const nextRaf = () => new Promise((r) => requestAnimationFrame(r));
      try {
        for (let w = 0; w < 6; w++) {
          g.renderCurrentFrame();
          await nextRaf();
        }
        const legs = [1, 10, 10, 1, 10, 1, 1, 10, 1, 10];
        for (const m of legs) {
          multiplier = m;
          g.renderCurrentFrame();
          await nextRaf();
          const t0 = performance.now();
          for (let i = 0; i < FRAMES_PER_LEG; i++) g.renderCurrentFrame();
          legData[m].push((performance.now() - t0) / FRAMES_PER_LEG);
          await nextRaf();
        }
      } finally {
        for (const r of saved) {
          if (r.hadOwn && r.ownDesc) Object.defineProperty(gl, r.name, r.ownDesc);
          else delete gl[r.name];
        }
        g.startLoop?.();
      }
      const median = (arr) => {
        const s = [...arr].sort((a, b) => a - b);
        const mid = Math.floor(s.length / 2);
        return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
      };
      const m1 = median(legData[1]);
      const m10 = median(legData[10]);
      const deltaPer1xMs = Math.max(0, (m10 - m1) / 9);
      const denomMs = Math.max(0.001, ${Number(liveSubAvgMs)});
      return {
        stage: ${JSON.stringify(stage.id)},
        batch1xMedMs: Number(m1.toFixed(4)),
        batch10xMedMs: Number(m10.toFixed(4)),
        estUniform1xMs: Number(deltaPer1xMs.toFixed(4)),
        liveSubAvgMs: Number(denomMs.toFixed(3)),
        shareAbbaPct: Number(((deltaPer1xMs / denomMs) * 100).toFixed(2)),
      };
    })()`
  );
}

async function runProfile(port, profile) {
  const { preset, viewport } = profile;
  const url = `http://127.0.0.1:${port}/index.html?noattract=1&glAudit=1`;
  const session = await openSession(url, `GL_AUDIT_${preset}`, viewport, { gpu: 'vulkan' });
  try {
    await waitForGame(session.evalJS);
    await applyPresetAndMetrics(session, profile);
    const glRenderer = await evalStrict(
      session,
      `(() => {
        const gl = window.__IRON_BASTION__.renderer.getContext();
        const dbg = gl.getExtension('WEBGL_debug_renderer_info');
        return dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      })()`
    );
    const driverCost = await calibrateUniformDriverCost((expr) => evalStrict(session, expr));
    const stages = await evalStrict(session, 'window.__IRON_BASTION__.getBenchmarkStages()');
    const rows = [];
    for (const stage of stages) rows.push(await measureStage(session, stage, driverCost));
    // Measure empirical 1x vs 10x ABBA uniform CPU delta on S1 and S3 corridors
    const abba = [];
    for (const idx of [0, 4])
      abba.push(await measureStageUniformShareAbba(session, stages[idx], rows[idx].subAvgMs));
    return { preset, viewport, glRenderer, driverCost, rows, abba };
  } finally {
    await session.close();
  }
}

async function runOverheadCheck(port) {
  const vp = PROFILES[0].viewport;
  const measureNoAudit = async (glAuditFlag) => {
    const s = await openSession(
      `http://127.0.0.1:${port}/index.html?noattract=1&glAudit=${glAuditFlag}`,
      `GL_AUDIT_AB_${glAuditFlag}`,
      vp,
      { gpu: 'vulkan' }
    );
    try {
      await waitForGame(s.evalJS);
      await applyPresetAndMetrics(s, PROFILES[0]);
      await evalStrict(
        s,
        `(async () => {
        const g = window.__IRON_BASTION__;
        const st = g.getBenchmarkStages()[0];
        await g.playReplayCut(st.replayCut.replayUrl, { startTick: st.replayCut.startTick, endTick: st.replayCut.endTick, loop: true });
        await g.whenBakedAoReady?.();
      })()`
      );
      await sampleFrames(s, 60);
      return await sampleFrames(s, 60);
    } finally {
      await s.close();
    }
  };
  const off = await measureNoAudit(0);
  const on = await measureNoAudit(1);
  return {
    offSubAvgMs: off.subAvgMs,
    onSubAvgMs: on.subAvgMs,
    offAuditActive: Boolean(off.audit),
    onAuditActive: Boolean(on.audit),
    offFrames: off.renderedFrames,
    onFrames: on.renderedFrames,
  };
}

function parseOutArg(argv) {
  const idx = argv.indexOf('--out');
  return idx >= 0 ? argv[idx + 1] : null;
}

async function main() {
  const outPath = parseOutArg(process.argv.slice(2));
  let port = DEFAULT_PORT;
  let server = null;
  try {
    server = startStaticServer(port);
    try {
      await waitForHttpReady(port);
    } catch {
      server.kill();
      port = await getFreePort();
      server = startStaticServer(port);
      await waitForHttpReady(port);
    }

    const overhead = await runOverheadCheck(port);
    const profiles = [];
    for (const profile of PROFILES) profiles.push(await runProfile(port, profile));

    const allRows = profiles.flatMap((p) => p.rows);
    const allAbba = profiles.flatMap((p) => p.abba || []);
    const maxShareMicroPct = Math.max(...allRows.map((r) => r.shareMicroPct));
    const maxShareCalPct = Math.max(...allRows.map((r) => r.shareCalPct));
    const maxShareAbbaPct = allAbba.length ? Math.max(...allAbba.map((a) => a.shareAbbaPct)) : 0;
    const maxUniformCount = Math.max(...allRows.map((r) => r.uniform));
    // Gate N2 uses the direct in-engine ABBA uniform submit isolation (or micro-bench fallback)
    // because per-call performance.now() timing on 600 calls/frame suffers 100us timer quantization jitter.
    const n2Verdict = maxShareAbbaPct >= N2_THRESHOLD_PCT ? 'GO' : 'NO-GO';

    const report = {
      port,
      gpu: 'vulkan',
      n2ThresholdPct: N2_THRESHOLD_PCT,
      n2Verdict,
      maxUniformCount,
      maxShareMicroPct,
      maxShareCalPct,
      maxShareAbbaPct,
      overhead,
      profiles,
    };

    console.log('\n=== Iron Bastion WebGL2 GL-Call & Uniform Audit (?glAudit=1) ===');
    console.log(
      `Prod gate (glAudit=0): active=${overhead.offAuditActive} frames=${overhead.offFrames} subAvg=${overhead.offSubAvgMs}ms | glAudit=1: active=${overhead.onAuditActive} frames=${overhead.onFrames} subAvg=${overhead.onSubAvgMs}ms`
    );
    for (const p of profiles) {
      console.log(
        `\n[${p.preset}] renderer="${p.glRenderer}" viewport=${p.viewport.width}x${p.viewport.height} DPR=${p.viewport.dpr} | driver matrix=${p.driverCost.matrixCallUs}us scalar=${p.driverCost.scalarCallUs}us perfNowPair=${p.driverCost.perfNowPairMs}ms`
      );
      console.table(p.rows);
      if (p.abba?.length) {
        console.log(`[${p.preset}] ABBA 1x vs 10x uniform submit isolation (10 legs x 5 frames):`);
        console.table(p.abba);
      }
    }
    console.log(
      `\nN2 Gate (UBO >= ${N2_THRESHOLD_PCT}% submit CPU): ${n2Verdict} (maxAbba=${maxShareAbbaPct.toFixed(2)}%, maxMicro=${maxShareMicroPct.toFixed(2)}%, perCallTimer=${maxShareCalPct.toFixed(2)}%, maxUniforms=${maxUniformCount}/frame)`
    );

    if (outPath) {
      fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
      console.log(`Saved JSON report to ${outPath}`);
    }
  } finally {
    if (server && !server.killed) server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
