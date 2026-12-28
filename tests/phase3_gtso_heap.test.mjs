import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { applyAmbientOcclusion, evalGtsoSpecularOcclusion } from '../src/graphics/aoLightingShader.js';
import { applyHorizonDissolve } from '../src/graphics/surfaceFxShader.js';
import { attachCpuReleaseOnUpload, extractRedR8FromTexture } from '../src/graphics/aoTextures.js';
import { finalizeBakedAoAtlasR8 } from '../src/graphics/bakedAoHydration.js';
import { createWaterSoftShadowManager } from '../src/graphics/waterSoftShadows.js';
import { buildHorizonPanoramaTexture } from '../src/graphics/backdrop.js';
import { estimateTextureBytes } from '../src/graphics/vramEstimate.js';
import { clearPrecomputedAoUv2Map, encodeAoUv2Binary, loadPrecomputedAoUv2 } from '../src/graphics/aoUv2Binary.js';
import {
  clearPrecomputedAoBentMap,
  encodeAoBentBinary,
  loadPrecomputedAoBent,
} from '../src/graphics/aoBentBinary.js';
import { createPrecomputedGiSystem } from '../src/graphics/giSystem.js';
import { encodeIbtxPack } from '../src/graphics/proceduralTextureSpecs.js';
import {
  clearPrebakedProceduralTextureCache,
  loadPrebakedProceduralTextures,
} from '../src/graphics/proceduralTexturePrebake.js';
import { buildTextures } from '../src/graphics/proceduralTextures.js';
import { shouldPurgePrecomputedAoCaches } from '../src/app/sectorLifecycle.js';

const GLSL_BUILTINS = {
  sqrt: (a) => Math.fround(Math.sqrt(a)),
  inversesqrt: (a) => Math.fround(1 / Math.sqrt(a)),
  abs: (a) => Math.fround(Math.abs(a)),
  min: (a, b) => Math.fround(Math.min(a, b)),
  max: (a, b) => Math.fround(Math.max(a, b)),
  clamp: (x, lo, hi) => Math.fround(Math.min(hi, Math.max(lo, x))),
  mix: (x, y, a) => Math.fround(x + (y - x) * a),
  smoothstep: (e0, e1, x) => {
    const t = Math.fround(Math.min(1, Math.max(0, (x - e0) / (e1 - e0))));
    return Math.fround(t * t * (3 - 2 * t));
  },
};

function compileGlslExpr(src, userFns) {
  const tokens = src.match(/<=|>=|==|!=|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|[()?:,+\-*/<>]/g) || [];
  let pos = 0;
  const peek = () => tokens[pos];
  const take = (tok) => {
    if (tok && tokens[pos] !== tok) throw new Error(`Expected '${tok}', got '${tokens[pos]}'`);
    return tokens[pos++];
  };
  const f = Math.fround;
  const parsePrimary = () => {
    const t = peek();
    if (t === '(') {
      take('(');
      const node = parseTernary();
      take(')');
      return node;
    }
    if (t === '-') {
      take('-');
      const inner = parsePrimary();
      return (env) => f(-inner(env));
    }
    take();
    if (/^\d/.test(t)) {
      const lit = f(Number(t));
      return () => lit;
    }
    if (peek() === '(') {
      take('(');
      const args = [parseTernary()];
      while (peek() === ',') (take(','), args.push(parseTernary()));
      take(')');
      const fn = GLSL_BUILTINS[t] || userFns[t];
      if (!fn) throw new Error(`Unsupported GLSL call: ${t}`);
      return (env) => {
        const vals = new Array(args.length);
        for (let i = 0; i < args.length; i++) vals[i] = args[i](env);
        return f(fn(...vals));
      };
    }
    return (env) => {
      if (!(t in env)) throw new Error(`Unknown GLSL identifier: ${t}`);
      return env[t];
    };
  };
  const parseMul = () => {
    let left = parsePrimary();
    while (peek() === '*' || peek() === '/') {
      const op = take();
      const right = parsePrimary();
      const prev = left;
      left = op === '*' ? (env) => f(prev(env) * right(env)) : (env) => f(prev(env) / right(env));
    }
    return left;
  };
  const parseAdd = () => {
    let left = parseMul();
    while (peek() === '+' || peek() === '-') {
      const op = take();
      const right = parseMul();
      const prev = left;
      left = op === '+' ? (env) => f(prev(env) + right(env)) : (env) => f(prev(env) - right(env));
    }
    return left;
  };
  const parseCmp = () => {
    const left = parseAdd();
    const op = peek();
    if (op === '<=' || op === '>=' || op === '<' || op === '>') {
      take();
      const right = parseAdd();
      if (op === '<=') return (env) => (left(env) <= right(env) ? 1 : 0);
      if (op === '>=') return (env) => (left(env) >= right(env) ? 1 : 0);
      return op === '<' ? (env) => (left(env) < right(env) ? 1 : 0) : (env) => (left(env) > right(env) ? 1 : 0);
    }
    return left;
  };
  const parseTernary = () => {
    const cond = parseCmp();
    if (peek() !== '?') return cond;
    take('?');
    const a = parseTernary();
    take(':');
    const b = parseTernary();
    return (env) => (cond(env) ? a(env) : b(env));
  };
  const ast = parseTernary();
  assert.equal(pos, tokens.length, `Unparsed GLSL tail: ${tokens.slice(pos).join(' ')}`);
  return ast;
}

function splitTopLevelCommas(s) {
  const out = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')') depth--;
    else if (s[i] === ',' && depth === 0) {
      out.push(s.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(s.slice(start).trim());
  return out;
}

function compileGlslFunction(glslSrc, name, userFns) {
  const re = new RegExp(`float\\s+${name}\\s*\\(([^)]*)\\)\\s*\\{([^}]+)\\}`);
  const m = glslSrc.match(re);
  assert.ok(m, `Emitted shader must define float ${name}(...)`);
  const params = m[1]
    .split(',')
    .map((p) => p.trim().split(/\s+/).pop())
    .filter(Boolean);
  const ops = [];
  for (const rawStmt of m[2].split(';')) {
    const stmt = rawStmt.trim();
    if (!stmt) continue;
    const ifRet = stmt.match(/^if\s*\((.+)\)\s*return\s+(.+)$/);
    if (ifRet) {
      const c = compileGlslExpr(ifRet[1], userFns);
      const r = compileGlslExpr(ifRet[2], userFns);
      ops.push({ kind: 'ifRet', c, r });
      continue;
    }
    const ret = stmt.match(/^return\s+(.+)$/);
    if (ret) {
      ops.push({ kind: 'ret', r: compileGlslExpr(ret[1], userFns) });
      continue;
    }
    const decl = stmt.match(/^(?:float|bool)\s+(.+)$/);
    assert.ok(decl, `Unsupported GLSL statement in ${name}: ${stmt}`);
    for (const part of splitTopLevelCommas(decl[1])) {
      const eq = part.indexOf('=');
      assert.ok(eq > 0, `Expected initializer in ${name}: ${part}`);
      ops.push({
        kind: 'let',
        id: part.slice(0, eq).trim(),
        expr: compileGlslExpr(part.slice(eq + 1).trim(), userFns),
      });
    }
  }
  return (...args) => {
    const env = {};
    for (let i = 0; i < params.length; i++) env[params[i]] = Math.fround(args[i]);
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i];
      if (op.kind === 'let') env[op.id] = op.expr(env);
      else if (op.kind === 'ifRet' && op.c(env)) return op.r(env);
      else if (op.kind === 'ret') return op.r(env);
    }
    throw new Error(`Missing return in GLSL function ${name}`);
  };
}

function buildGtsoEvaluatorFromShader(fragmentShader) {
  const userFns = {};
  userFns._gtsoAcosP = compileGlslFunction(fragmentShader, '_gtsoAcosP', userFns);
  userFns._gA = compileGlslFunction(fragmentShader, '_gA', userFns);
  userFns._gtsoAtanP = compileGlslFunction(fragmentShader, '_gtsoAtanP', userFns);
  return compileGlslFunction(fragmentShader, 'evalGtsoSpecularOcclusion', userFns);
}

function measureMaxGtsoErr(evalGlsl) {
  const aoSamples = [];
  for (let k = 0; k <= 20; k++) aoSamples.push(k / 20);
  aoSamples.push(0.96, 0.98, 0.995, 0.9998);
  let maxErr = 0;
  for (let i = 0; i <= 10; i++) {
    for (let j = 0; j <= 20; j++) {
      for (const ao of aoSamples) {
        for (let m = 0; m <= 10; m++) {
          const [nv, br, r] = [i / 10, -1 + j / 10, 0.0525 + (0.9475 * m) / 10];
          maxErr = Math.max(maxErr, Math.abs(evalGtsoSpecularOcclusion(nv, br, ao, r) - evalGlsl(nv, br, ao, r)));
        }
      }
    }
  }
  return maxErr;
}

test('Phase 3 (#284): emitted GLSL GTSO shader stays within <= 0.2/255 of exact ATVI Eq.34-35 & guards riverMist', () => {
  const mat = applyHorizonDissolve(applyAmbientOcclusion(new THREE.MeshStandardMaterial()));
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <begin_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <metalnessmap_fragment>\n#include <lights_physical_fragment>\n#include <aomap_fragment>\n#include <fog_fragment>\n#include <opaque_fragment>',
  };
  mat.onBeforeCompile(shader, null);
  assert.ok(shader.fragmentShader.includes('_gtsoAcosP(') && shader.fragmentShader.includes('_gtsoAtanP('));
  assert.ok(!shader.fragmentShader.includes('acos(') && !shader.fragmentShader.includes('atan('));

  // Evaluate the ACTUAL verbatim GLSL emitted by applyAmbientOcclusion (zero eval / zero new Function)
  const evalGlsl = buildGtsoEvaluatorFromShader(shader.fragmentShader);
  const maxErr = measureMaxGtsoErr(evalGlsl);
  assert.ok(maxErr * 255 < 0.2, `emitted GLSL GTSO max error ${maxErr * 255}/255 must stay < 0.2/255`);

  // Mutating a coefficient inside the parsed GLSL string must fail parity check
  const mutated = shader.fragmentShader.replace('0.372003', '0.999999');
  assert.notEqual(mutated, shader.fragmentShader);
  assert.ok(measureMaxGtsoErr(buildGtsoEvaluatorFromShader(mutated)) * 255 >= 0.2);

  // River mist keeps Jensen-safe vHorizonDist outer guard AND uses per-fragment distance inside gated branch
  const mistMatch = shader.fragmentShader.match(
    /if\(uRiverMistParams\.x>0\.001&&vHorizonDist>uRiverMistParams\.w\)\{([^}]+)\}/
  );
  assert.ok(mistMatch, 'riverMist must keep Jensen-safe vHorizonDist>uRiverMistParams.w outer guard');
  assert.ok(
    mistMatch[1].includes('length(cameraPosition-vRiverMistWPos)'),
    'riverMist gated branch must compute bit-exact per-fragment distance'
  );
  assert.ok(
    !mistMatch[1].includes('vHorizonDist'),
    'riverMist _rmDF must not substitute interpolated vHorizonDist'
  );
});

test('Phase 3 (#284): attachCpuReleaseOnUpload frees DataTexture & mipmap CPU bytes while preserving VRAM dimensions', async () => {
  const rgba = new Uint8Array(16 * 16 * 4).fill(200);
  const raw = new THREE.DataTexture(rgba, 16, 16, THREE.RGBAFormat);
  const ao = finalizeBakedAoAtlasR8(raw, 'test_ao', { mipmaps: true });
  const bytesBefore = estimateTextureBytes(ao);
  assert.ok(bytesBefore > 0);
  assert.ok(ao.image.data instanceof Uint8Array);
  assert.equal(typeof ao.onUpdate, 'function');
  ao.onUpdate(ao);
  assert.equal(ao.image.data, null);
  assert.equal(ao.source.dataReady, false);
  assert.ok(ao.mipmaps.every((m) => m.data === null));
  assert.equal(ao.onUpdate, null);
  assert.equal(estimateTextureBytes(ao), bytesBefore, 'VRAM dimension estimate preserved after CPU release');

  // Water soft-shadow R8 texture attaches CPU release on upload
  const mgr = createWaterSoftShadowManager({
    loader: async () => new THREE.DataTexture(new Uint8Array(8 * 8 * 4).fill(180), 8, 8, THREE.RGBAFormat),
  });
  mgr.setTarget(1, 1, { instant: true });
  await mgr.whenReady();
  const wsTex = mgr.getActiveTexture();
  assert.equal(typeof wsTex.onUpdate, 'function');
  const wsBytes = estimateTextureBytes(wsTex);
  wsTex.onUpdate(wsTex);
  assert.equal(wsTex.image.data, null);
  assert.equal(estimateTextureBytes(wsTex), wsBytes);
  mgr.dispose();

  // Horizon panorama defers CPU release until all 3 strips are hydrated
  const panoDef = buildHorizonPanoramaTexture(16, 8, { deferBiomeStrips: true });
  assert.equal(panoDef.onUpdate, null);
  panoDef.userData.hydrateStrip(1);
  assert.equal(panoDef.onUpdate, null);
  panoDef.userData.hydrateStrip(2);
  assert.equal(typeof panoDef.onUpdate, 'function');
  panoDef.onUpdate(panoDef);
  assert.equal(panoDef.image.data, null);
  assert.equal(panoDef.source.dataReady, false);
  panoDef.userData.rehydrateCpu();
  assert.ok(panoDef.image.data instanceof Uint8Array);
  assert.equal(panoDef.image.data.length, 16 * 8 * 12);
  assert.equal(panoDef.source.dataReady, true);

  // Non-DataTexture is returned untouched
  const plain = new THREE.Texture();
  assert.equal(attachCpuReleaseOnUpload(plain), plain);
  assert.equal(plain.onUpdate, null);

  // Readback canvas shrinks to 1x1 after extractRedR8FromTexture, even if getImageData throws
  const prevDoc = globalThis.document;
  let shouldThrow = false;
  const noop = () => {};
  const fakeCanvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      clearRect: noop,
      drawImage: noop,
      fillRect: noop,
      strokeRect: noop,
      beginPath: noop,
      moveTo: noop,
      lineTo: noop,
      closePath: noop,
      stroke: noop,
      createLinearGradient: () => ({ addColorStop: noop }),
      getImageData: (_x, _y, w, h) => {
        if (shouldThrow) throw new Error('tainted');
        return { data: new Uint8Array(w * h * 4).fill(90) };
      },
    }),
  };
  globalThis.document = /** @type {any} */ ({ createElement: () => fakeCanvas });
  try {
    extractRedR8FromTexture(new THREE.Texture({ width: 32, height: 16 }), { mipmaps: false });
    assert.equal(fakeCanvas.width, 1);
    assert.equal(fakeCanvas.height, 1);
    shouldThrow = true;
    const purged = new THREE.DataTexture(null, 32, 16, THREE.RGBAFormat);
    assert.equal(extractRedR8FromTexture(purged, { mipmaps: false }), null);
    assert.equal(fakeCanvas.width, 1);
    assert.equal(fakeCanvas.height, 1);

    // Late setPrebakedSector3 after S3 hydrated is ignored and disposes incoming textures
    shouldThrow = false;
    const reg = buildTextures({ size: 16, deferSector3: false });
    assert.equal(reg._meta.s3Hydrated, true);
    let disposed = false;
    let closed = false;
    const lateTex = new THREE.Texture({ close: () => (closed = true) });
    lateTex.dispose = () => (disposed = true);
    reg._meta.setPrebakedSector3({ foliageMap: lateTex });
    assert.equal(closed, true);
    assert.equal(disposed, true);
    assert.notEqual(reg.foliageMap, lateTex);
  } finally {
    globalThis.document = prevDoc;
  }
});

test('Phase 3 (#284): boot prefetch promises and wave-2 bitmapCache are cleared after consumption', async () => {
  const prevWin = globalThis.window;
  clearPrecomputedAoUv2Map();
  clearPrecomputedAoBentMap();
  clearPrebakedProceduralTextureCache();
  const uv2Buf = encodeAoUv2Binary([
    { entityId: 'demo', geomHash: '0x00000001', ppm: 8, uvArrays: [new Float32Array([0, 0, 1, 1])] },
  ]);
  const bentBuf = encodeAoBentBinary([
    { entityId: 'demo', geomHash: '0x00000001', bentArrays: [new Int16Array([1, 0, 1, 0])] },
  ]);
  const fakeWin = {
    __AO_UV2_PROMISE__: Promise.resolve(uv2Buf),
    __AO_BENT_PROMISE__: Promise.resolve(bentBuf),
    __GI_PREBAKED_PROMISE__: Promise.resolve(null),
  };
  globalThis.window = /** @type {any} */ (fakeWin);
  try {
    await loadPrecomputedAoUv2('unused', null, { timeoutMs: 0 });
    await loadPrecomputedAoBent('unused', null, { timeoutMs: 0 });
    const gi = createPrecomputedGiSystem({ autoLoad: true });
    await gi.readyPromise;
    await Promise.resolve();
    assert.equal('__AO_UV2_PROMISE__' in fakeWin, false);
    assert.equal('__AO_BENT_PROMISE__' in fakeWin, false);
    assert.equal('__GI_PREBAKED_PROMISE__' in fakeWin, false);
    gi.dispose();

    // IBUV/IBBN purge guard skips studio=1 and >3 registered levels; re-load after clear works
    assert.equal(shouldPurgePrecomputedAoCaches('', 3), true);
    assert.equal(shouldPurgePrecomputedAoCaches('?foo=1', 3), true);
    assert.equal(shouldPurgePrecomputedAoCaches('?studio=1', 3), false);
    assert.equal(shouldPurgePrecomputedAoCaches('', 4), false);
    clearPrecomputedAoUv2Map();
    clearPrecomputedAoBentMap();
    const reloadedUv2 = await loadPrecomputedAoUv2(
      'unused',
      async () => ({
        ok: true,
        arrayBuffer: async () => uv2Buf,
      }),
      { timeoutMs: 0 }
    );
    const reloadedBent = await loadPrecomputedAoBent(
      'unused',
      async () => ({
        ok: true,
        arrayBuffer: async () => bentBuf,
      }),
      { timeoutMs: 0 }
    );
    assert.equal(reloadedUv2?.get('demo')?.entityId, 'demo');
    assert.equal(reloadedBent?.get('demo')?.entityId, 'demo');

    // Wave-2 bitmapCache drops consumed entry so next fetch re-reads rather than pinning ImageBitmaps
    const pack = encodeIbtxPack([{ key: 'foliageMap', bytes: new Uint8Array([1, 2, 3]) }]);
    let fetches = 0;
    const fetchImpl = async () => ((fetches += 1), { ok: true, arrayBuffer: async () => pack.buffer });
    const decodeBitmap = async () => ({ width: 4, height: 4 });
    const m1 = await loadPrebakedProceduralTextures({ size: 256, wave: 2, fetchImpl, decodeBitmap, win: {} });
    const m2 = await loadPrebakedProceduralTextures({ size: 256, wave: 2, fetchImpl, decodeBitmap, win: {} });
    assert.ok(m1?.foliageMap && m2?.foliageMap);
    assert.equal(fetches, 2, 'consumed wave-2 bitmapCache entry must be evicted after materialization');
  } finally {
    globalThis.window = prevWin;
    clearPrecomputedAoUv2Map();
    clearPrecomputedAoBentMap();
    clearPrebakedProceduralTextureCache();
  }
});
