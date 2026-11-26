<script setup>
import { ref, computed, onMounted } from 'vue';

const constants = ref(null);

onMounted(async () => {
  const mod = await import('../../../data/st4d.constants.json');
  constants.value = mod.default || mod;
});

const props = defineProps({
  section: {
    type: String,
    required: true,
    validator: (v) => ['presets', 'pools', 'bgm', 'models'].includes(v),
  },
});

const PRESET_ORDER = ['MOBILE', 'PERFORMANCE', 'BALANCED', 'HIGH', 'ULTRA'];
const PRESET_HEADERS = {
  MOBILE: 'MOBILE (auto tactile)',
  PERFORMANCE: 'PERFORMANCE',
  BALANCED: 'BALANCED',
  HIGH: 'HIGH (défaut desktop)',
  ULTRA: 'ULTRA',
};

const presetRows = computed(() => {
  const p = constants.value?.presets || {};
  const row = (label, fn) => ({
    label,
    values: PRESET_ORDER.map((k) => (p[k] ? fn(p[k]) : '—')),
  });
  return [
    row('resScale (%)', (x) => String(x.resScale)),
    row('dprCap', (x) => `'${x.dprCap}'`),
    row('msaa', (x) => String(x.msaa)),
    row('pomMode (Relief 6+1)', (x) => String(x.pomMode)),
    row('staticShadowMode / str', (x) => `${x.staticShadowMode ?? '—'} / ${x.staticShadowStrength ?? '—'}`),
    row('bloomStr / bloomDiv', (x) => `${x.bloomStr} / ${x.bloomDiv}`),
    row('grain / ca', (x) => `${x.grain} / ${x.ca}`),
    row('ibl', (x) => String(x.ibl)),
    row('fpsFloor (scaler dynamique)', (x) => String(x.fpsFloor)),
    row('sfxReverbMix', (x) => String(x.sfxReverbMix)),
    row('audioMaxVoices', (x) => String(x.audioMaxVoices)),
  ];
});

const poolRows = computed(() => {
  const pools = constants.value?.pools || {};
  const enemyBreakdown = Object.entries(pools.enemies || {})
    .map(([k, v]) => `${v.capacity} ${k}`)
    .join(', ');
  const ringTotal = (pools.rings?.standard || 0) + (pools.rings?.upgrade || 0);
  const deb = pools.debris || {};
  return [
    {
      name: 'Projectiles (projectilePool)',
      capacity: String(pools.projectile?.capacity ?? '—'),
      detail: '5 THREE.InstancedMesh (single, hyper, homing, enemy, ricochet), upload addUpdateRange',
    },
    {
      name: 'Ennemis (enemyPools)',
      capacity: `${pools.enemyTotalCapacity ?? '—'} (${enemyBreakdown})`,
      detail: 'Géométries pré-fusionnées aPartId + swap matériau paresseux (+0 draw call intact) + freezeStaticMatrices',
    },
    {
      name: 'G-Rings (ringPools)',
      capacity: `${ringTotal} (${pools.rings?.standard ?? 0} standard, ${pools.rings?.upgrade ?? 0} upgrade)`,
      detail: 'Géométries/matériaux partagés (gRingShared) + freezeStaticMatrices',
    },
    {
      name: 'Fireballs (fireballPool)',
      capacity: `${pools.fireball?.capacity ?? '—'} (jusqu'à 7 puffs/slot)`,
      detail: '3 THREE.InstancedMesh (fbCore, fbShock, fbPuff)',
    },
    {
      name: 'Débris Unifiés (debrisPool)',
      capacity: `${deb.capacity ?? '—'} (cap actif : ${deb.activeCapMobile ?? '—'} mobile / ${deb.activeCapDesktop ?? '—'} desktop)`,
      detail: '1 matériau vertexColors partagé (0 draw call au repos) · pièces Arwing sanctuarisées',
    },
  ];
});

const bgmRows = computed(() => constants.value?.bgmScores || []);
const modelRows = computed(() => constants.value?.modelCatalog || []);
</script>

<template>
  <div v-if="constants" class="ref-specs-wrap">
    <div class="ref-specs-badge">
      <span>SSOT live · <code>docs/data/st4d.constants.json</code> (verrouillé CI)</span>
      <span v-if="props.section === 'models'">{{ modelRows.length }} modèles sondés</span>
    </div>

    <div v-if="props.section === 'presets'" class="ref-specs-scroll">
      <table class="ref-specs-table" data-section="presets">
        <thead>
          <tr>
            <th>Paramètre</th>
            <th v-for="k in PRESET_ORDER" :key="k"><code>{{ PRESET_HEADERS[k] }}</code></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in presetRows" :key="r.label">
            <td><code>{{ r.label }}</code></td>
            <td v-for="(val, idx) in r.values" :key="idx"><code>{{ val }}</code></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-else-if="props.section === 'pools'" class="ref-specs-scroll">
      <table class="ref-specs-table" data-section="pools">
        <thead>
          <tr>
            <th>Pool / Ressource</th>
            <th>Capacité</th>
            <th>Batching GPU / Source</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="r in poolRows" :key="r.name">
            <td><strong>{{ r.name }}</strong></td>
            <td><code>{{ r.capacity }}</code></td>
            <td>{{ r.detail }}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-else-if="props.section === 'bgm'" class="ref-specs-scroll">
      <table class="ref-specs-table" data-section="bgm">
        <thead>
          <tr>
            <th>Secteur / Phase</th>
            <th>Export JS</th>
            <th>BPM</th>
            <th>PPQ</th>
            <th>Pistes</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="s in bgmRows" :key="s.id">
            <td>{{ s.label }}</td>
            <td><code>{{ s.symbol }}</code></td>
            <td><code>{{ s.bpm }}</code></td>
            <td><code>{{ s.ppq }}</code></td>
            <td><code>{{ s.tracks }}</code></td>
            <td><code>{{ s.file }}</code></td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-else-if="props.section === 'models'" class="ref-specs-scroll">
      <table class="ref-specs-table" data-section="models">
        <thead>
          <tr>
            <th>Modèle</th>
            <th>Secteur</th>
            <th>Draw calls (intact)</th>
            <th>Meshes arbre</th>
            <th>Triangles</th>
            <th>Batching GPU</th>
            <th>Source &amp; notes</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="m in modelRows" :key="m.id">
            <td class="ref-name"><strong>{{ m.name }}</strong></td>
            <td class="ref-nowrap"><code>{{ m.sector }}</code></td>
            <td class="ref-nowrap"><code>{{ m.visibleMeshes }}</code></td>
            <td class="ref-nowrap"><code>{{ m.totalMeshes }}</code></td>
            <td class="ref-nowrap"><code>{{ m.triangles.toLocaleString('fr-FR') }}</code></td>
            <td class="ref-nowrap"><span class="ref-batch-pill">{{ m.batching }}</span></td>
            <td><code>{{ m.sourceFile }}</code> — {{ m.notes }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<style scoped>
.ref-specs-wrap {
  margin: 0.75rem 0 1.25rem;
}
.ref-specs-badge {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 0.75rem;
  font-size: 0.78rem;
  color: var(--vp-c-text-2);
  margin-bottom: 0.45rem;
}
.ref-specs-scroll {
  overflow-x: auto;
}
.ref-specs-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 0.86rem;
}
.ref-nowrap,
.ref-nowrap code {
  white-space: nowrap;
}
.ref-name {
  min-width: 9rem;
}
.ref-batch-pill {
  display: inline-block;
  padding: 0.1rem 0.45rem;
  border-radius: 999px;
  font-size: 0.76rem;
  background: var(--vp-c-bg-soft);
  border: 1px solid var(--vp-c-divider);
  white-space: nowrap;
}
</style>
