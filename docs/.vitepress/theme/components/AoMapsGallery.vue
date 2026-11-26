<script setup>
import { ref, onMounted, onBeforeUnmount, watch, nextTick } from 'vue';

const CHANNELS = [
  { id: 'ao', label: 'R : Ambient Occlusion (aoMap)', hint: 'Cavités & joints micro-surface (0 = ombre, 1 = exposé)' },
  { id: 'rough', label: 'G : Roughness', hint: 'Rugosité PBR (0 = miroir, 1 = mat)' },
  { id: 'height', label: 'A : Height (POM 6+1)', hint: 'Carte de hauteur raymarchée pour Parallax Relief' },
  { id: 'ormh', label: 'ORMH RGB (Pack GPU)', hint: 'R = AO · G = Roughness · B = Mask (1 seul fetch RGBA8)' },
  { id: 'albedo', label: 'Albedo (Diffuse)', hint: 'Texture couleur sRGB associée' },
];

const SPECS = [
  {
    id: 'arwingWhite',
    title: 'Arwing MK-IV — Coque Blanche',
    ormhKey: 'arwingWhiteOrmhMap',
    albedoKey: 'arwingWhiteMap',
    usage: 'Fuselage, nez, ailes (L1 + L2)',
  },
  {
    id: 'arwingBlue',
    title: 'Arwing MK-IV — Ailerons Bleus',
    ormhKey: 'arwingBlueOrmhMap',
    albedoKey: 'arwingBlueMap',
    usage: 'G-Diffusers, dérives, carénages',
  },
  {
    id: 'armor',
    title: 'Blindage Industriel (Boss & Rigs)',
    ormhKey: 'armorOrmhMap',
    albedoKey: 'armorMap',
    usage: 'Iron Bastion, Goliath, Oil Rig, Pont',
  },
  {
    id: 'venom',
    title: 'Ennemis Venom (Escadrilles S1–S3)',
    ormhKey: 'venomOrmhMap',
    albedoKey: 'venomMap',
    usage: 'X-Foil, Frigate, Gunship, Interceptor',
  },
  {
    id: 'rock',
    title: 'Roche & Falaises (S1–S3)',
    ormhKey: 'rockOrmhMap',
    albedoKey: 'rockMap',
    usage: 'Sea Stacks, Buttes Canyon, Arches',
  },
  {
    id: 'foliage',
    title: 'Canopée & Feuillage (S3)',
    ormhKey: 'foliageOrmhMap',
    albedoKey: 'foliageMap',
    usage: 'Berges Amazonie, Îlots Kourou',
  },
  {
    id: 'bark',
    title: 'Bois & Écorce (S3)',
    ormhKey: 'barkOrmhMap',
    albedoKey: 'barkMap',
    usage: 'Chicots Petit-Saut, Carbets, Pirogues',
  },
  {
    id: 'boaScale',
    title: 'Écailles Mécaniques (Mecha-Boa)',
    ormhKey: 'boaScaleOrmhMap',
    albedoKey: 'boaScaleMap',
    usage: 'Boss S3 tête & anneaux articulés',
  },
  {
    id: 'contactAo',
    title: 'Contact AO Radial (L3 Instancié)',
    ormhKey: 'contactAoMap',
    albedoKey: null,
    isContact: true,
    usage: 'Ombre ambiante altitude (44 slots)',
  },
];

const channel = ref('ao');
const cards = ref([]);
const canvasMap = new Map();
let textures = null;

function setCanvasRef(id, el) {
  if (el) canvasMap.set(id, el);
  else canvasMap.delete(id);
}

function drawCardCanvas(spec, tex, albedoTex, mode) {
  const cv = canvasMap.get(spec.id);
  if (!cv || !tex?.image) return;
  const { width, height, data } = tex.image;
  if (!width || !height) return;

  cv.width = width;
  cv.height = height;
  const ctx = cv.getContext('2d');
  if (!ctx) return;

  if (mode === 'albedo' && albedoTex?.image) {
    ctx.drawImage(albedoTex.image, 0, 0, width, height);
    return;
  }

  if (!data) return;
  const out = ctx.createImageData(width, height);
  const dst = out.data;

  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    if (spec.isContact) {
      // contactAoMap stores radial occlusion opacity in Alpha (0..255): render 1 - alpha as AO brightness
      const v = 255 - data[p + 3];
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    } else if (mode === 'ao' || mode === 'albedo') {
      const v = data[p];
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    } else if (mode === 'rough') {
      const v = data[p + 1];
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    } else if (mode === 'height') {
      const v = data[p + 3];
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    } else {
      dst[p] = data[p];
      dst[p + 1] = data[p + 1];
      dst[p + 2] = data[p + 2];
      dst[p + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

function computeAoMetrics(tex, isContact) {
  const img = tex?.image;
  if (!img?.data) return { size: '—', kb: 0, min: '—', mean: '—', max: '—' };
  const n = img.width * img.height;
  let min = 255;
  let max = 0;
  let sum = 0;
  const chOffset = isContact ? 3 : 0;
  for (let i = 0; i < n; i++) {
    const raw = img.data[i * 4 + chOffset];
    const v = isContact ? 255 - raw : raw;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return {
    size: `${img.width}×${img.height}`,
    kb: Math.round((n * 4) / 1024),
    min: (min / 255).toFixed(2),
    mean: (sum / (n * 255)).toFixed(2),
    max: (max / 255).toFixed(2),
  };
}

function redrawAll() {
  if (!textures) return;
  for (const spec of SPECS) {
    drawCardCanvas(spec, textures[spec.ormhKey], spec.albedoKey ? textures[spec.albedoKey] : null, channel.value);
  }
}

watch(channel, () => redrawAll());

onMounted(async () => {
  const { buildTextures } = await import('../../../../src/graphics/textures.js');
  textures = buildTextures();
  cards.value = SPECS.map((spec) => ({
    ...spec,
    metrics: computeAoMetrics(textures[spec.ormhKey], Boolean(spec.isContact)),
  }));
  await nextTick();
  redrawAll();
});

onBeforeUnmount(() => {
  if (textures) {
    const disposed = new Set();
    for (const tex of Object.values(textures)) {
      if (tex?.dispose && !disposed.has(tex)) {
        disposed.add(tex);
        tex.dispose();
      }
    }
    textures = null;
  }
});
</script>

<template>
  <div class="ao-gallery-wrap">
    <div class="ao-gallery-bar">
      <span class="ao-bar-label">Canal inspecté :</span>
      <button
        v-for="ch in CHANNELS"
        :key="ch.id"
        class="ao-ch-btn"
        :class="{ active: channel === ch.id }"
        :title="ch.hint"
        @click="channel = ch.id"
      >
        {{ ch.label }}
      </button>
    </div>
    <div class="ao-gallery-hint">
      {{ CHANNELS.find((c) => c.id === channel)?.hint }} — générées en direct depuis
      <code>src/graphics/textures.js</code> + <code>src/graphics/aoTextures.js</code>
    </div>

    <div class="ao-grid">
      <div v-for="c in cards" :key="c.id" class="ao-card">
        <div class="ao-card-head">
          <strong>{{ c.title }}</strong>
          <span class="ao-size-pill">{{ c.metrics.size }} · {{ c.metrics.kb }} Ko</span>
        </div>
        <div class="ao-canvas-box">
          <canvas :ref="(el) => setCanvasRef(c.id, el)" class="ao-canvas"></canvas>
        </div>
        <div class="ao-card-foot">
          <div class="ao-usage">{{ c.usage }}</div>
          <div class="ao-metrics">
            AO min <b>{{ c.metrics.min }}</b> · moy <b>{{ c.metrics.mean }}</b> · max <b>{{ c.metrics.max }}</b>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.ao-gallery-wrap {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: #070d18;
  margin: 18px 0;
}
.ao-gallery-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  background: rgba(12, 20, 36, 0.96);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
}
.ao-bar-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #93c5fd;
  margin-right: 4px;
}
.ao-ch-btn {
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
.ao-ch-btn:hover {
  background: rgba(45, 72, 115, 0.9);
  border-color: #60a5fa;
}
.ao-ch-btn.active {
  background: #2563eb;
  color: #fff;
  border-color: #60a5fa;
}
.ao-gallery-hint {
  padding: 6px 14px;
  font-size: 12px;
  color: #94a3b8;
  background: rgba(9, 15, 28, 0.95);
  border-bottom: 1px solid rgba(120, 170, 255, 0.1);
}
.ao-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
  padding: 14px;
}
.ao-card {
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(120, 170, 255, 0.18);
  border-radius: 8px;
  background: rgba(12, 22, 40, 0.92);
  overflow: hidden;
}
.ao-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  font-size: 12px;
  color: #e2e8f0;
  border-bottom: 1px solid rgba(120, 170, 255, 0.12);
}
.ao-size-pill {
  font-family: var(--vp-font-family-mono);
  font-size: 10px;
  color: #7dd3fc;
  white-space: nowrap;
}
.ao-canvas-box {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px;
  background: #040811;
}
.ao-canvas {
  width: 100%;
  max-width: 192px;
  aspect-ratio: 1 / 1;
  border-radius: 4px;
  border: 1px solid rgba(148, 163, 184, 0.2);
  image-rendering: pixelated;
}
.ao-card-foot {
  padding: 8px 10px;
  border-top: 1px solid rgba(120, 170, 255, 0.12);
  font-size: 11px;
  color: #cbd5e1;
}
.ao-usage {
  color: #94a3b8;
  margin-bottom: 3px;
}
.ao-metrics {
  font-family: var(--vp-font-family-mono);
  color: #93c5fd;
}
.ao-metrics b {
  color: #38f8c4;
}
</style>
