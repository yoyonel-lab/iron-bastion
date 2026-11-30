#!/usr/bin/env node
/**
 * Scientific GPU Texture Cache Locality Benchmark (Poisson PCF Radius, IGN Quad Coherence, DEPTH16 vs DEPTH24)
 *
 * Dual-protocol, cross-platform (Desktop Linux Intel/AMD/NVIDIA via Vulkan ANGLE + Android Redmi via ADB CDP):
 *  - Protocol A: Controlled fullscreen WebGL2 microbenchmark sampling real non-compressible 1024x2048
 *    DEPTH_COMPONENT24 & DEPTH_COMPONENT16 textures with exact Iron Bastion Vogel/Poisson + IGN shaders.
 *    Uses randomized interleaved rounds, GPU warm-up, EXT_disjoint_timer_query_webgl2 (when exposed),
 *    and VSync-free multi-pass gl.finish()+readPixels GPU fence timing.
 *  - Protocol B: Real in-game Iron Bastion S2 Boss Combat frozen-tick sweep via staticShadows.setTuning({ pcfRadiusMul })
 *    measuring end-to-end 3D scene pass GPU impact (VSync-free postfx.render() burst + GPU timer queries).
 *
 * Usage:
 *   node ./scripts/bench_shadow_cache.mjs --desktop [--out /tmp/shadow-cache-desktop.json]
 *   node ./scripts/bench_shadow_cache.mjs --adb [--serial <DEVICE_IP:PORT>] [--browser com.android.chrome] [--out /tmp/shadow-cache-adb.json]
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getFreePort, openSession, sleep, startStaticServer, waitForGame } from './lib/cdp.mjs';

const ARG_VALUE_HANDLERS = {
  '--serial': (opts, v) => (opts.serial = v),
  '--browser': (opts, v) => (opts.browser = v),
  '--out': (opts, v) => (opts.out = v),
  '--rounds': (opts, v) => (opts.rounds = Number(v) || 7),
  '--game-rounds': (opts, v) => (opts.gameRounds = Number(v) || 5),
  '--presets': (opts, v) => (opts.presets = v.split(',').filter(Boolean)),
};

function parseArgs(argv) {
  const opts = {
    mode: 'desktop',
    serial: '',
    browser: process.env.ANDROID_BROWSER || 'com.brave.browser',
    out: '',
    rounds: 7,
    gameRounds: 5,
    presets: [],
    skipA: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--adb') opts.mode = 'adb';
    else if (a === '--desktop') opts.mode = 'desktop';
    else if (a === '--skip-a') opts.skipA = true;
    else if (ARG_VALUE_HANDLERS[a] && argv[i + 1]) ARG_VALUE_HANDLERS[a](opts, argv[++i]);
  }
  if (!opts.out) opts.out = `/tmp/iron-bastion-shadow-cache-${opts.mode}.json`;
  return opts;
}

function readLinuxGpuTelemetry() {
  const base = '/sys/class/drm/card0/gt/gt0';
  const readNum = (name) => {
    try {
      return Number(fs.readFileSync(path.join(base, name), 'utf8').trim());
    } catch {
      return null;
    }
  };
  return {
    platform: 'linux-desktop',
    rpsActFreqMhz: readNum('rps_act_freq_mhz'),
    rpsCurFreqMhz: readNum('rps_cur_freq_mhz'),
    rpsMaxFreqMhz: readNum('rps_max_freq_mhz'),
    throttleStatus: readNum('throttle_reason_status'),
    throttleThermal: readNum('throttle_reason_thermal'),
  };
}

function adb(serial, args) {
  const full = serial ? ['-s', serial, ...args] : args;
  return execFileSync('adb', full, { encoding: 'utf8', timeout: 20000 }).trim();
}

function detectAdbSerial(explicit) {
  if (explicit) return explicit;
  const out = adb(null, ['devices']);
  const ready = out
    .split('\n')
    .slice(1)
    .map((l) => l.trim().split(/\s+/))
    .filter((p) => p[0] && p[1] === 'device')
    .map((p) => p[0]);
  if (ready.length !== 1) {
    throw new Error(`Expected 1 ready ADB device, found ${ready.length}: ${ready.join(', ')}`);
  }
  return ready[0];
}

function readAndroidTelemetry(serial) {
  const thermalRaw = adb(serial, ['shell', 'dumpsys thermalservice']);
  const statusMatch = /Thermal Status:\s*(\d+)/.exec(thermalRaw);
  const temps = {};
  for (const m of thermalRaw.matchAll(
    /Temperature\{mValue=([0-9.]+),\s*mType=\d+,\s*mName=([^,]+),\s*mStatus=(\d+)\}/g
  )) {
    const key = m[2].trim();
    const val = Number(m[1]);
    if (!(key in temps) || val > temps[key]) temps[key] = val;
  }
  const model = adb(serial, ['shell', 'getprop ro.product.model']);
  const soc = adb(serial, ['shell', 'getprop ro.hardware']);
  const androidVer = adb(serial, ['shell', 'getprop ro.build.version.release']);
  return {
    platform: 'android-adb',
    model,
    soc,
    androidVer,
    thermalStatus: statusMatch ? Number(statusMatch[1]) : null,
    tempsC: temps,
  };
}

function resolveAndroidBrowserActivity(serial, pkg) {
  const out = adb(serial, [
    'shell',
    'cmd package resolve-activity --brief -a android.intent.action.VIEW -d https://example.com ' + pkg,
  ]);
  const lines = out
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.includes('/'));
  return lines[lines.length - 1] || `${pkg}/com.google.android.apps.chrome.Main`;
}

async function openAndroidCdpSession({ serial, browser, httpPort, queryPath }) {
  const cdpPort = await getFreePort();
  const socketName = 'chrome_devtools_remote';

  // Reverse HTTP port so Android accesses http://127.0.0.1:<httpPort> reliably regardless of LAN firewall
  adb(serial, ['reverse', `tcp:${httpPort}`, `tcp:${httpPort}`]);

  // Force landscape so game resolution matches real gameplay aspect ratio
  try {
    adb(serial, ['shell', 'wm user-rotation lock 1']);
  } catch {
    // ignore
  }

  const url = `http://127.0.0.1:${httpPort}/${queryPath}`;
  const activity = resolveAndroidBrowserActivity(serial, browser);
  adb(serial, ['shell', `am start -a android.intent.action.VIEW -d "${url}" -n "${activity}"`]);
  await sleep(1800);

  adb(serial, ['forward', `tcp:${cdpPort}`, `localabstract:${socketName}`]);

  let target = null;
  for (let i = 0; i < 40; i++) {
    try {
      const pages = await (
        await fetch(`http://127.0.0.1:${cdpPort}/json`, { signal: AbortSignal.timeout(3000) })
      ).json();
      target = pages.find((p) => p.type === 'page' && p.url.includes(`127.0.0.1:${httpPort}`));
      if (target) break;
    } catch {
      // retry
    }
    await sleep(250);
  }
  if (!target) {
    try {
      adb(serial, ['forward', '--remove', `tcp:${cdpPort}`]);
    } catch {}
    try {
      adb(serial, ['reverse', '--remove', `tcp:${httpPort}`]);
    } catch {}
    try {
      adb(serial, ['shell', 'wm user-rotation free']);
    } catch {}
    throw new Error(`Android CDP page target not found for ${browser} at ${url}`);
  }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let seq = 1;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    }
  });

  const call = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });

  const evalJS = async (expression) => {
    const res = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (res?.exceptionDetails) {
      throw new Error(`Browser eval exception: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res?.result?.value;
  };

  await call('Runtime.enable');
  await call('Page.enable');

  const cleanup = async () => {
    try {
      ws.close();
    } catch {
      // ignore
    }
    try {
      const pages = await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json();
      for (const p of pages) {
        if (p.url?.includes(`127.0.0.1:${httpPort}`)) {
          await fetch(`http://127.0.0.1:${cdpPort}/json/close/${p.id}`).catch(() => {});
        }
      }
    } catch {
      // ignore
    }
    try {
      adb(serial, ['forward', '--remove', `tcp:${cdpPort}`]);
    } catch {
      // ignore
    }
    try {
      adb(serial, ['reverse', '--remove', `tcp:${httpPort}`]);
    } catch {
      // ignore
    }
    try {
      adb(serial, ['shell', 'wm user-rotation free']);
    } catch {
      // ignore
    }
  };

  return { evalJS, call, cleanup };
}

/**
 * Browser-side Protocol A expression:
 * Isolated WebGL2 Texture Cache Locality microbenchmark.
 * Uses non-compressible 1024x2048 DEPTH24 & DEPTH16 textures (prevents HiZ/AFBC constant fast-clear shortcuts!)
 * and sweeps Poisson radius, tap count (1/4/8), IGN quad rotation (ON/OFF), and depth format (D24/D16)
 * across shuffled interleaved rounds.
 */
function buildProtocolAExpression(rounds) {
  return `(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 16;
    canvas.height = 16;
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      depth: false,
      stencil: false,
      alpha: false,
      powerPreference: 'high-performance',
    });
    if (!gl) throw new Error('WebGL2 unavailable for Protocol A');

    const dbgExt = gl.getExtension('WEBGL_debug_renderer_info');
    const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const gpuInfo = {
      vendor: dbgExt ? gl.getParameter(dbgExt.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR),
      renderer: dbgExt ? gl.getParameter(dbgExt.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
      version: gl.getParameter(gl.VERSION),
      timerQuerySupported: Boolean(timerExt),
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE),
    };

    const TEX_W = 1024;
    const TEX_H = 2048;
    const OUT_W = 1024;
    const OUT_H = 1024;

    function compile(type, src) {
      const sh = gl.createShader(type);
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error('Shader compile error: ' + gl.getShaderInfoLog(sh));
      }
      return sh;
    }

    function link(vsSrc, fsSrc) {
      const p = gl.createProgram();
      const vs = compile(gl.VERTEX_SHADER, vsSrc);
      const fs = compile(gl.FRAGMENT_SHADER, fsSrc);
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
        throw new Error('Program link error: ' + gl.getProgramInfoLog(p));
      }
      return p;
    }

    const FULLSCREEN_VS = \`#version 300 es
      precision highp float;
      const vec2 POS[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));
      void main() { gl_Position = vec4(POS[gl_VertexID], 0.0, 1.0); }
    \`;

    // Fill depth texture with deterministic non-compressible high-frequency depth patterns
    // so Intel HiZ / Mali AFBC cannot fast-clear or zero-compress tiles.
    const DEPTH_FILL_FS = \`#version 300 es
      precision highp float;
      out vec4 oCol;
      void main() {
        vec2 p = gl_FragCoord.xy;
        float h = fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
        float ridges = 0.5 + 0.35 * sin(p.x * 0.07) * cos(p.y * 0.05) + 0.14 * h;
        gl_FragDepth = clamp(ridges, 0.02, 0.98);
        oCol = vec4(gl_FragDepth, 0.0, 0.0, 1.0);
      }
    \`;

    function buildPcfFs(taps, useIgn) {
      const rotExpr = useIgn
        ? \`float ang = 6.2831853 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
           float sa = sin(ang), ca = cos(ang);
           mat2 rot = mat2(ca, -sa, sa, ca);\`
        : \`mat2 rot = mat2(1.0);\`;

      let sampleBody = '';
      if (taps === 1) {
        sampleBody = \`float s = texture(uShadowMap, uv).r >= cmpDepth ? 1.0 : 0.0;\`;
      } else if (taps === 4) {
        sampleBody = \`
          float s = 0.0;
          s += texture(uShadowMap, uv + (rot * vec2( 0.354,  0.000)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2(-0.452,  0.414)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2( 0.069, -0.788)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2( 0.569,  0.742)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s *= 0.25;\`;
      } else {
        sampleBody = \`
          float s = 0.0;
          s += texture(uShadowMap, uv + (rot * vec2( 0.250,  0.000)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2(-0.319,  0.292)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2( 0.049, -0.557)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2( 0.402,  0.525)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2(-0.745, -0.088)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2( 0.668, -0.491)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2(-0.200,  0.879)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s += texture(uShadowMap, uv + (rot * vec2(-0.440, -0.863)) * rad).r >= cmpDepth ? 1.0 : 0.0;
          s *= 0.125;\`;
      }
      return \`#version 300 es
        precision highp float;
        uniform highp sampler2D uShadowMap;
        uniform float uRadiusMul;
        uniform float uPassIdx;
        out vec4 oCol;
        void main() {
          vec2 texelSize = vec2(1.0 / 1024.0, 1.0 / 2048.0);
          // Full 1024x2048 working set sweep (2x vertical stride covers 100% of 8MB D24 / 4MB D16)
          vec2 uv = fract((gl_FragCoord.xy * vec2(1.0, 2.0) + vec2(uPassIdx * 13.0, uPassIdx * 29.0)) * texelSize);
          float cmpDepth = 0.50 + 0.01 * sin(uPassIdx);
          vec2 rad = texelSize * (2.35 * uRadiusMul);
          \${rotExpr}
          \${sampleBody}
          oCol = vec4(s * 0.01, 0.0, 0.0, 1.0);
        }
      \`;
    }

    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);

    function createFilledDepthTexture(internalFormat, type) {
      const depthTex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, depthTex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, TEX_W, TEX_H, 0, gl.DEPTH_COMPONENT, type, null);

      const dummyCol = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, dummyCol);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, TEX_W, TEX_H, 0, gl.RED, gl.UNSIGNED_BYTE, null);

      const fbo = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTex, 0);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dummyCol, 0);
      const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (st !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error('Depth fill FBO incomplete: 0x' + st.toString(16));
      }

      const fillProg = link(FULLSCREEN_VS, DEPTH_FILL_FS);
      gl.viewport(0, 0, TEX_W, TEX_H);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.ALWAYS);
      gl.depthMask(true);
      gl.useProgram(fillProg);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.finish();

      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(dummyCol);
      gl.deleteProgram(fillProg);
      return depthTex;
    }

    const texD24 = createFilledDepthTexture(gl.DEPTH_COMPONENT24, gl.UNSIGNED_INT);
    const texD16 = createFilledDepthTexture(gl.DEPTH_COMPONENT16, gl.UNSIGNED_SHORT);

    const outTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, outTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, OUT_W, OUT_H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);

    const outFbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, outTex, 0);
    gl.viewport(0, 0, OUT_W, OUT_H);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);

    const progs = {
      p1: link(FULLSCREEN_VS, buildPcfFs(1, false)),
      p4_ign: link(FULLSCREEN_VS, buildPcfFs(4, true)),
      p8_ign: link(FULLSCREEN_VS, buildPcfFs(8, true)),
      p8_noign: link(FULLSCREEN_VS, buildPcfFs(8, false)),
    };
    const locs = {};
    for (const [k, p] of Object.entries(progs)) {
      locs[k] = {
        map: gl.getUniformLocation(p, 'uShadowMap'),
        rad: gl.getUniformLocation(p, 'uRadiusMul'),
        pass: gl.getUniformLocation(p, 'uPassIdx'),
      };
    }

    const pxBuf = new Uint8Array(4);
    async function measureBurst(progKey, tex, rMul, passes) {
      const p = progs[progKey];
      const l = locs[progKey];
      gl.useProgram(p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(l.map, 0);
      gl.uniform1f(l.rad, rMul);

      // Flush prior work before starting timer
      gl.finish();

      let q = null;
      if (timerExt) {
        q = gl.createQuery();
        gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
      }
      const t0 = performance.now();
      for (let i = 0; i < passes; i++) {
        gl.uniform1f(l.pass, i);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      }
      if (q) gl.endQuery(timerExt.TIME_ELAPSED_EXT);
      // Force GPU pipeline drain (readPixels + finish guarantees completion even when drivers defer finish)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pxBuf);
      gl.finish();
      const fenceMs = performance.now() - t0;

      let gpuTimerMs = null;
      if (q) {
        for (let spin = 0; spin < 200; spin++) {
          if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
          await new Promise((r) => setTimeout(r, 1));
        }
        const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
        if (!disjoint && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
          gpuTimerMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6;
        }
        gl.deleteQuery(q);
      }
      return { fenceMs: fenceMs / passes, gpuTimerMs: gpuTimerMs !== null ? gpuTimerMs / passes : null };
    }

    // 1. Heavy GPU DVFS ramp-up (~2000ms at rMul=16x) so mobile governors (MediaTek/Mali) lock to peak OPP
    const warmStart = performance.now();
    while (performance.now() - warmStart < 2000) {
      await measureBurst('p8_ign', texD24, 16.0, 12);
    }
    const cal = await measureBurst('p8_ign', texD24, 1.0, 24);
    const calSample = cal.gpuTimerMs ?? cal.fenceMs;
    const targetBurstMs = 28;
    const basePasses = Math.max(24, Math.min(48, Math.round(targetBurstMs / Math.max(0.25, calSample))));
    const passesFor = (c) => (c.rMul >= 32 ? Math.max(10, Math.round(basePasses * 0.45)) : basePasses);

    // 2. High-density 24-point radius grid covering Sweet Spot [0.75x..1.50x], F6 slider [0.25x..3.50x],
    //    and L1 -> L2/L3 -> DRAM cache cliffs [5x..128x] across ALL PCF curves
    const DENSE_RADII = [
      0.0, 0.25, 0.5, 0.75, 0.9, 1.0, 1.15, 1.3, 1.5, 1.75, 2.0, 2.5, 3.0, 3.5,
      5.0, 8.0, 12.0, 16.0, 24.0, 32.0, 48.0, 64.0, 96.0, 128.0,
    ];
    const D16_RADII = [0.0, 0.75, 1.0, 1.5, 2.0, 3.0, 3.5, 8.0, 16.0, 32.0, 64.0, 128.0];
    const fmtR = (r) => (r < 10 ? r.toFixed(2) : r.toFixed(0)) + 'x';

    const conditions = [
      { id: 'taps_1_d24_r1', group: 'taps', prog: 'p1', fmt: 'D24', ign: false, taps: 1, rMul: 1.0 },
      { id: 'taps_4_d24_r1', group: 'taps', prog: 'p4_ign', fmt: 'D24', ign: true, taps: 4, rMul: 1.0 },
    ];
    for (const rMul of DENSE_RADII) {
      conditions.push({
        id: 'r8_d24_ign_' + fmtR(rMul),
        group: 'radius_8_d24',
        prog: 'p8_ign',
        fmt: 'D24',
        ign: true,
        taps: 8,
        rMul,
      });
    }
    for (const rMul of DENSE_RADII) {
      conditions.push({
        id: 'r4_d16_ign_' + fmtR(rMul),
        group: 'radius_4_d16',
        prog: 'p4_ign',
        fmt: 'D16',
        ign: true,
        taps: 4,
        rMul,
      });
    }
    for (const rMul of DENSE_RADII) {
      conditions.push({
        id: 'r8_d24_noign_' + fmtR(rMul),
        group: 'ign_coherence',
        prog: 'p8_noign',
        fmt: 'D24',
        ign: false,
        taps: 8,
        rMul,
      });
    }
    for (const rMul of D16_RADII) {
      conditions.push({
        id: 'r8_d16_ign_' + fmtR(rMul),
        group: 'radius_8_d16',
        prog: 'p8_ign',
        fmt: 'D16',
        ign: true,
        taps: 8,
        rMul,
      });
    }

    const samplesById = {};
    for (const c of conditions) samplesById[c.id] = { fence: [], gpu: [] };

    // Deterministic seeded PRNG for reproducible Fisher-Yates interleaving per round
    let seed = 0x51a7c0de;
    function rand() {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    }

    const ROUNDS = ${rounds};
    for (let r = 0; r < ROUNDS; r++) {
      const order = conditions.slice();
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      for (const c of order) {
        const tex = c.fmt === 'D16' ? texD16 : texD24;
        const res = await measureBurst(c.prog, tex, c.rMul, passesFor(c));
        samplesById[c.id].fence.push(res.fenceMs);
        if (res.gpuTimerMs !== null) samplesById[c.id].gpu.push(res.gpuTimerMs);
      }
    }

    function summarize(arr) {
      if (!arr || arr.length === 0) return null;
      const sorted = arr.slice().sort((a, b) => a - b);
      const n = sorted.length;
      const mid = Math.floor(n / 2);
      const median = n % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
      const mean = sorted.reduce((a, b) => a + b, 0) / n;
      const variance = sorted.reduce((a, x) => a + (x - mean) * (x - mean), 0) / n;
      const p25 = sorted[Math.floor((n - 1) * 0.25)];
      const p75 = sorted[Math.floor((n - 1) * 0.75)];
      return {
        median: Number(median.toFixed(4)),
        mean: Number(mean.toFixed(4)),
        stddev: Number(Math.sqrt(variance).toFixed(4)),
        iqr: Number((p75 - p25).toFixed(4)),
        min: Number(sorted[0].toFixed(4)),
        max: Number(sorted[n - 1].toFixed(4)),
      };
    }

    const results = conditions.map((c) => {
      const f = summarize(samplesById[c.id].fence);
      const g = summarize(samplesById[c.id].gpu);
      const primaryMs = g ? g.median : f.median;
      const totalMPix = (OUT_W * OUT_H) / 1e6;
      const texelSpread = Number((2.35 * c.rMul).toFixed(2));
      return {
        ...c,
        texelSpread,
        fenceMsPerPass: f,
        gpuTimerMsPerPass: g,
        nsPerPixel: Number(((primaryMs * 1e6) / (OUT_W * OUT_H)).toFixed(3)),
        nsPerTap: Number(((primaryMs * 1e6) / (OUT_W * OUT_H * c.taps)).toFixed(3)),
        effGBps: Number(((totalMPix * c.taps * (c.fmt === 'D16' ? 2 : 4)) / (primaryMs || 1e-6)).toFixed(2)),
      };
    });

    // Clean up all GPU resources
    gl.deleteFramebuffer(outFbo);
    gl.deleteTexture(outTex);
    gl.deleteTexture(texD24);
    gl.deleteTexture(texD16);
    for (const p of Object.values(progs)) gl.deleteProgram(p);
    gl.deleteVertexArray(vao);
    gl.getExtension('WEBGL_lose_context')?.loseContext();

    return {
      gpuInfo,
      config: {
        textureSize: [TEX_W, TEX_H],
        viewportSize: [OUT_W, OUT_H],
        rounds: ROUNDS,
        passesPerBurst: basePasses,
      },
      results,
    };
  })()`;
}

/**
 * Browser-side Protocol B expression:
 * Real in-game Iron Bastion S2 Boss Combat frozen-frame sweep across Poisson Radii.
 * Bypasses VSync via synchronous postfx.render() burst + gl.finish(), and also captures
 * hardware EXT_disjoint_timer_query_webgl2 GPU Scene pass duration when supported.
 */
function buildProtocolBExpression(gameRounds, presetOverride = null) {
  const presetJs = presetOverride
    ? `const pBtn = document.querySelector('.preset-btn[data-preset="${presetOverride}"]');
       if (pBtn) pBtn.click();
       else if (g.settings) { g.settings.preset = ${JSON.stringify(presetOverride)}; g.applySettings?.(); }
       await new Promise((r) => setTimeout(r, 250));`
    : '';
  return `(async () => {
    const g = window.__IRON_BASTION__;
    const gl = g.renderer.getContext();
    const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');

    // Seek deterministic S2 Boss Combat (Goliath + canyon cliffs + wide river covering viewport)
    const startEl = document.getElementById('start-screen');
    if (startEl) startEl.style.display = 'none';
    ${presetJs}
    g.debugClock.loadPreset('s2_boss_entry', { startPaused: true, initialTick: 360 });

    // Ensure F6 panel/overlays are closed so 0 debug draw calls pollute real game render
    if (g.shadowInspector?.isOpen?.()) g.shadowInspector.setOpen(false);
    if (g.shadowDebugger?.isEnabled?.()) g.shadowDebugger.toggle();

    // Update shadows once for settled S2 Boss Combat frame
    g.staticShadows.update({ state: g.state, boss: g.boss, canyonBoss: g.canyonBoss, boaBoss: g.boaBoss });
    const stats = g.getStaticShadowStats();

    const sweep = [
      { id: 'game_r0.25x', rMul: 0.25 },
      { id: 'game_r1.00x', rMul: 1.0 },
      { id: 'game_r2.00x', rMul: 2.0 },
      { id: 'game_r3.00x', rMul: 3.0 },
      { id: 'game_r16.0x', rMul: 16.0 },
      { id: 'game_r64.0x', rMul: 64.0 },
    ];

    const pxBuf = new Uint8Array(4);
    async function renderSceneBurst(rMul, frames) {
      g.staticShadows.setTuning({ pcfRadiusMul: rMul });
      gl.finish();
      let q = null;
      if (timerExt) {
        q = gl.createQuery();
        gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
      }
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) {
        g.postfx.render();
      }
      if (q) gl.endQuery(timerExt.TIME_ELAPSED_EXT);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pxBuf);
      gl.finish();
      const fenceMs = (performance.now() - t0) / frames;

      let gpuTimerMs = null;
      if (q) {
        for (let spin = 0; spin < 200; spin++) {
          if (gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
          await new Promise((r) => setTimeout(r, 1));
        }
        const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
        if (!disjoint && gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) {
          gpuTimerMs = gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6 / frames;
        }
        gl.deleteQuery(q);
      }
      return { fenceMs, gpuTimerMs };
    }

    // Warm up 12 frames
    await renderSceneBurst(1.0, 12);

    const framesPerBurst = 10;
    const ROUNDS = ${gameRounds};
    const buckets = {};
    for (const s of sweep) buckets[s.id] = { fence: [], gpu: [] };

    let seed = 0x1234abcd;
    const rand = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    for (let r = 0; r < ROUNDS; r++) {
      const order = sweep.slice();
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [order[i], order[j]] = [order[j], order[i]];
      }
      for (const s of order) {
        const res = await renderSceneBurst(s.rMul, framesPerBurst);
        buckets[s.id].fence.push(res.fenceMs);
        if (res.gpuTimerMs !== null) buckets[s.id].gpu.push(res.gpuTimerMs);
      }
    }

    g.staticShadows.resetTuning();

    function med(arr) {
      if (!arr.length) return null;
      const s = arr.slice().sort((a, b) => a - b);
      const m = Math.floor(s.length / 2);
      return Number((s.length % 2 ? s[m] : (s[m - 1] + s[m]) * 0.5).toFixed(4));
    }

    return {
      scene: 'S2 Boss Combat (Goliath, tick 360, Player Cam, F6 closed)',
      preset: g.settings?.preset || 'UNKNOWN',
      drawingBuffer: { width: gl.drawingBufferWidth, height: gl.drawingBufferHeight },
      shadowStats: {
        width: stats.width,
        height: stats.height,
        depth24: stats.depth24,
        pcfMode: stats.pcf,
        tapsStatic: stats.pcf === 2 ? 8 : stats.pcf === 1 ? 4 : 1,
        bossShadowActive: stats.bossShadowActive,
        bossShadowMapSize: stats.bossShadowMapSize,
      },
      rounds: ROUNDS,
      framesPerBurst,
      results: sweep.map((s) => ({
        id: s.id,
        rMul: s.rMul,
        texelSpread: Number((2.35 * s.rMul).toFixed(2)),
        fenceMedianMs: med(buckets[s.id].fence),
        gpuTimerMedianMs: med(buckets[s.id].gpu),
      })),
    };
  })()`;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const httpPort = await getFreePort();
  const server = startStaticServer(httpPort);
  let desktopSession = null;
  let androidSession = null;
  let serial = null;

  try {
    await sleep(300);
    const queryPath = 'index.html?shadowInspector=1&noattract=1';

    let telemetryBefore = null;
    let telemetryAfter = null;
    let evalAsync = null;

    if (opts.mode === 'desktop') {
      telemetryBefore = readLinuxGpuTelemetry();
      desktopSession = await openSession(
        `http://127.0.0.1:${httpPort}/${queryPath}`,
        'shadow-cache-desktop',
        { width: 1280, height: 720, mobile: false, touch: false },
        { gpu: 'vulkan' }
      );
      await waitForGame(desktopSession.evalJS);
      evalAsync = async (expression) => {
        const res = await desktopSession.call('Runtime.evaluate', {
          expression,
          returnByValue: true,
          awaitPromise: true,
        });
        if (res?.exceptionDetails) {
          throw new Error(`Desktop eval exception: ${JSON.stringify(res.exceptionDetails)}`);
        }
        return res?.result?.value;
      };
    } else {
      serial = detectAdbSerial(opts.serial);
      telemetryBefore = readAndroidTelemetry(serial);
      androidSession = await openAndroidCdpSession({
        serial,
        browser: opts.browser,
        httpPort,
        queryPath,
      });
      evalAsync = androidSession.evalJS;
      await waitForGame(evalAsync);
    }

    const protocolA = opts.skipA ? null : await evalAsync(buildProtocolAExpression(opts.rounds));
    const presetList = opts.presets.length ? opts.presets : [null];
    const protocolBRuns = [];
    for (const pName of presetList) {
      protocolBRuns.push(await evalAsync(buildProtocolBExpression(opts.gameRounds, pName)));
    }
    const protocolB = protocolBRuns[0];

    telemetryAfter = opts.mode === 'desktop' ? readLinuxGpuTelemetry() : readAndroidTelemetry(serial);

    const report = {
      timestamp: new Date().toISOString(),
      mode: opts.mode,
      browser: opts.mode === 'adb' ? opts.browser : 'chromium-vulkan',
      host: os.platform(),
      telemetryBefore,
      telemetryAfter,
      protocolA,
      protocolB,
      protocolBRuns,
    };

    fs.mkdirSync(path.dirname(opts.out), { recursive: true });
    fs.writeFileSync(opts.out, JSON.stringify(report, null, 2));

    // Print concise executive table to stdout
    console.log(`\n=== SHADOW TEXTURE CACHE LOCALITY BENCHMARK (${opts.mode.toUpperCase()}) ===`);
    if (protocolA) {
      console.log(`GPU: ${protocolA.gpuInfo.renderer} | TimerQuery: ${protocolA.gpuInfo.timerQuerySupported}`);
      console.log(
        `Config: ${protocolA.config.textureSize.join('x')} -> ${protocolA.config.viewportSize.join('x')}, ${protocolA.config.rounds} rounds x ${protocolA.config.passesPerBurst} passes`
      );
      const base1x = protocolA.results.find((r) => r.id === 'r8_d24_ign_1.00x');
      const baseMs = base1x.gpuTimerMsPerPass?.median ?? base1x.fenceMsPerPass.median;
      console.log('\n[Protocol A — Isolated WebGL2 Texture Cache Probe]');
      console.table(
        protocolA.results.map((r) => {
          const ms = r.gpuTimerMsPerPass?.median ?? r.fenceMsPerPass.median;
          const deltaPct = (((ms - baseMs) / baseMs) * 100).toFixed(1) + '%';
          return {
            id: r.id,
            fmt: r.fmt,
            taps: r.taps,
            ign: r.ign ? 'ON' : 'OFF',
            spreadTx: r.texelSpread,
            gpuMs: r.gpuTimerMsPerPass?.median ?? '-',
            fenceMs: r.fenceMsPerPass.median,
            iqr: r.gpuTimerMsPerPass?.iqr ?? r.fenceMsPerPass.iqr,
            nsPerTap: r.nsPerTap,
            vs_1x: deltaPct,
          };
        })
      );
    }
    for (const runB of protocolBRuns) {
      console.log(
        `\n[Protocol B — Real In-Game Iron Bastion (${runB.preset}, ${runB.drawingBuffer.width}x${runB.drawingBuffer.height}, ${runB.shadowStats.tapsStatic}-tap)]`
      );
      const gBase = runB.results.find((r) => r.rMul === 1.0);
      const gBaseMs = gBase.gpuTimerMedianMs ?? gBase.fenceMedianMs;
      console.table(
        runB.results.map((r) => {
          const ms = r.gpuTimerMedianMs ?? r.fenceMedianMs;
          return {
            id: r.id,
            spreadTx: r.texelSpread,
            gpuMs: r.gpuTimerMedianMs ?? '-',
            fenceMs: r.fenceMedianMs,
            deltaMs: Number((ms - gBaseMs).toFixed(3)),
            deltaPct: (((ms - gBaseMs) / gBaseMs) * 100).toFixed(2) + '%',
          };
        })
      );
    }
    console.log('Telemetry Before:', JSON.stringify(telemetryBefore));
    console.log('Telemetry After :', JSON.stringify(telemetryAfter));
    console.log(`Saved JSON -> ${opts.out}\n`);
  } finally {
    if (desktopSession) await Promise.resolve(desktopSession.close()).catch(() => {});
    if (androidSession) await Promise.resolve(androidSession.cleanup()).catch(() => {});
    server.kill('SIGTERM');
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
