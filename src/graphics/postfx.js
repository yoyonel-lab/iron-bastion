import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SUN_DIR } from '../core/math.js';
import { resolveSunMode, resolveBloomMode } from '../core/settings.js';
import { resolveEffectiveMsaaSamples, shouldFallbackFxaaForMsaa } from '../core/gpuProfile.js';
import { KawaseBloomPass } from './kawaseBloom.js';

const _packedHdrSupportCache = new WeakMap();

/**
 * Probes WebGL2 `R11F_G11F_B10F` (32-bpp packed HDR float) renderability once per GL context.
 * Halves HDR framebuffer & texture bandwidth (-50% vs RGBA16F 64-bpp) on legacy ROP/DDR3-bound iGPUs
 * with zero visual loss (full HDR range, alpha unused in post-FX).
 */
function canUsePackedHdrRgb11(gl) {
  if (!gl || typeof gl !== 'object') return false;
  if (_packedHdrSupportCache.has(gl)) return _packedHdrSupportCache.get(gl);
  let supported = false;
  try {
    if (
      gl.R11F_G11F_B10F &&
      gl.texStorage2D &&
      gl.createFramebuffer &&
      gl.createTexture &&
      gl.checkFramebufferStatus &&
      gl.getExtension?.('EXT_color_buffer_float')
    ) {
      const fb = gl.createFramebuffer();
      const tex = gl.createTexture();
      const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R11F_G11F_B10F, 4, 4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      supported = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);
      gl.deleteFramebuffer(fb);
      gl.deleteTexture(tex);
    }
  } catch {
    supported = false;
  }
  _packedHdrSupportCache.set(gl, supported);
  return supported;
}

function isSunFlareTier(settings) {
  return Boolean(settings) && resolveSunMode(settings) >= 2;
}

function evalBiomeSunFlareTint(outCol, biomeMix, jungleMix) {
  const r = 1.0;
  const gBase = 0.78 + (0.64 - 0.78) * biomeMix;
  const bBase = 0.48 + (0.34 - 0.48) * biomeMix;
  outCol.set(r, gBase + (0.9 - gBase) * jungleMix, bBase + (0.7 - bBase) * jungleMix);
}

function createSunOcclusionProbe(gl) {
  const hasOcc = Boolean(
    gl?.ANY_SAMPLES_PASSED_CONSERVATIVE &&
    gl?.QUERY_RESULT_AVAILABLE &&
    gl?.QUERY_RESULT &&
    gl?.createQuery &&
    gl?.beginQuery &&
    gl?.endQuery &&
    gl?.getQueryParameter &&
    gl?.deleteQuery
  );
  const geo = new THREE.BufferGeometry();
  geo.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3)
  );
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const mat = new THREE.MeshBasicMaterial({
    colorWrite: false,
    depthWrite: false,
    depthTest: true,
    fog: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 9999;
  mesh.userData.shadowCaster = false;
  mesh.visible = false;

  const pending = [];
  const freeQueries = [];
  let activeQuery = null;

  function acquireQuery() {
    if (freeQueries.length > 0) return freeQueries.pop();
    return gl.createQuery();
  }

  function releaseQuery(q) {
    if (!q) return;
    if (freeQueries.length < 4) freeQueries.push(q);
    else gl.deleteQuery(q);
  }

  mesh.onBeforeRender = () => {
    if (!hasOcc || activeQuery || pending.length >= 3) return;
    const q = acquireQuery();
    if (!q) return;
    activeQuery = q;
    gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, activeQuery);
  };
  mesh.onAfterRender = () => {
    if (!activeQuery) return;
    gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE);
    pending.push(activeQuery);
    activeQuery = null;
  };
  const camFwd = new THREE.Vector3();
  const sunWorldPos = new THREE.Vector3();
  const sunRayDir = new THREE.Vector3();
  const sunProj = new THREE.Vector3();
  const SKY_DOME_RADIUS = 520;
  const state = {
    enabled: false,
    inView: false,
    rawVis: 0,
    vis: 0,
    uvX: 0.5,
    uvY: 0.5,
    edgeFade: 0,
    sunDist: 495,
  };

  function flushQueries() {
    while (pending.length > 0) {
      gl.deleteQuery(pending.shift());
    }
    while (freeQueries.length > 0) {
      gl.deleteQuery(freeQueries.pop());
    }
  }

  function pollQueries() {
    if (!hasOcc) return;
    while (pending.length > 0) {
      const q = pending[0];
      if (!gl.getQueryParameter(q, gl.QUERY_RESULT_AVAILABLE)) break;
      pending.shift();
      state.rawVis = gl.getQueryParameter(q, gl.QUERY_RESULT) ? 1.0 : 0.0;
      releaseQuery(q);
    }
  }

  function update({ camera, settings, cinematicPass, dt = 0, biomeMix = 0, jungleMix = 0 }) {
    pollQueries();
    state.enabled = isSunFlareTier(settings) && hasOcc;
    if (!state.enabled || !camera) {
      state.inView = false;
      state.rawVis = 0;
      state.vis = 0;
      if (cinematicPass?.uniforms?.uSunFlare) cinematicPass.uniforms.uSunFlare.value.w = 0;
      return;
    }

    // Match the exact 3D sun position on the origin-centered r=520 skyDome so screen UV & occlusion
    // stay 100% pixel-aligned with the visible solar disc at every camera altitude (S1/S2/S3/Photo).
    sunWorldPos.copy(SUN_DIR).multiplyScalar(SKY_DOME_RADIUS);
    sunRayDir.subVectors(sunWorldPos, camera.position);
    const domeDist = Math.max(sunRayDir.length(), 1);
    sunRayDir.multiplyScalar(1 / domeDist);
    camera.getWorldDirection(camFwd);
    const inFront = camFwd.dot(sunRayDir) > 0.08;
    state.sunDist = Math.min(domeDist - 10, (camera.far || 620) * 0.88);
    sunProj.copy(sunWorldPos).project(camera);

    const uvX = sunProj.x * 0.5 + 0.5;
    const uvY = sunProj.y * 0.5 + 0.5;
    const edgeDist = Math.max(Math.max(-uvX, uvX - 1), Math.max(-uvY, uvY - 1));
    const edgeFade = inFront ? Math.max(0, Math.min(1, 1 - edgeDist / 0.18)) : 0;
    state.uvX = uvX;
    state.uvY = uvY;
    state.edgeFade = edgeFade;
    state.inView = inFront && edgeFade > 0.01;
    if (!state.inView) state.rawVis = 0;

    const targetVis = state.inView ? state.rawVis * edgeFade : 0;
    const blend = dt > 0 ? Math.min(1, 1 - Math.exp(-dt * 16.0)) : 0.5;
    state.vis += (targetVis - state.vis) * blend;
    if (state.vis < 0.001 && targetVis === 0) state.vis = 0;

    if (cinematicPass?.uniforms?.uSunFlare) {
      const aspect = Math.max(camera.aspect || 16 / 9, 0.5);
      cinematicPass.uniforms.uSunFlare.value.set(uvX, uvY, aspect, state.vis);
      evalBiomeSunFlareTint(cinematicPass.uniforms.uSunFlareCol.value, biomeMix, jungleMix);
    }
  }

  function attachInlineForPass(scene, camera) {
    if (!state.enabled || !state.inView || !camera || !scene || pending.length >= 3) {
      mesh.visible = false;
      return false;
    }
    if (mesh.parent !== scene) scene.add(mesh);
    mesh.position.copy(camera.position).addScaledVector(sunRayDir, state.sunDist);
    mesh.scale.setScalar(state.sunDist * 0.018);
    mesh.lookAt(camera.position);
    mesh.updateMatrixWorld();
    mesh.visible = true;
    return true;
  }

  function detachInlineFromPass(_scene) {
    mesh.visible = false;
    if (activeQuery) {
      gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE);
      pending.push(activeQuery);
      activeQuery = null;
    }
  }

  return {
    update,
    attachInlineForPass,
    detachInlineFromPass,
    pollQueries,
    flushQueries,
    getState: () => ({ ...state }),
  };
}

/**
 * Creates HDR HalfFloat EffectComposer (RenderPass -> UnrealBloomPass -> Fused AgX + CinematicLensPass)
 * Eliminates the redundant intermediate OutputPass RGBA16F blit by fusing AgX tone-mapping + sRGB OETF
 * directly into CinematicLensPass, plus WebGL2 disjoint timer queries for F2 per-pass GPU profiling.
 */
export function createPostFX({ renderer, scene, camera, settings, isProfilerOpen, gpuProfile = null }) {
  const gl = renderer.getContext();
  const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const sunProbe = createSunOcclusionProbe(gl);

  const gpuTimesMs = { scene: null, bloom: null, grade: null };
  const pendingGpuQueries = [];

  function beginGpuQuery(passName) {
    if (!timerExt || !isProfilerOpen()) return null;
    const q = gl.createQuery();
    gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
    return { passName, q };
  }

  function endGpuQuery(tok) {
    if (!tok) return;
    gl.endQuery(timerExt.TIME_ELAPSED_EXT);
    pendingGpuQueries.push(tok);
  }

  function pollGpuQueries() {
    sunProbe.pollQueries();
    if (!timerExt) return;
    const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
    while (pendingGpuQueries.length > 0) {
      const item = pendingGpuQueries[0];
      const avail = gl.getQueryParameter(item.q, gl.QUERY_RESULT_AVAILABLE);
      if (!avail) break;
      pendingGpuQueries.shift();
      if (!disjoint) {
        const ns = gl.getQueryParameter(item.q, gl.QUERY_RESULT);
        gpuTimesMs[item.passName] = ns / 1e6;
      }
      gl.deleteQuery(item.q);
    }
  }

  function wrapTimedPass(pass, key, { onBeforeRender = null, onAfterRender = null } = {}) {
    const origRender = pass.render.bind(pass);
    pass.render = (rend, writeBuffer, readBuffer, deltaTime, maskActive) => {
      const tok = beginGpuQuery(key);
      const token = onBeforeRender ? onBeforeRender(rend, writeBuffer, readBuffer) : null;
      try {
        origRender(rend, writeBuffer, readBuffer, deltaTime, maskActive);
      } finally {
        if (onAfterRender) onAfterRender(rend, writeBuffer, readBuffer, token);
        endGpuQuery(tok);
      }
    };
    return pass;
  }

  const CinematicLensShader = {
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0 },
      uExposure: { value: settings.exposure },
      uGrainIntensity: { value: settings.grain },
      uChromaticAberration: { value: settings.ca },
      uVignette: { value: 0.18 },
      uDesaturate: { value: 0 },
      uFastBloom: { value: 0 },
      tBloom: { value: null },
      uKawaseBloomStr: { value: 0 },
      uFxaaMode: { value: settings.fxaa ? 1.0 : 0.0 },
      uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
      uViewportUvScale: { value: new THREE.Vector2(1, 1) },
      // Screen-space barrel-roll spacetime refraction & prism diffraction (0 extra draws / 0 extra FBOs)
      uRollWarp: { value: new THREE.Vector4(0.5, 0.5, 0.0, 0.0) },
      uRollWarpMeta: { value: new THREE.Vector4(1.0, 0.0, 16 / 9, 0.0) },
      // Screen-space wing RCS air-jet refraction & light chromatic diffraction (0 extra draws / 0 extra FBOs)
      uRcsJet0: { value: new THREE.Vector4(0.5, 0.5, 0.05, 0.0) },
      uRcsJet1: { value: new THREE.Vector4(0.5, 0.5, 0.05, 0.0) },
      uRcsDir: { value: new THREE.Vector4(0.0, 1.0, 0.0, -1.0) },
      // Async WebGL2 occlusion-queried anamorphic sun flare + optical ghosts (HIGH/ULTRA only, 0 extra FBOs)
      uSunFlare: { value: new THREE.Vector4(0.5, 0.5, 16 / 9, 0.0) },
      uSunFlareCol: { value: new THREE.Vector3(1.0, 0.78, 0.48) },
      // Lot Pyro-3C: radial shockwave lens distortion for Nova Bomb & Boss death (0 extra passes / 0 FBOs)
      uBlastWave: { value: new THREE.Vector4(0.5, 0.5, 0.0, 0.0) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform float uExposure;
      uniform float uGrainIntensity;
      uniform float uChromaticAberration;
      uniform float uVignette;
      uniform float uDesaturate;
      uniform float uFastBloom;
      uniform sampler2D tBloom;
      uniform float uKawaseBloomStr;
      uniform float uFxaaMode;
      uniform vec2 uTexelSize;
      uniform vec2 uViewportUvScale;
      uniform vec4 uRollWarp;
      uniform vec4 uRollWarpMeta;
      uniform vec4 uRcsJet0;
      uniform vec4 uRcsJet1;
      uniform vec4 uRcsDir;
      uniform vec4 uSunFlare;
      uniform vec3 uSunFlareCol;
      uniform vec4 uBlastWave;
      varying vec2 vUv;

      #ifndef USE_LEGACY_LENS
      vec3 evalSunLensFlare(vec2 uv, vec4 sunFlare, vec3 sunCol) {
        float vis = sunFlare.w;
        if (vis <= 0.001) return vec3(0.0);
        float aspect = max(sunFlare.z, 0.5);
        vec2 sunUv = sunFlare.xy;
        vec2 d = uv - sunUv;
        vec2 dAsp = vec2(d.x * aspect, d.y);

        // Cinema anamorphic streak (crisp horizontal diffraction spine + soft veil + radiant core glow)
        float horizSpine = exp(-abs(d.x) * 3.8) * exp(-abs(d.y) * 68.0);
        float horizVeil = exp(-abs(d.x) * 1.8) * exp(-abs(d.y) * 20.0);
        float coreHalo = exp(-length(dAsp) * 6.8);
        vec3 streakCol = mix(sunCol, vec3(0.72, 0.90, 1.0), 0.34);
        vec3 flare = streakCol * (horizSpine * 0.58 + horizVeil * 0.14) + sunCol * (coreHalo * 0.26);

        // Two subtle chromatic optical ghosts mirrored across optical center (0.5, 0.5)
        vec2 axis = vec2(0.5) - sunUv;
        vec2 g1Pos = sunUv + axis * 1.44;
        vec2 g2Pos = sunUv + axis * 2.08;
        float r1 = length(vec2((uv.x - g1Pos.x) * aspect, uv.y - g1Pos.y));
        float r2 = length(vec2((uv.x - g2Pos.x) * aspect, uv.y - g2Pos.y));
        float ghost1 = smoothstep(0.062, 0.015, r1) * 0.14;
        float ghost2 = exp(-pow((r2 - 0.072) / 0.016, 2.0)) * 0.12;
        vec3 g1Tint = vec3(sunCol.r * 0.94, sunCol.g * 0.88, 0.72);
        vec3 g2Tint = mix(sunCol, vec3(0.58, 0.92, 1.0), 0.68);
        flare += g1Tint * ghost1 + g2Tint * ghost2;
        return flare * vis;
      }
      #endif

      void evalRcsAirWarp(
        vec2 uv,
        vec4 jet,
        vec2 dir,
        float aspect,
        float t,
        inout vec2 dispAsp,
        inout vec2 diffAsp,
        inout float glow
      ) {
        if (jet.w <= 0.001) return;
        vec2 dAsp = vec2((uv.x - jet.x) * aspect, uv.y - jet.y);
        float R = max(jet.z, 0.015);
        vec2 perpAxis = vec2(-dir.y, dir.x);
        float along = dot(dAsp, dir) / R;
        if (along < -0.18 || along > 1.65) return;
        float perp = dot(dAsp, perpAxis) / R;
        float coneW = 0.22 + max(along, 0.0) * 0.54;
        float lat = abs(perp) / coneW;
        if (lat > 1.25) return;
        float env = smoothstep(-0.14, 0.16, along)
          * smoothstep(1.62, 0.24, along)
          * smoothstep(1.22, 0.12, lat)
          * jet.w;
        float wave = sin(along * 26.0 - t * 56.0 + abs(perp) * 14.0);
        float wave2 = cos(along * 16.0 - t * 40.0 - perp * 18.0);
        float pSign = perp >= 0.0 ? 1.0 : -1.0;
        dispAsp += (dir * (0.0055 + 0.0028 * wave) + perpAxis * (pSign * 0.0042 * (0.58 + 0.42 * wave2))) * env;
        diffAsp += (dir * 0.0036 + perpAxis * (pSign * 0.0018)) * env;
        glow += env * (0.52 + 0.48 * wave) * 0.22;
      }

      #ifndef USE_LEGACY_LENS
      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }
      #endif

      vec3 agxContrastApprox(vec3 x) {
        vec3 x2 = x * x;
        vec3 x4 = x2 * x2;
        return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
      }

      vec3 applyAgXToneMap(vec3 color, float exposure) {
        // Pre-multiplied column-major agxInset * srgbToRec2020 (saves 1 full 3x3 matmul / 9 dot products per pixel)
        const mat3 srgbToAgxInset = mat3(
          vec3(0.54481208, 0.14041935, 0.08881714),
          vec3(0.37379744, 0.75410778, 0.17885976),
          vec3(0.08138096, 0.10539675, 0.73231543)
        );
        const mat3 agxOutset = mat3(
          vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
          vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),
          vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405)
        );
        const mat3 rec2020ToSrgb = mat3(
          vec3(1.6605, -0.1246, -0.0182),
          vec3(-0.5876, 1.1329, -0.1006),
          vec3(-0.0728, -0.0083, 1.1187)
        );
        color *= exposure;
        color = srgbToAgxInset * color;
        color = clamp((log2(max(color, 1e-10)) + 12.47393) * (1.0 / 16.499999), 0.0, 1.0);
        color = agxOutset * agxContrastApprox(color);
        color = rec2020ToSrgb * pow(max(vec3(0.0), color), vec3(2.2));
        return clamp(color, 0.0, 1.0);
      }

      // Perceptual HDR-safe luma in [0, 1): monotonic Reinhard compression + sqrt gamma
      // prevents HDR sun/lasers (> 1.0) from blowing up rangeMax * edgeThreshold while keeping dark edges crisp.
      float fxaaPerceptualLuma(vec3 rgb) {
        float linLum = dot(max(rgb, vec3(0.0)), vec3(0.299, 0.587, 0.114));
        return sqrt(linLum / (1.0 + linLum));
      }

      #ifndef USE_LEGACY_LENS
      // Fused FXAA 3.11 Quality (PS=5: 1.0, 1.5, 2.0, 4.0, 8.0) returning sub-pixel UV offset
      // so Chromatic Aberration & Roll/RCS warp compose cleanly without overwriting AA or adding an FBO.
      vec2 evalFxaaOffset(vec2 uv, vec2 px, vec2 maxUv, out vec3 rgbCenter, out float edgeWeight) {
        rgbCenter = texture2D(tDiffuse, uv).rgb;
        edgeWeight = 0.0;
        bool splitRightBypass = (uFxaaMode > 2.5) && (vUv.x >= 0.5);
        if (uFxaaMode < 0.5 || splitRightBypass) return vec2(0.0);

        float lumaM = fxaaPerceptualLuma(rgbCenter);
        float lumaN = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2(0.0, -px.y), vec2(0.0), maxUv)).rgb);
        float lumaS = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2(0.0,  px.y), vec2(0.0), maxUv)).rgb);
        float lumaW = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2(-px.x, 0.0), vec2(0.0), maxUv)).rgb);
        float lumaE = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2( px.x, 0.0), vec2(0.0), maxUv)).rgb);

        float rangeMin = min(lumaM, min(min(lumaN, lumaS), min(lumaW, lumaE)));
        float rangeMax = max(lumaM, max(max(lumaN, lumaS), max(lumaW, lumaE)));
        float range = rangeMax - rangeMin;
        if (range < max(0.0312, rangeMax * 0.125)) return vec2(0.0);

        float lumaNW = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2(-px.x, -px.y), vec2(0.0), maxUv)).rgb);
        float lumaNE = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2( px.x, -px.y), vec2(0.0), maxUv)).rgb);
        float lumaSW = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2(-px.x,  px.y), vec2(0.0), maxUv)).rgb);
        float lumaSE = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2( px.x,  px.y), vec2(0.0), maxUv)).rgb);

        float lumaNS = lumaN + lumaS;
        float lumaWE = lumaW + lumaE;
        float lumaL = (lumaNS + lumaWE) * 0.25;

        float edgeHorz = abs(-2.0 * lumaW + lumaNW + lumaSW)
                       + abs(-2.0 * lumaM + lumaN  + lumaS ) * 2.0
                       + abs(-2.0 * lumaE + lumaNE + lumaSE);
        float edgeVert = abs(-2.0 * lumaN + lumaNW + lumaNE)
                       + abs(-2.0 * lumaM + lumaW  + lumaE ) * 2.0
                       + abs(-2.0 * lumaS + lumaSW + lumaSE);
        bool isHorz = edgeHorz >= edgeVert;

        float subpix1 = clamp(abs(lumaL - lumaM) / range, 0.0, 1.0);
        float subpix2 = (-2.0 * subpix1 + 3.0) * subpix1 * subpix1;
        float subpixFinal = subpix2 * subpix2 * 0.65;

        float luma1 = isHorz ? lumaN : lumaW;
        float luma2 = isHorz ? lumaS : lumaE;
        float grad1 = luma1 - lumaM;
        float grad2 = luma2 - lumaM;
        bool is1Steep = abs(grad1) >= abs(grad2);
        float gradScaled = 0.25 * max(abs(grad1), abs(grad2));

        float stepLen = isHorz ? px.y : px.x;
        float lumaLocalAvg = 0.5 * ((is1Steep ? luma1 : luma2) + lumaM);
        if (is1Steep) stepLen = -stepLen;

        vec2 curUv = uv + (isHorz ? vec2(0.0, stepLen * 0.5) : vec2(stepLen * 0.5, 0.0));
        vec2 edgeStep = isHorz ? vec2(px.x, 0.0) : vec2(0.0, px.y);

        vec2 uv1 = curUv - edgeStep;
        vec2 uv2 = curUv + edgeStep;
        float lumaEnd1 = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv1, vec2(0.0), maxUv)).rgb) - lumaLocalAvg;
        float lumaEnd2 = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv2, vec2(0.0), maxUv)).rgb) - lumaLocalAvg;
        bool reached1 = abs(lumaEnd1) >= gradScaled;
        bool reached2 = abs(lumaEnd2) >= gradScaled;
        if (!reached1) uv1 -= edgeStep * 1.5;
        if (!reached2) uv2 += edgeStep * 1.5;

        if (!(reached1 && reached2)) {
          for (int i = 0; i < 3; i++) {
            float stepMul = (i == 0) ? 2.0 : ((i == 1) ? 4.0 : 8.0);
            if (!reached1) lumaEnd1 = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv1, vec2(0.0), maxUv)).rgb) - lumaLocalAvg;
            if (!reached2) lumaEnd2 = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv2, vec2(0.0), maxUv)).rgb) - lumaLocalAvg;
            reached1 = abs(lumaEnd1) >= gradScaled;
            reached2 = abs(lumaEnd2) >= gradScaled;
            if (reached1 && reached2) break;
            if (!reached1) uv1 -= edgeStep * stepMul;
            if (!reached2) uv2 += edgeStep * stepMul;
          }
        }

        float dist1 = isHorz ? (uv.x - uv1.x) : (uv.y - uv1.y);
        float dist2 = isHorz ? (uv2.x - uv.x) : (uv2.y - uv.y);
        bool isDir1 = dist1 < dist2;
        float distFinal = min(dist1, dist2);
        float span = max(dist1 + dist2, 1e-6);
        float pixelOff = -distFinal / span + 0.5;

        bool isCenterSmall = lumaM < lumaLocalAvg;
        bool goodSpan = ((isDir1 ? lumaEnd1 : lumaEnd2) < 0.0) != isCenterSmall;
        float finalOff = max(goodSpan ? pixelOff : 0.0, subpixFinal);
        edgeWeight = finalOff;
        return isHorz ? vec2(0.0, finalOff * stepLen) : vec2(finalOff * stepLen, 0.0);
      }
      #endif

      // FXAA 3.11 Console (Lottes 2011, HDR-safe perceptual luma): 0 loops, 5 taps non-edge / 9 taps edge
      // using hardware bilinear half-texel corners — ideal for legacy Gen6-8 iGPUs (Intel HD 3000) & low-res DRS.
      vec3 evalFxaaConsoleColor(vec2 uv, vec2 px, vec2 maxUv, vec3 rgbCenter) {
        vec2 halfPx = px * 0.5;
        float lumaM = fxaaPerceptualLuma(rgbCenter);
        float lumaNw = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2(-halfPx.x, -halfPx.y), vec2(0.0), maxUv)).rgb);
        float lumaNe = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2( halfPx.x, -halfPx.y), vec2(0.0), maxUv)).rgb);
        float lumaSw = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2(-halfPx.x,  halfPx.y), vec2(0.0), maxUv)).rgb);
        float lumaSe = fxaaPerceptualLuma(texture2D(tDiffuse, clamp(uv + vec2( halfPx.x,  halfPx.y), vec2(0.0), maxUv)).rgb);

        float rangeMin = min(lumaM, min(min(lumaNw, lumaNe), min(lumaSw, lumaSe)));
        float rangeMax = max(lumaM, max(max(lumaNw, lumaNe), max(lumaSw, lumaSe)));
        float range = rangeMax - rangeMin;
        if (range < max(0.05, rangeMax * 0.125)) return rgbCenter;

        vec2 dir;
        dir.x = -((lumaNw + lumaNe) - (lumaSw + lumaSe));
        dir.y =  ((lumaNw + lumaSw) - (lumaNe + lumaSe));
        float dirReduce = max((lumaNw + lumaNe + lumaSw + lumaSe) * 0.03125, 0.0078125);
        float rcpDirMin = 1.0 / (min(abs(dir.x), abs(dir.y)) + dirReduce);
        dir = clamp(dir * rcpDirMin, vec2(-8.0), vec2(8.0)) * px;

        vec3 rgbA = 0.5 * (
          texture2D(tDiffuse, clamp(uv + dir * (1.0 / 3.0 - 0.5), vec2(0.0), maxUv)).rgb +
          texture2D(tDiffuse, clamp(uv + dir * (2.0 / 3.0 - 0.5), vec2(0.0), maxUv)).rgb
        );
        vec3 rgbB = rgbA * 0.5 + 0.25 * (
          texture2D(tDiffuse, clamp(uv - dir * 0.5, vec2(0.0), maxUv)).rgb +
          texture2D(tDiffuse, clamp(uv + dir * 0.5, vec2(0.0), maxUv)).rgb
        );
        float lumaB = fxaaPerceptualLuma(rgbB);
        return (lumaB < rangeMin || lumaB > rangeMax) ? rgbA : rgbB;
      }

      void main() {
        vec2 center = vUv - 0.5;
        vec2 sampleUv = vUv;
        vec2 prismOff = vec2(0.0);
        float warpEdgeGlow = 0.0;

        if (uRollWarp.w > 0.001) {
          float aspect = max(uRollWarpMeta.z, 0.5);
          vec2 delta = vUv - uRollWarp.xy;
          vec2 dAsp = vec2(delta.x * aspect, delta.y);
          float dist = length(dAsp);
          float R = max(uRollWarp.z, 0.02);
          float rn = dist / R;
          if (rn < 1.32) {
            float rollDir = uRollWarpMeta.x;
            float flash = uRollWarpMeta.y;
            float ang = atan(dAsp.y, dAsp.x);
            // Smooth concentric energy-field lens + subtle swirling ripple along the vortex rim
            float ringShell = exp(-pow((rn - 0.80) / 0.24, 2.0));
            float innerLens = smoothstep(1.12, 0.0, rn) * smoothstep(0.12, 0.48, rn);
            float ripple = sin(rn * 20.0 - uTime * 20.0 + ang * 2.0 * rollDir);
            vec2 radDir = dist > 0.0001 ? (dAsp / dist) : vec2(0.0);
            vec2 tanDir = vec2(-radDir.y, radDir.x) * rollDir;
            float amp = uRollWarp.w * (1.0 + flash * 0.85);

            vec2 dispAsp = (radDir * (0.014 * ringShell * (0.62 + 0.38 * ripple) - 0.007 * innerLens)
                          + tanDir * (0.011 * ringShell)) * amp;
            sampleUv = clamp(vUv + vec2(dispAsp.x / aspect, dispAsp.y), 0.0, 1.0);

            // Chromatic prism diffraction (spectral R/G/B separation on the warped shell)
            vec2 diffAsp = (radDir * 0.0068 + tanDir * 0.0036) * (ringShell + 0.30 * innerLens) * amp * (1.0 + flash * 1.15);
            prismOff = vec2(diffAsp.x / aspect, diffAsp.y);
            warpEdgeGlow = ringShell * (0.55 + 0.45 * ripple) * amp;
          }
        }

        if (uRcsJet0.w > 0.001 || uRcsJet1.w > 0.001) {
          float rcsAspect = max(uRollWarpMeta.z, 0.5);
          vec2 rcsDisp = vec2(0.0);
          vec2 rcsDiff = vec2(0.0);
          evalRcsAirWarp(vUv, uRcsJet0, uRcsDir.xy, rcsAspect, uTime, rcsDisp, rcsDiff, warpEdgeGlow);
          evalRcsAirWarp(vUv, uRcsJet1, uRcsDir.zw, rcsAspect, uTime, rcsDisp, rcsDiff, warpEdgeGlow);
          sampleUv = clamp(sampleUv + vec2(rcsDisp.x / rcsAspect, rcsDisp.y), 0.0, 1.0);
          prismOff += vec2(rcsDiff.x / rcsAspect, rcsDiff.y);
        }

        if (uBlastWave.w > 0.001) {
          float bwAspect = max(uRollWarpMeta.z, 0.5);
          vec2 bwDelta = vUv - uBlastWave.xy;
          vec2 bwAsp = vec2(bwDelta.x * bwAspect, bwDelta.y);
          float bwDist = length(bwAsp);
          float bwDiff = bwDist - uBlastWave.z;
          float bwRing = exp(-(bwDiff * bwDiff) / 0.0042) * uBlastWave.w;
          if (bwRing > 0.002) {
            vec2 bwDir = bwDist > 0.0001 ? (bwAsp / bwDist) : vec2(0.0);
            sampleUv = clamp(sampleUv + vec2((bwDir.x * bwRing * 0.022) / bwAspect, bwDir.y * bwRing * 0.022), 0.0, 1.0);
            if (uChromaticAberration > 0.0001) {
              prismOff += vec2((bwDir.x * bwRing * 0.0045) / bwAspect, bwDir.y * bwRing * 0.0045);
            }
          }
        }

        vec2 caOff = vec2(0.0);
        #ifndef USE_LEGACY_LENS
        if (uChromaticAberration > 0.00001) {
          float r2 = dot(center, center) * 2.0;
          vec2 dir = length(center) > 0.0001 ? normalize(center) : vec2(0.0);
          caOff = dir * (r2 * uChromaticAberration);
        }
        #endif
        vec2 totalSplit = caOff + prismOff;
        vec2 maxHdrUv = max(uViewportUvScale - uTexelSize * 0.5, vec2(0.0));
        vec2 hdrSampleUv = clamp(sampleUv * uViewportUvScale, vec2(0.0), maxHdrUv);
        vec3 col;
        #ifdef USE_LEGACY_LENS
          vec3 rgbCenter = texture2D(tDiffuse, hdrSampleUv).rgb;
          col = evalFxaaConsoleColor(hdrSampleUv, uTexelSize, maxHdrUv, rgbCenter);
          if (dot(totalSplit, totalSplit) > 1e-10) {
            vec2 splitHdr = totalSplit * uViewportUvScale;
            col.r = texture2D(tDiffuse, clamp(hdrSampleUv + splitHdr, vec2(0.0), maxHdrUv)).r;
            col.b = texture2D(tDiffuse, clamp(hdrSampleUv - splitHdr, vec2(0.0), maxHdrUv)).b;
          }
        #else
        if (uFxaaMode > 3.5) {
          vec3 rgbCenter = texture2D(tDiffuse, hdrSampleUv).rgb;
          col = evalFxaaConsoleColor(hdrSampleUv, uTexelSize, maxHdrUv, rgbCenter);
          if (dot(totalSplit, totalSplit) > 1e-10) {
            vec2 splitHdr = totalSplit * uViewportUvScale;
            col.r = texture2D(tDiffuse, clamp(hdrSampleUv + splitHdr, vec2(0.0), maxHdrUv)).r;
            col.b = texture2D(tDiffuse, clamp(hdrSampleUv - splitHdr, vec2(0.0), maxHdrUv)).b;
          }
        } else {
          vec3 rgbCenter;
          float fxaaEdgeWeight;
          vec2 fxaaOff = evalFxaaOffset(hdrSampleUv, uTexelSize, maxHdrUv, rgbCenter, fxaaEdgeWeight);
          if (uFxaaMode > 1.5 && uFxaaMode < 2.5) {
            float baseLum = fxaaPerceptualLuma(rgbCenter) * 0.42;
            vec3 dbg = fxaaEdgeWeight > 0.001
              ? mix(vec3(0.05, 0.88, 0.96), vec3(1.0, 0.24, 0.16), clamp(fxaaEdgeWeight * 1.4, 0.0, 1.0))
              : vec3(baseLum);
            gl_FragColor = vec4(dbg, 1.0);
            return;
          }
          vec2 aaUv = clamp(hdrSampleUv + fxaaOff, vec2(0.0), maxHdrUv);
          bool didAaShift = dot(fxaaOff, fxaaOff) > 1e-12;
          if (dot(totalSplit, totalSplit) > 1e-10) {
            vec2 splitHdr = totalSplit * uViewportUvScale;
            float cr = texture2D(tDiffuse, clamp(aaUv + splitHdr, vec2(0.0), maxHdrUv)).r;
            float cg = didAaShift ? texture2D(tDiffuse, aaUv).g : rgbCenter.g;
            float cb = texture2D(tDiffuse, clamp(aaUv - splitHdr, vec2(0.0), maxHdrUv)).b;
            col = vec3(cr, cg, cb);
          } else {
            col = didAaShift ? texture2D(tDiffuse, aaUv).rgb : rgbCenter;
          }
        }
        #endif
        if (warpEdgeGlow > 0.001) {
          col += vec3(0.04, 0.11, 0.16) * warpEdgeGlow;
        }

        #ifndef USE_LEGACY_LENS
        if (uFastBloom > 0.001) {
          vec2 d1 = uTexelSize * 4.0;
          vec3 glow = max(vec3(0.0), texture2D(tDiffuse, clamp(hdrSampleUv + d1, vec2(0.0), maxHdrUv)).rgb - 1.05)
            + max(vec3(0.0), texture2D(tDiffuse, clamp(hdrSampleUv - d1, vec2(0.0), maxHdrUv)).rgb - 1.05)
            + max(vec3(0.0), texture2D(tDiffuse, clamp(hdrSampleUv + vec2(d1.x, -d1.y), vec2(0.0), maxHdrUv)).rgb - 1.05)
            + max(vec3(0.0), texture2D(tDiffuse, clamp(hdrSampleUv + vec2(-d1.x, d1.y), vec2(0.0), maxHdrUv)).rgb - 1.05);
          col += glow * (0.38 * uFastBloom);
        }
        #endif

        if (uKawaseBloomStr > 0.001) {
          col += texture2D(tBloom, sampleUv).rgb * uKawaseBloomStr;
        }

        #ifndef USE_LEGACY_LENS
        if (uSunFlare.w > 0.001) {
          col += evalSunLensFlare(vUv, uSunFlare, uSunFlareCol);
        }
        #endif

        col = applyAgXToneMap(col, uExposure);
        col = sRGBTransferOETF(vec4(col, 1.0)).rgb;

        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 coolShadow = col * vec3(0.95, 0.98, 1.04);
        vec3 warmHigh = col * vec3(1.03, 1.00, 0.95);
        col = mix(coolShadow, warmHigh, smoothstep(0.18, 0.78, lum));
        vec3 sCurve = col * col * (3.0 - 2.0 * col);
        col = mix(col, sCurve, 0.14);
        if (uDesaturate > 0.001) {
          float desatLum = dot(col, vec3(0.2126, 0.7152, 0.0722));
          col = mix(col, vec3(desatLum) * vec3(0.92, 0.95, 1.04), clamp(uDesaturate, 0.0, 1.0));
        }

        float angle = min(length(center) * 0.95, 1.25);
        float cosA = cos(angle);
        float vig = mix(1.0, cosA * cosA * cosA * cosA, (uVignette + uDesaturate * 0.24) * 2.2);
        col *= vig;

        #ifndef USE_LEGACY_LENS
        if (uGrainIntensity > 0.001) {
          float tSeed = fract(uTime * 24.0) * 113.7;
          float fine = hash12(gl_FragCoord.xy + tSeed) - 0.5;
          float coarse = hash12(floor(gl_FragCoord.xy * 0.5) + tSeed * 0.7) - 0.5;
          float grain = fine * 0.65 + coarse * 0.35;
          float midShadowWeight = mix(1.0, 0.32, smoothstep(0.45, 0.98, lum));
          col += grain * uGrainIntensity * midShadowWeight;
        }

        if (uFxaaMode > 2.5 && uFxaaMode < 3.5 && abs(vUv.x - 0.5) < uTexelSize.x * 1.25) {
          col = vec3(0.12, 0.92, 1.0);
        }
        #endif

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  };

  let composer = null;
  let hdrRenderTarget = null;
  let renderPass = null;
  let activeCamera = camera;
  let bloomPass = null;
  let bloomOrigSetSize = null;
  let kawaseBloom = null;
  let activeBloomMode = 'off';
  const noopBloomStub = { enabled: false, strength: 0 };
  let cinematicPass = null;
  let activeMaxW = window.innerWidth;
  let activeMaxH = window.innerHeight;
  let activeInternalW = window.innerWidth;
  let activeInternalH = window.innerHeight;
  let aaDebugMode = 0;

  const KAWASE_BLOOM_GAIN = 1.15;

  function resolveFxaaModeValue() {
    if (aaDebugMode === 1) return 2.0; // FXAA edges overlay
    if (aaDebugMode === 2) return 3.0; // Split A/B (left ON | right OFF)
    if (aaDebugMode === 3) return 0.0; // Raw Specular AA variance heatmap (unblurred)
    const fxaaOn = settings.fxaa || shouldFallbackFxaaForMsaa(settings, gpuProfile);
    if (!fxaaOn) return 0.0;
    const useConsoleFxaa = settings.preset === 'LEGACY' || gpuProfile?.id === 'IGPU_LEGACY';
    return useConsoleFxaa ? 4.0 : 1.0;
  }

  function isDirectBackbuffer() {
    return Boolean(settings?.directBackbuffer) && aaDebugMode === 0;
  }

  function isMsaaActive() {
    if (isDirectBackbuffer()) return false;
    return resolveEffectiveMsaaSamples(settings, gpuProfile) > 0;
  }

  function getCeilingScalePct() {
    // WebGL2 MSAA resolve (glBlitFramebuffer) & UnrealBloom always process the full allocated RT;
    // when MSAA > 0 (ULTRA), DRS must resize the backing RT to reclaim 4x MSAA bandwidth.
    if (isMsaaActive()) return Math.max(25, Number(settings.resScale) || 100);
    return Math.max(25, Number(settings.resCeiling ?? settings.resScale) || 100);
  }

  function getCeilingDpr() {
    const nativeDpr = window.devicePixelRatio || 1;
    const cap = settings.dprCap === 'native' ? nativeDpr : parseFloat(settings.dprCap);
    return Math.min(nativeDpr, cap) * (getCeilingScalePct() / 100);
  }

  function disposeUnrealBloomPass() {
    if (!bloomPass) return;
    bloomPass.dispose?.();
    bloomPass.materialHighPassFilter?.dispose?.();
    bloomPass = null;
    bloomOrigSetSize = null;
  }

  function disposeKawaseBloomPass() {
    if (!kawaseBloom) return;
    kawaseBloom.dispose?.();
    kawaseBloom = null;
  }

  function allocateUnrealBloomPass(cfg) {
    const bDiv = parseInt(cfg.bloomDiv, 10) || 2;
    const rawBloom = new UnrealBloomPass(
      new THREE.Vector2(Math.max(2, Math.floor(activeMaxW / bDiv)), Math.max(2, Math.floor(activeMaxH / bDiv))),
      cfg.bloomStr,
      0.32,
      1.08
    );
    // Patch high-pass filter once so sub-viewport DRS extracts the active [0..uViewportUvScale] region with 0 RT realloc
    const hpMat = rawBloom.materialHighPassFilter;
    if (hpMat && !hpMat.userData?._drsPatched) {
      hpMat.uniforms.uViewportUvScale = { value: new THREE.Vector2(1, 1) };
      hpMat.vertexShader = hpMat.vertexShader
        .replace('varying vec2 vUv;', 'varying vec2 vUv;\nuniform vec2 uViewportUvScale;')
        .replace('vUv = uv;', 'vUv = uv * uViewportUvScale;');
      hpMat.customProgramCacheKey = () => 'bloom-highpass-drs-v1';
      hpMat.needsUpdate = true;
      hpMat.userData = hpMat.userData || {};
      hpMat.userData._drsPatched = true;
    }
    // Strip unused 24-bit depth/stencil renderbuffers from all 11 2D bloom targets before first GPU bind
    const bloomRts = [
      rawBloom.renderTargetBright,
      ...rawBloom.renderTargetsHorizontal,
      ...rawBloom.renderTargetsVertical,
    ];
    for (let i = 0; i < bloomRts.length; i++) {
      bloomRts[i].depthBuffer = false;
      bloomRts[i].stencilBuffer = false;
    }
    bloomOrigSetSize = rawBloom.setSize.bind(rawBloom);
    // Prevent composer.setSize(w, h) from reallocating 11 HalfFloat targets at full resolution before bDiv resize
    rawBloom.setSize = () => {};
    bloomPass = wrapTimedPass(rawBloom, 'bloom');
  }

  function shouldUsePackedHdr(samples = resolveEffectiveMsaaSamples(settings, gpuProfile)) {
    if (samples > 0) return false;
    if (settings?.preset !== 'LEGACY') return false;
    return canUsePackedHdrRgb11(gl);
  }

  function ensureBloomPassForMode(mode, cfg) {
    if (mode !== 'unreal') disposeUnrealBloomPass();
    if (mode !== 'kawase') disposeKawaseBloomPass();
    if (mode === 'unreal' && !bloomPass) allocateUnrealBloomPass(cfg);
    if (mode === 'kawase' && !kawaseBloom) {
      kawaseBloom = wrapTimedPass(
        new KawaseBloomPass(activeMaxW, activeMaxH, cfg.bloomStr, 1.05, { packedHdr: shouldUsePackedHdr() }),
        'bloom'
      );
    }
  }

  function applyBloomUniformsAndOrder(mode, cfg) {
    const midPass = mode === 'unreal' ? bloomPass : mode === 'kawase' ? kawaseBloom : null;
    if (midPass) {
      midPass.strength = cfg.bloomStr;
      midPass.enabled = true;
    } else {
      gpuTimesMs.bloom = null;
    }
    if (composer && renderPass && cinematicPass) {
      composer.passes = midPass ? [renderPass, midPass, cinematicPass] : [renderPass, cinematicPass];
    }
    const u = cinematicPass?.uniforms;
    if (!u) return;
    u.uFastBloom.value = mode === 'fast' ? cfg.bloomStr * 1.8 : 0;
    u.tBloom.value = mode === 'kawase' && kawaseBloom ? kawaseBloom.getOutputTexture() : null;
    u.uKawaseBloomStr.value = mode === 'kawase' ? cfg.bloomStr * KAWASE_BLOOM_GAIN : 0;
  }

  function shouldUseLegacyLens(cfg = settings) {
    return Boolean(
      (cfg?.preset === 'LEGACY' || gpuProfile?.id === 'IGPU_LEGACY') &&
      aaDebugMode === 0 &&
      !isSunFlareTier(cfg) &&
      activeBloomMode !== 'fast' &&
      !(Number(cfg?.grain) > 0.001) &&
      !(Number(cfg?.ca) > 0.00001) &&
      resolveFxaaModeValue() > 3.5
    );
  }

  function syncLegacyLensDefine(cfg = settings) {
    const mat = cinematicPass?.material;
    if (!mat) return;
    mat.defines = mat.defines || {};
    const want = shouldUseLegacyLens(cfg);
    const had = Boolean(mat.defines.USE_LEGACY_LENS);
    if (want) mat.defines.USE_LEGACY_LENS = 1;
    else delete mat.defines.USE_LEGACY_LENS;
    if (had !== want) mat.needsUpdate = true;
  }

  function syncBloomMode(cfg = settings) {
    if (isDirectBackbuffer()) {
      activeBloomMode = 'off';
      disposeUnrealBloomPass();
      disposeKawaseBloomPass();
      gpuTimesMs.bloom = null;
      gpuTimesMs.grade = null;
      applyDynamicViewport(cfg.resScale);
      return;
    }
    const mode = resolveBloomMode(cfg, window, gpuProfile);
    activeBloomMode = mode;
    ensureBloomPassForMode(mode, cfg);
    applyBloomUniformsAndOrder(mode, cfg);
    syncLegacyLensDefine(cfg);
    applyDynamicViewport(cfg.resScale);
  }

  /**
   * Zero-reallocation Dynamic Resolution Scaling (viewport + UV scaling inside pre-allocated RTs).
   * In Direct RGBA8 Backbuffer mode (IGPU_LEGACY), sizes the default framebuffer directly so the
   * browser compositor upscales at 0 WebGL post-FX cost and 0 HalfFloat FBO bandwidth.
   */
  function applyDynamicViewport(resScale = settings.resScale) {
    const ceilingPct = getCeilingScalePct();
    const curPct = Math.max(25, Math.min(ceilingPct, Number(resScale) || ceilingPct));
    const ratio = curPct / ceilingPct;
    activeInternalW = Math.min(activeMaxW, Math.max(320, Math.round(activeMaxW * ratio)));
    activeInternalH = Math.min(activeMaxH, Math.max(180, Math.round(activeMaxH * ratio)));
    if (isDirectBackbuffer()) {
      if (renderer.domElement?.width !== activeInternalW || renderer.domElement?.height !== activeInternalH) {
        renderer.setPixelRatio(1);
        renderer.setSize(activeInternalW, activeInternalH, false);
      }
      return;
    }
    const uvX = activeInternalW / Math.max(1, activeMaxW);
    const uvY = activeInternalH / Math.max(1, activeMaxH);

    if (hdrRenderTarget) {
      hdrRenderTarget.viewport.set(0, 0, activeInternalW, activeInternalH);
      // Keep scissorTest=false so renderer.clear() hits full-RT TBDR fast-clear / discard on Mali-G610
      // instead of triggering partial-clear DRAM read-modify-write tile loads (measured -87% maxSubMs).
      hdrRenderTarget.scissor.set(0, 0, activeMaxW, activeMaxH);
      hdrRenderTarget.scissorTest = false;
    }
    const hpU = bloomPass?.materialHighPassFilter?.uniforms?.uViewportUvScale;
    if (hpU?.value) hpU.value.set(uvX, uvY);
    if (kawaseBloom) kawaseBloom.setViewportUvScale(uvX, uvY, activeMaxW, activeMaxH);
    if (cinematicPass?.uniforms) {
      cinematicPass.uniforms.uViewportUvScale?.value?.set(uvX, uvY);
      cinematicPass.uniforms.uTexelSize?.value?.set(1 / Math.max(1, activeMaxW), 1 / Math.max(1, activeMaxH));
    }
  }

  function computeAllocatedDims() {
    const ceilDpr = getCeilingDpr();
    let w = Math.max(320, Math.round(window.innerWidth * ceilDpr));
    let h = Math.max(180, Math.round(window.innerHeight * ceilDpr));
    const maxH = settings?.preset === 'LEGACY' ? (gpuProfile?.policy?.maxInternalHeight ?? 504) : 0;
    if (maxH > 0 && h > maxH) {
      const scale = maxH / h;
      w = Math.max(320, Math.round(w * scale));
      h = maxH;
    }
    return { w, h };
  }

  function resizeRenderer() {
    const dims = computeAllocatedDims();
    activeMaxW = dims.w;
    activeMaxH = dims.h;

    camera.aspect = window.innerWidth / window.innerHeight;
    if (camera.userData?._appliedFocal !== undefined && typeof camera.setFocalLength === 'function') {
      camera.setFocalLength(camera.userData._appliedFocal);
      camera.userData._appliedAspect = camera.aspect;
    } else {
      camera.updateProjectionMatrix();
    }

    if (isDirectBackbuffer()) {
      applyDynamicViewport(settings.resScale);
      return;
    }

    renderer.setPixelRatio(1);
    renderer.setSize(activeMaxW, activeMaxH, false);

    composer?.setSize(activeMaxW, activeMaxH);
    const bDiv = parseInt(settings.bloomDiv, 10) || 2;
    if (bloomPass && bloomOrigSetSize) {
      bloomOrigSetSize(Math.max(2, Math.floor(activeMaxW / bDiv)), Math.max(2, Math.floor(activeMaxH / bDiv)));
    }
    if (kawaseBloom) {
      kawaseBloom.setSize(activeMaxW, activeMaxH);
    }
    if (cinematicPass) {
      cinematicPass.uniforms.uExposure.value = settings.exposure;
      cinematicPass.uniforms.uFxaaMode.value = resolveFxaaModeValue();
    }
    applyDynamicViewport(settings.resScale);
  }

  function disposeComposerPasses() {
    sunProbe.flushQueries();
    disposeUnrealBloomPass();
    disposeKawaseBloomPass();
    if (cinematicPass) {
      cinematicPass.dispose?.();
      cinematicPass.material?.dispose?.();
      cinematicPass.fsQuad?.dispose?.();
      cinematicPass = null;
    }
    if (hdrRenderTarget) {
      hdrRenderTarget.dispose();
      hdrRenderTarget = null;
    }
    if (composer) {
      composer.dispose();
      composer = null;
    }
  }

  function buildComposer() {
    const dims = computeAllocatedDims();
    activeMaxW = dims.w;
    activeMaxH = dims.h;
    activeInternalW = activeMaxW;
    activeInternalH = activeMaxH;

    disposeComposerPasses();

    if (isDirectBackbuffer()) {
      activeBloomMode = 'off';
      gpuTimesMs.bloom = null;
      gpuTimesMs.grade = null;
      resizeRenderer();
      return;
    }

    const samples = resolveEffectiveMsaaSamples(settings, gpuProfile);
    const packedHdr = shouldUsePackedHdr(samples);
    const hdrFormat = packedHdr ? THREE.RGBFormat : THREE.RGBAFormat;
    const hdrType = packedHdr ? THREE.UnsignedInt101111Type : THREE.HalfFloatType;

    hdrRenderTarget = new THREE.WebGLRenderTarget(activeMaxW, activeMaxH, {
      format: hdrFormat,
      type: hdrType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: true,
      samples,
    });

    composer = new EffectComposer(renderer, hdrRenderTarget);
    if (composer.renderTarget2) {
      composer.renderTarget2.dispose();
      // 2D post-FX ping-pong target needs neither MSAA nor a 24-bit depth/stencil attachment
      composer.renderTarget2 = new THREE.WebGLRenderTarget(activeMaxW, activeMaxH, {
        format: hdrFormat,
        type: hdrType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false,
        samples: 0,
      });
      composer.readBuffer = composer.renderTarget1;
      composer.writeBuffer = composer.renderTarget2;
    }
    composer.setPixelRatio(1);
    composer.setSize(activeMaxW, activeMaxH);

    renderPass = wrapTimedPass(new RenderPass(scene, activeCamera), 'scene', {
      onBeforeRender: () => sunProbe.attachInlineForPass(scene, activeCamera),
      onAfterRender: (_rend, _wb, _rb, attached) => {
        if (attached) sunProbe.detachInlineFromPass(scene);
      },
    });

    cinematicPass = wrapTimedPass(new ShaderPass(CinematicLensShader), 'grade');
    cinematicPass.needsSwap = false;
    cinematicPass.uniforms.uExposure.value = settings.exposure;
    cinematicPass.uniforms.uGrainIntensity.value = settings.grain;
    cinematicPass.uniforms.uChromaticAberration.value = settings.ca;
    cinematicPass.uniforms.uFxaaMode.value = resolveFxaaModeValue();

    syncBloomMode(settings);
    resizeRenderer();
  }

  buildComposer();

  function renderDirectBackbuffer() {
    gpuTimesMs.bloom = null;
    gpuTimesMs.grade = null;
    const tok = beginGpuQuery('scene');
    try {
      renderer.setRenderTarget(null);
      renderer.render(scene, activeCamera);
    } finally {
      endGpuQuery(tok);
    }
  }

  return {
    render: () => {
      if (isDirectBackbuffer() || !composer) {
        renderDirectBackbuffer();
        return;
      }
      const activePass = bloomPass || kawaseBloom;
      if (!activePass || !activePass.enabled) gpuTimesMs.bloom = null;
      if (kawaseBloom && cinematicPass?.uniforms?.uKawaseBloomStr) {
        cinematicPass.uniforms.uKawaseBloomStr.value = kawaseBloom.enabled
          ? kawaseBloom.strength * KAWASE_BLOOM_GAIN
          : 0;
      }
      if (cinematicPass && !cinematicPass.enabled) gpuTimesMs.grade = null;
      composer.render();
    },
    setCamera: (nextCam) => {
      activeCamera = nextCam || camera;
      if (renderPass) renderPass.camera = activeCamera;
    },
    getCamera: () => activeCamera,
    buildComposer,
    resizeRenderer,
    syncBloomMode,
    setDynamicScale: (resScale) => {
      if (isMsaaActive()) resizeRenderer();
      else applyDynamicViewport(resScale);
    },
    pollGpuQueries,
    updateSunFlare: (opts = {}) => sunProbe.update({ camera: activeCamera, settings, cinematicPass, ...opts }),
    getSunFlareState: () => sunProbe.getState(),
    gpuTimesMs,
    getBloomMode: () => activeBloomMode,
    getBloomPass: () => kawaseBloom || bloomPass || noopBloomStub,
    getCinematicPass: () => cinematicPass,
    setAaDebugMode: (mode) => {
      const prevDirect = isDirectBackbuffer();
      aaDebugMode = Math.max(0, Math.min(3, Number.parseInt(mode, 10) || 0));
      if (prevDirect !== isDirectBackbuffer()) buildComposer();
      if (cinematicPass?.uniforms?.uFxaaMode) {
        cinematicPass.uniforms.uFxaaMode.value = resolveFxaaModeValue();
      }
      syncLegacyLensDefine(settings);
    },
    getAaDebugMode: () => aaDebugMode,
    resolveFxaaModeValue,
    getGpuProfile: () => gpuProfile,
    isDirectBackbuffer,
    getEffectiveMsaa: () => (isDirectBackbuffer() ? 0 : (hdrRenderTarget?.samples ?? 0)),
    getHdrRenderTarget: () => (isDirectBackbuffer() ? null : hdrRenderTarget),
    getInternalSize: () => ({ width: activeInternalW, height: activeInternalH }),
    getAllocatedSize: () => ({ width: activeMaxW, height: activeMaxH }),
    getRenderTargets: () => {
      if (isDirectBackbuffer() || !hdrRenderTarget || !composer) return [];
      const list = [
        { name: 'hdr_main', rt: hdrRenderTarget, role: 'scene_3d', usesStencil: true },
        { name: 'hdr_pingpong', rt: composer.renderTarget2, role: 'postfx_2d' },
      ];
      if (bloomPass?.enabled) {
        list.push({ name: 'bloom_bright', rt: bloomPass.renderTargetBright, role: 'postfx_2d' });
        for (let i = 0; i < bloomPass.renderTargetsHorizontal.length; i++) {
          list.push({ name: `bloom_h${i}`, rt: bloomPass.renderTargetsHorizontal[i], role: 'postfx_2d' });
          list.push({ name: `bloom_v${i}`, rt: bloomPass.renderTargetsVertical[i], role: 'postfx_2d' });
        }
      } else if (kawaseBloom?.enabled) {
        list.push(...kawaseBloom.getRenderTargets());
      }
      return list;
    },
  };
}
