import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/**
 * Creates HDR HalfFloat EffectComposer (RenderPass -> UnrealBloomPass -> OutputPass -> CinematicLensPass)
 * plus WebGL2 disjoint timer queries for F2 per-pass GPU profiling.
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
      uGrainIntensity: { value: settings.grain },
      uChromaticAberration: { value: settings.ca },
      uVignette: { value: 0.18 },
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
      uniform float uGrainIntensity;
      uniform float uChromaticAberration;
      uniform float uVignette;
      varying vec2 vUv;

      float hash12(vec2 p) {
        vec3 p3 = fract(vec3(p.xyx) * 0.1031);
        p3 += dot(p3, p3.yzx + 33.33);
        return fract((p3.x + p3.y) * p3.z);
      }

      void main() {
        vec2 center = vUv - 0.5;
        float r2 = dot(center, center) * 2.0;
        vec2 dir = length(center) > 0.0001 ? normalize(center) : vec2(0.0);
        vec2 caOff = dir * (r2 * uChromaticAberration);

        float cr = texture2D(tDiffuse, clamp(vUv + caOff, 0.0, 1.0)).r;
        float cg = texture2D(tDiffuse, vUv).g;
        float cb = texture2D(tDiffuse, clamp(vUv - caOff, 0.0, 1.0)).b;
        vec3 col = vec3(cr, cg, cb);

        float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 coolShadow = col * vec3(0.95, 0.98, 1.04);
        vec3 warmHigh = col * vec3(1.03, 1.00, 0.95);
        col = mix(coolShadow, warmHigh, smoothstep(0.18, 0.78, lum));
        vec3 sCurve = col * col * (3.0 - 2.0 * col);
        col = mix(col, sCurve, 0.14);

        float angle = min(length(center) * 0.95, 1.25);
        float cosA = cos(angle);
        float vig = mix(1.0, cosA * cosA * cosA * cosA, uVignette * 2.2);
        col *= vig;

        float tSeed = fract(uTime * 24.0) * 113.7;
        float fine = hash12(gl_FragCoord.xy + tSeed) - 0.5;
        float coarse = hash12(floor(gl_FragCoord.xy * 0.5) + tSeed * 0.7) - 0.5;
        float grain = fine * 0.65 + coarse * 0.35;
        float midShadowWeight = mix(1.0, 0.32, smoothstep(0.45, 0.98, lum));
        col += grain * uGrainIntensity * midShadowWeight;

        gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
      }
    `,
  };

  let composer = null;
  let hdrRenderTarget = null;
  let bloomPass = null;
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
    renderer.setSize(window.innerWidth, window.innerHeight, false);

    composer.setSize(activeInternalW, activeInternalH);
    const bDiv = parseInt(settings.bloomDiv, 10) || 2;
    bloomPass.setSize(
      Math.max(2, Math.floor(activeInternalW / bDiv)),
      Math.max(2, Math.floor(activeInternalH / bDiv))
    );
  }

  function buildComposer() {
    const effDpr = getEffectiveDpr();
    activeInternalW = Math.max(320, Math.round(window.innerWidth * effDpr));
    activeInternalH = Math.max(180, Math.round(window.innerHeight * effDpr));

    if (hdrRenderTarget) hdrRenderTarget.dispose();
    if (composer) composer.dispose();

    hdrRenderTarget = new THREE.WebGLRenderTarget(activeInternalW, activeInternalH, {
      type: THREE.HalfFloatType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      samples: parseInt(settings.msaa, 10) || 0,
    });

    composer = new EffectComposer(renderer, hdrRenderTarget);
    composer.setPixelRatio(1);
    composer.setSize(activeInternalW, activeInternalH);

    const renderPass = wrapTimedPass(new RenderPass(scene, camera), 'scene');
    composer.addPass(renderPass);

    const bDiv = parseInt(settings.bloomDiv, 10) || 2;
    bloomPass = wrapTimedPass(
      new UnrealBloomPass(
        new THREE.Vector2(
          Math.max(2, Math.floor(activeInternalW / bDiv)),
          Math.max(2, Math.floor(activeInternalH / bDiv))
        ),
        settings.bloomStr,
        0.32,
        1.08
      ),
      'bloom'
    );
    composer.addPass(bloomPass);

    composer.addPass(new OutputPass());

    cinematicPass = wrapTimedPass(new ShaderPass(CinematicLensShader), 'grade');
    cinematicPass.uniforms.uGrainIntensity.value = settings.grain;
    cinematicPass.uniforms.uChromaticAberration.value = settings.ca;
    composer.addPass(cinematicPass);

    resizeRenderer();
  }

  buildComposer();

  return {
    render: () => composer.render(),
    buildComposer,
    resizeRenderer,
    pollGpuQueries,
    gpuTimesMs,
    getBloomPass: () => bloomPass,
    getCinematicPass: () => cinematicPass,
    getInternalSize: () => ({ width: activeInternalW, height: activeInternalH }),
  };
}
