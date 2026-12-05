<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';

const props = defineProps({
  height: { type: Number, default: 480 },
});

const effectKind = ref('big'); // 'small' | 'big' | 'ricochet'
const viewLayout = ref('split'); // 'split' | 'after'
const playing = ref(true);
const scrubT = ref(0.0);
const maxT = ref(1.35);
const containerRef = ref(null);

let THREE = null;
let renderer = null;
let camera = null;
let controls = null;
let leftComposer = null;
let rightComposer = null;
let leftScene = null;
let rightScene = null;
let pyro = null;
let pyroColors = null;
let fireballPool = null;
let viewerLoop = null;
let resizeObs = null;
let simClock = 0;
let updateLeftFn = null;
let updateRightFn = null;

function detFrac(seed) {
  const s = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function getKindSpec(kind) {
  if (kind === 'small') return { scale: 1.35, big: false, ricochet: false, life: 0.88, puffs: 6, seed: 11 };
  if (kind === 'ricochet') return { scale: 0.72, big: false, ricochet: true, life: 0.42, puffs: 3, seed: 29 };
  return { scale: 2.2, big: true, ricochet: false, life: 1.35, puffs: 10, seed: 42 };
}

function onScrub() {
  playing.value = false;
  simClock = Number(scrubT.value);
}

function replayNow() {
  simClock = 0;
  scrubT.value = 0;
  playing.value = true;
}

onMounted(async () => {
  const el = containerRef.value;
  if (!el) return;

  const [
    threeMod,
    { OrbitControls },
    { EffectComposer },
    { RenderPass },
    { UnrealBloomPass },
    { OutputPass },
    { ArenaPool },
    { SUN_DIR },
    { FACTION_ENERGY, hdrColor },
    { createPyroBatches, syncPyroBatches },
  ] = await Promise.all([
    import('three'),
    import('three/addons/controls/OrbitControls.js'),
    import('three/addons/postprocessing/EffectComposer.js'),
    import('three/addons/postprocessing/RenderPass.js'),
    import('three/addons/postprocessing/UnrealBloomPass.js'),
    import('three/addons/postprocessing/OutputPass.js'),
    import('../../../../src/core/arena.js'),
    import('../../../../src/core/math.js'),
    import('../../../../src/graphics/palette.js'),
    import('../../../../src/graphics/pyroVfx.js'),
  ]);
  THREE = threeMod;

  const w = el.clientWidth || 760;
  const h = props.height;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);

  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h, false);
  renderer.domElement.style.width = '100%';
  renderer.domElement.style.height = `${h}px`;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.02;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.autoClear = false;
  el.appendChild(renderer.domElement);

  function createCleanOceanEnv() {
    const s = new THREE.Scene();
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: { uSunDir: { value: SUN_DIR } },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 uSunDir;
        varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 col = mix(vec3(0.56, 0.65, 0.78), vec3(0.22, 0.42, 0.68), smoothstep(0.0, 0.28, h));
          col = mix(col, vec3(0.09, 0.20, 0.40), smoothstep(0.25, 0.85, h));
          float sunDot = max(dot(normalize(vDir), uSunDir), 0.0);
          col += vec3(0.95, 0.76, 0.48) * pow(sunDot, 18.0) * 0.35;
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    s.add(new THREE.Mesh(new THREE.SphereGeometry(280, 24, 16), skyMat));

    const waterUniforms = { uTime: { value: 0 }, uSunDir: { value: SUN_DIR } };
    const waterMat = new THREE.ShaderMaterial({
      uniforms: waterUniforms,
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uTime;
        uniform vec3 uSunDir;
        varying vec3 vWorldPos;
        float waveH(vec2 p, float t) {
          float w = sin(p.x * 0.55 + t * 2.2) * 0.28 + cos(p.y * 0.42 - t * 2.9) * 0.28;
          return w + sin((p.x * 0.95 - p.y * 0.72) + t * 3.8) * 0.14;
        }
        void main() {
          vec2 p = vWorldPos.xz;
          float e = 0.22;
          float h0 = waveH(p, uTime);
          vec3 N = normalize(vec3((h0 - waveH(p + vec2(e, 0.0), uTime)) * 0.75, 1.0, (h0 - waveH(p + vec2(0.0, e), uTime)) * 0.75));
          vec3 V = normalize(cameraPosition - vWorldPos);
          float fres = pow(1.0 - max(dot(N, V), 0.0), 3.6);
          vec3 baseW = mix(vec3(0.03, 0.13, 0.24), vec3(0.07, 0.23, 0.36), clamp(h0 * 0.6 + 0.5, 0.0, 1.0));
          vec3 col = mix(baseW, vec3(0.38, 0.54, 0.72), 0.16 + fres * 0.62);
          col += vec3(1.0, 0.85, 0.62) * pow(max(dot(N, normalize(uSunDir + V)), 0.0), 110.0) * 0.85;
          float fogF = 1.0 - exp(-pow(length(cameraPosition - vWorldPos) * 0.0046, 2.0));
          gl_FragColor = vec4(mix(col, vec3(0.56, 0.65, 0.78), clamp(fogF, 0.0, 1.0)), 1.0);
        }
      `,
    });
    const water = new THREE.Mesh(new THREE.PlaneGeometry(460, 460), waterMat);
    water.rotation.x = -Math.PI / 2;
    s.add(water);
    return { scene: s, waterUniforms };
  }

  // --- LEFT SCENE: AVANT (legacy flat icosahedra from pre-Pyro-1 Iron Bastion) ---
  const leftEnv = createCleanOceanEnv();
  leftScene = leftEnv.scene;
  const leftExplo = new THREE.Group();
  leftExplo.position.set(0, 4.2, 0);
  leftScene.add(leftExplo);
  const oldCoreMat = new THREE.MeshBasicMaterial({ color: hdrColor(FACTION_ENERGY.fbCore), transparent: true });
  const oldCore = new THREE.Mesh(new THREE.IcosahedronGeometry(1.15, 1), oldCoreMat);
  leftExplo.add(oldCore);
  const oldShockMat = new THREE.MeshBasicMaterial({
    color: hdrColor(FACTION_ENERGY.fbShock),
    transparent: true,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const oldShock = new THREE.Mesh(new THREE.RingGeometry(0.8, 1.35, 20), oldShockMat);
  leftExplo.add(oldShock);
  const oldPuffs = Array.from({ length: 7 }, (_, i) => {
    const mat = new THREE.MeshBasicMaterial({
      color: hdrColor(FACTION_ENERGY.fbPuff),
      transparent: true,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(0.75, 1), mat);
    const dir = new THREE.Vector3(
      detFrac(42 + i * 3.1) - 0.5,
      detFrac(42 + i * 5.7) - 0.3,
      detFrac(42 + i * 8.3) - 0.5
    ).normalize();
    leftExplo.add(mesh);
    return { mesh, mat, vel: dir.multiplyScalar(5 + detFrac(42 + i * 11.1) * 8), baseScale: 0.72 + (i % 4) * 0.16 };
  });

  // --- RIGHT SCENE: 100% REAL ENGINE Lot Pyro-1 (`createPyroBatches` + `syncPyroBatches` from src/graphics/pyroVfx.js) ---
  const rightEnv = createCleanOceanEnv();
  rightScene = rightEnv.scene;
  const pyroGroup = new THREE.Group();
  rightScene.add(pyroGroup);
  pyro = createPyroBatches(pyroGroup, { maxFireballs: 4, maxPuffsPerFireball: 10 });
  pyroColors = {
    fbCore: hdrColor(FACTION_ENERGY.fbCore),
    fbShock: hdrColor(FACTION_ENERGY.fbShock),
    ricCore: hdrColor(FACTION_ENERGY.ricochetCore),
    ricShock: hdrColor(FACTION_ENERGY.ricochetShock),
  };

  fireballPool = new ArenaPool(4, () => ({
    group: new THREE.Object3D(),
    puffs: Array.from({ length: 10 }, (_, i) => ({
      visible: false,
      position: new THREE.Vector3(),
      initVel: new THREE.Vector3(),
      scale: 1,
      baseScale: 0.72 + (i % 4) * 0.16,
      rot: 0,
      rot0: 0,
      rotVel: 0,
      seed: 0,
      heat: 1,
      drag: 2.6,
      buoyancy: 1.8,
      delay: 0,
      alphaMul: 0.85,
      erosionScale: 0.92,
    })),
    isRicochet: false,
    coreScale: 1,
    shockScale: 1,
    shockAge: 0,
    coreOpacity: 1,
    shockOpacity: 0.9,
    puffOpacity: 0.86,
    shockQuat: new THREE.Quaternion(),
    puffCount: 10,
    age: 0,
    life: 1.35,
  }));

  function hydrateRealSlot(kind) {
    const spec = getKindSpec(kind);
    maxT.value = spec.life;
    fireballPool.releaseAll();
    const f = fireballPool.acquire();
    f.group.position.set(0, 4.2, 0);
    f.group.scale.setScalar(spec.scale);
    f.isRicochet = spec.ricochet;
    f.life = spec.life;
    f.puffCount = spec.puffs;
    const innerStart = Math.max(0, spec.puffs - (spec.big ? 3 : 1));
    for (let i = 0; i < f.puffs.length; i++) {
      const p = f.puffs[i];
      if (i >= spec.puffs) {
        p.visible = false;
        continue;
      }
      const isHot = !spec.ricochet && i >= innerStart;
      const b = spec.seed * 7.3 + i * 3.17;
      const rx = detFrac(b + 0.1);
      const ry = detFrac(b + 1.3);
      const rz = detFrac(b + 2.7);
      const rs = detFrac(b + 4.1);
      const h0 = detFrac(b + 5.9);
      const h1 = detFrac(b + 7.1);
      const h2 = detFrac(b + 8.3);
      p.visible = true;
      p.rot0 = h0 * Math.PI * 2;
      p.rotVel = spec.ricochet ? 0 : (h1 - 0.5) * (spec.big ? 1.5 : 2.1);
      p.seed = h2;
      p.heat = spec.ricochet ? 1.0 : isHot ? 1.28 : 0.78 + h0 * 0.25;
      p.drag = spec.ricochet ? 1.6 : isHot ? 3.4 : 2.25 + h1 * 1.1;
      p.buoyancy = spec.ricochet ? 0 : isHot ? 1.2 : 1.7 + h2 * 1.6;
      p.delay = spec.ricochet || isHot ? 0 : h0 * 0.06;
      p.alphaMul = isHot ? 0.92 : 0.84;
      p.erosionScale = isHot ? 0.85 : 0.96;
      const yBias = spec.ricochet ? 0.25 : isHot ? 0.05 : 0.22;
      const dir = new THREE.Vector3(rx - 0.5, (ry - 0.35) * 0.9 + yBias, rz - 0.5);
      if (dir.lengthSq() < 1e-4) dir.set(0, 1, 0);
      const spd = spec.ricochet ? 9 + rs * 9 : isHot ? 1.8 + rs * 2.6 : 5.2 + rs * 7.8;
      p.initVel.copy(dir.normalize().multiplyScalar(spd));
    }
    return spec;
  }

  let curSpec = hydrateRealSlot(effectKind.value);
  watch(effectKind, (k) => {
    curSpec = hydrateRealSlot(k);
    simClock = 0;
    scrubT.value = 0;
  });

  // Camera + Controls + Dual Composers
  camera = new THREE.PerspectiveCamera(44, w / 2 / h, 0.1, 450);
  camera.position.set(0, 9.2, 18.5);
  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 4.2, 0);
  controls.minDistance = 5;
  controls.maxDistance = 42;
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.update();

  function buildComposer(sc, cw, ch) {
    const comp = new EffectComposer(renderer);
    comp.setPixelRatio(dpr);
    comp.setSize(cw, ch);
    comp.addPass(new RenderPass(sc, camera));
    comp.addPass(
      new UnrealBloomPass(
        new THREE.Vector2(Math.max(2, Math.floor(cw / 2)), Math.max(2, Math.floor(ch / 2))),
        0.34,
        0.28,
        1.08
      )
    );
    comp.addPass(new OutputPass());
    return comp;
  }

  let curW = w;
  let curH = h;
  const syncSizes = () => {
    const nw = el.clientWidth || 760;
    curW = nw;
    curH = h;
    renderer.setSize(nw, h, false);
    const panelW = viewLayout.value === 'split' ? Math.max(2, Math.floor(nw / 2)) : nw;
    camera.aspect = panelW / h;
    camera.updateProjectionMatrix();
    leftComposer?.setSize(panelW, h);
    rightComposer?.setSize(panelW, h);
  };
  leftComposer = buildComposer(leftScene, Math.floor(w / 2), h);
  rightComposer = buildComposer(rightScene, Math.floor(w / 2), h);
  watch(viewLayout, syncSizes);

  updateLeftFn = (t, envT) => {
    leftEnv.waterUniforms.uTime.value = envT;
    const legacyLife = curSpec.ricochet ? 0.24 : curSpec.big ? 1.15 : 0.65;
    const vis = t < legacyLife;
    const u = Math.min(1, Math.max(0, t / legacyLife));
    const sc = curSpec.scale;
    leftExplo.scale.setScalar(sc);
    oldCore.visible = vis;
    oldShock.visible = vis;
    oldCoreMat.color.copy(curSpec.ricochet ? pyroColors.ricCore : pyroColors.fbCore);
    oldShockMat.color.copy(curSpec.ricochet ? pyroColors.ricShock : pyroColors.fbShock);
    const legacyPuffCount = curSpec.ricochet ? 3 : curSpec.big ? 7 : 4;
    for (let i = 0; i < oldPuffs.length; i++) {
      const pf = oldPuffs[i];
      pf.mesh.visible = vis && i < legacyPuffCount;
      if (pf.mesh.visible) {
        pf.mesh.position.copy(pf.vel).multiplyScalar(t);
        pf.mesh.scale.setScalar(pf.baseScale * (curSpec.ricochet ? 0.55 : 1) * (1 + u * 1.9));
        pf.mat.opacity = (1 - u) * 0.85;
      }
    }
    if (vis) {
      oldCore.scale.setScalar(1 + u * 2.2);
      oldCoreMat.opacity = 1 - u;
      oldShock.scale.setScalar(1 + u * 4.5);
      oldShockMat.opacity = (1 - u) * 0.85;
      oldShock.lookAt(camera.position);
    }
  };

  updateRightFn = (t, envT) => {
    rightEnv.waterUniforms.uTime.value = envT;
    const f = fireballPool.slots[fireballPool.activeIndices[0]];
    if (!f) return;
    const vis = t < curSpec.life;
    f.group.visible = vis;
    if (vis) {
      f.age = t;
      const u = Math.min(1, Math.max(0, t / curSpec.life));
      f.coreScale = 0.72 + Math.pow(u, 0.45) * 1.75;
      f.coreOpacity = f.isRicochet ? 1 - u : Math.exp(-u * 6.8);
      const shockU = Math.min(1, u / 0.45);
      f.shockAge = shockU;
      f.shockScale = 1.2 + Math.pow(shockU, 0.58) * 3.8;
      f.shockOpacity = Math.pow(1 - shockU, 1.85) * 0.9;
      f.puffOpacity = (1 - u) * 0.9;
      for (let pi = 0; pi < f.puffCount; pi++) {
        const pf = f.puffs[pi];
        if (!pf.visible) continue;
        const pAge = t - pf.delay;
        if (pAge < 0) continue;
        const d = pf.drag;
        const disp = (1 - Math.exp(-d * pAge)) / d;
        pf.position.copy(pf.initVel).multiplyScalar(disp);
        if (!f.isRicochet) pf.position.y += (pf.buoyancy / d) * (pAge - disp);
        pf.rot = pf.rot0 + pf.rotVel * pAge;
        const pfU = Math.min(1, Math.max(0, pAge / Math.max(0.05, curSpec.life - pf.delay)));
        pf.scale = f.isRicochet
          ? pf.baseScale * 0.55 * (1 + u * 0.9)
          : pf.baseScale * (0.62 + Math.pow(pfU, 0.52) * 1.95);
      }
    }
    syncPyroBatches(pyro, fireballPool, pyroColors, camera, 0);
  };

  resizeObs = new ResizeObserver(syncSizes);
  resizeObs.observe(el);

  let lastNow = 0;
  let envTime = 0;
  const tick = (now) => {
    const dt = lastNow > 0 ? Math.min(0.05, Math.max(0, (now - lastNow) * 0.001)) : 0.016;
    lastNow = now;
    envTime += dt;
    if (playing.value) {
      simClock += dt * 0.72;
      if (simClock >= maxT.value + 0.25) simClock = 0;
      scrubT.value = Number(Math.min(maxT.value, simClock).toFixed(2));
    } else {
      simClock = Number(scrubT.value);
    }

    controls.update();
    updateRightFn(simClock, envTime);
    if (viewLayout.value === 'split') {
      updateLeftFn(simClock, envTime);
      const halfW = Math.floor(curW / 2);
      renderer.setScissorTest(true);
      renderer.clear();
      renderer.setViewport(0, 0, halfW, curH);
      renderer.setScissor(0, 0, halfW, curH);
      leftComposer.render();
      renderer.setViewport(halfW, 0, curW - halfW, curH);
      renderer.setScissor(halfW, 0, curW - halfW, curH);
      rightComposer.render();
      renderer.setScissorTest(false);
    } else {
      renderer.setScissorTest(false);
      renderer.setViewport(0, 0, curW, curH);
      renderer.clear();
      rightComposer.render();
    }
  };

  viewerLoop = startViewportLoop(el, tick);
});

onBeforeUnmount(() => {
  if (pyro?.pyroTextures) {
    pyro.pyroTextures.cloudTex.dispose();
    pyro.pyroTextures.flowTex.dispose();
    pyro.pyroTextures.noiseTex.dispose();
  }
  leftComposer?.dispose?.();
  rightComposer?.dispose?.();
  disposeThreeViewer({ loop: viewerLoop, resizeObserver: resizeObs, controls, scene: leftScene, renderer });
  disposeThreeViewer({ scene: rightScene });
});
</script>

<template>
  <div class="pyro-poc-card">
    <div class="pyro-poc-toolbar">
      <div class="pv-group">
        <button type="button" :class="['pv-btn', { active: effectKind === 'small' }]" @click="effectKind = 'small'">
          Chasseur
        </button>
        <button type="button" :class="['pv-btn', { active: effectKind === 'big' }]" @click="effectKind = 'big'">
          Frégate / Boss
        </button>
        <button
          type="button"
          :class="['pv-btn', { active: effectKind === 'ricochet' }]"
          @click="effectKind = 'ricochet'"
        >
          Ricochet Acier
        </button>
      </div>

      <div class="pv-group">
        <button type="button" :class="['pv-btn', { active: viewLayout === 'split' }]" @click="viewLayout = 'split'">
          Split A/B (Avant / Après)
        </button>
        <button type="button" :class="['pv-btn', { active: viewLayout === 'after' }]" @click="viewLayout = 'after'">
          Après seul
        </button>
      </div>

      <div class="pv-group">
        <button type="button" class="pv-btn pv-replay" @click="replayNow">Rejouer</button>
        <button type="button" :class="['pv-btn', { active: playing }]" @click="playing = !playing">
          {{ playing ? 'Pause' : 'Lecture' }}
        </button>
        <label class="pv-slider">
          <span>T = <b>{{ Number(scrubT).toFixed(2) }} s</b></span>
          <input v-model="scrubT" type="range" min="0" :max="maxT" step="0.01" @input="onScrub" />
        </label>
      </div>
    </div>

    <div class="pyro-poc-stage" :style="{ height: height + 'px' }">
      <div ref="containerRef" class="pyro-poc-canvas"></div>
      <div v-if="viewLayout === 'split'" class="poc-divider"></div>
      <div v-if="viewLayout === 'split'" class="poc-badge poc-left">AVANT — Icosaèdres flat</div>
      <div class="poc-badge poc-right">APRÈS — Moteur réel Lot Pyro-1 (pyroVfx.js)</div>
    </div>
  </div>
</template>

<style scoped>
.pyro-poc-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  overflow: hidden;
  margin: 16px 0;
  background: #0d131d;
}
.pyro-poc-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
  padding: 10px 14px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 13px;
}
.pv-group,
.pv-slider {
  display: flex;
  align-items: center;
  gap: 7px;
}
.pv-slider input {
  width: 140px;
}
.pv-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--vp-c-divider);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12px;
  cursor: pointer;
}
.pv-btn.active {
  background: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  color: #fff;
}
.pv-replay {
  border-color: #f59e0b;
  color: #f59e0b;
  font-weight: 600;
}
.pyro-poc-stage {
  position: relative;
  width: 100%;
  overflow: hidden;
}
.pyro-poc-canvas {
  width: 100%;
  height: 100%;
  cursor: grab;
}
.pyro-poc-canvas:active {
  cursor: grabbing;
}
.poc-divider {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  pointer-events: none;
  background: rgba(255, 255, 255, 0.75);
  box-shadow: 0 0 8px rgba(0, 0, 0, 0.65);
}
.poc-badge {
  position: absolute;
  top: 10px;
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 700;
  pointer-events: none;
  border: 1px solid rgba(255, 255, 255, 0.22);
}
.poc-left {
  left: 12px;
  background: rgba(24, 30, 42, 0.84);
  color: #ffb37a;
}
.poc-right {
  right: 12px;
  background: rgba(14, 42, 34, 0.86);
  color: #7ef7c5;
}
</style>
