<template>
  <div
    class="perf-dash-card"
    @dragover.prevent="dragOver = true"
    @dragleave="dragOver = false"
    @drop.prevent="onDropFile"
  >
    <div class="dash-toolbar">
      <div class="toolbar-group">
        <span class="toolbar-label">Plateforme :</span>
        <select v-model="selectedPlatform" class="dash-select">
          <option value="ALL">Toutes ({{ platformOptions.length }})</option>
          <option v-for="p in platformOptions" :key="p.id" :value="p.id">{{ p.label }} ({{ p.count }})</option>
        </select>
        <span class="toolbar-label">Scénario :</span>
        <select v-model="selectedScenario" class="dash-select">
          <option value="ALL">Tous scénarios</option>
          <option v-for="sc in scenarioOptions" :key="sc" :value="sc">{{ sc }}</option>
        </select>
        <span class="toolbar-label">Stage :</span>
        <select v-model="selectedStageFilter" class="dash-select">
          <option value="ALL">Moyenne tous stages</option>
          <option v-for="st in stageOptions" :key="st.id" :value="st.id">{{ st.label }}</option>
        </select>
      </div>
      <div class="toolbar-group">
        <span class="toolbar-label">Run actif :</span>
        <select v-model="selectedRunId" class="dash-select">
          <option v-for="r in filteredRuns" :key="r.runId" :value="r.runId">
            {{ formatRunOption(r) }}
          </option>
        </select>
        <span class="toolbar-label">Baseline A/B :</span>
        <select v-model="baselineRunId" class="dash-select">
          <option value="">Aucune</option>
          <option v-for="r in allRuns" :key="'b-' + r.runId" :value="r.runId">
            {{ formatRunOption(r) }}
          </option>
        </select>
        <label class="ctrl-btn upload-btn" :class="{ active: dragOver }">
          Importer profile.v1.json
          <input type="file" accept=".json,application/json" hidden @change="onFileInput" />
        </label>
      </div>
    </div>

    <div v-if="importError" class="dash-error">{{ importError }}</div>

    <div v-if="activeRun" class="dash-body">
      <!-- Multi-platform comparison matrix (auto-displayed when >= 2 platforms exist) -->
      <div v-if="platformSnapshots.length >= 2" class="chart-box">
        <div class="chart-title">
          Comparaison Multi-Plateformes (Dernier run par plateforme · {{ stageFilterTitle }})
        </div>
        <div class="table-wrap">
          <table class="perf-table">
            <thead>
              <tr>
                <th>Plateforme / GPU</th>
                <th>Commit</th>
                <th v-for="pr in PRESET_ORDER" :key="'mp-h-' + pr">{{ pr }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="snap in platformSnapshots" :key="snap.platformId">
                <td>
                  <strong>{{ snap.label }}</strong>
                  <div class="sub-meta gpu-trunc" :title="snap.glRenderer || snap.os">
                    {{ snap.glRenderer || snap.os }}
                  </div>
                </td>
                <td>
                  <code>{{ snap.commit }}</code>
                  <div class="sub-meta">{{ snap.date }}</div>
                </td>
                <td v-for="pr in PRESET_ORDER" :key="snap.platformId + '-' + pr">
                  <template v-if="snap.presets[pr]">
                    <strong>{{ snap.presets[pr].fpsAvg }}</strong>
                    <span class="sub-inline">({{ snap.presets[pr].fps1Low }})</span>
                    <div class="sub-meta">
                      {{ snap.presets[pr].frameAvgMs }}ms · {{ snap.presets[pr].callsAvg }}DC
                    </div>
                  </template>
                  <span v-else class="sub-meta">—</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Full Multi-Run, Multi-Preset, Multi-Metric Evolution Explorer -->
      <div v-if="evolutionRuns.length > 0" class="chart-box trend-box">
        <div class="evo-header">
          <div class="chart-title" style="margin-bottom: 0">
            Évolution Historique ({{ evolutionRuns.length }} runs · {{ activeMetricMeta.label }} ·
            {{ stageFilterTitle }})
          </div>
          <div class="evo-controls">
            <span class="toolbar-label">Métrique :</span>
            <select v-model="selectedEvolutionMetric" class="dash-select">
              <option v-for="m in EVOLUTION_METRICS" :key="m.id" :value="m.id">{{ m.label }}</option>
            </select>
          </div>
        </div>

        <div v-if="!activeMetricMeta.runLevel" class="preset-pills">
          <button
            v-for="pr in PRESET_ORDER"
            :key="'pill-' + pr"
            type="button"
            class="preset-pill"
            :class="{ active: enabledPresets[pr] }"
            :style="{ '--pill-color': PRESET_COLORS[pr] }"
            @click="togglePreset(pr)"
          >
            <i class="dot" :style="{ background: PRESET_COLORS[pr] }" />
            {{ pr }}
          </button>
          <button type="button" class="preset-pill util-pill" @click="setAllPresets(true)">Tous</button>
        </div>

        <div v-if="hoveredPoint" class="evo-tooltip-bar">
          <strong>{{ hoveredPoint.date }}</strong>
          <code>{{ hoveredPoint.commit }}</code>
          <span class="sub-inline">{{ hoveredPoint.platformLabel }}</span>
          <span class="tooltip-vals">
            <span v-for="sv in hoveredPoint.values" :key="sv.key" class="tooltip-chip">
              <i class="dot" :style="{ background: sv.color }" />{{ sv.key }}: <strong>{{ sv.val }}</strong>{{
                activeMetricMeta.unit
              }}
            </span>
          </span>
          <span class="sub-meta">(cliquer pour charger ce run)</span>
        </div>

        <svg viewBox="0 0 960 285" class="chart-svg evo-svg" @mouseleave="hoveredRunIdx = -1">
          <line
            v-for="tick in evolutionYTicks"
            :key="'evo-g-' + tick.val"
            x1="60"
            :y1="tick.y"
            x2="940"
            :y2="tick.y"
            class="grid-line"
          />
          <text
            v-for="tick in evolutionYTicks"
            :key="'evo-t-' + tick.val"
            x="52"
            :y="tick.y + 4"
            class="axis-text"
            text-anchor="end"
          >
            {{ tick.label }}
          </text>

          <line
            v-for="refL in evolutionRefLines"
            :key="'ref-' + refL.val"
            x1="60"
            :y1="refL.y"
            x2="940"
            :y2="refL.y"
            :class="refL.cls"
          />

          <line
            v-if="hoveredRunIdx >= 0 && evolutionXCoords[hoveredRunIdx] !== undefined"
            :x1="evolutionXCoords[hoveredRunIdx]"
            y1="20"
            :x2="evolutionXCoords[hoveredRunIdx]"
            y2="240"
            stroke="rgba(148, 163, 184, 0.35)"
            stroke-dasharray="3 3"
          />

          <g v-for="series in evolutionSeries" :key="'ser-' + series.key">
            <polyline
              v-for="(seg, si) in series.segments"
              :key="series.key + '-seg-' + si"
              :points="seg"
              fill="none"
              :stroke="series.color"
              stroke-width="2.4"
              stroke-linejoin="round"
            />
            <circle
              v-for="pt in series.points"
              :key="series.key + '-' + pt.runIdx"
              :cx="pt.x"
              :cy="pt.y"
              :r="pt.runId === activeRun.runId ? 5.5 : hoveredRunIdx === pt.runIdx ? 5 : 3.2"
              :fill="series.color"
              :stroke="pt.runId === activeRun.runId ? '#ffffff' : '#060b14'"
              stroke-width="1.4"
              class="evo-dot"
              @mouseenter="hoveredRunIdx = pt.runIdx"
              @click="selectRun(pt.runId)"
            />
          </g>

          <g v-for="xt in evolutionXTicks" :key="'xt-' + xt.idx">
            <line :x1="xt.x" y1="240" :x2="xt.x" y2="246" stroke="rgba(148,163,184,0.4)" />
            <text :x="xt.x" y="261" class="axis-text" text-anchor="middle">{{ xt.date }}</text>
            <text :x="xt.x" y="275" class="axis-text commit-lbl" text-anchor="middle">{{ xt.commit }}</text>
          </g>
        </svg>

        <div class="chart-legend">
          <span v-for="series in evolutionSeries" :key="'leg-' + series.key">
            <i class="dot" :style="{ background: series.color }" />{{ series.label }}
          </span>
          <span class="sub-meta" style="margin-left: auto">
            Point cerclé blanc = run actif · Cliquez un point pour inspecter son détail
          </span>
        </div>
      </div>

      <!-- Active Run KPI Strip -->
      <div class="kpi-strip">
        <div class="kpi-chip">
          <span class="kpi-k">Appareil / Plateforme</span>
          <strong class="kpi-v"
            >{{ activeRun.device?.marketName || activeRun.device?.model }} ({{ activeRun.device?.soc }})</strong
          >
        </div>
        <div class="kpi-chip">
          <span class="kpi-k">OS / GPU</span>
          <strong class="kpi-v">
            {{ formatOsLabel(activeRun) }} ·
            {{ activeRun.browser?.glRenderer || activeRun.browser?.package || '-' }}
          </strong>
        </div>
        <div class="kpi-chip">
          <span class="kpi-k">Git / Scénario</span>
          <strong class="kpi-v">{{ activeRun.git?.commit || '-' }} · {{ activeRun.scenario?.scenarioId }}</strong>
        </div>
        <div class="kpi-chip">
          <span class="kpi-k">Thermique CPU HAL</span>
          <strong class="kpi-v">
            {{ activeRun.hardwareSummary?.before?.halTempsC?.cpu ?? '-' }}°C →
            {{ activeRun.hardwareSummary?.after?.halTempsC?.cpu ?? '-' }}°C (St
            {{ activeRun.hardwareSummary?.after?.thermalStatus ?? '-' }})
          </strong>
        </div>
        <div class="kpi-chip">
          <span class="kpi-k">Mémoire PSS / Audio</span>
          <strong class="kpi-v">
            {{ fmtMb(activeRun.hardwareSummary?.before?.browserMem?.pssKB) }} →
            {{ fmtMb(activeRun.hardwareSummary?.after?.browserMem?.pssKB) }} MB ·
            {{ activeRun.hardwareSummary?.before?.audioDevices?.[0] || '-' }}
          </strong>
        </div>
      </div>

      <div class="charts-grid">
        <div class="chart-box">
          <div class="chart-title">FPS Moyen &amp; 1% Low par Preset ({{ stageFilterTitle }})</div>
          <svg viewBox="0 0 960 320" class="chart-svg">
            <line
              v-for="tick in barFpsTicks"
              :key="'fps-g-' + tick"
              x1="56"
              :y1="fpsY(tick)"
              x2="940"
              :y2="fpsY(tick)"
              class="grid-line"
            />
            <text
              v-for="tick in barFpsTicks"
              :key="'fps-t-' + tick"
              x="48"
              :y="fpsY(tick) + 4"
              class="axis-text"
              text-anchor="end"
            >
              {{ tick }}
            </text>
            <line x1="56" :y1="fpsY(60)" x2="940" :y2="fpsY(60)" class="ref-60" />
            <line x1="56" :y1="fpsY(120)" x2="940" :y2="fpsY(120)" class="ref-120" />
            <g v-for="(item, idx) in presetSummaries" :key="'fps-b-' + item.preset">
              <rect
                :x="90 + idx * 172"
                :y="fpsY(item.fpsAvg)"
                width="54"
                :height="Math.max(3, 272 - fpsY(item.fpsAvg))"
                rx="5"
                fill="#38bdf8"
              />
              <rect
                :x="150 + idx * 172"
                :y="fpsY(item.fps1Low)"
                width="54"
                :height="Math.max(3, 272 - fpsY(item.fps1Low))"
                rx="5"
                fill="#34d399"
              />
              <text :x="117 + idx * 172" :y="fpsY(item.fpsAvg) - 7" class="bar-val" text-anchor="middle">
                {{ item.fpsAvg }}
              </text>
              <text :x="177 + idx * 172" :y="fpsY(item.fps1Low) - 7" class="bar-val low" text-anchor="middle">
                {{ item.fps1Low }}
              </text>
              <text :x="147 + idx * 172" y="298" class="axis-text preset-lbl" text-anchor="middle">
                {{ item.preset }}
              </text>
            </g>
          </svg>
          <div class="chart-legend">
            <span><i class="dot" style="background: #38bdf8" />FPS Moyen</span>
            <span><i class="dot" style="background: #34d399" />1% Low FPS</span>
            <span><i class="dot" style="background: #f59e0b" />Cible 60 / 120 Hz</span>
          </div>
        </div>

        <div class="chart-box">
          <div class="chart-title">Coût CPU Loop (ms) &amp; Latence Audio (ms) par Preset</div>
          <svg viewBox="0 0 960 320" class="chart-svg">
            <line
              v-for="t in [0, 3, 6, 9, 12]"
              :key="'cpu-g-' + t"
              x1="56"
              :y1="cpuY(t)"
              x2="940"
              :y2="cpuY(t)"
              class="grid-line"
            />
            <text
              v-for="t in [0, 3, 6, 9, 12]"
              :key="'cpu-t-' + t"
              x="48"
              :y="cpuY(t) + 4"
              class="axis-text"
              text-anchor="end"
            >
              {{ t }}ms
            </text>
            <g v-for="(item, idx) in presetSummaries" :key="'cpu-b-' + item.preset">
              <rect
                :x="92 + idx * 172"
                :y="cpuY(item.cpuSimMs)"
                width="50"
                :height="Math.max(1, 272 - cpuY(item.cpuSimMs))"
                fill="#60a5fa"
              />
              <rect
                :x="92 + idx * 172"
                :y="cpuY(item.cpuSimMs + item.cpuPrepMs)"
                width="50"
                :height="Math.max(1, cpuY(item.cpuSimMs) - cpuY(item.cpuSimMs + item.cpuPrepMs))"
                fill="#a78bfa"
              />
              <rect
                :x="92 + idx * 172"
                :y="cpuY(item.cpuSimMs + item.cpuPrepMs + item.cpuSubMs)"
                width="50"
                :height="
                  Math.max(
                    1,
                    cpuY(item.cpuSimMs + item.cpuPrepMs) - cpuY(item.cpuSimMs + item.cpuPrepMs + item.cpuSubMs)
                  )
                "
                fill="#f472b6"
              />
              <text
                :x="117 + idx * 172"
                :y="Math.max(18, cpuY(item.cpuTotalMs) - 7)"
                class="bar-val"
                text-anchor="middle"
              >
                {{ item.cpuTotalMs.toFixed(1) }} ms
              </text>
              <rect
                :x="150 + idx * 172"
                :y="audY(item.audLatMs)"
                width="50"
                :height="Math.max(3, 272 - audY(item.audLatMs))"
                rx="4"
                fill="#fb923c"
              />
              <text
                :x="175 + idx * 172"
                :y="Math.max(18, audY(item.audLatMs) - 7)"
                class="bar-val aud"
                text-anchor="middle"
              >
                {{ Math.round(item.audLatMs) }} ms
              </text>
              <text :x="147 + idx * 172" y="298" class="axis-text preset-lbl" text-anchor="middle">
                {{ item.preset }}
              </text>
            </g>
          </svg>
          <div class="chart-legend">
            <span><i class="dot" style="background: #60a5fa" />Sim</span>
            <span><i class="dot" style="background: #a78bfa" />Prep</span>
            <span><i class="dot" style="background: #f472b6" />Submit</span>
            <span><i class="dot" style="background: #fb923c" />Audio Latence (ms, éch. 600ms)</span>
          </div>
        </div>
      </div>

      <div v-if="traceBars.length > 0" class="chart-box trace-box">
        <div class="chart-title">
          Trace Chrome Normalisée ({{ activeRun.finalTraceMeta?.durationMs || 2500 }} ms ·
          {{ activeRun.finalTraceMeta?.totalEvents || '-' }} events)
        </div>
        <div class="trace-bars">
          <div v-for="tb in traceBars" :key="tb.key" class="trace-row">
            <span class="trace-lbl">{{ tb.label }}</span>
            <div class="trace-track">
              <div class="trace-fill" :style="{ width: tb.pct + '%', background: tb.color }" />
            </div>
            <span class="trace-val">{{ tb.ms }} ms ({{ tb.perSec }} /s)</span>
          </div>
        </div>
      </div>

      <div class="table-wrap">
        <table class="perf-table">
          <thead>
            <tr>
              <th>Preset</th>
              <th>Stage</th>
              <th>FPS (1%L)</th>
              <th v-if="baselineRun">Δ FPS</th>
              <th>Frame avg/p95/max</th>
              <th>Res</th>
              <th>CPU S/P/Sub</th>
              <th v-if="hasGpuTimers">GPU Sc/Bl/Gr</th>
              <th>Calls / Tris</th>
              <th>Aud Lat (B/O)</th>
              <th>Layouts</th>
              <th>Heap</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in filteredRows" :key="row.preset + '-' + row.stageId">
              <td>
                <strong>{{ row.preset }}</strong>
              </td>
              <td>{{ row.stageId }}</td>
              <td>{{ row.fpsAvg }} ({{ row.fps1Low }})</td>
              <td v-if="baselineRun" :class="deltaClass(rowDeltaFps(row))">{{ fmtDelta(rowDeltaFps(row)) }}</td>
              <td>{{ row.frameAvgMs }} / {{ row.frameP95Ms }} / {{ row.frameMaxMs }} ms</td>
              <td>{{ row.internalRes }}</td>
              <td>{{ row.cpuSimAvgMs }} / {{ row.cpuPrepAvgMs }} / {{ row.cpuSubAvgMs }} ms</td>
              <td v-if="hasGpuTimers">
                {{ row.gpuSceneAvgMs ?? '-' }} / {{ row.gpuBloomAvgMs ?? '-' }} / {{ row.gpuGradeAvgMs ?? '-' }} ms
              </td>
              <td>{{ row.callsAvg }} / {{ row.trisAvg }}</td>
              <td>
                {{ row.audioLatencyMs ?? '-' }} ms ({{ row.audioBaseLatencyMs ?? '-' }}/{{
                  row.audioOutputLatencyMs ?? '-'
                }})
              </td>
              <td>{{ row.blinkLayoutCount ?? '-' }}</td>
              <td>{{ row.jsHeapUsedMB ?? '-' }} MB</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-else-if="loadingHistory" class="dash-empty">Chargement de l’historique binaire des benchmarks…</div>
    <div v-else class="dash-empty">
      Aucun run archivé trouvé. Lancez <code>task perf:matrix</code> ou <code>task perf:matrix:desktop</code>, ou
      importez un fichier <code>profile.v1.json</code>.
    </div>
  </div>
</template>

<script setup>
import { computed, onMounted, reactive, ref, watch } from 'vue';
import { withBase } from 'vitepress';
import { decompressBenchmarksHistoryBinary } from '../utils/benchmarksHistoryCodec.js';

const initialHistory = ref({ runs: [] });
const loadingHistory = ref(true);

const PRESET_ORDER = ['MOBILE', 'PERFORMANCE', 'BALANCED', 'HIGH', 'ULTRA'];
const PRESET_COLORS = {
  MOBILE: '#38bdf8',
  PERFORMANCE: '#34d399',
  BALANCED: '#facc15',
  HIGH: '#fb923c',
  ULTRA: '#f472b6',
};

const EVOLUTION_METRICS = [
  { id: 'fpsAvg', label: 'FPS Moyen (↑)', unit: ' FPS', runLevel: false, refLines: [60, 120] },
  { id: 'fps1Low', label: '1% Low FPS (↑)', unit: ' FPS', runLevel: false, refLines: [60, 120] },
  { id: 'frameAvgMs', label: 'Frame Time Moyen (ms ↓)', unit: ' ms', runLevel: false, refLines: [8.33, 16.67] },
  { id: 'cpuTotalMs', label: 'CPU Loop Sim+Prep+Sub (ms ↓)', unit: ' ms', runLevel: false },
  { id: 'cpuSimAvgMs', label: 'CPU Sim (ms ↓)', unit: ' ms', runLevel: false },
  { id: 'callsAvg', label: 'Draw Calls (↓)', unit: ' DC', runLevel: false },
  { id: 'trisK', label: 'Triangles (k ↓)', unit: 'k', runLevel: false },
  { id: 'audioLatencyMs', label: 'Audio Latence (ms ↓)', unit: ' ms', runLevel: false },
  { id: 'jsHeapUsedMB', label: 'JS Heap (MB ↓)', unit: ' MB', runLevel: false },
  { id: 'pssAfterMB', label: 'Mémoire PSS Navigateur (MB ↓)', unit: ' MB', runLevel: true, color: '#a78bfa' },
  { id: 'traceGpuPerSec', label: 'Trace GPU Total (ms/s ↓)', unit: ' ms/s', runLevel: true, color: '#38bdf8' },
  { id: 'traceWebglPerSec', label: 'Trace GPU WebGL (ms/s ↓)', unit: ' ms/s', runLevel: true, color: '#f472b6' },
];

const importedRuns = ref([]);
const importError = ref('');
const dragOver = ref(false);
const hoveredRunIdx = ref(-1);

const enabledPresets = reactive({
  MOBILE: true,
  PERFORMANCE: true,
  BALANCED: true,
  HIGH: true,
  ULTRA: true,
});

function getPlatformId(run) {
  const model = run?.device?.model || 'unknown';
  const soc = run?.device?.soc || '';
  return `${model}::${soc}`;
}

function getPlatformLabel(run) {
  const name = run?.device?.marketName || run?.device?.model || 'Plateforme';
  const soc = run?.device?.soc || '';
  if (!soc || name.includes(soc)) return name;
  return `${name} (${soc})`;
}

function formatOsLabel(run) {
  const rel = run?.device?.androidRelease;
  if (!rel) return run?.device?.manufacturer || '-';
  return run?.device?.sdkInt ? `Android ${rel}` : rel;
}

const allRuns = computed(() => {
  const base = Array.isArray(initialHistory.value?.runs) ? initialHistory.value.runs : [];
  const merged = [...importedRuns.value, ...base];
  const seen = new Set();
  return merged
    .filter((r) => {
      if (!r?.runId || seen.has(r.runId)) return false;
      seen.add(r.runId);
      return true;
    })
    .sort((a, b) => String(b.timestampUtc || '').localeCompare(String(a.timestampUtc || '')));
});

const platformOptions = computed(() => {
  const map = new Map();
  for (const r of allRuns.value) {
    const id = getPlatformId(r);
    const prev = map.get(id) || { id, label: getPlatformLabel(r), count: 0 };
    prev.count++;
    map.set(id, prev);
  }
  return [...map.values()];
});

const scenarioOptions = computed(() => {
  const set = new Set();
  for (const r of allRuns.value) {
    if (r.scenario?.scenarioId) set.add(r.scenario.scenarioId);
  }
  return [...set];
});

const selectedPlatform = ref('ALL');
const selectedScenario = ref('ALL');
const selectedStageFilter = ref('ALL');
const selectedEvolutionMetric = ref('fpsAvg');

onMounted(async () => {
  try {
    const url = withBase('/data/benchmarks-history.bin');
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await decompressBenchmarksHistoryBinary(await res.arrayBuffer());
    initialHistory.value = data || { runs: [] };
    const topPlatform = [...platformOptions.value].sort((a, b) => b.count - a.count)[0]?.id || 'ALL';
    selectedPlatform.value = topPlatform;
    selectedScenario.value = scenarioOptions.value.includes('iron-bastion-matrix-auto')
      ? 'iron-bastion-matrix-auto'
      : 'ALL';
    selectedRunId.value = filteredRuns.value[0]?.runId || allRuns.value[0]?.runId || '';
  } catch (err) {
    importError.value = `Chargement benchmarks-history.bin échoué : ${err?.message || err}`;
  } finally {
    loadingHistory.value = false;
  }
});

const filteredRuns = computed(() => {
  return allRuns.value.filter((r) => {
    if (selectedPlatform.value !== 'ALL' && getPlatformId(r) !== selectedPlatform.value) return false;
    if (selectedScenario.value !== 'ALL' && r.scenario?.scenarioId !== selectedScenario.value) return false;
    return true;
  });
});

const selectedRunId = ref(filteredRuns.value[0]?.runId || allRuns.value[0]?.runId || '');
const baselineRunId = ref('');

watch(filteredRuns, (list) => {
  if (list.length > 0 && !list.some((r) => r.runId === selectedRunId.value)) {
    selectedRunId.value = list[0].runId;
  }
});

const activeRun = computed(
  () =>
    filteredRuns.value.find((r) => r.runId === selectedRunId.value) ||
    filteredRuns.value[0] ||
    allRuns.value[0] ||
    null
);
const baselineRun = computed(() =>
  baselineRunId.value ? allRuns.value.find((r) => r.runId === baselineRunId.value) || null : null
);

const stageOptions = computed(() => {
  const map = new Map();
  for (const r of filteredRuns.value) {
    for (const row of r.flatRows || []) {
      if (!map.has(row.stageId)) map.set(row.stageId, row.stageLabel || row.stageId);
    }
  }
  return [...map.entries()].map(([id, label]) => ({ id, label }));
});

const activeStageCount = computed(() => {
  const set = new Set((activeRun.value?.flatRows || []).map((r) => r.stageId));
  return set.size || 6;
});

const stageFilterTitle = computed(() => {
  if (selectedStageFilter.value === 'ALL') return `moyenne ${activeStageCount.value} stages`;
  return selectedStageFilter.value;
});

const filteredRows = computed(() => {
  const rows = activeRun.value?.flatRows || [];
  if (selectedStageFilter.value === 'ALL') return rows;
  return rows.filter((r) => r.stageId === selectedStageFilter.value);
});

const hasGpuTimers = computed(() => filteredRows.value.some((r) => typeof r.gpuSceneAvgMs === 'number'));

function avgNum(arr) {
  const nums = arr.filter((v) => typeof v === 'number' && Number.isFinite(v));
  return nums.length ? nums.reduce((a, b) => a + b, 0) / nums.length : null;
}

function summarizeRowsForPreset(rows) {
  const fpsAvg = avgNum(rows.map((x) => x.fpsAvg));
  const fps1Low = avgNum(rows.map((x) => x.fps1Low));
  const frameAvgMs = avgNum(rows.map((x) => x.frameAvgMs));
  const callsAvg = avgNum(rows.map((x) => x.callsAvg));
  if (fpsAvg === null) return null;
  return {
    fpsAvg: Number(fpsAvg.toFixed(1)),
    fps1Low: fps1Low !== null ? Number(fps1Low.toFixed(1)) : 0,
    frameAvgMs: frameAvgMs !== null ? Number(frameAvgMs.toFixed(1)) : 0,
    callsAvg: callsAvg !== null ? Math.round(callsAvg) : 0,
  };
}

const platformSnapshots = computed(() => {
  const latestByPlatform = new Map();
  for (const r of allRuns.value) {
    if (selectedScenario.value !== 'ALL' && r.scenario?.scenarioId !== selectedScenario.value) continue;
    const pid = getPlatformId(r);
    if (!latestByPlatform.has(pid)) latestByPlatform.set(pid, r);
  }
  return [...latestByPlatform.entries()].map(([platformId, r]) => {
    const rows = (r.flatRows || []).filter(
      (x) => selectedStageFilter.value === 'ALL' || x.stageId === selectedStageFilter.value
    );
    const presets = {};
    for (const pr of PRESET_ORDER) {
      const sub = rows.filter((x) => x.preset === pr);
      if (sub.length) presets[pr] = summarizeRowsForPreset(sub);
    }
    return {
      platformId,
      label: getPlatformLabel(r),
      glRenderer: r.browser?.glRenderer || null,
      os: formatOsLabel(r),
      commit: r.git?.commit || '-',
      date: r.timestampUtc ? r.timestampUtc.slice(0, 16).replace('T', ' ') : '-',
      presets,
    };
  });
});

const presetSummaries = computed(() => {
  const rows = filteredRows.value;
  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.preset)) grouped.set(r.preset, []);
    grouped.get(r.preset).push(r);
  }
  const avgField = (arr, k) => avgNum(arr.map((x) => x[k])) ?? 0;
  return [...grouped.entries()]
    .sort(
      (a, b) =>
        (PRESET_ORDER.indexOf(a[0]) === -1 ? 99 : PRESET_ORDER.indexOf(a[0])) -
        (PRESET_ORDER.indexOf(b[0]) === -1 ? 99 : PRESET_ORDER.indexOf(b[0]))
    )
    .map(([preset, list]) => {
      const cpuSimMs = Number(avgField(list, 'cpuSimAvgMs').toFixed(2));
      const cpuPrepMs = Number(avgField(list, 'cpuPrepAvgMs').toFixed(2));
      const cpuSubMs = Number(avgField(list, 'cpuSubAvgMs').toFixed(2));
      return {
        preset,
        fpsAvg: Number(avgField(list, 'fpsAvg').toFixed(1)),
        fps1Low: Number(avgField(list, 'fps1Low').toFixed(1)),
        cpuSimMs,
        cpuPrepMs,
        cpuSubMs,
        cpuTotalMs: cpuSimMs + cpuPrepMs + cpuSubMs,
        audLatMs: Number(avgField(list, 'audioLatencyMs').toFixed(0)),
      };
    });
});

const traceBars = computed(() => {
  const b = activeRun.value?.finalTraceBucketsMs;
  if (!b) return [];
  const durSec = Math.max(0.1, (activeRun.value?.finalTraceMeta?.durationMs || 2500) / 1000);
  const defs = [
    { key: 'gpuSchedulerRunTaskMs', label: 'GPU Scheduler::RunTask', color: '#38bdf8' },
    { key: 'webaudioRenderMs', label: 'WebAudio Render', color: '#fb923c' },
    { key: 'gpuCommandBufferMs', label: 'GPU CommandBuffer::Flush', color: '#60a5fa' },
    { key: 'gpuWebGLMs', label: 'GPU WebGL Calls', color: '#818cf8' },
    { key: 'functionCallMs', label: 'JS FunctionCall', color: '#34d399' },
    { key: 'animationFrameMs', label: 'rAF Frame Callback', color: '#2dd4bf' },
    { key: 'gpuRasterMs', label: 'GPU RasterWorker', color: '#f472b6' },
  ];
  const maxVal = Math.max(1, ...defs.map((d) => b[d.key] || 0));
  return defs.map((d) => {
    const ms = Number((b[d.key] || 0).toFixed(1));
    const perSec = Number((ms / durSec).toFixed(1));
    return { ...d, ms, perSec, pct: Math.min(100, Math.round((ms / maxVal) * 100)) };
  });
});

const activeMetricMeta = computed(
  () => EVOLUTION_METRICS.find((m) => m.id === selectedEvolutionMetric.value) || EVOLUTION_METRICS[0]
);

const evolutionRuns = computed(() => [...filteredRuns.value].reverse());

function extractRowMetric(row, metricId) {
  if (metricId === 'cpuTotalMs') {
    const s = row.cpuSimAvgMs;
    const p = row.cpuPrepAvgMs;
    const u = row.cpuSubAvgMs;
    return typeof s === 'number' && typeof p === 'number' && typeof u === 'number' ? s + p + u : null;
  }
  if (metricId === 'trisK') {
    return typeof row.trisAvg === 'number' ? row.trisAvg / 1000 : null;
  }
  return typeof row[metricId] === 'number' ? row[metricId] : null;
}

function extractRunLevelMetric(run, metricId) {
  if (metricId === 'pssAfterMB') {
    const kb = run.hardwareSummary?.after?.browserMem?.pssKB;
    return typeof kb === 'number' ? Number((kb / 1024).toFixed(1)) : null;
  }
  const durSec = Math.max(0.1, (run.finalTraceMeta?.durationMs || 2500) / 1000);
  if (metricId === 'traceGpuPerSec') {
    const v = run.finalTraceBucketsMs?.gpuTotalMs;
    return typeof v === 'number' ? Number((v / durSec).toFixed(1)) : null;
  }
  if (metricId === 'traceWebglPerSec') {
    const v = run.finalTraceBucketsMs?.gpuWebGLMs;
    return typeof v === 'number' ? Number((v / durSec).toFixed(1)) : null;
  }
  return null;
}

const evolutionRawSeries = computed(() => {
  const meta = activeMetricMeta.value;
  const runs = evolutionRuns.value;
  if (meta.runLevel) {
    const values = runs.map((r) => extractRunLevelMetric(r, meta.id));
    return [{ key: meta.label, label: meta.label, color: meta.color || '#38bdf8', values }];
  }
  return PRESET_ORDER.filter((pr) => enabledPresets[pr]).map((pr) => {
    const values = runs.map((r) => {
      const rows = (r.flatRows || []).filter(
        (x) => x.preset === pr && (selectedStageFilter.value === 'ALL' || x.stageId === selectedStageFilter.value)
      );
      const val = avgNum(rows.map((x) => extractRowMetric(x, meta.id)));
      return val !== null ? Number(val.toFixed(1)) : null;
    });
    return { key: pr, label: pr, color: PRESET_COLORS[pr], values };
  });
});

const evolutionMaxY = computed(() => {
  const vals = evolutionRawSeries.value.flatMap((s) => s.values).filter((v) => typeof v === 'number');
  const rawMax = vals.length ? Math.max(...vals) : 100;
  const id = activeMetricMeta.value.id;
  if (id === 'fpsAvg' || id === 'fps1Low') return Math.max(130, Math.ceil(rawMax / 10) * 10);
  return Math.max(1, rawMax * 1.12);
});

function evoY(val) {
  const ratio = Math.min(1, Math.max(0, val / evolutionMaxY.value));
  return Number((240 - ratio * 218).toFixed(1));
}

const evolutionXCoords = computed(() => {
  const n = evolutionRuns.value.length;
  if (n <= 1) return [500];
  return evolutionRuns.value.map((_, i) => Number((72 + (i * 856) / (n - 1)).toFixed(1)));
});

const evolutionSeries = computed(() => {
  const runs = evolutionRuns.value;
  const xs = evolutionXCoords.value;
  return evolutionRawSeries.value
    .map((ser) => {
      const points = [];
      const segments = [];
      let curSeg = [];
      let curPid = null;
      for (let i = 0; i < runs.length; i++) {
        const v = ser.values[i];
        if (typeof v !== 'number') continue;
        const pid = getPlatformId(runs[i]);
        const pt = { x: xs[i], y: evoY(v), val: v, runIdx: i, runId: runs[i].runId };
        points.push(pt);
        if (curPid !== null && pid !== curPid) {
          if (curSeg.length > 1) segments.push(curSeg.join(' '));
          curSeg = [];
        }
        curPid = pid;
        curSeg.push(`${pt.x},${pt.y}`);
      }
      if (curSeg.length > 1) segments.push(curSeg.join(' '));
      return {
        key: ser.key,
        label: ser.label,
        color: ser.color,
        points,
        segments,
      };
    })
    .filter((s) => s.points.length > 0);
});

const evolutionYTicks = computed(() => {
  const max = evolutionMaxY.value;
  const id = activeMetricMeta.value.id;
  const steps =
    (id === 'fpsAvg' || id === 'fps1Low') && max <= 140
      ? [0, 30, 60, 90, 120]
      : [0, 0.25, 0.5, 0.75, 1].map((f) => max * f);
  return steps.map((v) => ({
    val: v,
    y: evoY(v),
    label: v >= 100 ? String(Math.round(v)) : Number(v.toFixed(1)),
  }));
});

const evolutionRefLines = computed(() => {
  const refs = activeMetricMeta.value.refLines || [];
  return refs
    .filter((v) => v <= evolutionMaxY.value)
    .map((v, i) => ({
      val: v,
      y: evoY(v),
      cls: i === 0 ? 'ref-60' : 'ref-120',
    }));
});

const evolutionXTicks = computed(() => {
  const runs = evolutionRuns.value;
  const xs = evolutionXCoords.value;
  if (!runs.length) return [];
  const step = Math.max(1, Math.ceil(runs.length / 9));
  const ticks = [];
  for (let i = 0; i < runs.length; i += step) {
    const r = runs[i];
    ticks.push({
      idx: i,
      x: xs[i],
      date: r.timestampUtc ? r.timestampUtc.slice(5, 10) : '',
      commit: r.git?.commit || '-',
    });
  }
  const last = runs.length - 1;
  if (ticks[ticks.length - 1]?.idx !== last) {
    if (ticks.length > 1 && last - ticks[ticks.length - 1].idx < Math.max(2, step * 0.6)) {
      ticks.pop();
    }
    const r = runs[last];
    ticks.push({
      idx: last,
      x: xs[last],
      date: r.timestampUtc ? r.timestampUtc.slice(5, 10) : '',
      commit: r.git?.commit || '-',
    });
  }
  return ticks;
});

const hoveredPoint = computed(() => {
  const idx = hoveredRunIdx.value;
  if (idx < 0 || idx >= evolutionRuns.value.length) return null;
  const r = evolutionRuns.value[idx];
  const values = [];
  for (const ser of evolutionRawSeries.value) {
    const v = ser.values[idx];
    if (typeof v === 'number') values.push({ key: ser.key, color: ser.color, val: v });
  }
  return {
    date: r.timestampUtc ? r.timestampUtc.slice(0, 16).replace('T', ' ') : '-',
    commit: r.git?.commit || '-',
    platformLabel: getPlatformLabel(r),
    values,
  };
});

function togglePreset(pr) {
  const activeCount = PRESET_ORDER.filter((p) => enabledPresets[p]).length;
  if (enabledPresets[pr] && activeCount <= 1) return;
  enabledPresets[pr] = !enabledPresets[pr];
}

function setAllPresets(val) {
  for (const pr of PRESET_ORDER) enabledPresets[pr] = val;
}

function selectRun(runId) {
  selectedRunId.value = runId;
}

const barFpsMax = computed(() => {
  const peak = Math.max(0, ...presetSummaries.value.map((p) => Math.max(p.fpsAvg, p.fps1Low)));
  return peak <= 130 ? 130 : Math.ceil(peak / 50) * 50;
});

const barFpsTicks = computed(() => {
  const max = barFpsMax.value;
  if (max <= 130) return [30, 60, 90, 120];
  return [0.25, 0.5, 0.75, 1].map((f) => Math.round(max * f));
});

function fpsY(v) {
  const max = barFpsMax.value;
  return Math.max(22, Math.min(272, 272 - (Math.min(max, v) / max) * 250));
}

function cpuY(v) {
  return Math.max(22, Math.min(272, 272 - (Math.min(14, v) / 14) * 250));
}

function audY(v) {
  return Math.max(22, Math.min(272, 272 - (Math.min(600, v) / 600) * 250));
}

function fmtMb(kb) {
  return typeof kb === 'number' ? Math.round(kb / 1024) : '-';
}

function formatRunOption(r) {
  const d = r.device?.model || 'Device';
  const dt = r.timestampUtc ? r.timestampUtc.slice(0, 16).replace('T', ' ') : '';
  return `${dt} · ${d} · git:${r.git?.commit || '-'} · ${r.scenario?.scenarioId || ''}`;
}

function rowDeltaFps(row) {
  if (!baselineRun.value) return null;
  const baseRow = (baselineRun.value.flatRows || []).find(
    (x) => x.preset === row.preset && x.stageId === row.stageId
  );
  if (!baseRow) return null;
  return Number((row.fpsAvg - baseRow.fpsAvg).toFixed(1));
}

function fmtDelta(v) {
  if (v === null || v === undefined) return '-';
  return `${v > 0 ? '+' : ''}${v}`;
}

function deltaClass(v) {
  if (v === null || v === undefined) return '';
  if (v > 0.5) return 'delta-pos';
  if (v < -0.5) return 'delta-neg';
  return '';
}

function ingestUploadedJson(text) {
  try {
    const data = JSON.parse(text);
    if (data.schemaVersion !== '1.0.0' || !data.runId || !Array.isArray(data.flatRows)) {
      importError.value = 'Format invalide : profile.v1.json (schemaVersion 1.0.0) requis.';
      return;
    }
    const normalized = {
      runId: data.runId,
      timestampUtc: data.timestampUtc,
      git: data.git,
      device: data.device,
      browser: {
        package: data.browser?.package ?? null,
        engineVersion: data.browser?.engineVersion ?? null,
        glRenderer: data.runs?.[0]?.envProbe?.glRenderer ?? null,
      },
      scenario: data.scenario,
      hardwareSummary: data.hardwareSummary,
      flatRows: data.flatRows,
      finalTraceBucketsMs: data.finalTrace?.bucketsMs ?? null,
      finalTraceMeta: data.finalTrace
        ? { durationMs: data.finalTrace.durationMs, totalEvents: data.finalTrace.totalEvents }
        : null,
    };
    importedRuns.value = [normalized, ...importedRuns.value.filter((x) => x.runId !== normalized.runId)];
    selectedRunId.value = normalized.runId;
    importError.value = '';
  } catch (err) {
    importError.value = `Erreur lecture JSON : ${err.message}`;
  }
}

function onFileInput(e) {
  const file = e.target?.files?.[0];
  if (!file) return;
  file.text().then(ingestUploadedJson);
}

function onDropFile(e) {
  dragOver.value = false;
  const file = e.dataTransfer?.files?.[0];
  if (!file) return;
  file.text().then(ingestUploadedJson);
}
</script>

<style scoped>
.perf-dash-card {
  border: 1px solid var(--vp-c-divider);
  border-radius: 12px;
  overflow: hidden;
  background: #060b14;
  margin: 18px 0;
  color: #e2e8f0;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35);
}
.dash-toolbar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px;
  background: rgba(12, 19, 34, 0.95);
  border-bottom: 1px solid rgba(120, 170, 255, 0.16);
}
.toolbar-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.toolbar-label {
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #93c5fd;
}
.dash-select {
  background: #0f172a;
  color: #e2e8f0;
  border: 1px solid rgba(120, 170, 255, 0.25);
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 12px;
  max-width: 290px;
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
}
.ctrl-btn.active,
.ctrl-btn:hover {
  background: #2563eb;
  border-color: #60a5fa;
  color: #fff;
}
.dash-body {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.dash-error {
  padding: 10px 14px;
  background: rgba(127, 29, 29, 0.5);
  color: #fecaca;
  font-size: 13px;
}
.evo-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 10px;
}
.evo-controls {
  display: flex;
  align-items: center;
  gap: 8px;
}
.preset-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 10px;
}
.preset-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  background: rgba(15, 23, 42, 0.8);
  color: #64748b;
  border: 1px solid rgba(148, 163, 184, 0.2);
  cursor: pointer;
  transition: all 0.15s ease;
}
.preset-pill.active {
  color: #f8fafc;
  border-color: var(--pill-color, #38bdf8);
  background: rgba(30, 41, 59, 0.95);
}
.preset-pill.util-pill {
  color: #93c5fd;
  border-color: rgba(120, 170, 255, 0.25);
}
.evo-tooltip-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 6px 10px;
  margin-bottom: 8px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.92);
  border: 1px solid rgba(56, 189, 248, 0.3);
  font-size: 12px;
}
.tooltip-vals {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}
.tooltip-chip {
  white-space: nowrap;
}
.evo-dot {
  cursor: pointer;
}
.commit-lbl {
  font-size: 10px;
  fill: #64748b;
}
.sub-meta {
  font-size: 11px;
  color: #94a3b8;
  font-weight: 400;
}
.gpu-trunc {
  max-width: 240px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.sub-inline {
  font-size: 11px;
  color: #94a3b8;
  margin-left: 3px;
}
.kpi-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(210px, 1fr));
  gap: 8px;
}
.kpi-chip {
  background: rgba(15, 23, 42, 0.85);
  border: 1px solid rgba(120, 170, 255, 0.14);
  border-radius: 8px;
  padding: 8px 10px;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.kpi-k {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #93c5fd;
}
.kpi-v {
  font-size: 12px;
  color: #f8fafc;
}
.charts-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 16px;
}
.chart-box {
  background: rgba(11, 18, 32, 0.9);
  border: 1px solid rgba(120, 170, 255, 0.14);
  border-radius: 8px;
  padding: 14px 16px;
}
.chart-title {
  font-size: 14px;
  font-weight: 700;
  color: #bfdbfe;
  margin-bottom: 10px;
}
.chart-svg {
  width: 100%;
  height: auto;
  display: block;
}
.grid-line {
  stroke: rgba(148, 163, 184, 0.15);
  stroke-width: 1;
}
.ref-60 {
  stroke: rgba(245, 158, 11, 0.55);
  stroke-dasharray: 4 3;
  stroke-width: 1;
}
.ref-120 {
  stroke: rgba(52, 211, 153, 0.45);
  stroke-dasharray: 4 3;
  stroke-width: 1;
}
.axis-text {
  fill: #94a3b8;
  font-size: 12px;
}
.preset-lbl {
  fill: #cbd5e1;
  font-size: 13px;
  font-weight: 700;
}
.bar-val {
  fill: #e0f2fe;
  font-size: 13px;
  font-weight: 700;
}
.bar-val.low {
  fill: #a7f3d0;
}
.bar-val.aud {
  fill: #fed7aa;
}
.chart-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
  font-size: 12px;
  color: #cbd5e1;
  margin-top: 10px;
}
.dot {
  display: inline-block;
  width: 9px;
  height: 9px;
  border-radius: 2px;
  margin-right: 5px;
}
.trace-bars {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.trace-row {
  display: grid;
  grid-template-columns: 185px 1fr 130px;
  align-items: center;
  gap: 10px;
  font-size: 12px;
}
.trace-lbl {
  color: #cbd5e1;
}
.trace-track {
  height: 10px;
  border-radius: 5px;
  background: rgba(30, 41, 59, 0.8);
  overflow: hidden;
}
.trace-fill {
  height: 100%;
  border-radius: 5px;
}
.trace-val {
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: #f8fafc;
}
.table-wrap {
  overflow-x: auto;
  border: 1px solid rgba(120, 170, 255, 0.16);
  border-radius: 8px;
  background: #0a1120;
}
.perf-dash-card code {
  color: #93c5fd;
  background: rgba(15, 23, 42, 0.72);
}
.perf-dash-card .perf-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  margin: 0;
  display: table;
}
.perf-dash-card .perf-table tr {
  background: transparent;
  border-top: none;
}
.perf-dash-card .perf-table tbody tr:nth-child(2n) {
  background: rgba(15, 23, 42, 0.65);
}
.perf-dash-card .perf-table th,
.perf-dash-card .perf-table td {
  padding: 7px 10px;
  border: none;
  border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  text-align: left;
  white-space: nowrap;
  color: #e2e8f0;
  background: transparent;
}
.perf-dash-card .perf-table th {
  color: #93c5fd;
  font-size: 11px;
  text-transform: uppercase;
  background: rgba(15, 23, 42, 0.95);
}
.delta-pos {
  color: #4ade80;
  font-weight: 700;
}
.delta-neg {
  color: #f87171;
  font-weight: 700;
}
.dash-empty {
  padding: 20px;
  font-size: 13px;
  color: #94a3b8;
}
</style>
