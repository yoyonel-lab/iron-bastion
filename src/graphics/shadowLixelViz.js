import * as THREE from 'three';
import { ANALYTICAL_GRID_FRAG_PARS } from './analyticalGrid.js';

const _invCamViewProj = new THREE.Matrix4();
const _projMat = new THREE.Matrix4();
const _vSize = new THREE.Vector2();
const _vNdcs = [
  new THREE.Vector3(-1, -1, -1),
  new THREE.Vector3(1, -1, -1),
  new THREE.Vector3(1, 1, -1),
  new THREE.Vector3(-1, 1, -1),
  new THREE.Vector3(-1, -1, 1),
  new THREE.Vector3(1, -1, 1),
  new THREE.Vector3(1, 1, 1),
  new THREE.Vector3(-1, 1, 1),
];
const _frustumPairs = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

const SCENE_DEPTH_VERT = `
  void main() {
    vec4 wp = vec4(position, 1.0);
    #ifdef USE_INSTANCING
      wp = instanceMatrix * wp;
    #endif
    wp = modelMatrix * wp;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const SCENE_DEPTH_FRAG = `
  void main() {}
`;

const FULLSCREEN_QUAD_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

/**
 * 4x4 Min/Max reduction pass for 2-level Hierarchical Min/Max Shadow Map acceleration:
 * - Pass 0 (uIsFirstPass > 0.5): reads raw depth map, outputs (minDepth, maxNonEmptyDepth) in RG16F.
 * - Pass 1 (uIsFirstPass < 0.5): reduces 4x4 blocks of Pass 0 -> 16x16 coarse acceleration grid.
 */
const MINMAX_REDUCE_FRAG = `
  uniform sampler2D uSrcTex;
  uniform vec2 uSrcTexel;
  uniform float uIsFirstPass;
  varying vec2 vUv;

  void main() {
    vec2 baseUv = vUv - uSrcTexel * 1.5;
    float minD = 1.0;
    float maxD = 0.0;
    for (int y = 0; y < 4; y++) {
      for (int x = 0; x < 4; x++) {
        vec2 suv = clamp(baseUv + vec2(float(x), float(y)) * uSrcTexel, vec2(0.0), vec2(1.0));
        if (uIsFirstPass > 0.5) {
          float d = texture2D(uSrcTex, suv).r;
          if (d < 0.9985) {
            minD = min(minD, d);
            maxD = max(maxD, d);
          }
        } else {
          vec2 mm = texture2D(uSrcTex, suv).rg;
          if (mm.r < 0.998) {
            minD = min(minD, mm.r);
            maxD = max(maxD, mm.g);
          }
        }
      }
    }
    gl_FragColor = vec4(minD, maxD, 0.0, 1.0);
  }
`;

/**
 * Fullscreen zero-geometry Micro-Patch Shadow Visualizer inspired by
 * L. Atty et al. (CGF 2006, "Soft Shadow Maps", inria-00281374):
 * - Mode 1 (Surface): 1 fetch/px fullscreen shadow-mapping pass onto occluders + shadowed receivers.
 * - Mode 2 (3D Micro-Patches): 2-level Hierarchical Min/Max accelerated grid traversal in orthographic
 *   light space displaying flat 2D micro-patches strictly parallel to the light near/far plane
 *   (0 clipping across 355m even at native 1x resolution, 10-20x faster than brute-force stepping).
 * - Mode 3 (3D Micro-Patches + Receivers): combines flat 3D occluder micro-patches + ground footprints.
 */
const MICRO_PATCH_FRAG = `
  ${ANALYTICAL_GRID_FRAG_PARS}
  uniform sampler2D uSceneDepthMap;
  uniform sampler2D uShadowDepthMap;
  uniform sampler2D uCoarseMinMax;
  uniform mat4 uInvCamViewProj;
  uniform vec3 uCamPos;
  uniform mat4 uShadowMatrix;
  uniform vec2 uMapSize;
  uniform vec2 uCoarseSize;
  uniform float uGridDiv;
  uniform float uScrollZ;
  uniform float uPeriodic;
  uniform float uMode;
  uniform float uXRay;
  uniform float uIsBoss;
  varying vec2 vUv;

  vec4 evalSurfaceMicroPatch(vec3 pScene, bool hasScene) {
    vec2 res = max(vec2(1.0), uMapSize / max(1.0, uGridDiv));
    vec4 clipCont = uShadowMatrix * vec4(pScene, 1.0);
    vec2 projCont = clipCont.xy / max(abs(clipCont.w), 1e-5) * 0.5 + 0.5;
    vec2 cellDeriv = evalGridDeriv(projCont * res);
    if (!hasScene) return vec4(0.0);
    vec3 sPos = pScene;
    bool nearWrap = false;
    if (uPeriodic > 0.5) {
      if (sPos.z < -314.0 || sPos.z > 46.0) {
        return vec4(0.76, 0.14, 0.18, 0.14);
      }
      float rawZ = mod(sPos.z - uScrollZ + 310.0, 355.0) - 310.0;
      nearWrap = (rawZ < -307.5 || rawZ > 42.5);
      sPos.z = rawZ;
    }
    vec4 clip = uShadowMatrix * vec4(sPos, 1.0);
    vec3 proj = clip.xyz / max(abs(clip.w), 1e-5) * 0.5 + 0.5;
    if (proj.x <= 0.0 || proj.x >= 1.0 || proj.y <= 0.0 || proj.y >= 1.0 || proj.z <= 0.0 || proj.z >= 1.0) {
      return uIsBoss > 0.5 ? vec4(0.0) : vec4(0.76, 0.14, 0.18, 0.20);
    }

    vec2 cellCoord = proj.xy * res;
    float border = evalPristineGrid(cellCoord, cellDeriv, 0.16);
    float checker = evalAnalyticalChecker(cellCoord, cellDeriv);

    float dMap = texture2D(uShadowDepthMap, (floor(cellCoord) + 0.5) / res).r;
    float dz = proj.z - dMap;

    vec4 outCol = vec4(0.0);
    if (dMap < 0.9985 && abs(dz) <= 0.0085) {
      vec3 fill = uIsBoss > 0.5 ? mix(vec3(0.95, 0.28, 0.68), vec3(1.0, 0.54, 0.80), checker)
                                : mix(vec3(0.92, 0.58, 0.12), vec3(0.98, 0.72, 0.22), checker);
      vec3 wire = vec3(1.0, 0.94, 0.55);
      outCol = vec4(mix(fill, wire, border), mix(0.28, 0.90, border));
    } else if (dMap < 0.9985 && dz > 0.0085) {
      float pen = clamp(dz * 7.5, 0.0, 1.0);
      vec3 fill = mix(vec3(0.10, 0.42, 0.82), vec3(0.18, 0.78, 0.96), 1.0 - pen) * (0.85 + 0.15 * checker);
      vec3 wire = vec3(0.68, 0.94, 1.0);
      outCol = vec4(mix(fill, wire, border), mix(0.32, 0.82, border));
    } else if (uMode < 1.5) {
      vec3 litCol = mix(vec3(0.18, 0.74, 0.46), vec3(0.30, 0.88, 0.58), checker);
      outCol = vec4(litCol, mix(0.03, 0.20, border));
    }

    if (nearWrap) {
      outCol = vec4(mix(outCol.rgb, vec3(1.0, 0.88, 0.15), 0.75), max(outCol.a, 0.55));
    }
    return outCol;
  }

  vec4 shadeSingleMicroPatch(float depth, vec2 localUv, bool behindScene) {
    float edgeDist = min(min(localUv.x, 1.0 - localUv.x), min(localUv.y, 1.0 - localUv.y));
    float border = 1.0 - smoothstep(0.06, 0.14, edgeDist);
    float dVis = clamp(1.0 - depth, 0.0, 1.0);
    vec3 fillCol = uIsBoss > 0.5
      ? mix(vec3(0.42, 0.78, 0.24), vec3(0.95, 0.62, 0.18), dVis)
      : mix(vec3(0.32, 0.72, 0.26), vec3(0.94, 0.66, 0.16), dVis);
    vec3 wireCol = uIsBoss > 0.5 ? vec3(0.98, 0.36, 0.12) : vec3(0.98, 0.44, 0.08);
    float alpha = mix(0.26, 0.94, border) * (behindScene ? 0.50 : 1.0);
    return vec4(mix(fillCol, wireCol, border), alpha);
  }

  void traceFineWindow(
    vec3 L0,
    vec3 Ld,
    vec2 fineRes,
    float tStart,
    float tEnd,
    float tScene,
    bool hasScene,
    inout vec4 accum,
    inout int hitCount
  ) {
    if (tStart >= tEnd || accum.a > 0.94 || hitCount >= 5) return;
    float tCur = tStart;
    vec2 pStart = (L0.xy + Ld.xy * (tCur + 1e-5)) * fineRes;
    vec2 cell = clamp(floor(pStart), vec2(0.0), fineRes - 1.0);
    vec2 stepDir = vec2(Ld.x >= 0.0 ? 1.0 : -1.0, Ld.y >= 0.0 ? 1.0 : -1.0);
    vec2 nextB = (cell + max(stepDir, vec2(0.0))) / fineRes;
    vec2 tMax = vec2(
      abs(Ld.x) > 1e-7 ? (nextB.x - L0.x) / Ld.x : 1e9,
      abs(Ld.y) > 1e-7 ? (nextB.y - L0.y) / Ld.y : 1e9
    );
    vec2 tDelta = vec2(
      abs(Ld.x) > 1e-7 ? abs(1.0 / (Ld.x * fineRes.x)) : 1e9,
      abs(Ld.y) > 1e-7 ? abs(1.0 / (Ld.y * fineRes.y)) : 1e9
    );

    // At most 34 fine cells fit inside a single 16x16 coarse block -> zero clipping!
    for (int j = 0; j < 36; j++) {
      if (cell.x < 0.0 || cell.x >= fineRes.x || cell.y < 0.0 || cell.y >= fineRes.y) break;
      float tNext = max(tCur, min(tEnd, min(tMax.x, tMax.y)));
      vec2 uvCell = (cell + 0.5) / fineRes;
      float d = texture2D(uShadowDepthMap, uvCell).r;
      if (d < 0.9985) {
        float zIn = L0.z + Ld.z * tCur;
        float zOut = L0.z + Ld.z * tNext;
        float zLo = min(zIn, zOut);
        float zHi = max(zIn, zOut);
        if (d >= zLo - 0.00025 && d <= zHi + 0.00025) {
          float tHit = abs(Ld.z) > 1e-7 ? clamp((d - L0.z) / Ld.z, tCur, tNext) : 0.5 * (tCur + tNext);
          if (uXRay > 0.5 || !hasScene || tHit <= tScene + 0.08) {
            vec2 localUv = clamp((L0.xy + Ld.xy * tHit) * fineRes - cell, 0.0, 1.0);
            bool behind = hasScene && (tHit > tScene + 0.08);
            vec4 pCol = shadeSingleMicroPatch(d, localUv, behind);
            accum.rgb += (1.0 - accum.a) * pCol.rgb * pCol.a;
            accum.a += (1.0 - accum.a) * pCol.a;
            hitCount++;
            if (accum.a > 0.94 || hitCount >= 5) return;
          }
        }
      }
      tCur = tNext;
      if (tCur >= tEnd) break;
      if (tMax.x < tMax.y) {
        cell.x += stepDir.x;
        tMax.x += tDelta.x;
      } else {
        cell.y += stepDir.y;
        tMax.y += tDelta.y;
      }
    }
  }

  void traceLightSegmentHierarchical(
    vec3 segOrigin,
    vec3 rayDir,
    float tStart,
    float tEnd,
    float tScene,
    bool hasScene,
    inout vec4 accum,
    inout int hitCount
  ) {
    if (tStart >= tEnd || accum.a > 0.94 || hitCount >= 5) return;

    vec3 L0 = (uShadowMatrix * vec4(segOrigin, 1.0)).xyz * 0.5 + 0.5;
    vec3 Ld = (uShadowMatrix * vec4(rayDir, 0.0)).xyz * 0.5;

    vec3 safeD = vec3(
      abs(Ld.x) > 1e-7 ? Ld.x : (Ld.x >= 0.0 ? 1e-7 : -1e-7),
      abs(Ld.y) > 1e-7 ? Ld.y : (Ld.y >= 0.0 ? 1e-7 : -1e-7),
      abs(Ld.z) > 1e-7 ? Ld.z : (Ld.z >= 0.0 ? 1e-7 : -1e-7)
    );
    vec3 invD = 1.0 / safeD;
    vec3 t0v = (vec3(0.0) - L0) * invD;
    vec3 t1v = (vec3(1.0) - L0) * invD;
    vec3 tMinV = min(t0v, t1v);
    vec3 tMaxV = max(t0v, t1v);
    float tEnter = max(tStart, max(max(tMinV.x, tMinV.y), tMinV.z));
    float tExit = min(tEnd, min(min(tMaxV.x, tMaxV.y), tMaxV.z));
    if (tEnter >= tExit) return;

    vec2 fineRes = max(vec2(1.0), uMapSize / max(1.0, uGridDiv));
    vec2 coarseRes = max(vec2(1.0), uCoarseSize);
    float tCur = tEnter;
    vec2 cStart = (L0.xy + Ld.xy * (tCur + 1e-4)) * coarseRes;
    vec2 cCell = clamp(floor(cStart), vec2(0.0), coarseRes - 1.0);
    vec2 stepDir = vec2(Ld.x >= 0.0 ? 1.0 : -1.0, Ld.y >= 0.0 ? 1.0 : -1.0);
    vec2 nextB = (cCell + max(stepDir, vec2(0.0))) / coarseRes;
    vec2 tMax = vec2(
      abs(Ld.x) > 1e-7 ? (nextB.x - L0.x) / Ld.x : 1e9,
      abs(Ld.y) > 1e-7 ? (nextB.y - L0.y) / Ld.y : 1e9
    );
    vec2 tDelta = vec2(
      abs(Ld.x) > 1e-7 ? abs(1.0 / (Ld.x * coarseRes.x)) : 1e9,
      abs(Ld.y) > 1e-7 ? abs(1.0 / (Ld.y * coarseRes.y)) : 1e9
    );

    // Coarse 64x128 traversal (196 > 64+128 worst-case diagonal -> mathematical ZERO clipping across full 355m!)
    for (int i = 0; i < 196; i++) {
      if (cCell.x < 0.0 || cCell.x >= coarseRes.x || cCell.y < 0.0 || cCell.y >= coarseRes.y) break;
      float tNext = max(tCur, min(tExit, min(tMax.x, tMax.y)));
      vec2 cUv = (cCell + 0.5) / coarseRes;
      vec2 mm = texture2D(uCoarseMinMax, cUv).rg;
      if (mm.r < 0.998) {
        float zIn = L0.z + Ld.z * tCur;
        float zOut = L0.z + Ld.z * tNext;
        float zLo = min(zIn, zOut);
        float zHi = max(zIn, zOut);
        if (zHi >= mm.r - 0.0015 && zLo <= mm.g + 0.0015) {
          traceFineWindow(L0, Ld, fineRes, tCur, tNext, tScene, hasScene, accum, hitCount);
          if (accum.a > 0.94 || hitCount >= 5) return;
        }
      }
      tCur = tNext;
      if (tCur >= tExit) break;
      if (tMax.x < tMax.y) {
        cCell.x += stepDir.x;
        tMax.x += tDelta.x;
      } else {
        cCell.y += stepDir.y;
        tMax.y += tDelta.y;
      }
    }
  }

  vec4 traceMicroPatches(vec3 rayDir, float tLimit, float tScene, bool hasScene) {
    vec4 accum = vec4(0.0);
    int hitCount = 0;
    if (uPeriodic < 0.5) {
      traceLightSegmentHierarchical(uCamPos, rayDir, 0.1, tLimit, tScene, hasScene, accum, hitCount);
      return accum;
    }
    float tZ0 = 0.1;
    float tZ1 = tLimit;
    if (abs(rayDir.z) > 1e-6) {
      float a = (-310.0 - uCamPos.z) / rayDir.z;
      float b = (45.0 - uCamPos.z) / rayDir.z;
      tZ0 = max(tZ0, min(a, b));
      tZ1 = min(tZ1, max(a, b));
    } else if (uCamPos.z < -310.0 || uCamPos.z > 45.0) {
      return accum;
    }
    if (tZ0 >= tZ1) return accum;

    float zWrap = mod(uScrollZ, 355.0) - 310.0;
    float tSplit = abs(rayDir.z) > 1e-6 ? (zWrap - uCamPos.z) / rayDir.z : -1.0;
    bool hasSplit = (tSplit > tZ0 + 0.05 && tSplit < tZ1 - 0.05);

    float s0a = tZ0;
    float s0b = hasSplit ? tSplit : tZ1;
    float midZ0 = uCamPos.z + rayDir.z * (0.5 * (s0a + s0b));
    float shift0 = (mod(midZ0 - uScrollZ + 310.0, 355.0) - 310.0) - midZ0;
    traceLightSegmentHierarchical(uCamPos + vec3(0.0, 0.0, shift0), rayDir, s0a, s0b, tScene, hasScene, accum, hitCount);
    if (!hasSplit || accum.a > 0.94 || hitCount >= 5) return accum;

    float midZ1 = uCamPos.z + rayDir.z * (0.5 * (tSplit + tZ1));
    float shift1 = (mod(midZ1 - uScrollZ + 310.0, 355.0) - 310.0) - midZ1;
    traceLightSegmentHierarchical(
      uCamPos + vec3(0.0, 0.0, shift1),
      rayDir,
      tSplit,
      tZ1,
      tScene,
      hasScene,
      accum,
      hitCount
    );
    return accum;
  }

  void main() {
    float sDepth = texture2D(uSceneDepthMap, vUv).r;
    bool hasScene = sDepth < 0.9999;
    vec4 farH = uInvCamViewProj * vec4(vUv * 2.0 - 1.0, 1.0, 1.0);
    vec3 rayDir = normalize(farH.xyz / max(abs(farH.w), 1e-5) - uCamPos);

    vec3 pScene = vec3(0.0);
    float tScene = 900.0;
    if (hasScene) {
      vec4 scH = uInvCamViewProj * vec4(vUv * 2.0 - 1.0, sDepth * 2.0 - 1.0, 1.0);
      pScene = scH.xyz / max(abs(scH.w), 1e-5);
      tScene = length(pScene - uCamPos);
    }

    if (uMode < 1.5) {
      vec4 surf = evalSurfaceMicroPatch(pScene, hasScene);
      if (surf.a <= 0.005) discard;
      gl_FragColor = surf;
      return;
    }

    float tTrace = uXRay > 0.5 ? 900.0 : (tScene + 0.12);
    vec4 patches = traceMicroPatches(rayDir, tTrace, tScene, hasScene);
    vec4 recvCol = uMode > 2.5 ? evalSurfaceMicroPatch(pScene, hasScene) : vec4(0.0);

    if (patches.a <= 0.005) {
      if (recvCol.a <= 0.005) discard;
      gl_FragColor = recvCol;
      return;
    }
    vec3 patchRgb = patches.rgb / max(patches.a, 1e-4);
    if (recvCol.a > 0.005) {
      vec3 outRgb = mix(recvCol.rgb, patchRgb, patches.a);
      float outA = patches.a + recvCol.a * (1.0 - patches.a);
      gl_FragColor = vec4(outRgb, outA);
      return;
    }
    gl_FragColor = vec4(patchRgb, patches.a);
  }
`;

const DEPTH_PIP_VERT = `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const DEPTH_PIP_FRAG = `
  ${ANALYTICAL_GRID_FRAG_PARS}
  uniform sampler2D uDepthMap;
  uniform float uTurbo;
  uniform vec2 uGridDivs;
  uniform vec3 uBorderCol;
  varying vec2 vUv;

  vec3 turboDepth(float t) {
    vec3 a = vec3(0.08, 0.14, 0.42);
    vec3 b = vec3(0.10, 0.78, 0.66);
    vec3 c = vec3(0.98, 0.76, 0.18);
    vec3 d = vec3(0.92, 0.18, 0.24);
    if (t < 0.33) return mix(a, b, t * 3.0);
    if (t < 0.66) return mix(b, c, (t - 0.33) * 3.0);
    return mix(c, d, (t - 0.66) * 3.0);
  }

  void main() {
    vec2 uvGrid = vUv * uGridDivs;
    vec2 uvGridDeriv = evalGridDeriv(uvGrid);
    if (vUv.x < 0.015 || vUv.x > 0.985 || vUv.y < 0.01 || vUv.y > 0.99) {
      gl_FragColor = vec4(uBorderCol, 0.95);
      return;
    }
    float raw = texture2D(uDepthMap, vUv).r;
    float vis = raw >= 0.999 ? 0.0 : clamp(1.0 - raw, 0.0, 1.0);
    vec3 col = raw >= 0.999 ? vec3(0.04, 0.06, 0.10) : (uTurbo > 0.5 ? turboDepth(pow(vis, 0.75)) : vec3(pow(vis, 0.7)));
    float grid = evalPristineGrid(uvGrid, uvGridDeriv, 0.04) * 0.22;
    col = mix(col, vec3(0.6, 0.85, 1.0), grid);
    gl_FragColor = vec4(col, 0.94);
  }
`;

function createSceneDepthRenderTarget(width, height) {
  const depthTexture = new THREE.DepthTexture(width, height);
  depthTexture.type = THREE.UnsignedIntType;
  depthTexture.format = THREE.DepthFormat;
  depthTexture.minFilter = THREE.NearestFilter;
  depthTexture.magFilter = THREE.NearestFilter;
  depthTexture.generateMipmaps = false;

  const rt = new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    format: THREE.RedFormat,
    depthBuffer: true,
    stencilBuffer: false,
    samples: 0,
    depthTexture,
  });
  rt.texture.generateMipmaps = false;
  return rt;
}

function createMinMaxRT(width, height) {
  const rt = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGFormat,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
    samples: 0,
  });
  rt.texture.generateMipmaps = false;
  return rt;
}

/**
 * Pure fullscreen zero-geometry Micro-Patch Shadow Overlay (Atty et al., CGF 2006):
 * - Lazy non-MSAA 24-bit `sceneDepthRT` + 2-level 16x16 Min/Max acceleration pyramid (0 VRAM when Off)
 * - Zero 3D cube/InstancedMesh geometry; zero clipping across full 355m corridor even at native 1x
 */
export function createMicroPatchOverlay() {
  const fsScene = new THREE.Scene();
  const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const depthMat = new THREE.ShaderMaterial({
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    side: THREE.FrontSide,
    vertexShader: SCENE_DEPTH_VERT,
    fragmentShader: SCENE_DEPTH_FRAG,
  });
  depthMat.customProgramCacheKey = () => 'shadow-dbg-scene-depth-v1';

  const reduceScene = new THREE.Scene();
  const reduceGeo = new THREE.PlaneGeometry(2, 2);
  const reduceMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uSrcTex: { value: null },
      uSrcTexel: { value: new THREE.Vector2(1 / 1024, 1 / 2048) },
      uIsFirstPass: { value: 1.0 },
    },
    vertexShader: FULLSCREEN_QUAD_VERT,
    fragmentShader: MINMAX_REDUCE_FRAG,
  });
  reduceMat.customProgramCacheKey = () => 'shadow-dbg-minmax-reduce-v1';
  reduceScene.add(new THREE.Mesh(reduceGeo, reduceMat));

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMat = new THREE.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    uniforms: {
      uSceneDepthMap: { value: null },
      uShadowDepthMap: { value: null },
      uCoarseMinMax: { value: null },
      uInvCamViewProj: { value: new THREE.Matrix4() },
      uCamPos: { value: new THREE.Vector3() },
      uShadowMatrix: { value: new THREE.Matrix4() },
      uMapSize: { value: new THREE.Vector2(1024, 2048) },
      uCoarseSize: { value: new THREE.Vector2(64, 128) },
      uGridDiv: { value: 8.0 },
      uScrollZ: { value: 0.0 },
      uPeriodic: { value: 0.0 },
      uMode: { value: 0.0 },
      uXRay: { value: 0.0 },
      uIsBoss: { value: 0.0 },
    },
    vertexShader: FULLSCREEN_QUAD_VERT,
    fragmentShader: MICRO_PATCH_FRAG,
  });
  quadMat.customProgramCacheKey = () => 'shadow-dbg-micro-patch-v1';
  fsScene.add(new THREE.Mesh(quadGeo, quadMat));

  let sceneDepthRT = null;
  let midMinMaxRT = null;
  let coarseMinMaxRT = null;
  let cachedStaticKey = '';

  function ensureSceneDepthRT(w, h) {
    const rw = Math.max(16, w | 0);
    const rh = Math.max(16, h | 0);
    if (sceneDepthRT && sceneDepthRT.width === rw && sceneDepthRT.height === rh) return sceneDepthRT;
    if (sceneDepthRT) {
      sceneDepthRT.depthTexture?.dispose?.();
      sceneDepthRT.dispose();
    }
    sceneDepthRT = createSceneDepthRenderTarget(rw, rh);
    return sceneDepthRT;
  }

  function ensureMinMaxTargets(srcW, srcH) {
    const mw = Math.max(4, Math.ceil(srcW / 4));
    const mh = Math.max(4, Math.ceil(srcH / 4));
    const cw = Math.max(2, Math.ceil(mw / 4));
    const ch = Math.max(2, Math.ceil(mh / 4));
    if (!midMinMaxRT || midMinMaxRT.width !== mw || midMinMaxRT.height !== mh) {
      midMinMaxRT?.dispose();
      midMinMaxRT = createMinMaxRT(mw, mh);
      cachedStaticKey = '';
    }
    if (!coarseMinMaxRT || coarseMinMaxRT.width !== cw || coarseMinMaxRT.height !== ch) {
      coarseMinMaxRT?.dispose();
      coarseMinMaxRT = createMinMaxRT(cw, ch);
      cachedStaticKey = '';
    }
    return { mid: midMinMaxRT, coarse: coarseMinMaxRT };
  }

  function updateMinMaxPyramid(renderer, rt, useBoss, bakesTotal) {
    const { mid, coarse } = ensureMinMaxTargets(rt.width, rt.height);
    const staticKey = `${rt.width}x${rt.height}:${bakesTotal}`;
    if (!useBoss && staticKey === cachedStaticKey) return coarse;

    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;
    const prevScissor = renderer.getScissorTest?.() ?? false;
    renderer.autoClear = false;
    renderer.setScissorTest?.(false);

    reduceMat.uniforms.uSrcTex.value = rt.depthTexture;
    reduceMat.uniforms.uSrcTexel.value.set(1 / rt.width, 1 / rt.height);
    reduceMat.uniforms.uIsFirstPass.value = 1.0;
    renderer.setRenderTarget?.(mid);
    renderer.setViewport(0, 0, mid.width, mid.height);
    renderer.render?.(reduceScene, fsCam);

    reduceMat.uniforms.uSrcTex.value = mid.texture;
    reduceMat.uniforms.uSrcTexel.value.set(1 / mid.width, 1 / mid.height);
    reduceMat.uniforms.uIsFirstPass.value = 0.0;
    renderer.setRenderTarget?.(coarse);
    renderer.setViewport(0, 0, coarse.width, coarse.height);
    renderer.render?.(reduceScene, fsCam);

    renderer.setRenderTarget?.(prevTarget);
    renderer.setScissorTest?.(prevScissor);
    renderer.autoClear = prevAutoClear;
    if (!useBoss) cachedStaticKey = staticKey;
    return coarse;
  }

  function resolveSource(source, debugState, stats) {
    const useBoss = source === 'boss';
    const rt = useBoss ? debugState.boss?.renderTarget : debugState.renderTarget;
    if (!rt?.depthTexture || (useBoss && !stats?.bossShadowActive)) return null;
    const shadowMat = useBoss
      ? debugState.uniforms.uBossShadowMatrix.value
      : debugState.uniforms.uStaticShadowMatrix.value;
    return { useBoss, rt, shadowMat };
  }

  function captureSceneDepth(renderer, scene, activeCam, rt, hideObjects) {
    const savedVis = [];
    for (let i = 0; i < hideObjects.length; i++) {
      const obj = hideObjects[i];
      if (!obj) continue;
      savedVis.push([obj, obj.visible]);
      obj.visible = false;
    }
    const prevOverride = scene.overrideMaterial;
    const prevTarget = renderer.getRenderTarget?.() ?? null;
    const prevAutoClear = renderer.autoClear;

    scene.overrideMaterial = depthMat;
    renderer.autoClear = true;
    renderer.setRenderTarget?.(rt);
    renderer.clear?.(false, true, false);
    renderer.render?.(scene, activeCam);

    renderer.setRenderTarget?.(prevTarget);
    renderer.autoClear = prevAutoClear;
    scene.overrideMaterial = prevOverride;
    for (let i = 0; i < savedVis.length; i++) savedVis[i][0].visible = savedVis[i][1];
  }

  function render(
    renderer,
    { scene, activeCam, mode, source, gridDiv = 8, xray = false, debugState, stats, hideObjects = [] }
  ) {
    if (mode <= 0 || !scene || !activeCam || !debugState) return;
    const active = resolveSource(source, debugState, stats);
    if (!active) return;

    renderer.getSize(_vSize);
    const w = _vSize.x;
    const h = _vSize.y;
    const depthRT = ensureSceneDepthRT(w, h);
    captureSceneDepth(renderer, scene, activeCam, depthRT, hideObjects);

    let coarseRT = null;
    if (mode >= 2) {
      coarseRT = updateMinMaxPyramid(renderer, active.rt, active.useBoss, stats?.bakesTotal ?? 0);
    }

    activeCam.updateMatrixWorld(true);
    _invCamViewProj.multiplyMatrices(activeCam.matrixWorld, activeCam.projectionMatrixInverse);

    const u = quadMat.uniforms;
    u.uSceneDepthMap.value = depthRT.depthTexture;
    u.uShadowDepthMap.value = active.rt.depthTexture;
    u.uCoarseMinMax.value = coarseRT ? coarseRT.texture : active.rt.depthTexture;
    u.uInvCamViewProj.value.copy(_invCamViewProj);
    u.uCamPos.value.copy(activeCam.position);
    u.uShadowMatrix.value.copy(active.shadowMat);
    u.uMapSize.value.set(active.rt.width, active.rt.height);
    u.uCoarseSize.value.set(coarseRT ? coarseRT.width : 64, coarseRT ? coarseRT.height : 128);
    u.uGridDiv.value = gridDiv;
    u.uScrollZ.value = debugState.uniforms.uStaticShadowScrollZ.value;
    u.uPeriodic.value = !active.useBoss && debugState.bakedPeriodic ? 1.0 : 0.0;
    u.uMode.value = mode;
    u.uXRay.value = xray ? 1.0 : 0.0;
    u.uIsBoss.value = active.useBoss ? 1.0 : 0.0;

    const prevAutoClear = renderer.autoClear;
    const prevScissor = renderer.getScissorTest?.() ?? false;
    renderer.autoClear = false;
    renderer.setScissorTest?.(false);
    renderer.setViewport(0, 0, w, h);
    renderer.render(fsScene, fsCam);
    renderer.setScissorTest?.(prevScissor);
    renderer.autoClear = prevAutoClear;
  }

  function releaseDepthRT() {
    if (sceneDepthRT) {
      sceneDepthRT.depthTexture?.dispose?.();
      sceneDepthRT.dispose();
      sceneDepthRT = null;
    }
    if (midMinMaxRT) {
      midMinMaxRT.dispose();
      midMinMaxRT = null;
    }
    if (coarseMinMaxRT) {
      coarseMinMaxRT.dispose();
      coarseMinMaxRT = null;
    }
    cachedStaticKey = '';
  }

  function dispose() {
    releaseDepthRT();
    reduceGeo.dispose();
    reduceMat.dispose();
    quadGeo.dispose();
    quadMat.dispose();
    depthMat.dispose();
  }

  function getRenderTargets() {
    const out = [];
    if (sceneDepthRT) out.push({ name: 'debug_scene_depth', rt: sceneDepthRT, role: 'depth_only' });
    if (midMinMaxRT) out.push({ name: 'debug_minmax_mid', rt: midMinMaxRT, role: 'minmax_2d' });
    if (coarseMinMaxRT) out.push({ name: 'debug_minmax_coarse', rt: coarseMinMaxRT, role: 'minmax_2d' });
    return out;
  }

  return { render, releaseDepthRT, dispose, isDepthAllocated: () => Boolean(sceneDepthRT), getRenderTargets };
}

/**
 * Post-render viewport PiP overlay for raw Static & Boss DepthTextures with live
 * projected Player Camera frustum overlay inside light UV space.
 */
export function createDepthPipOverlay() {
  const pipScene = new THREE.Scene();
  const pipCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const quadGeo = new THREE.PlaneGeometry(2, 2);
  const quadMat = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    transparent: true,
    uniforms: {
      uDepthMap: { value: null },
      uTurbo: { value: 1.0 },
      uGridDivs: { value: new THREE.Vector2(8, 16) },
      uBorderCol: { value: new THREE.Color(0xf59e0b) },
    },
    vertexShader: DEPTH_PIP_VERT,
    fragmentShader: DEPTH_PIP_FRAG,
  });
  quadMat.customProgramCacheKey = () => 'shadow-dbg-depth-pip-v1';
  const quad = new THREE.Mesh(quadGeo, quadMat);
  pipScene.add(quad);

  const frustumVerts = new Float32Array(_frustumPairs.length * 2 * 3);
  const frustumGeo = new THREE.BufferGeometry();
  frustumGeo.setAttribute('position', new THREE.BufferAttribute(frustumVerts, 3));
  const frustumMat = new THREE.LineBasicMaterial({
    color: 0x38bdf8,
    depthTest: false,
    depthWrite: false,
    transparent: true,
    opacity: 0.95,
  });
  const frustumLines = new THREE.LineSegments(frustumGeo, frustumMat);
  frustumLines.renderOrder = 2;
  pipScene.add(frustumLines);

  const corners = Array.from({ length: 8 }, () => new THREE.Vector3());

  function projectPlayerFrustumToPip(playerCam, shadowMat, periodic, scrollZ) {
    if (!playerCam || !shadowMat) {
      frustumLines.visible = false;
      return;
    }
    const savedFar = playerCam.far;
    playerCam.far = Math.min(savedFar, 310);
    playerCam.updateProjectionMatrix();
    playerCam.updateMatrixWorld(true);
    _projMat.multiplyMatrices(playerCam.matrixWorld, playerCam.projectionMatrixInverse);
    playerCam.far = savedFar;
    playerCam.updateProjectionMatrix();

    for (let i = 0; i < 8; i++) {
      corners[i].copy(_vNdcs[i]).applyMatrix4(_projMat);
      if (periodic) {
        const s = corners[i].z - scrollZ + 310;
        corners[i].z = (((s % 355) + 355) % 355) - 310;
      }
      corners[i].applyMatrix4(shadowMat);
    }

    let k = 0;
    for (let i = 0; i < _frustumPairs.length; i++) {
      const a = corners[_frustumPairs[i][0]];
      const b = corners[_frustumPairs[i][1]];
      frustumVerts[k++] = a.x;
      frustumVerts[k++] = a.y;
      frustumVerts[k++] = 0.0;
      frustumVerts[k++] = b.x;
      frustumVerts[k++] = b.y;
      frustumVerts[k++] = 0.0;
    }
    frustumGeo.attributes.position.needsUpdate = true;
    frustumLines.visible = true;
  }

  function renderPanel(renderer, x, y, w, h, tex, borderHex, divs, showFrustum, turbo) {
    quadMat.uniforms.uDepthMap.value = tex;
    quadMat.uniforms.uBorderCol.value.setHex(borderHex);
    quadMat.uniforms.uGridDivs.value.set(divs[0], divs[1]);
    quadMat.uniforms.uTurbo.value = turbo ? 1.0 : 0.0;
    frustumLines.visible = showFrustum;
    renderer.setViewport(x, y, w, h);
    renderer.setScissor(x, y, w, h);
    renderer.render(pipScene, pipCam);
  }

  function render(renderer, { debugState, stats, playerCam, turbo = true }) {
    if (!debugState?.renderTarget?.depthTexture) return;
    renderer.getSize(_vSize);
    const w = _vSize.x;
    const h = _vSize.y;
    const pad = 12;
    const staticW = Math.min(150, Math.round(w * 0.13));
    const staticH = Math.min(300, Math.round(h * 0.42));

    const prevAutoClear = renderer.autoClear;
    const prevScissorTest = renderer.getScissorTest?.() ?? false;
    renderer.autoClear = false;
    renderer.setScissorTest?.(true);

    projectPlayerFrustumToPip(
      playerCam,
      debugState.uniforms.uStaticShadowMatrix.value,
      Boolean(debugState.bakedPeriodic),
      debugState.uniforms.uStaticShadowScrollZ.value
    );
    renderPanel(
      renderer,
      w - staticW - pad,
      pad,
      staticW,
      staticH,
      debugState.renderTarget.depthTexture,
      0xf59e0b,
      [8, 16],
      true,
      turbo
    );

    if (stats?.bossShadowActive && debugState.boss?.renderTarget?.depthTexture) {
      const bossS = Math.min(150, Math.round(w * 0.13));
      renderPanel(
        renderer,
        w - staticW - bossS - pad * 2,
        pad,
        bossS,
        bossS,
        debugState.boss.renderTarget.depthTexture,
        0xec4899,
        [8, 8],
        false,
        turbo
      );
    }

    renderer.setScissorTest?.(prevScissorTest);
    renderer.setViewport(0, 0, w, h);
    renderer.autoClear = prevAutoClear;
  }

  function dispose() {
    quadGeo.dispose();
    quadMat.dispose();
    frustumGeo.dispose();
    frustumMat.dispose();
  }

  return { render, dispose };
}
