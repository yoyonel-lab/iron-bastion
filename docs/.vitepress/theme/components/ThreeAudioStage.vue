<template>
  <div class="three-audio-card">
    <div class="viewer-toolbar">
      <div class="toolbar-group">
        <span class="toolbar-label">Partitions BGM :</span>
        <button
          class="ctrl-btn"
          :class="{ active: bgmPlaying && activeBgmKey === 'phase1' }"
          @click="playScore('phase1')"
        >
          S01 : Asteroids (162 BPM)
        </button>
        <button
          class="ctrl-btn"
          :class="{ active: bgmPlaying && activeBgmKey === 'boss1' }"
          @click="playScore('boss1')"
        >
          Boss 01 : Battleship (160 BPM)
        </button>
        <button
          class="ctrl-btn"
          :class="{ active: bgmPlaying && activeBgmKey === 'level2' }"
          @click="playScore('level2')"
        >
          S02 : Titania Canyon (128 BPM)
        </button>
        <button
          class="ctrl-btn"
          :class="{ active: bgmPlaying && activeBgmKey === 'boss2' }"
          @click="playScore('boss2')"
        >
          Boss 02 : Titania Goliath (88 BPM)
        </button>
        <button
          class="ctrl-btn"
          :class="{ active: bgmPlaying && activeBgmKey === 'level3' }"
          @click="playScore('level3')"
        >
          S03 : Guiana Amazon (116 BPM)
        </button>
        <button
          class="ctrl-btn"
          :class="{ active: bgmPlaying && activeBgmKey === 'boss3' }"
          @click="playScore('boss3')"
        >
          Boss 03 : Mecha-Boa (152 BPM)
        </button>
        <button v-if="bgmPlaying" class="ctrl-btn sfx-btn" @click="bgmPlaying = false">Stop BGM</button>
      </div>
    </div>

    <div class="viewer-toolbar">
      <div class="toolbar-group">
        <span class="toolbar-label">Instruments Orchestre :</span>
        <button class="ctrl-btn inst-btn" @click="triggerInstrument('violin')">Violon 1</button>
        <button class="ctrl-btn inst-btn" @click="triggerInstrument('viola')">Alto (Viola)</button>
        <button class="ctrl-btn inst-btn" @click="triggerInstrument('trumpet')">Trompette Ut</button>
        <button class="ctrl-btn inst-btn" @click="triggerInstrument('timpani')">Timbales Bessel</button>
        <button class="ctrl-btn inst-btn" @click="triggerInstrument('snare')">Caisse Claire</button>
        <button class="ctrl-btn inst-btn" @click="triggerInstrument('bass')">Basse Synth</button>
      </div>
      <div class="toolbar-group">
        <span class="toolbar-label">SFX Spatialisés 3D :</span>
        <button class="ctrl-btn sfx-btn" @click="triggerSfx('laser')">Laser Plasma</button>
        <button class="ctrl-btn sfx-btn" @click="triggerSfx('hit')">Impact</button>
        <button class="ctrl-btn sfx-btn" @click="triggerSfx('explosion')">Explosion + Éclats</button>
        <button class="ctrl-btn sfx-btn" @click="triggerSfx('beam')">Rayon Boss</button>
        <button class="ctrl-btn sfx-btn" @click="triggerSfx('bomb')">Nova Bomb</button>
      </div>
    </div>

    <div class="spatial-controls">
      <label class="slider-ctrl">
        <span>Azimut (Pan) : <strong>{{ panX.toFixed(2) }}</strong></span>
        <input v-model.number="panX" type="range" min="-0.92" max="0.92" step="0.02" @input="autoOrbit = false" />
      </label>
      <label class="slider-ctrl">
        <span>Distance : <strong>{{ dist.toFixed(0) }} m</strong></span>
        <input v-model.number="dist" type="range" min="0" max="85" step="1" @input="autoOrbit = false" />
      </label>
      <button class="ctrl-btn" :class="{ active: autoOrbit }" @click="autoOrbit = !autoOrbit">
        Orbite 3D : {{ autoOrbit ? 'ON' : 'OFF' }}
      </button>
    </div>

    <div ref="canvasWrap" class="canvas-wrap" :style="{ height: height + 'px' }">
      <div class="hud-overlay">
        <span class="hud-chip">Atténuation : {{ (psychoMetrics.atten * 100).toFixed(0) }}%</span>
        <span class="hud-chip">LPF Air + Pinna : {{ psychoMetrics.airFreq }} Hz</span>
        <span class="hud-chip">Ombrage Pavillon : -{{ psychoMetrics.pinnaLossPct }}% HF</span>
        <span class="hud-chip">Reverb Wet : {{ (psychoMetrics.wetSend * 100).toFixed(0) }}%</span>
      </div>
    </div>
  </div>
</template>

<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';

const props = defineProps({
  height: { type: Number, default: 420 },
});

const canvasWrap = ref(null);
const panX = ref(0.42);
const dist = ref(28);
const autoOrbit = ref(true);
const bgmPlaying = ref(false);
const activeBgmKey = ref('phase1');

async function playScore(key) {
  const s = ensureAudio();
  if (!s) return;
  if (bgmPlaying.value && activeBgmKey.value === key) {
    bgmPlaying.value = false;
    return;
  }
  await Promise.all([s.ensureScore?.(key), s.ensureSoundBank?.()]);
  activeBgmKey.value = key;
  s.getScoreState(key).loopStart = 0;
  bgmPlaying.value = true;
  spawnWavePulse(0x38bdf8);
}

const psychoMetrics = computed(() => {
  const d = Math.max(0, dist.value);
  const p = Math.max(-0.92, Math.min(0.92, panX.value));
  const atten = d > 0 ? Math.max(0.12, Math.min(1.0, 1 / (1 + d * 0.014 + d * d * 0.0001))) : 1.0;
  const pinnaShadow = 1 - Math.abs(p) * 0.22;
  const airFreq = Math.round(Math.max(980, Math.min(18000, (18000 * pinnaShadow) / (1 + d * 0.048))));
  const wetSend = d > 5 ? Math.max(0, Math.min(0.58, (d - 5) * 0.007)) : 0;
  return {
    atten,
    airFreq,
    pinnaLossPct: Math.round((1 - pinnaShadow) * 100),
    wetSend,
  };
});

let sound = null;
let analyser = null;
let freqData = null;
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let viewerLoop = null;
let resizeObserver = null;
let textures = null;
let emitterMesh = null;
let directLine = null;
let reflectionLines = [];
let harmonicBars = [];
let waveRings = [];
let pulseEnergy = 0;

function ensureAudio() {
  if (!sound) return null;
  if (!sound.ctx) {
    sound.init();
    if (sound.ctx && sound.master) {
      analyser = sound.ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.72;
      freqData = new Uint8Array(analyser.frequencyBinCount);
      sound.master.connect(analyser);
    }
  }
  if (sound.ctx?.state === 'suspended') {
    sound.ctx.resume().catch(() => {});
  }
  return sound;
}

function spawnWavePulse(colorHex) {
  pulseEnergy = 1.0;
  for (let i = 0; i < waveRings.length; i++) {
    const r = waveRings[i];
    if (!r.userData.active) {
      r.userData.active = true;
      r.userData.age = 0;
      r.material.color.setHex(colorHex);
      if (emitterMesh) r.position.copy(emitterMesh.position);
      break;
    }
  }
}

function triggerInstrument(kind) {
  const s = ensureAudio();
  if (!s || !s.ctx) return;
  const now = s.ctx.currentTime + 0.01;
  const { sink } = s._createSpatialSink(panX.value, dist.value);
  if (kind === 'violin') {
    const tr = { name: 'Violin 1', kind: 'lead_strings' };
    [69, 73, 76, 81].forEach((m, i) => s._scheduleBossStrings(sink, tr, now + i * 0.14, m, 0.36, 0.85, true));
  } else if (kind === 'viola') {
    const tr = { name: 'Viola', kind: 'strings' };
    [57, 60, 64, 69].forEach((m, i) => s._scheduleBossStrings(sink, tr, now + i * 0.16, m, 0.42, 0.85, false));
  } else if (kind === 'trumpet') {
    [67, 72, 76, 79].forEach((m, i) => s._scheduleMidiTrumpet(sink, now + i * 0.13, m, 0.34, 0.9));
  } else if (kind === 'timpani') {
    [45, 40, 45].forEach((m, i) => s._scheduleMidiTimpani(sink, now + i * 0.24, m, 0.5, 0.95));
  } else if (kind === 'snare') {
    [0, 0.11, 0.22, 0.3, 0.38].forEach((off, i) => s._scheduleBgmSnare(sink, now + off, i === 4 ? 0.95 : 0.65, i % 2 === 1));
  } else if (kind === 'bass') {
    [33, 33, 45, 40].forEach((m, i) => s._scheduleBossBass(sink, now + i * 0.14, m, 0.18, 0.9));
  }
  spawnWavePulse(0x38bdf8);
}

function triggerSfx(kind) {
  const s = ensureAudio();
  if (!s) return;
  if (kind === 'laser') s.playLaser(true, panX.value);
  else if (kind === 'hit') s.playHit(false, panX.value, dist.value);
  else if (kind === 'explosion') s.playExplosion('medium', panX.value, dist.value);
  else if (kind === 'beam') s.playBossBeamFire(panX.value, dist.value);
  else if (kind === 'bomb') s.playNovaBomb();
  spawnWavePulse(0xf97316);
}

onMounted(async () => {
  const { THREE } = await import('../utils/viewerSharedDeps.js');
  const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
  const { buildTextures } = await import('../../../../src/graphics/textures.js');
  const { createArwingRig } = await import('../../../../src/entities/ArwingRig.js');
  const [
    { SoundEngine },
    { default: phase1MidiUrl },
    { default: boss1MidiUrl },
    { default: level2MidiUrl },
    { default: boss2MidiUrl },
    { default: level3MidiUrl },
    { default: boss3MidiUrl },
    { default: soundBankUrl },
  ] = await Promise.all([
    import('../../../../src/audio/SoundEngine.js'),
    import('../../../../assets/bgm/level1.mid?url'),
    import('../../../../assets/bgm/boss1.mid?url'),
    import('../../../../assets/bgm/level2.mid?url'),
    import('../../../../assets/bgm/boss2.mid?url'),
    import('../../../../assets/bgm/level3.mid?url'),
    import('../../../../assets/bgm/boss3.mid?url'),
    import('../../../../assets/audio/bgm-bank.ibsf.bin?url'),
  ]);

  sound = new SoundEngine({
    preset: 'HIGH',
    volMaster: 0.85,
    volSfx: 0.9,
    volBgm: 0.85,
    volComms: 0.85,
    sfxSubPunch: 0.8,
    sfxReverbMix: 0.45,
    sfxDelayMix: 0.3,
    audioSpatial: true,
    audioDucking: true,
    audioMaxVoices: 32,
    soundBankUrl,
    midiUrls: {
      phase1: phase1MidiUrl,
      boss1: boss1MidiUrl,
      level2: level2MidiUrl,
      boss2: boss2MidiUrl,
      level3: level3MidiUrl,
      boss3: boss3MidiUrl,
    },
  });

  const el = canvasWrap.value;
  if (!el) return;

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x060b14);
  scene.fog = new THREE.FogExp2(0x060b14, 0.015);

  camera = new THREE.PerspectiveCamera(45, el.clientWidth / el.clientHeight, 0.1, 200);
  camera.position.set(0, 18, 24);

  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(el.clientWidth, el.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;
  el.appendChild(renderer.domElement);

  controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.target.set(0, 0, -6);

  scene.add(new THREE.HemisphereLight(0x9ec5ff, 0x1b2436, 1.4));
  const dir = new THREE.DirectionalLight(0xffffff, 2.2);
  dir.position.set(10, 20, 12);
  scene.add(dir);

  // Acoustic radar rings
  const grid = new THREE.GridHelper(44, 22, 0x1e3a5f, 0x112238);
  grid.position.set(0, -1.2, -8);
  scene.add(grid);

  [5, 12, 20].forEach((r) => {
    const ringGeo = new THREE.RingGeometry(r - 0.06, r + 0.06, 64);
    ringGeo.rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0x1e40af, side: THREE.DoubleSide, transparent: true, opacity: 0.45 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.position.set(0, -1.15, 0);
    scene.add(ring);
  });

  // Listener Arwing at origin
  textures = buildTextures();
  const arwing = createArwingRig(textures);
  arwing.reticleNear.visible = false;
  arwing.reticleFar.visible = false;
  arwing.shipRoot.scale.setScalar(0.55);
  scene.add(arwing.shipRoot);

  //Emitter 3D sphere
  emitterMesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.65, 24, 16),
    new THREE.MeshStandardMaterial({ color: 0x38bdf8, emissive: 0x0ea5e9, emissiveIntensity: 1.8, roughness: 0.2 })
  );
  scene.add(emitterMesh);

  // Expanding wavefront rings
  for (let i = 0; i < 6; i++) {
    const wGeo = new THREE.TorusGeometry(0.7, 0.045, 12, 48);
    wGeo.rotateX(Math.PI / 2);
    const wMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0 });
    const wMesh = new THREE.Mesh(wGeo, wMat);
    wMesh.userData = { active: false, age: 0 };
    scene.add(wMesh);
    waveRings.push(wMesh);
  }

  // Direct acoustic path + 4 early reflection paths off corridor walls
  const makeLine = (hex, opacity) => {
    const geo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const mat = new THREE.LineBasicMaterial({ color: hex, transparent: true, opacity });
    const line = new THREE.Line(geo, mat);
    scene.add(line);
    return line;
  };
  directLine = makeLine(0x38bdf8, 0.9);
  for (let i = 0; i < 4; i++) {
    const geo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(),
      new THREE.Vector3(),
      new THREE.Vector3(),
    ]);
    const mat = new THREE.LineBasicMaterial({ color: 0xf59e0b, transparent: true, opacity: 0.42 - i * 0.07 });
    const line = new THREE.Line(geo, mat);
    scene.add(line);
    reflectionLines.push(line);
  }

  // 24 Harmonic Spectral Pillars along the back arc
  const barGeo = new THREE.BoxGeometry(0.45, 1, 0.45);
  for (let i = 0; i < 24; i++) {
    const hue = 0.55 - (i / 24) * 0.42;
    const col = new THREE.Color().setHSL(hue, 0.85, 0.55);
    const barMat = new THREE.MeshStandardMaterial({
      color: col,
      emissive: col,
      emissiveIntensity: 0.65,
      roughness: 0.3,
    });
    const bar = new THREE.Mesh(barGeo, barMat);
    const angle = ((i - 11.5) / 24) * Math.PI * 0.85;
    bar.position.set(Math.sin(angle) * 16, -0.7, -Math.cos(angle) * 16 - 4);
    scene.add(bar);
    harmonicBars.push(bar);
  }

  const clock = new THREE.Clock();
  const updateRayPositions = () => {
    const ex = panX.value * 11.5;
    const ez = -2.5 - (dist.value / 85) * 18;
    const ey = 0.6 + Math.sin(clock.getElapsedTime() * 2.2) * 0.25;
    emitterMesh.position.set(ex, ey, ez);

    // Shift emitter color from cyan (bright HF) to warm amber (pinna + air LPF shadowed)
    const brightNorm = (psychoMetrics.value.airFreq - 980) / (18000 - 980);
    emitterMesh.material.color.setHSL(0.08 + brightNorm * 0.48, 0.9, 0.55);
    emitterMesh.material.emissive.setHSL(0.08 + brightNorm * 0.48, 0.9, 0.45);

    const dPos = directLine.geometry.attributes.position;
    dPos.setXYZ(0, ex, ey, ez);
    dPos.setXYZ(1, 0, 0, 0);
    dPos.needsUpdate = true;

    const wallX = [-13, 13, -13, 13];
    const wallZ = [ez * 0.45, ez * 0.52, ez * 0.68, ez * 0.78];
    for (let i = 0; i < reflectionLines.length; i++) {
      const rPos = reflectionLines[i].geometry.attributes.position;
      rPos.setXYZ(0, ex, ey, ez);
      rPos.setXYZ(1, wallX[i], ey * 0.5, wallZ[i]);
      rPos.setXYZ(2, 0, 0, 0);
      rPos.needsUpdate = true;
    }
  };

  const animate = () => {
    const dt = Math.min(clock.getDelta(), 0.05);
    const t = clock.getElapsedTime();

    if (bgmPlaying.value && sound) {
      sound.updateBGM(true, activeBgmKey.value);
    }

    if (autoOrbit.value) {
      panX.value = Number((Math.sin(t * 0.75) * 0.82).toFixed(2));
      dist.value = Math.round(35 + Math.cos(t * 0.5) * 28);
    }

    updateRayPositions();

    // Update expanding wavefront rings
    for (let i = 0; i < waveRings.length; i++) {
      const r = waveRings[i];
      if (!r.userData.active) continue;
      r.userData.age += dt;
      const s = 1 + r.userData.age * 12;
      r.scale.setScalar(s);
      r.material.opacity = Math.max(0, 0.75 * (1 - r.userData.age / 1.1));
      if (r.userData.age >= 1.1) {
        r.userData.active = false;
        r.material.opacity = 0;
      }
    }

    // Update 24 Harmonic Spectral Bars
    pulseEnergy = Math.max(0, pulseEnergy - dt * 1.6);
    if (analyser && freqData) {
      analyser.getByteFrequencyData(freqData);
    }
    for (let i = 0; i < harmonicBars.length; i++) {
      const binVal = freqData ? freqData[i % freqData.length] / 255 : 0;
      const fallback = pulseEnergy * Math.exp(-i * 0.08) * (0.6 + 0.4 * Math.sin(t * 12 + i));
      const h = 0.35 + Math.max(binVal, fallback) * 6.5;
      harmonicBars[i].scale.y = h;
      harmonicBars[i].position.y = -1.2 + h * 0.5;
    }

    controls.update();
    renderer.render(scene, camera);
  };
  viewerLoop = startViewportLoop(el, animate);

  resizeObserver = new ResizeObserver(() => {
    if (!el || !renderer || !camera) return;
    camera.aspect = el.clientWidth / el.clientHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(el.clientWidth, el.clientHeight);
  });
  resizeObserver.observe(el);
});

onBeforeUnmount(() => {
  disposeThreeViewer({ loop: viewerLoop, resizeObserver, controls, scene, textures, renderer });
  if (sound?.ctx) {
    sound.ctx.close().catch(() => {});
  }
});
</script>

<style scoped>
.three-audio-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: #060b14;
  margin: 18px 0;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
}
.viewer-toolbar {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 14px;
  background: rgba(12, 19, 34, 0.95);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
}
.toolbar-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.toolbar-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #93c5fd;
  margin-right: 4px;
}
.spatial-controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px;
  padding: 8px 14px;
  background: rgba(8, 14, 26, 0.92);
  border-bottom: 1px solid rgba(120, 170, 255, 0.12);
}
.slider-ctrl {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #cbd5e1;
}
.slider-ctrl input[type='range'] {
  width: 110px;
  accent-color: #38bdf8;
}
.ctrl-btn {
  padding: 4px 10px;
  border-radius: 6px;
  font-size: 12px;
  font-weight: 600;
  background: rgba(30, 46, 74, 0.75);
  color: #dbeafe;
  border: 1px solid rgba(120, 170, 255, 0.25);
  cursor: pointer;
  transition: all 0.15s ease;
}
.ctrl-btn:hover {
  background: rgba(45, 72, 115, 0.9);
  border-color: #60a5fa;
}
.sfx-btn {
  border-color: rgba(251, 146, 60, 0.35);
  color: #ffedd5;
}
.sfx-btn:hover {
  background: rgba(124, 45, 18, 0.7);
  border-color: #fb923c;
}
.ctrl-btn.active {
  background: #2563eb;
  color: #ffffff;
  border-color: #60a5fa;
}
.canvas-wrap {
  position: relative;
  width: 100%;
}
.hud-overlay {
  position: absolute;
  left: 12px;
  bottom: 10px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  pointer-events: none;
}
.hud-chip {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-family: var(--vp-font-family-mono);
  background: rgba(7, 12, 22, 0.82);
  color: #93c5fd;
  border: 1px solid rgba(120, 170, 255, 0.22);
}
</style>
