<script setup>
import { ref, onMounted, onBeforeUnmount, nextTick } from 'vue';

const CARDS = [
  {
    id: 'normal',
    title: 'oceanNormalMap (Sobel FBM)',
    source: 'oceanNormalMap',
    mode: 'rgb',
    usage: 'Normales bi-couches houle + clapot (ocean-ggx-v3)',
  },
  {
    id: 'foamR',
    title: 'oceanFoamMap · Canal R (Worley Lace)',
    source: 'oceanFoamMap',
    mode: 'ch0',
    usage: 'Dentelle cellulaire d’écume (sillages, colliers, anneaux)',
  },
  {
    id: 'foamG',
    title: 'oceanFoamMap · Canal G (Fine Froth)',
    source: 'oceanFoamMap',
    mode: 'ch1',
    usage: 'Écume fine haute fréquence & bordures de crêtes',
  },
  {
    id: 'foamB',
    title: 'oceanFoamMap · Canal B (Swell / Crest)',
    source: 'oceanFoamMap',
    mode: 'ch2',
    usage: 'Modulation houle & perturbation de bord de collier',
  },
  {
    id: 'foamA',
    title: 'oceanFoamMap · Canal A (Radial Spray)',
    source: 'oceanFoamMap',
    mode: 'ch3',
    usage: 'Enveloppe radiale brume / embruns billboards (96 slots)',
  },
  {
    id: 'foamRgb',
    title: 'oceanFoamMap · Pack RGBA Composite',
    source: 'oceanFoamMap',
    mode: 'rgb',
    usage: '1 seule DataTexture 256×256 RGBA8 (256 Ko) pour tous les VFX eau',
  },
];

const cards = ref([]);
const canvasMap = new Map();
let textures = null;

function setCanvasRef(id, el) {
  if (el) canvasMap.set(id, el);
  else canvasMap.delete(id);
}

function drawTextureCard(spec, tex) {
  const cv = canvasMap.get(spec.id);
  const img = tex?.image;
  if (!cv || !img?.width || !img?.height || !img?.data) return;
  const { width, height, data } = img;
  cv.width = width;
  cv.height = height;
  const ctx = cv.getContext('2d');
  if (!ctx) return;

  const out = ctx.createImageData(width, height);
  const dst = out.data;
  const n = width * height;
  for (let i = 0; i < n; i++) {
    const p = i * 4;
    if (spec.mode === 'rgb') {
      dst[p] = data[p];
      dst[p + 1] = data[p + 1];
      dst[p + 2] = data[p + 2];
      dst[p + 3] = 255;
    } else {
      const ch = Number(spec.mode.slice(2));
      const v = data[p + ch];
      dst[p] = v;
      dst[p + 1] = v;
      dst[p + 2] = v;
      dst[p + 3] = 255;
    }
  }
  ctx.putImageData(out, 0, 0);
}

function getTexInfo(tex) {
  const img = tex?.image;
  if (!img?.width) return { size: '—', kb: 0 };
  return { size: `${img.width}×${img.height}`, kb: Math.round((img.width * img.height * 4) / 1024) };
}

onMounted(async () => {
  const { buildTextures } = await import('../../../../src/graphics/textures.js');
  textures = buildTextures();
  cards.value = CARDS.map((c) => ({ ...c, info: getTexInfo(textures[c.source]) }));
  await nextTick();
  for (const c of CARDS) drawTextureCard(c, textures[c.source]);
});

onBeforeUnmount(() => {
  if (!textures) return;
  const disposed = new Set();
  for (const tex of Object.values(textures)) {
    if (tex?.dispose && !disposed.has(tex)) {
      disposed.add(tex);
      tex.dispose();
    }
  }
  textures = null;
});
</script>

<template>
  <div class="water-gallery-wrap">
    <div class="water-gallery-head">
      Cartes procédurales Eau générées en direct par <code>src/graphics/textures.js</code>
      (<code>buildOceanNormalMap</code> + <code>buildOceanFoamMap</code>)
    </div>
    <div class="water-grid">
      <div v-for="c in cards" :key="c.id" class="water-card">
        <div class="water-card-head">
          <strong>{{ c.title }}</strong>
          <span class="water-size-pill">{{ c.info.size }} · {{ c.info.kb }} Ko</span>
        </div>
        <div class="water-canvas-box">
          <canvas :ref="(el) => setCanvasRef(c.id, el)" class="water-canvas"></canvas>
        </div>
        <div class="water-card-foot">{{ c.usage }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.water-gallery-wrap {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: #070d18;
  margin: 18px 0;
}
.water-gallery-head {
  padding: 10px 14px;
  font-size: 12px;
  color: #93c5fd;
  background: rgba(12, 20, 36, 0.96);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
}
.water-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 14px;
  padding: 14px;
}
.water-card {
  display: flex;
  flex-direction: column;
  border: 1px solid rgba(56, 189, 248, 0.22);
  border-radius: 8px;
  background: rgba(10, 22, 38, 0.92);
  overflow: hidden;
}
.water-card-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
  padding: 8px 10px;
  font-size: 12px;
  color: #e2e8f0;
  border-bottom: 1px solid rgba(56, 189, 248, 0.14);
}
.water-size-pill {
  font-family: var(--vp-font-family-mono);
  font-size: 10px;
  color: #38bdf8;
  white-space: nowrap;
}
.water-canvas-box {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 10px;
  background: #040912;
}
.water-canvas {
  width: 100%;
  max-width: 192px;
  aspect-ratio: 1 / 1;
  border-radius: 4px;
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.water-card-foot {
  padding: 8px 10px;
  border-top: 1px solid rgba(56, 189, 248, 0.14);
  font-size: 11px;
  color: #94a3b8;
}
</style>
