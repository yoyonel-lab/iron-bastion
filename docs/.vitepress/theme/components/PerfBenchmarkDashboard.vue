<template>
  <div class="perf-dash-card" @dragover.prevent="dragOver = true" @dragleave="dragOver = false" @drop.prevent="onDropFile">
    <div class="dash-toolbar">
      <div class="toolbar-group">
        <span class="toolbar-label">Run actif :</span>
        <select v-model="selectedRunId" class="dash-select">
          <option v-for="r in allRuns" :key="r.runId" :value="r.runId">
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
      </div>
      <div class="toolbar-group">
        <span class="toolbar-label">Stage :</span>
        <select v-model="selectedStageFilter" class="dash-select">
          <option value="ALL">Moyenne tous stages</option>
          <option v-for="st in stageOptions" :key="st.id" :value="st.id">{{ st.label }}</option>
        </select>
        <label class="ctrl-btn upload-btn" :class="{ active: dragOver }">
          Importer profile.v1.json
          <input type="file" accept=".json,application/json" hidden @change="onFileInput" />
        </label>
      </div>
    </div>

    <div v-if="importError" class="dash-error">{{ importError }}</div>

    <div v-if="activeRun" class="dash-body">
      <div class="kpi-strip">
        <div class="kpi-chip">
          <span class="kpi-k">Appareil / SoC</span>
          <strong class="kpi-v">{{ activeRun.device?.marketName || activeRun.device?.model }} ({{ activeRun.device?.soc }})</strong>
        </div>
        <div class="kpi-chip">
          <span class="kpi-k">OS / Navigateur</span>
          <strong class="kpi-v">Android {{ activeRun.device?.androidRelease }} · {{ activeRun.browser?.package }}</strong>
        </div>
        <div class="kpi-chip">
          <span class="kpi-k">Git / Scénario</span>
          <strong class="kpi-v">{{ activeRun.git?.commit || '-' }} · {{ activeRun.scenario?.scenarioId }}</strong>
        </div>
        <div class="kpi-chip">
          <span class="kpi-k">Thermique CPU HAL</span>
          <strong class="kpi-v">
            {{ activeRun.hardwareSummary?.before?.halTempsC?.cpu ?? '-' }}°C →
            {{ activeRun.hardwareSummary?.after?.halTempsC?.cpu ?? '-' }}°C
            (St {{ activeRun.hardwareSummary?.after?.thermalStatus ?? '-' }})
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
              v-for="tick in [30, 60, 90, 120]"
              :key="'fps-g-' + tick"
              x1="56"
              :y1="fpsY(tick)"
              x2="940"
              :y2="fpsY(tick)"
              class="grid-line"
            />
            <text
              v-for="tick in [30, 60, 90, 120]"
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
                :height="Math.max(1, cpuY(item.cpuSimMs + item.cpuPrepMs) - cpuY(item.cpuSimMs + item.cpuPrepMs + item.cpuSubMs))"
                fill="#f472b6"
              />
              <text :x="117 + idx * 172" :y="Math.max(18, cpuY(item.cpuTotalMs) - 7)" class="bar-val" text-anchor="middle">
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
            <span class="trace-val">{{ tb.ms }} ms</span>
          </div>
        </div>
      </div>

      <div v-if="allRuns.length > 1" class="chart-box trend-box">
        <div class="chart-title">Tendance Historique Multi-Runs (Preset MOBILE — FPS Moyen)</div>
        <svg viewBox="0 0 960 220" class="chart-svg">
          <line x1="56" :y1="fpsY(120) * 0.68" x2="940" :y2="fpsY(120) * 0.68" class="ref-120" />
          <line x1="56" :y1="fpsY(60) * 0.68" x2="940" :y2="fpsY(60) * 0.68" class="ref-60" />
          <polyline :points="trendPoints" fill="none" stroke="#38bdf8" stroke-width="3" />
          <g v-for="(pt, idx) in trendNodes" :key="'tr-' + idx">
            <circle :cx="pt.x" :cy="pt.y" r="5" fill="#38bdf8" />
            <text :x="pt.x" :y="pt.y - 10" class="bar-val" text-anchor="middle">{{ pt.fps }}</text>
            <text :x="pt.x" y="205" class="axis-text" text-anchor="middle">{{ pt.label }}</text>
          </g>
        </svg>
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
              <th>Calls / Tris</th>
              <th>Aud Lat (B/O)</th>
              <th>Layouts</th>
              <th>Heap</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in filteredRows" :key="row.preset + '-' + row.stageId">
              <td><strong>{{ row.preset }}</strong></td>
              <td>{{ row.stageId }}</td>
              <td>{{ row.fpsAvg }} ({{ row.fps1Low }})</td>
              <td v-if="baselineRun" :class="deltaClass(rowDeltaFps(row))">{{ fmtDelta(rowDeltaFps(row)) }}</td>
              <td>{{ row.frameAvgMs }} / {{ row.frameP95Ms }} / {{ row.frameMaxMs }} ms</td>
              <td>{{ row.internalRes }}</td>
              <td>{{ row.cpuSimAvgMs }} / {{ row.cpuPrepAvgMs }} / {{ row.cpuSubAvgMs }} ms</td>
              <td>{{ row.callsAvg }} / {{ row.trisAvg }}</td>
              <td>{{ row.audioLatencyMs }} ms ({{ row.audioBaseLatencyMs }}/{{ row.audioOutputLatencyMs }})</td>
              <td>{{ row.blinkLayoutCount }}</td>
              <td>{{ row.jsHeapUsedMB }} MB</td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>

    <div v-else class="dash-empty">
      Aucun run archivé trouvé. Lancez <code>task perf:matrix</code> ou importez un fichier <code>profile.v1.json</code>.
    </div>
  </div>
</template>

<script setup>
import { computed, ref } from 'vue';
import initialHistory from '../../../data/benchmarks-history.json';

const importedRuns = ref([]);
const importError = ref('');
const dragOver = ref(false);

const allRuns = computed(() => {
  const base = Array.isArray(initialHistory?.runs) ? initialHistory.runs : [];
  const merged = [...importedRuns.value, ...base];
  const seen = new Set();
  return merged.filter((r) => {
    if (!r?.runId || seen.has(r.runId)) return false;
    seen.add(r.runId);
    return true;
  });
});

const selectedRunId = ref(allRuns.value[0]?.runId || '');
const baselineRunId = ref('');
const selectedStageFilter = ref('ALL');

const activeRun = computed(() => allRuns.value.find((r) => r.runId === selectedRunId.value) || allRuns.value[0] || null);
const baselineRun = computed(() =>
  baselineRunId.value ? allRuns.value.find((r) => r.runId === baselineRunId.value) || null : null
);

const stageOptions = computed(() => {
  const rows = activeRun.value?.flatRows || [];
  const map = new Map();
  for (const r of rows) {
    if (!map.has(r.stageId)) map.set(r.stageId, r.stageLabel || r.stageId);
  }
  return [...map.entries()].map(([id, label]) => ({ id, label }));
});

const stageFilterTitle = computed(() => {
  if (selectedStageFilter.value === 'ALL') return 'moyenne 4 stages';
  return selectedStageFilter.value;
});

const filteredRows = computed(() => {
  const rows = activeRun.value?.flatRows || [];
  if (selectedStageFilter.value === 'ALL') return rows;
  return rows.filter((r) => r.stageId === selectedStageFilter.value);
});

const presetSummaries = computed(() => {
  const rows = filteredRows.value;
  const order = ['MOBILE', 'PERFORMANCE', 'BALANCED', 'HIGH', 'ULTRA'];
  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.preset)) grouped.set(r.preset, []);
    grouped.get(r.preset).push(r);
  }
  const avg = (arr, k) => {
    const vals = arr.map((x) => x[k]).filter((v) => typeof v === 'number');
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : 0;
  };
  return [...grouped.entries()]
    .sort((a, b) => (order.indexOf(a[0]) === -1 ? 99 : order.indexOf(a[0])) - (order.indexOf(b[0]) === -1 ? 99 : order.indexOf(b[0])))
    .map(([preset, list]) => {
      const cpuSimMs = Number(avg(list, 'cpuSimAvgMs').toFixed(2));
      const cpuPrepMs = Number(avg(list, 'cpuPrepAvgMs').toFixed(2));
      const cpuSubMs = Number(avg(list, 'cpuSubAvgMs').toFixed(2));
      return {
        preset,
        fpsAvg: Number(avg(list, 'fpsAvg').toFixed(1)),
        fps1Low: Number(avg(list, 'fps1Low').toFixed(1)),
        cpuSimMs,
        cpuPrepMs,
        cpuSubMs,
        cpuTotalMs: cpuSimMs + cpuPrepMs + cpuSubMs,
        audLatMs: Number(avg(list, 'audioLatencyMs').toFixed(0)),
      };
    });
});

const traceBars = computed(() => {
  const b = activeRun.value?.finalTraceBucketsMs;
  if (!b) return [];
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
    const ms = Number((b[d.key] || 0).toFixed(2));
    return { ...d, ms, pct: Math.min(100, Math.round((ms / maxVal) * 100)) };
  });
});

const trendNodes = computed(() => {
  const ordered = [...allRuns.value].reverse();
  if (ordered.length <= 1) return [];
  return ordered.map((r, idx) => {
    const mob = (r.flatRows || []).filter((x) => x.preset === 'MOBILE');
    const fps = mob.length ? Number((mob.reduce((a, b) => a + b.fpsAvg, 0) / mob.length).toFixed(1)) : 0;
    const x = 80 + (idx * 820) / Math.max(1, ordered.length - 1);
    const y = Math.max(22, Math.min(180, 180 - (fps / 130) * 155));
    return { x, y, fps, label: r.git?.commit || r.timestampUtc.slice(5, 10) };
  });
});

const trendPoints = computed(() => trendNodes.value.map((p) => `${p.x},${p.y}`).join(' '));

function fpsY(v) {
  return Math.max(22, Math.min(272, 272 - (Math.min(130, v) / 130) * 250));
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
  const d = r.device?.model || 'Android';
  const dt = r.timestampUtc ? r.timestampUtc.slice(0, 16).replace('T', ' ') : '';
  return `${dt} · ${d} · git:${r.git?.commit || '-'} · ${r.scenario?.scenarioId || ''}`;
}

function rowDeltaFps(row) {
  if (!baselineRun.value) return null;
  const baseRow = (baselineRun.value.flatRows || []).find((x) => x.preset === row.preset && x.stageId === row.stageId);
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
  flex-wrap: wrap;
  justify-content: space-between;
  gap: 10px;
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
  max-width: 280px;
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
  font-size: 10px;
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
  font-size: 13px;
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
  grid-template-columns: 185px 1fr 75px;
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
