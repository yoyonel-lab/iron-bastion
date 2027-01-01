#!/usr/bin/env node
/**
 * Real WebGL2 GLSL Compile & Link CI Gate for Sector 04 (S4).
 *
 * Boots index.html?demo=s4-island&noattract=1 in headless Chromium (SwiftShader in CI,
 * resolveDefaultGpu() locally), forces every S4 mesh visible with count >= 1, compiles
 * s4.islandGroup, renders 2 frames via postfx.render(), and asserts every WebGL2 program
 * links cleanly with glError === 0 and zero WebGL/shader console errors.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { getFreePort, openSession, waitFrames, waitProcessExit, waitUntil } from './lib/cdp.mjs';
import { startServeSh } from './lib/adb_cdp.mjs';

const VIEWPORT = Object.freeze({ width: 1280, height: 720, mobile: false, touch: false });
const MIN_TOTAL_PROGRAMS = 15;
const MIN_S4_PROGRAMS = 5;
const SHADER_CONSOLE_RE = /webgl|shader|glsl|program|link|compile|three\.webglprogram/i;

function buildCompileAndAuditScript() {
  return `(() => {
    const g = window.__IRON_BASTION__;
    const s4 = window.__IRON_BASTION_S4__;
    const gl = g.renderer.getContext();
    const islandGroup = s4.islandGroup;
    if (!islandGroup) return { ok: false, error: 's4.islandGroup missing' };

    const saved = [];
    const s4Materials = new Set();
    const meshNames = [];

    islandGroup.traverse((obj) => {
      if (!obj) return;
      if (obj.isMesh || obj.isInstancedMesh || obj.isGroup) {
        const isInst = Boolean(obj.isInstancedMesh);
        saved.push({ obj, visible: obj.visible, isInst, count: isInst ? obj.count : 0 });
        obj.visible = true;
        if (isInst && obj.count < 1) obj.count = 1;
      }
      if (obj.isMesh) {
        meshNames.push(obj.name || '(unnamed)');
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m) s4Materials.add(m);
        }
      }
    });

    while (gl.getError() !== gl.NO_ERROR) {
      // Drain any pre-existing unrelated errors before auditing S4 compile/link.
    }

    let compileError = null;
    try {
      g.renderer.compile(islandGroup, g.camera, g.scene);
      g.postfx.render();
      g.postfx.render();
    } catch (err) {
      compileError = String(err && err.stack ? err.stack : err);
    } finally {
      for (const s of saved) {
        s.obj.visible = s.visible;
        if (s.isInst) s.obj.count = s.count;
      }
    }

    const glError = gl.getError();
    const programs = Array.isArray(g.renderer.info?.programs) ? g.renderer.info.programs : [];
    const programFailures = [];
    let linkedCount = 0;

    for (const p of programs) {
      const prog = p?.program;
      const isProg = Boolean(prog && gl.isProgram(prog));
      const linked = isProg && Boolean(gl.getProgramParameter(prog, gl.LINK_STATUS));
      const runnable = p?.diagnostics ? p.diagnostics.runnable !== false : true;
      if (isProg && linked && runnable) {
        linkedCount++;
      } else {
        const progLog = isProg ? gl.getProgramInfoLog(prog) || '' : 'not a WebGLProgram';
        let vertLog = p?.diagnostics?.vertexShader?.log || '';
        let fragLog = p?.diagnostics?.fragmentShader?.log || '';
        if (isProg && !vertLog && !fragLog) {
          const shaders = gl.getAttachedShaders(prog) || [];
          for (const sh of shaders) {
            if (gl.getShaderParameter(sh, gl.COMPILE_STATUS)) continue;
            const log = gl.getShaderInfoLog(sh) || '';
            if (gl.getShaderParameter(sh, gl.SHADER_TYPE) === gl.VERTEX_SHADER) vertLog = log;
            else fragLog = log;
          }
        }
        programFailures.push({
          name: p?.name || '(unnamed)',
          cacheKey: p?.cacheKey ? String(p.cacheKey).slice(0, 80) : '',
          isProg,
          linked,
          runnable,
          progLog: progLog.trim(),
          vertLog: vertLog.trim(),
          fragLog: fragLog.trim(),
        });
      }
    }

    const s4ProgramIds = new Set();
    const s4MatProps = g.renderer.properties;
    for (const m of s4Materials) {
      const props = s4MatProps?.get?.(m);
      if (props?.currentProgram) s4ProgramIds.add(props.currentProgram);
      if (props?.programs && typeof props.programs.values === 'function') {
        for (const pr of props.programs.values()) s4ProgramIds.add(pr);
      }
    }

    return {
      ok: !compileError && programFailures.length === 0 && glError === 0,
      compileError,
      glError,
      totalPrograms: programs.length,
      linkedCount,
      s4MaterialCount: s4Materials.size,
      s4ProgramCount: s4ProgramIds.size,
      meshCount: meshNames.length,
      meshNames,
      programFailures,
    };
  })()`;
}

function collectFailures(audit, shaderConsoleErrors) {
  const failures = [];
  if (audit.compileError) failures.push(`compile/render threw: ${audit.compileError}`);
  if (audit.glError !== 0) failures.push(`gl.getError()=${audit.glError}`);
  if (audit.totalPrograms < MIN_TOTAL_PROGRAMS || audit.linkedCount < MIN_TOTAL_PROGRAMS) {
    failures.push(`linked programs ${audit.linkedCount}/${audit.totalPrograms} < required ${MIN_TOTAL_PROGRAMS}`);
  }
  const s4Count = Math.max(audit.s4ProgramCount, audit.s4MaterialCount);
  if (s4Count < MIN_S4_PROGRAMS) {
    failures.push(
      `s4 programs/materials ${audit.s4ProgramCount}/${audit.s4MaterialCount} < required ${MIN_S4_PROGRAMS}`
    );
  }
  for (const pf of audit.programFailures || []) {
    const detail = pf.fragLog || pf.vertLog || pf.progLog || 'unknown link error';
    failures.push(`program ${pf.name} [${pf.cacheKey}] linked=${pf.linked} runnable=${pf.runnable} :: ${detail}`);
  }
  for (const msg of shaderConsoleErrors) failures.push(`console: ${msg}`);
  return failures;
}

export async function runS4GlslCheck() {
  const port = await getFreePort();
  const server = await startServeSh(port);
  const shaderConsoleErrors = [];
  let session = null;
  let cleanupPromise = null;

  const cleanup = () =>
    (cleanupPromise ??= (async () => {
      try {
        await session?.close?.();
      } catch {}
      try {
        server?.kill?.('SIGTERM');
        await waitProcessExit(server);
      } catch {}
    })());

  const onSigInt = () => {
    void cleanup().finally(() => process.exit(130));
  };
  const onSigTerm = () => {
    void cleanup().finally(() => process.exit(143));
  };
  process.once('SIGINT', onSigInt);
  process.once('SIGTERM', onSigTerm);

  try {
    const url = `http://127.0.0.1:${port}/index.html?demo=s4-island&noattract=1`;
    session = await openSession(url, 'S4_GLSL_CI', VIEWPORT, {
      extraFlags: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'],
      onConsole: (level, text) => {
        if ((level === 'error' || level === 'warning') && SHADER_CONSOLE_RE.test(String(text || ''))) {
          if (level === 'error') shaderConsoleErrors.push(String(text));
        }
      },
    });

    await waitUntil(
      session.evalJS,
      'Boolean(window.__IRON_BASTION__ && window.__IRON_BASTION_S4__ && window.__IRON_BASTION__.postfx)',
      { label: 'S4 island ready', timeoutMs: 45000 }
    );
    await waitFrames(session.call, 4);

    const audit = await session.evalJS(buildCompileAndAuditScript());
    if (!audit) throw new Error('S4 GLSL audit returned empty result');

    const consoleErrors = (session.errors || []).filter((e) => SHADER_CONSOLE_RE.test(String(e || '')));
    const allShaderErrors = [...new Set([...shaderConsoleErrors, ...consoleErrors])];
    const failures = collectFailures(audit, allShaderErrors);

    if (failures.length > 0) {
      console.error(`[S4_GLSL_CI] FAIL (${failures.length} issue(s)):`);
      for (const f of failures) console.error(`  - ${f}`);
      return { ok: false, audit, failures };
    }

    console.log(
      `[S4_GLSL_CI] PASS programs=${audit.linkedCount} s4Materials=${audit.s4MaterialCount} s4Programs=${audit.s4ProgramCount} meshes=${audit.meshCount} glError=${audit.glError}`
    );
    return { ok: true, audit, failures: [] };
  } finally {
    process.off('SIGINT', onSigInt);
    process.off('SIGTERM', onSigTerm);
    await cleanup();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runS4GlslCheck()
    .then((res) => {
      if (!res.ok) process.exitCode = 1;
    })
    .catch((err) => {
      console.error(`[S4_GLSL_CI] FAIL: ${err?.stack || err}`);
      process.exitCode = 1;
    });
}
