<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue';

const props = defineProps({
  height: { type: Number, default: 380 },
});

const biomeMix = ref(0);
const jungleMix = ref(0);
const scrollSpeed = ref(72);
const containerRef = ref(null);

let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let envRef = null;
let arwing = null;
let rafId = 0;
let resizeObs = null;

watch([biomeMix, jungleMix], ([c, j]) => {
  if (envRef) envRef.updateBiome(Number(c), Number(j));
});

onMounted(async () => {
  const el = containerRef.value;
  if (!el) return;

  const [
    THREE,
    { OrbitControls },
    { buildTextures },
    { createEnvironment },
    { createArwingRig },
  ] = await Promise.all([
    import('three'),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../../src/graphics/textures.js'),
    import('../../../../src/graphics/environment.js'),
    import('../../../../src/entities/ArwingRig.js'),
  ]);

  const w = el.clientWidth || 640;
  const h = props.height;

  renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h);
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1.0;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  el.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x98a6be, 95, 320);

  camera = new THREE.PerspectiveCamera(60, w / h, 0.3, 620);
  camera.position.set(0, 7.8, 11.5);

  const textures = buildTextures();
  envRef = createEnvironment(scene, renderer, textures, { ibl: 0.62 });
  envRef.updateBiome(Number(biomeMix.value), Number(jungleMix.value));

  arwing = createArwingRig(textures);
  arwing.shipRoot.scale.setScalar(0.68);
  arwing.shipRoot.position.set(0, 5.8, 0);
  scene.add(arwing.shipRoot);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 5.2, -12);
  controls.maxPolarAngle = Math.PI * 0.49;
  controls.minDistance = 4;
  controls.maxDistance = 45;
  controls.update();

  resizeObs = new ResizeObserver(() => {
    if (!renderer || !camera || !el) return;
    const nw = el.clientWidth || 640;
    camera.aspect = nw / h;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, h);
  });
  resizeObs.observe(el);

  let last = performance.now();
  let scrollZ = 0;
  const tick = (now) => {
    rafId = requestAnimationFrame(tick);
    const dt = Math.min(0.05, (now - last) * 0.001);
    last = now;
    const t = now * 0.001;
    scrollZ += Number(scrollSpeed.value) * dt;
    envRef.skyUniforms.uTime.value = t;
    envRef.skyUniforms.uScrollZ.value = scrollZ;
    envRef.oceanUniforms.uTime.value = t;
    envRef.oceanUniforms.uScrollZ.value = scrollZ;
    if (arwing) {
      arwing.attitudePivot.position.y = Math.sin(t * 3.4) * 0.12;
      arwing.attitudePivot.rotation.z = Math.sin(t * 1.4) * 0.18;
      arwing.plumeGroup.scale.set(1, 1, 1.1 + Math.sin(t * 42) * 0.12);
    }
    controls.update();
    renderer.render(scene, camera);
  };
  rafId = requestAnimationFrame(tick);
});

onBeforeUnmount(() => {
  cancelAnimationFrame(rafId);
  resizeObs?.disconnect();
  controls?.dispose();
  renderer?.dispose();
  if (renderer?.domElement?.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
});
</script>

<template>
  <div class="three-viewer-card">
    <div class="three-viewer-toolbar">
      <label class="tv-slider">
        <span>Canyon (S02) : <b>{{ Number(biomeMix).toFixed(2) }}</b></span>
        <input v-model="biomeMix" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="tv-slider">
        <span>Amazonie (S03) : <b>{{ Number(jungleMix).toFixed(2) }}</b></span>
        <input v-model="jungleMix" type="range" min="0" max="1" step="0.02" />
      </label>
      <label class="tv-slider">
        <span>Vitesse corridor : <b>{{ scrollSpeed }} m/s</b></span>
        <input v-model="scrollSpeed" type="range" min="0" max="140" step="4" />
      </label>
    </div>
    <div ref="containerRef" class="three-viewer-canvas" :style="{ height: height + 'px' }"></div>
  </div>
</template>

<style scoped>
.three-viewer-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 10px;
  overflow: hidden;
  margin: 16px 0;
  background: #0b1422;
}
.three-viewer-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 18px;
  padding: 10px 14px;
  background: var(--vp-c-bg-soft);
  border-bottom: 1px solid var(--vp-c-divider);
  font-size: 13px;
}
.tv-slider {
  display: flex;
  align-items: center;
  gap: 10px;
}
.three-viewer-canvas {
  width: 100%;
  cursor: grab;
}
.three-viewer-canvas:active {
  cursor: grabbing;
}
</style>
