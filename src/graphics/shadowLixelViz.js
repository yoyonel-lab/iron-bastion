// @ts-check
import * as THREE from 'three';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';

const [_invCamViewProj, _projMat, _vSize] = [new THREE.Matrix4(), new THREE.Matrix4(), new THREE.Vector2()];
const _vNdcs = [0, 1, 3, 2, 4, 5, 7, 6].map(
  (i) => new THREE.Vector3(i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1)
);
const _frustumPairs = [0, 1, 1, 2, 2, 3, 3, 0, 4, 5, 5, 6, 6, 7, 7, 4, 0, 4, 1, 5, 2, 6, 3, 7];

const SCENE_DEPTH_VERT = `void main() { vec4 wp = vec4(position, 1.0);
#ifdef USE_INSTANCING
wp = instanceMatrix * wp;
#endif
gl_Position = projectionMatrix * viewMatrix * (modelMatrix * wp); }`;
const FULLSCREEN_QUAD_VERT =
  'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }';
const MINMAX_REDUCE_FRAG = `
uniform sampler2D uSrcTex; uniform vec2 uSrcTexel; uniform float uIsFirstPass; varying vec2 vUv;
void main() {
  vec2 baseUv = vUv - uSrcTexel * 1.5; float minD = 1.0, maxD = 0.0;
  for (int y = 0; y < 4; y++) for (int x = 0; x < 4; x++) {
    vec2 suv = clamp(baseUv + vec2(float(x), float(y)) * uSrcTexel, vec2(0.0), vec2(1.0));
    if (uIsFirstPass > 0.5) { float d = texture2D(uSrcTex, suv).r; if (d < 0.9985) { minD = min(minD, d); maxD = max(maxD, d); } }
    else { vec2 mm = texture2D(uSrcTex, suv).rg; if (mm.r < 0.998) { minD = min(minD, mm.r); maxD = max(maxD, mm.g); } }
  }
  gl_FragColor = vec4(minD, maxD, 0.0, 1.0);
}`;
const MICRO_PATCH_FRAG = `
${ANALYTICAL_GRID_FRAG_PARS}
uniform sampler2D uSceneDepthMap; uniform sampler2D uShadowDepthMap; uniform sampler2D uCoarseMinMax;
uniform mat4 uInvCamViewProj; uniform vec3 uCamPos; uniform mat4 uShadowMatrix;
uniform vec2 uMapSize; uniform vec2 uCoarseSize; uniform float uGridDiv; uniform float uScrollZ;
uniform float uPeriodic; uniform float uMode; uniform float uXRay; uniform float uIsBoss; varying vec2 vUv;
vec4 evalSurfaceMicroPatch(vec3 pScene, bool hasScene) {
  vec2 res = max(vec2(1.0), uMapSize / max(1.0, uGridDiv)); vec4 cc = uShadowMatrix * vec4(pScene, 1.0);
  vec2 cellDeriv = evalGridDeriv((cc.xy / max(abs(cc.w), 1e-5) * 0.5 + 0.5) * res); if (!hasScene) return vec4(0.0);
  vec3 sPos = pScene; bool nearWrap = false;
  if (uPeriodic > 0.5) {
    if (sPos.z < -314.0 || sPos.z > 46.0) return vec4(0.76, 0.14, 0.18, 0.14);
    float rawZ = mod(sPos.z - uScrollZ + 310.0, 355.0) - 310.0; nearWrap = (rawZ < -307.5 || rawZ > 42.5); sPos.z = rawZ;
  }
  vec4 clip = uShadowMatrix * vec4(sPos, 1.0); vec3 proj = clip.xyz / max(abs(clip.w), 1e-5) * 0.5 + 0.5;
  if (proj.x <= 0.0 || proj.x >= 1.0 || proj.y <= 0.0 || proj.y >= 1.0 || proj.z <= 0.0 || proj.z >= 1.0) return uIsBoss > 0.5 ? vec4(0.0) : vec4(0.76, 0.14, 0.18, 0.20);
  vec2 c = proj.xy * res; float bd = evalPristineGrid(c, cellDeriv, 0.16), ck = evalAnalyticalChecker(c, cellDeriv);
  float dMap = texture2D(uShadowDepthMap, (floor(c) + 0.5) / res).r, dz = proj.z - dMap; vec4 outCol = vec4(0.0);
  if (dMap < 0.9985 && abs(dz) <= 0.0085) {
    vec3 fill = uIsBoss > 0.5 ? mix(vec3(0.95, 0.28, 0.68), vec3(1.0, 0.54, 0.80), ck) : mix(vec3(0.92, 0.58, 0.12), vec3(0.98, 0.72, 0.22), ck);
    outCol = vec4(mix(fill, vec3(1.0, 0.94, 0.55), bd), mix(0.28, 0.90, bd));
  } else if (dMap < 0.9985 && dz > 0.0085) outCol = vec4(mix(mix(vec3(0.10, 0.42, 0.82), vec3(0.18, 0.78, 0.96), 1.0 - clamp(dz * 7.5, 0.0, 1.0)) * (0.85 + 0.15 * ck), vec3(0.68, 0.94, 1.0), bd), mix(0.32, 0.82, bd));
  else if (uMode < 1.5) outCol = vec4(mix(vec3(0.18, 0.74, 0.46), vec3(0.30, 0.88, 0.58), ck), mix(0.03, 0.20, bd));
  return nearWrap ? vec4(mix(outCol.rgb, vec3(1.0, 0.88, 0.15), 0.75), max(outCol.a, 0.55)) : outCol;
}
vec4 shadeSingleMicroPatch(float depth, vec2 uv, bool behind) {
  float bd = 1.0 - smoothstep(0.06, 0.14, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y))), dV = clamp(1.0 - depth, 0.0, 1.0);
  vec3 fill = uIsBoss > 0.5 ? mix(vec3(0.42, 0.78, 0.24), vec3(0.95, 0.62, 0.18), dV) : mix(vec3(0.32, 0.72, 0.26), vec3(0.94, 0.66, 0.16), dV);
  return vec4(mix(fill, uIsBoss > 0.5 ? vec3(0.98, 0.36, 0.12) : vec3(0.98, 0.44, 0.08), bd), mix(0.26, 0.94, bd) * (behind ? 0.50 : 1.0));
}
void traceFineWindow(vec3 L0, vec3 Ld, vec2 fRes, float tS, float tE, float tSc, bool hasSc, inout vec4 acc, inout int hits) {
  if (tS >= tE || acc.a > 0.94 || hits >= 5) return;
  float tCur = tS; vec2 cell = clamp(floor((L0.xy + Ld.xy * (tCur + 1e-5)) * fRes), vec2(0.0), fRes - 1.0);
  vec2 sDir = vec2(Ld.x >= 0.0 ? 1.0 : -1.0, Ld.y >= 0.0 ? 1.0 : -1.0), nB = (cell + max(sDir, vec2(0.0))) / fRes;
  vec2 tMax = vec2(abs(Ld.x) > 1e-7 ? (nB.x - L0.x) / Ld.x : 1e9, abs(Ld.y) > 1e-7 ? (nB.y - L0.y) / Ld.y : 1e9);
  vec2 tDel = vec2(abs(Ld.x) > 1e-7 ? abs(1.0 / (Ld.x * fRes.x)) : 1e9, abs(Ld.y) > 1e-7 ? abs(1.0 / (Ld.y * fRes.y)) : 1e9);
  for (int j = 0; j < 36; j++) {
    if (cell.x < 0.0 || cell.x >= fRes.x || cell.y < 0.0 || cell.y >= fRes.y) break;
    float tNext = max(tCur, min(tE, min(tMax.x, tMax.y))), d = texture2D(uShadowDepthMap, (cell + 0.5) / fRes).r;
    if (d < 0.9985) {
      float zIn = L0.z + Ld.z * tCur, zOut = L0.z + Ld.z * tNext;
      if (d >= min(zIn, zOut) - 0.00025 && d <= max(zIn, zOut) + 0.00025) {
        float tHit = abs(Ld.z) > 1e-7 ? clamp((d - L0.z) / Ld.z, tCur, tNext) : 0.5 * (tCur + tNext);
        if (uXRay > 0.5 || !hasSc || tHit <= tSc + 0.08) {
          vec4 pc = shadeSingleMicroPatch(d, clamp((L0.xy + Ld.xy * tHit) * fRes - cell, 0.0, 1.0), hasSc && (tHit > tSc + 0.08));
          acc.rgb += (1.0 - acc.a) * pc.rgb * pc.a; acc.a += (1.0 - acc.a) * pc.a; hits++; if (acc.a > 0.94 || hits >= 5) return;
        }
      }
    }
    tCur = tNext; if (tCur >= tE) break;
    if (tMax.x < tMax.y) { cell.x += sDir.x; tMax.x += tDel.x; } else { cell.y += sDir.y; tMax.y += tDel.y; }
  }
}
void traceLightSegmentHierarchical(vec3 orig, vec3 dir, float tS, float tE, float tSc, bool hasSc, inout vec4 acc, inout int hits) {
  if (tS >= tE || acc.a > 0.94 || hits >= 5) return;
  vec3 L0 = (uShadowMatrix * vec4(orig, 1.0)).xyz * 0.5 + 0.5, Ld = (uShadowMatrix * vec4(dir, 0.0)).xyz * 0.5;
  vec3 invD = 1.0 / vec3(abs(Ld.x) > 1e-7 ? Ld.x : (Ld.x >= 0.0 ? 1e-7 : -1e-7), abs(Ld.y) > 1e-7 ? Ld.y : (Ld.y >= 0.0 ? 1e-7 : -1e-7), abs(Ld.z) > 1e-7 ? Ld.z : (Ld.z >= 0.0 ? 1e-7 : -1e-7));
  vec3 t0v = -L0 * invD, t1v = (1.0 - L0) * invD, tMn = min(t0v, t1v), tMx = max(t0v, t1v);
  float tEnter = max(tS, max(max(tMn.x, tMn.y), tMn.z)), tExit = min(tE, min(min(tMx.x, tMx.y), tMx.z)); if (tEnter >= tExit) return;
  vec2 fRes = max(vec2(1.0), uMapSize / max(1.0, uGridDiv)), cRes = max(vec2(1.0), uCoarseSize);
  float tCur = tEnter; vec2 cCell = clamp(floor((L0.xy + Ld.xy * (tCur + 1e-4)) * cRes), vec2(0.0), cRes - 1.0);
  vec2 sDir = vec2(Ld.x >= 0.0 ? 1.0 : -1.0, Ld.y >= 0.0 ? 1.0 : -1.0), nB = (cCell + max(sDir, vec2(0.0))) / cRes;
  vec2 tMax = vec2(abs(Ld.x) > 1e-7 ? (nB.x - L0.x) / Ld.x : 1e9, abs(Ld.y) > 1e-7 ? (nB.y - L0.y) / Ld.y : 1e9);
  vec2 tDel = vec2(abs(Ld.x) > 1e-7 ? abs(1.0 / (Ld.x * cRes.x)) : 1e9, abs(Ld.y) > 1e-7 ? abs(1.0 / (Ld.y * cRes.y)) : 1e9);
  for (int i = 0; i < 196; i++) {
    if (cCell.x < 0.0 || cCell.x >= cRes.x || cCell.y < 0.0 || cCell.y >= cRes.y) break;
    float tNext = max(tCur, min(tExit, min(tMax.x, tMax.y))); vec2 mm = texture2D(uCoarseMinMax, (cCell + 0.5) / cRes).rg;
    if (mm.r < 0.998) {
      float zIn = L0.z + Ld.z * tCur, zOut = L0.z + Ld.z * tNext;
      if (max(zIn, zOut) >= mm.r - 0.0015 && min(zIn, zOut) <= mm.g + 0.0015) { traceFineWindow(L0, Ld, fRes, tCur, tNext, tSc, hasSc, acc, hits); if (acc.a > 0.94 || hits >= 5) return; }
    }
    tCur = tNext; if (tCur >= tExit) break;
    if (tMax.x < tMax.y) { cCell.x += sDir.x; tMax.x += tDel.x; } else { cCell.y += sDir.y; tMax.y += tDel.y; }
  }
}
vec4 traceMicroPatches(vec3 rayDir, float tLim, float tSc, bool hasSc) {
  vec4 acc = vec4(0.0); int hits = 0;
  if (uPeriodic < 0.5) { traceLightSegmentHierarchical(uCamPos, rayDir, 0.1, tLim, tSc, hasSc, acc, hits); return acc; }
  float tZ0 = 0.1, tZ1 = tLim;
  if (abs(rayDir.z) > 1e-6) { float a = (-310.0 - uCamPos.z) / rayDir.z, b = (45.0 - uCamPos.z) / rayDir.z; tZ0 = max(tZ0, min(a, b)); tZ1 = min(tZ1, max(a, b)); }
  else if (uCamPos.z < -310.0 || uCamPos.z > 45.0) return acc;
  if (tZ0 >= tZ1) return acc;
  float tSplit = abs(rayDir.z) > 1e-6 ? ((mod(uScrollZ, 355.0) - 310.0) - uCamPos.z) / rayDir.z : -1.0;
  bool hasSplit = (tSplit > tZ0 + 0.05 && tSplit < tZ1 - 0.05);
  float s0b = hasSplit ? tSplit : tZ1, mid0 = uCamPos.z + rayDir.z * (0.5 * (tZ0 + s0b));
  traceLightSegmentHierarchical(uCamPos + vec3(0.0, 0.0, (mod(mid0 - uScrollZ + 310.0, 355.0) - 310.0) - mid0), rayDir, tZ0, s0b, tSc, hasSc, acc, hits);
  if (!hasSplit || acc.a > 0.94 || hits >= 5) return acc;
  float mid1 = uCamPos.z + rayDir.z * (0.5 * (tSplit + tZ1));
  traceLightSegmentHierarchical(uCamPos + vec3(0.0, 0.0, (mod(mid1 - uScrollZ + 310.0, 355.0) - 310.0) - mid1), rayDir, tSplit, tZ1, tSc, hasSc, acc, hits);
  return acc;
}
void main() {
  float sDepth = texture2D(uSceneDepthMap, vUv).r; bool hasScene = sDepth < 0.9999;
  vec4 farH = uInvCamViewProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rayDir = normalize(farH.xyz / max(abs(farH.w), 1e-5) - uCamPos), pScene = vec3(0.0); float tScene = 900.0;
  if (hasScene) { vec4 scH = uInvCamViewProj * vec4(vUv * 2.0 - 1.0, sDepth * 2.0 - 1.0, 1.0); pScene = scH.xyz / max(abs(scH.w), 1e-5); tScene = length(pScene - uCamPos); }
  if (uMode < 1.5) { vec4 surf = evalSurfaceMicroPatch(pScene, hasScene); if (surf.a <= 0.005) discard; gl_FragColor = surf; return; }
  vec4 p = traceMicroPatches(rayDir, uXRay > 0.5 ? 900.0 : (tScene + 0.12), tScene, hasScene), r = uMode > 2.5 ? evalSurfaceMicroPatch(pScene, hasScene) : vec4(0.0);
  if (p.a <= 0.005) { if (r.a <= 0.005) discard; gl_FragColor = r; return; }
  vec3 rgb = p.rgb / max(p.a, 1e-4);
  gl_FragColor = r.a > 0.005 ? vec4(mix(r.rgb, rgb, p.a), p.a + r.a * (1.0 - p.a)) : vec4(rgb, p.a);
}`;
const DEPTH_PIP_FRAG = `
${ANALYTICAL_GRID_FRAG_PARS}
uniform sampler2D uDepthMap; uniform float uTurbo; uniform vec2 uGridDivs; uniform vec3 uBorderCol; varying vec2 vUv;
vec3 turboDepth(float t) {
  vec3 a = vec3(0.08, 0.14, 0.42), b = vec3(0.10, 0.78, 0.66), c = vec3(0.98, 0.76, 0.18), d = vec3(0.92, 0.18, 0.24);
  return t < 0.33 ? mix(a, b, t * 3.0) : t < 0.66 ? mix(b, c, (t - 0.33) * 3.0) : mix(c, d, (t - 0.66) * 3.0);
}
void main() {
  vec2 uvGrid = vUv * uGridDivs, uvD = evalGridDeriv(uvGrid);
  if (vUv.x < 0.015 || vUv.x > 0.985 || vUv.y < 0.01 || vUv.y > 0.99) { gl_FragColor = vec4(uBorderCol, 0.95); return; }
  float raw = texture2D(uDepthMap, vUv).r, vis = raw >= 0.999 ? 0.0 : clamp(1.0 - raw, 0.0, 1.0);
  vec3 col = raw >= 0.999 ? vec3(0.04, 0.06, 0.10) : (uTurbo > 0.5 ? turboDepth(pow(vis, 0.75)) : vec3(pow(vis, 0.7)));
  gl_FragColor = vec4(mix(col, vec3(0.6, 0.85, 1.0), evalPristineGrid(uvGrid, uvD, 0.04) * 0.22), 0.94);
}`;

const mkShader = (opts, key) =>
  Object.assign(new THREE.ShaderMaterial(opts), { customProgramCacheKey: () => key });
const mkRT = (w, h, opts) => {
  const f = THREE.NearestFilter;
  const rt = new THREE.WebGLRenderTarget(w, h, {
    minFilter: f,
    magFilter: f,
    stencilBuffer: false,
    samples: 0,
    ...opts,
  });
  rt.texture.generateMipmaps = false;
  return rt;
};
const mkSceneDepthRT = (w, h) => {
  const [f, dt] = [THREE.NearestFilter, new THREE.DepthTexture(w, h)];
  Object.assign(dt, { type: THREE.UnsignedIntType, format: THREE.DepthFormat, minFilter: f, magFilter: f });
  dt.generateMipmaps = false;
  return mkRT(w, h, { format: THREE.RedFormat, depthBuffer: true, depthTexture: dt });
};
const mkMinMaxRT = (w, h) => mkRT(w, h, { type: THREE.HalfFloatType, format: THREE.RGFormat, depthBuffer: false });
const mkUniforms = (obj) => Object.fromEntries(Object.entries(obj).map(([k, value]) => [k, { value }]));
const mkFsShader = (uniforms, fragmentShader, key, extra) =>
  mkShader(
    {
      depthTest: false,
      depthWrite: false,
      uniforms,
      vertexShader: FULLSCREEN_QUAD_VERT,
      fragmentShader,
      ...extra,
    },
    key
  );

function createRawDepthSamplerBinder() {
  let [boundGl, sampler, boundCanvas] = [null, null, null];
  const reset = () => {
    [boundGl, sampler] = [null, null];
  };
  const detachCanvas = () => {
    if (!boundCanvas) return;
    boundCanvas.removeEventListener?.('webglcontextlost', reset);
    boundCanvas.removeEventListener?.('webglcontextrestored', reset);
    boundCanvas = null;
  };
  const attachCanvas = (gl) => {
    const canvas = gl?.canvas || null;
    if (canvas === boundCanvas) return;
    detachCanvas();
    if (canvas?.addEventListener) {
      boundCanvas = canvas;
      canvas.addEventListener('webglcontextlost', reset);
      canvas.addEventListener('webglcontextrestored', reset);
    }
  };
  const ensure = (gl) => {
    if (!gl || typeof gl.createSampler !== 'function' || gl.isContextLost?.()) {
      reset();
      return null;
    }
    attachCanvas(gl);
    if (sampler && boundGl === gl) return sampler;
    if (sampler && boundGl && !boundGl.isContextLost?.()) boundGl.deleteSampler(sampler);
    boundGl = gl;
    sampler = gl.createSampler();
    if (!sampler) {
      reset();
      return null;
    }
    gl.samplerParameteri(sampler, gl.TEXTURE_COMPARE_MODE, gl.NONE);
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return sampler;
  };
  return {
    // Debug passes only sample raw NEAREST depth textures on units 0..unitCount-1 (no filtered LDR textures)
    run(renderer, unitCount, fn) {
      const gl = renderer?.getContext?.();
      const s = ensure(gl);
      if (!s) return fn();
      for (let u = 0; u < unitCount; u++) gl.bindSampler(u, s);
      try {
        return fn();
      } finally {
        if (!gl.isContextLost?.()) {
          for (let u = 0; u < unitCount; u++) gl.bindSampler(u, null);
        }
      }
    },
    dispose() {
      detachCanvas();
      if (sampler && boundGl && !boundGl.isContextLost?.()) boundGl.deleteSampler(sampler);
      reset();
    },
  };
}

/**
 * Creates the F6 micro-patch shadow lixel raymarch & surface overlay (`mode 1 = surface`, `2 = 3D voxels`,
 * `3 = hybrid`). Builds a 2-level coarse `RG16F` min/max depth pyramid (`4x4` then `4x4`) and binds a
 * raw `WebGLSampler` (`COMPARE_NONE`, `NEAREST`) to sample shadow/scene depth buffers without hardware PCF.
 * @returns {{
 *   render: (renderer: THREE.WebGLRenderer, cfg: Record<string, any>) => void,
 *   releaseDepthRT: () => void,
 *   dispose: () => void,
 *   isDepthAllocated: () => boolean,
 *   getRenderTargets: () => Array<{ name: string, rt: THREE.WebGLRenderTarget, role: string }>,
 * }}
 */
export function createMicroPatchOverlay() {
  const rawSampler = createRawDepthSamplerBinder();
  const [fsScene, reduceScene] = [new THREE.Scene(), new THREE.Scene()];
  const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const [reduceGeo, quadGeo] = [new THREE.PlaneGeometry(2, 2), new THREE.PlaneGeometry(2, 2)];
  const dOpts = { colorWrite: false, depthWrite: true, depthTest: true, side: THREE.FrontSide };
  Object.assign(dOpts, { vertexShader: SCENE_DEPTH_VERT, fragmentShader: 'void main() {}' });
  const depthMat = mkShader(dOpts, 'shadow-dbg-scene-depth-v1');
  const rU = mkUniforms({ uSrcTex: null, uSrcTexel: new THREE.Vector2(1 / 1024, 1 / 2048), uIsFirstPass: 1 });
  const reduceMat = mkFsShader(rU, MINMAX_REDUCE_FRAG, 'shadow-dbg-minmax-reduce-v1');
  const qU = mkUniforms({
    uSceneDepthMap: null,
    uShadowDepthMap: null,
    uCoarseMinMax: null,
    uGridDiv: 8,
    uScrollZ: 0,
  });
  Object.assign(qU, mkUniforms({ uPeriodic: 0, uMode: 0, uXRay: 0, uIsBoss: 0, uCamPos: new THREE.Vector3() }));
  Object.assign(qU, mkUniforms({ uInvCamViewProj: new THREE.Matrix4(), uShadowMatrix: new THREE.Matrix4() }));
  Object.assign(
    qU,
    mkUniforms({ uMapSize: new THREE.Vector2(1024, 2048), uCoarseSize: new THREE.Vector2(64, 128) })
  );
  const quadMat = mkFsShader(qU, MICRO_PATCH_FRAG, 'shadow-dbg-micro-patch-v1', { transparent: true });
  reduceScene.add(new THREE.Mesh(reduceGeo, reduceMat));
  fsScene.add(new THREE.Mesh(quadGeo, quadMat));

  let [sceneDepthRT, midRT, coarseRT, cachedStaticKey] = [null, null, null, ''];
  function updateMinMaxPyramid(renderer, rt, useBoss, bakesTotal) {
    const [mw, mh] = [Math.max(4, Math.ceil(rt.width / 4)), Math.max(4, Math.ceil(rt.height / 4))];
    const [cw, ch] = [Math.max(2, Math.ceil(mw / 4)), Math.max(2, Math.ceil(mh / 4))];
    if (midRT?.width !== mw || midRT?.height !== mh) {
      midRT?.dispose();
      [midRT, cachedStaticKey] = [mkMinMaxRT(mw, mh), ''];
    }
    if (coarseRT?.width !== cw || coarseRT?.height !== ch) {
      coarseRT?.dispose();
      [coarseRT, cachedStaticKey] = [mkMinMaxRT(cw, ch), ''];
    }
    const key = `${rt.width}x${rt.height}:${bakesTotal}`;
    if (!useBoss && key === cachedStaticKey) return coarseRT;
    const [prevT, prevAC, prevSc] = [
      renderer.getRenderTarget?.() ?? null,
      renderer.autoClear,
      renderer.getScissorTest?.() ?? false,
    ];
    renderer.autoClear = false;
    renderer.setScissorTest?.(false);
    const passes = [
      [rt.depthTexture, rt.width, rt.height, 1, midRT],
      [midRT.texture, midRT.width, midRT.height, 0, coarseRT],
    ];
    for (const [src, sw, sh, first, dst] of passes) {
      rU.uSrcTex.value = src;
      rU.uSrcTexel.value.set(1 / sw, 1 / sh);
      rU.uIsFirstPass.value = first;
      renderer.setRenderTarget?.(dst);
      renderer.setViewport(0, 0, dst.width, dst.height);
      if (first) rawSampler.run(renderer, 1, () => renderer.render?.(reduceScene, fsCam));
      else renderer.render?.(reduceScene, fsCam);
    }
    renderer.setRenderTarget?.(prevT);
    renderer.setScissorTest?.(prevSc);
    renderer.autoClear = prevAC;
    if (!useBoss) cachedStaticKey = key;
    return coarseRT;
  }
  function render(renderer, cfg) {
    const { scene, activeCam, mode, source, gridDiv = 8, xray = false, debugState, stats, hideObjects = [] } = cfg;
    const useBoss = source === 'boss';
    const rt = useBoss ? debugState?.boss?.renderTarget : debugState?.renderTarget;
    const slotActive = Boolean(stats?.bossShadowActive || stats?.heroFocusActive);
    if (mode <= 0 || !scene || !activeCam || !rt?.depthTexture || (useBoss && !slotActive)) return;
    renderer.getSize(_vSize);
    const [w, h] = [_vSize.x, _vSize.y];
    const [rw, rh] = [Math.max(16, w | 0), Math.max(16, h | 0)];
    if (sceneDepthRT?.width !== rw || sceneDepthRT?.height !== rh) {
      sceneDepthRT?.depthTexture?.dispose?.();
      sceneDepthRT?.dispose?.();
      sceneDepthRT = mkSceneDepthRT(rw, rh);
    }
    const savedVis = hideObjects.filter(Boolean).map((o) => {
      const v = o.visible;
      o.visible = false;
      return [o, v];
    });
    const [prevOv, prevT, prevAC, prevSc] = [
      scene.overrideMaterial,
      renderer.getRenderTarget?.() ?? null,
      renderer.autoClear,
      renderer.getScissorTest?.() ?? false,
    ];
    scene.overrideMaterial = depthMat;
    renderer.autoClear = true;
    renderer.setRenderTarget?.(sceneDepthRT);
    renderer.clear?.(false, true, false);
    renderer.render?.(scene, activeCam);
    renderer.setRenderTarget?.(prevT);
    scene.overrideMaterial = prevOv;
    for (const [o, v] of savedVis) o.visible = v;

    const cRT = mode >= 2 ? updateMinMaxPyramid(renderer, rt, useBoss, stats?.bakesTotal ?? 0) : null;
    activeCam.updateMatrixWorld(true);
    _invCamViewProj.multiplyMatrices(activeCam.matrixWorld, activeCam.projectionMatrixInverse);
    qU.uSceneDepthMap.value = sceneDepthRT.depthTexture;
    qU.uShadowDepthMap.value = rt.depthTexture;
    qU.uCoarseMinMax.value = cRT ? cRT.texture : rt.depthTexture;
    qU.uInvCamViewProj.value.copy(_invCamViewProj);
    qU.uCamPos.value.copy(activeCam.position);
    qU.uShadowMatrix.value.copy(
      useBoss ? debugState.uniforms.uBossShadowMatrix.value : debugState.uniforms.uStaticShadowMatrix.value
    );
    qU.uMapSize.value.set(rt.width, rt.height);
    qU.uCoarseSize.value.set(cRT ? cRT.width : 64, cRT ? cRT.height : 128);
    qU.uGridDiv.value = gridDiv;
    qU.uScrollZ.value = debugState.uniforms.uStaticShadowScrollZ.value;
    qU.uPeriodic.value = +(!useBoss && Boolean(debugState.bakedPeriodic));
    qU.uMode.value = mode;
    qU.uXRay.value = +Boolean(xray);
    qU.uIsBoss.value = +useBoss;
    renderer.autoClear = false;
    renderer.setScissorTest?.(false);
    renderer.setViewport(0, 0, w, h);
    rawSampler.run(renderer, 3, () => renderer.render(fsScene, fsCam));
    renderer.setScissorTest?.(prevSc);
    renderer.autoClear = prevAC;
  }
  function releaseDepthRT() {
    sceneDepthRT?.depthTexture?.dispose?.();
    for (const r of [sceneDepthRT, midRT, coarseRT]) r?.dispose?.();
    [sceneDepthRT, midRT, coarseRT, cachedStaticKey] = [null, null, null, ''];
  }
  return {
    render,
    releaseDepthRT,
    dispose() {
      releaseDepthRT();
      rawSampler.dispose();
      for (const r of [reduceGeo, reduceMat, quadGeo, quadMat, depthMat]) r.dispose();
    },
    isDepthAllocated: () => Boolean(sceneDepthRT),
    getRenderTargets: () => [
      ...(sceneDepthRT ? [{ name: 'debug_scene_depth', rt: sceneDepthRT, role: 'depth_only' }] : []),
      ...(midRT ? [{ name: 'debug_minmax_mid', rt: midRT, role: 'minmax_2d' }] : []),
      ...(coarseRT ? [{ name: 'debug_minmax_coarse', rt: coarseRT, role: 'minmax_2d' }] : []),
    ],
  };
}

/**
 * Creates the corner depth-map PiP overlay displaying the static shadow map (plus active boss/hero focus
 * shadow map) with Turbo colormap, analytical texel grid, and projected player camera frustum wireframe.
 * @returns {{
 *   render: (renderer: THREE.WebGLRenderer, opts: { debugState: any, stats: any, playerCam: THREE.Camera, turbo?: boolean }) => void,
 *   dispose: () => void,
 * }}
 */
export function createDepthPipOverlay() {
  const rawSampler = createRawDepthSamplerBinder();
  const [pipScene, pipCam] = [new THREE.Scene(), new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)];
  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const pU = mkUniforms({ uDepthMap: null, uTurbo: 1, uGridDivs: new THREE.Vector2(8, 16) });
  pU.uBorderCol = { value: new THREE.Color(0xf59e0b) };
  const quadMat = mkFsShader(pU, DEPTH_PIP_FRAG, 'shadow-dbg-depth-pip-v1', { transparent: true });
  const frustumVerts = new Float32Array(72);
  const frustumGeo = new THREE.BufferGeometry().setAttribute(
    'position',
    new THREE.BufferAttribute(frustumVerts, 3)
  );
  const frustumMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
  });
  const frustumLines = Object.assign(new THREE.LineSegments(frustumGeo, frustumMat), { renderOrder: 2 });
  pipScene.add(new THREE.Mesh(quadGeo, quadMat), frustumLines);
  const corners = Array.from({ length: 8 }, () => new THREE.Vector3());

  function projectFrustum(playerCam, shadowMat, periodic, scrollZ) {
    if (!playerCam || !shadowMat) return (frustumLines.visible = false);
    const savedFar = playerCam.far;
    playerCam.far = Math.min(savedFar, 310);
    playerCam.updateProjectionMatrix();
    playerCam.updateMatrixWorld(true);
    _projMat.multiplyMatrices(playerCam.matrixWorld, playerCam.projectionMatrixInverse);
    playerCam.far = savedFar;
    playerCam.updateProjectionMatrix();
    for (let i = 0; i < 8; i++) {
      corners[i].copy(_vNdcs[i]).applyMatrix4(_projMat);
      if (periodic) corners[i].z = ((((corners[i].z - scrollZ + 310) % 355) + 355) % 355) - 310;
      corners[i].applyMatrix4(shadowMat);
    }
    for (let i = 0; i < _frustumPairs.length; i += 2) {
      const [a, b] = [corners[_frustumPairs[i]], corners[_frustumPairs[i + 1]]];
      frustumVerts.set([a.x, a.y, 0, b.x, b.y, 0], i * 3);
    }
    frustumGeo.attributes.position.needsUpdate = true;
    frustumLines.visible = true;
  }
  function renderPanel(renderer, x, y, w, h, tex, hex, divs, showF, turbo) {
    pU.uDepthMap.value = tex;
    pU.uBorderCol.value.setHex(hex);
    pU.uGridDivs.value.set(divs[0], divs[1]);
    pU.uTurbo.value = turbo ? 1 : 0;
    frustumLines.visible = showF;
    renderer.setViewport(x, y, w, h);
    renderer.setScissor(x, y, w, h);
    rawSampler.run(renderer, 1, () => renderer.render(pipScene, pipCam));
  }
  return {
    render(renderer, { debugState, stats, playerCam, turbo = true }) {
      if (!debugState?.renderTarget?.depthTexture) return;
      renderer.getSize(_vSize);
      const [w, h, pad] = [_vSize.x, _vSize.y, 12];
      const [sW, sH] = [Math.min(150, Math.round(w * 0.13)), Math.min(300, Math.round(h * 0.42))];
      const [prevAC, prevSc] = [renderer.autoClear, renderer.getScissorTest?.() ?? false];
      renderer.autoClear = false;
      renderer.setScissorTest?.(true);
      const u = debugState.uniforms;
      projectFrustum(
        playerCam,
        u.uStaticShadowMatrix.value,
        Boolean(debugState.bakedPeriodic),
        u.uStaticShadowScrollZ.value
      );
      renderPanel(
        renderer,
        w - sW - pad,
        pad,
        sW,
        sH,
        debugState.renderTarget.depthTexture,
        0xf59e0b,
        [8, 16],
        true,
        turbo
      );
      if ((stats?.bossShadowActive || stats?.heroFocusActive) && debugState.boss?.renderTarget?.depthTexture) {
        const bS = Math.min(150, Math.round(w * 0.13));
        renderPanel(
          renderer,
          w - sW - bS - pad * 2,
          pad,
          bS,
          bS,
          debugState.boss.renderTarget.depthTexture,
          0xec4899,
          [8, 8],
          false,
          turbo
        );
      }
      renderer.setScissorTest?.(prevSc);
      renderer.setViewport(0, 0, w, h);
      renderer.autoClear = prevAC;
    },
    dispose() {
      rawSampler.dispose();
      for (const r of [quadGeo, quadMat, frustumGeo, frustumMat]) r.dispose();
    },
  };
}
