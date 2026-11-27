import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/**
 * Creates HDR HalfFloat EffectComposer (RenderPass -> UnrealBloomPass -> Fused AgX + CinematicLensPass)
 * Eliminates the redundant intermediate OutputPass RGBA16F blit by fusing AgX tone-mapping + sRGB OETF
 * directly into CinematicLensPass, plus WebGL2 disjoint timer queries for F2 per-pass GPU profiling.
 */
export function createPostFX({ renderer, scene, camera, settings, isProfilerOpen }) {
  const gl = renderer.getContext();
  const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');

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

  function wrapTimedPass(pass, key) {
    const origRender = pass.render.bind(pass);
    pass.render = (rend, writeBuffer, readBuffer, deltaTime, maskActive) => {
      const tok = beginGpuQuery(key);
      origRender(rend, writeBuffer, readBuffer, deltaTime, maskActive);
      endGpuQuery(tok);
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
      uTexelSize: { value: new THREE.Vector2(1 / 640, 1 / 360) },
      // Screen-space barrel-roll spacetime refraction & prism diffraction (0 extra draws / 0 extra FBOs)
      uRollWarp: { value: new THREE.Vector4(0.5, 0.5, 0.0, 0.0) },
      uRollWarpMeta: { value: new THREE.Vector4(1.0, 0.0, 16 / 9, 0.0) },
      // Screen-space wing RCS air-jet refraction & light chromatic diffraction (0 extra draws / 0 extra FBOs)
      uRcsJet0: { value: new THREE.Vector4(0.5, 0.5, 0.05, 0.0) },
      uRcsJet1: { value: new THREE.Vector4(0.5, 0.5, 0.05, 0.0) },
      uRcsDir: { value: new THREE.Vector4(0.0, 1.0, 0.0, -1.0) },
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
      uniform vec2 uTexelSize;
      uniform vec4 uRollWarp;
      uniform vec4 uRollWarpMeta;
      uniform vec4 uRcsJet0;
      uniform vec4 uRcsJet1;
      uniform vec4 uRcsDir;
      varying vec2 vUv;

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

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      vec3 agxContrastApprox(vec3 x) {
        vec3 x2 = x * x;
        vec3 x4 = x2 * x2;
        return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
      }

      vec3 applyAgXToneMap(vec3 color, float exposure) {
        const mat3 srgbToRec2020 = mat3(
          vec3(0.6274, 0.0691, 0.0164),
          vec3(0.3293, 0.9195, 0.0880),
          vec3(0.0433, 0.0113, 0.8956)
        );
        const mat3 agxInset = mat3(
          vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
          vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
          vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859)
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
        color = agxInset * (srgbToRec2020 * color);
        color = clamp((log2(max(color, 1e-10)) - (-12.47393)) / (4.026069 - (-12.47393)), 0.0, 1.0);
        color = agxOutset * agxContrastApprox(color);
        color = rec2020ToSrgb * pow(max(vec3(0.0), color), vec3(2.2));
        return clamp(color, 0.0, 1.0);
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

        vec2 caOff = vec2(0.0);
        if (uChromaticAberration > 0.00001) {
          float r2 = dot(center, center) * 2.0;
          vec2 dir = length(center) > 0.0001 ? normalize(center) : vec2(0.0);
          caOff = dir * (r2 * uChromaticAberration);
        }
        vec2 totalSplit = caOff + prismOff;
        vec3 col;
        if (dot(totalSplit, totalSplit) > 1e-10) {
          float cr = texture2D(tDiffuse, clamp(sampleUv + totalSplit, 0.0, 1.0)).r;
          float cg = texture2D(tDiffuse, sampleUv).g;
          float cb = texture2D(tDiffuse, clamp(sampleUv - totalSplit, 0.0, 1.0)).b;
          col = vec3(cr, cg, cb);
        } else {
          col = texture2D(tDiffuse, sampleUv).rgb;
        }
        if (warpEdgeGlow > 0.001) {
          col += vec3(0.04, 0.11, 0.16) * warpEdgeGlow;
        }

        if (uFastBloom > 0.001) {
          vec2 d1 = uTexelSize * 4.0;
          vec3 glow = max(vec3(0.0), texture2D(tDiffuse, sampleUv + d1).rgb - 1.05)
            + max(vec3(0.0), texture2D(tDiffuse, sampleUv - d1).rgb - 1.05)
            + max(vec3(0.0), texture2D(tDiffuse, sampleUv + vec2(d1.x, -d1.y)).rgb - 1.05)
            + max(vec3(0.0), texture2D(tDiffuse, sampleUv + vec2(-d1.x, d1.y)).rgb - 1.05);
          col += glow * (0.38 * uFastBloom);
        }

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

        if (uGrainIntensity > 0.001) {
          float tSeed = fract(uTime * 24.0) * 113.7;
          float fine = hash12(gl_FragCoord.xy + tSeed) - 0.5;
          float coarse = hash12(floor(gl_FragCoord.xy * 0.5) + tSeed * 0.7) - 0.5;
          float grain = fine * 0.65 + coarse * 0.35;
          float midShadowWeight = mix(1.0, 0.32, smoothstep(0.45, 0.98, lum));
          col += grain * uGrainIntensity * midShadowWeight;
        }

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
  let cinematicPass = null;
  let activeInternalW = window.innerWidth;
  let activeInternalH = window.innerHeight;

  function getEffectiveDpr() {
    const nativeDpr = window.devicePixelRatio || 1;
    const cap = settings.dprCap === 'native' ? nativeDpr : parseFloat(settings.dprCap);
    return Math.min(nativeDpr, cap) * (settings.resScale / 100);
  }

  function resizeRenderer() {
    const effDpr = getEffectiveDpr();
    activeInternalW = Math.max(320, Math.round(window.innerWidth * effDpr));
    activeInternalH = Math.max(180, Math.round(window.innerHeight * effDpr));

    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();

    renderer.setPixelRatio(1);
    renderer.setSize(activeInternalW, activeInternalH, false);

    composer.setSize(activeInternalW, activeInternalH);
    const bDiv = parseInt(settings.bloomDiv, 10) || 2;
    if (bloomPass && bloomOrigSetSize) {
      bloomOrigSetSize(
        Math.max(2, Math.floor(activeInternalW / bDiv)),
        Math.max(2, Math.floor(activeInternalH / bDiv))
      );
    }
    if (cinematicPass) {
      cinematicPass.uniforms.uExposure.value = settings.exposure;
      cinematicPass.uniforms.uTexelSize.value.set(1 / activeInternalW, 1 / activeInternalH);
    }
  }

  function disposeComposerPasses() {
    if (bloomPass) {
      bloomPass.dispose?.();
      bloomPass.materialHighPassFilter?.dispose?.();
      bloomPass = null;
      bloomOrigSetSize = null;
    }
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
    const effDpr = getEffectiveDpr();
    activeInternalW = Math.max(320, Math.round(window.innerWidth * effDpr));
    activeInternalH = Math.max(180, Math.round(window.innerHeight * effDpr));

    disposeComposerPasses();

    hdrRenderTarget = new THREE.WebGLRenderTarget(activeInternalW, activeInternalH, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: true,
      samples: parseInt(settings.msaa, 10) || 0,
    });

    composer = new EffectComposer(renderer, hdrRenderTarget);
    if (composer.renderTarget2) {
      composer.renderTarget2.dispose();
      // 2D post-FX ping-pong target needs neither MSAA nor a 24-bit depth/stencil attachment
      composer.renderTarget2 = new THREE.WebGLRenderTarget(activeInternalW, activeInternalH, {
        type: THREE.HalfFloatType,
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
    composer.setSize(activeInternalW, activeInternalH);

    renderPass = wrapTimedPass(new RenderPass(scene, activeCamera), 'scene');
    composer.addPass(renderPass);

    const bDiv = parseInt(settings.bloomDiv, 10) || 2;
    const rawBloom = new UnrealBloomPass(
      new THREE.Vector2(
        Math.max(2, Math.floor(activeInternalW / bDiv)),
        Math.max(2, Math.floor(activeInternalH / bDiv))
      ),
      settings.bloomStr,
      0.32,
      1.08
    );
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
    const useFastBloom = bDiv >= 8;
    composer.addPass(bloomPass);
    bloomPass.enabled = !useFastBloom && settings.bloomStr > 0.001;
    if (!bloomPass.enabled) gpuTimesMs.bloom = null;

    cinematicPass = wrapTimedPass(new ShaderPass(CinematicLensShader), 'grade');
    cinematicPass.needsSwap = false;
    cinematicPass.uniforms.uExposure.value = settings.exposure;
    cinematicPass.uniforms.uGrainIntensity.value = settings.grain;
    cinematicPass.uniforms.uChromaticAberration.value = settings.ca;
    cinematicPass.uniforms.uFastBloom.value = useFastBloom ? settings.bloomStr * 1.8 : 0;
    composer.addPass(cinematicPass);

    resizeRenderer();
  }

  buildComposer();

  return {
    render: () => {
      if (bloomPass && !bloomPass.enabled) gpuTimesMs.bloom = null;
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
    pollGpuQueries,
    gpuTimesMs,
    getBloomPass: () => bloomPass,
    getCinematicPass: () => cinematicPass,
    getHdrRenderTarget: () => hdrRenderTarget,
    getInternalSize: () => ({ width: activeInternalW, height: activeInternalH }),
    getRenderTargets: () => {
      const list = [
        { name: 'hdr_main', rt: hdrRenderTarget, role: 'scene_3d', usesStencil: true },
        { name: 'hdr_pingpong', rt: composer.renderTarget2, role: 'postfx_2d' },
      ];
      if (bloomPass.enabled) {
        list.push({ name: 'bloom_bright', rt: bloomPass.renderTargetBright, role: 'postfx_2d' });
        for (let i = 0; i < bloomPass.renderTargetsHorizontal.length; i++) {
          list.push({ name: `bloom_h${i}`, rt: bloomPass.renderTargetsHorizontal[i], role: 'postfx_2d' });
          list.push({ name: `bloom_v${i}`, rt: bloomPass.renderTargetsVertical[i], role: 'postfx_2d' });
        }
      }
      return list;
    },
  };
}
