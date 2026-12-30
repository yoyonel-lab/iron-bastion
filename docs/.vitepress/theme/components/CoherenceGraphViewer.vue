<template>
  <div
    class="cg-shell"
    :class="{ 'is-dragover': dragOver }"
    @dragover.prevent="dragOver = true"
    @dragleave="dragOver = false"
    @drop.prevent="onDropFile"
  >
    <!-- Top Controls Toolbar -->
    <div class="cg-toolbar">
      <div class="cg-group">
        <span class="cg-lbl">Layout</span>
        <div class="cg-seg">
          <button
            type="button"
            class="cg-btn"
            :class="{ active: layoutMode === 'organic' }"
            data-cg-layout="organic"
            @click="setLayout('organic')"
          >
            Organique
          </button>
          <button
            type="button"
            class="cg-btn"
            :class="{ active: layoutMode === 'stratified' }"
            data-cg-layout="stratified"
            @click="setLayout('stratified')"
          >
            Stratifié 9 Couches
          </button>
        </div>
      </div>

      <div class="cg-group">
        <span class="cg-lbl">Lentille</span>
        <div class="cg-seg">
          <button
            type="button"
            class="cg-btn"
            :class="{ active: colorLens === 'layer' }"
            data-cg-lens="layer"
            @click="setLens('layer')"
          >
            Couches (9)
          </button>
          <button
            type="button"
            class="cg-btn"
            :class="{ active: colorLens === 'paradigm' }"
            data-cg-lens="paradigm"
            @click="setLens('paradigm')"
          >
            Micro-Paradigmes (9)
          </button>
        </div>
      </div>

      <div class="cg-group">
        <button
          type="button"
          class="cg-btn"
          :class="{ active: showActors }"
          data-cg-actor
          @click="toggleActors"
        >
          Acteur Maevyn
        </button>
        <button
          type="button"
          class="cg-btn"
          :class="{ active: showImplicit }"
          data-cg-implicit
          @click="toggleImplicit"
        >
          Implicites ({{ activeSnap?.summary?.implicitEdgeCount ?? 0 }})
        </button>
        <button
          type="button"
          class="cg-btn"
          :class="{ active: diffMode }"
          data-cg-diff
          @click="toggleDiffMode"
        >
          Mode Diff / Morphing
        </button>
        <label class="cg-btn cg-upload">
          Importer JSON
          <input type="file" accept=".json,application/json" hidden @change="onFileInput" />
        </label>
      </div>
    </div>

    <!-- Diff Controls Bar -->
    <div v-if="diffMode" class="cg-diffbar">
      <div class="cg-group">
        <span class="cg-lbl">Avant</span>
        <select v-model.number="beforeIdx" class="cg-select" @change="onSnapshotChange">
          <option v-for="(s, idx) in allSnapshotsMeta" :key="'b-' + idx" :value="idx">
            {{ s.tag }} ({{ s.commit }}) · C={{ s.c.toFixed(3) }}
          </option>
        </select>
        <span class="cg-arrow">→</span>
        <span class="cg-lbl">Après</span>
        <select v-model.number="activeIdx" class="cg-select" @change="onSnapshotChange">
          <option v-for="(s, idx) in allSnapshotsMeta" :key="'a-' + idx" :value="idx">
            {{ s.tag }} ({{ s.commit }}) · C={{ s.c.toFixed(3) }}
          </option>
        </select>
      </div>
      <div v-if="visualDiff" class="cg-diff-badges">
        <span class="cg-pill" :class="visualDiff.deltaCStruct >= 0 ? 'ok' : 'bad'">
          ΔC {{ visualDiff.deltaCStruct >= 0 ? '+' : '' }}{{ visualDiff.deltaCStruct.toFixed(4) }}
        </span>
        <span class="cg-pill" :class="visualDiff.deltaScc <= 0 ? 'ok' : 'bad'">
          ΔSCC {{ visualDiff.deltaScc >= 0 ? '+' : '' }}{{ visualDiff.deltaScc }}
        </span>
        <span class="cg-pill" :class="visualDiff.deltaViolations <= 0 ? 'ok' : 'bad'">
          ΔDAG {{ visualDiff.deltaViolations >= 0 ? '+' : '' }}{{ visualDiff.deltaViolations }}
        </span>
        <span class="cg-pill neutral">{{ visualDiff.edgeMoves.length }} mvts arêtes</span>
      </div>
    </div>

    <div v-if="errorMsg" class="cg-error">{{ errorMsg }}</div>

    <!-- KPI Strip -->
    <div v-if="activeSnap" class="cg-kpis">
      <div class="cg-kpi" :class="cStructTone">
        <div class="cg-kpi-val">{{ activeSnap.summary.cStruct.toFixed(4) }}</div>
        <div class="cg-kpi-lbl">C_struct (↑)</div>
      </div>
      <div class="cg-kpi" :class="activeSnap.summary.sccCount === 0 ? 'ok' : 'bad'">
        <div class="cg-kpi-val">{{ activeSnap.summary.sccCount }}</div>
        <div class="cg-kpi-lbl">Cycles SCC (↓)</div>
      </div>
      <div class="cg-kpi" :class="activeSnap.summary.violationCount === 0 ? 'ok' : 'bad'">
        <div class="cg-kpi-val">{{ activeSnap.summary.violationCount }}</div>
        <div class="cg-kpi-lbl">Fuites DAG (↓)</div>
      </div>
      <div class="cg-kpi" :class="activeSnap.summary.tangleCount > 55 ? 'warn' : 'neutral'">
        <div class="cg-kpi-val">{{ activeSnap.summary.tangleCount }}</div>
        <div class="cg-kpi-lbl">Hubs d_eff &gt; 7 (↓)</div>
      </div>
      <div class="cg-kpi neutral">
        <div class="cg-kpi-val">{{ activeSnap.summary.nodeCount }}</div>
        <div class="cg-kpi-lbl">Modules</div>
      </div>
      <div class="cg-kpi neutral">
        <div class="cg-kpi-val">{{ activeSnap.summary.edgeCount }}</div>
        <div class="cg-kpi-lbl">Arêtes ESM</div>
      </div>
      <div class="cg-kpi neutral">
        <div class="cg-kpi-val">{{ formatLoc(activeSnap.summary.totalLoc) }}</div>
        <div class="cg-kpi-lbl">LOC</div>
      </div>
    </div>

    <!-- Main Stage: Canvas + Side Inspector -->
    <div class="cg-stage">
      <div ref="canvasWrapRef" class="cg-canvas-wrap">
        <canvas
          ref="canvasRef"
          class="cg-canvas"
          :class="{ 'is-dragging': draggingNodeId !== null }"
          @pointerdown="onPointerDown"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
          @pointerleave="onPointerLeave"
        />
        <div v-if="loading" class="cg-overlay">Chargement coherence-history.bin (IBCG v1)...</div>
        <div v-if="hoveredNode && !loading && !draggingNodeId" class="cg-tooltip" :style="tooltipStyle">
          <div class="cg-tt-id">{{ hoveredNode.id }}</div>
          <div class="cg-tt-meta">
            {{ hoveredNode.layer }} · {{ hoveredNode.paradigm }} · {{ hoveredNode.loc }} LOC · d_eff={{
              hoveredNode.effectiveDeg
            }}
          </div>
        </div>
        <!-- Compact Legend Footer (below canvas, zero overlap with nodes or 'app' label) -->
        <div class="cg-legend">
          <template v-if="diffMode">
            <span class="cg-leg"><i style="background: #22c55e" />-pruned</span>
            <span class="cg-leg"><i style="background: #38bdf8" />+dag-ok</span>
            <span class="cg-leg"><i style="background: #a78bfa" />+cross-paradigm</span>
            <span class="cg-leg"><i style="background: #f59e0b" />+violation</span>
            <span class="cg-leg"><i style="background: #ff4d6d" />+cycle</span>
          </template>
          <template v-else>
            <span class="cg-leg"><i style="background: #ff4d6d" />Cycle SCC</span>
            <span class="cg-leg"><i style="background: #f59e0b" />Fuite DAG</span>
            <span class="cg-leg"><i style="background: #f97316" />Hub d_eff &gt; 7</span>
            <span v-if="showImplicit" class="cg-leg"><i style="background: #c084fc" />Implicite</span>
            <span v-if="showActors" class="cg-leg"><i style="background: #38bdf8" />Acteur Maevyn (1/(dwell+travel))</span>
          </template>
        </div>
      </div>

      <!-- Node Inspector + 6 Axes -->
      <aside class="cg-inspector">
        <template v-if="selectedNode">
          <div class="cg-insp-head">
            <span class="cg-insp-title">{{ shortName(selectedNode.id) }}</span>
            <button type="button" class="cg-close" @click="selectedNodeId = null">×</button>
          </div>
          <div class="cg-insp-path">{{ selectedNode.id }}</div>
          <div class="cg-insp-grid">
            <div>
              <span>Couche</span><strong>{{ selectedNode.layer }}</strong>
            </div>
            <div>
              <span>Paradigme</span><strong>{{ selectedNode.paradigm }}</strong>
            </div>
            <div>
              <span>LOC</span><strong>{{ selectedNode.loc }}</strong>
            </div>
            <div>
              <span>d_eff (in/out)</span>
              <strong :class="{ 'txt-warn': selectedNode.effectiveDeg > 7 }">
                {{ selectedNode.effectiveDeg }} ({{ selectedNode.inDeg }}/{{ selectedNode.outDeg }})
              </strong>
            </div>
          </div>

          <div class="cg-insp-sec">
            <div class="cg-insp-sub">Imports ({{ selectedRelations.outs.length }})</div>
            <ul class="cg-insp-list">
              <li v-for="id in selectedRelations.outs.slice(0, 8)" :key="'o-' + id" @click="selectedNodeId = id">
                {{ id }}
              </li>
              <li v-if="selectedRelations.outs.length === 0" class="muted">Aucun</li>
            </ul>
          </div>

          <div class="cg-insp-sec">
            <div class="cg-insp-sub">Importé par ({{ selectedRelations.ins.length }})</div>
            <ul class="cg-insp-list">
              <li v-for="id in selectedRelations.ins.slice(0, 8)" :key="'i-' + id" @click="selectedNodeId = id">
                {{ id }}
              </li>
              <li v-if="selectedRelations.ins.length === 0" class="muted">Aucun</li>
            </ul>
          </div>

          <div v-if="selectedRelations.implicits.length > 0" class="cg-insp-sec">
            <div class="cg-insp-sub">Contrats implicites ({{ selectedRelations.implicits.length }})</div>
            <ul class="cg-insp-list">
              <li v-for="(imp, k) in selectedRelations.implicits.slice(0, 6)" :key="'imp-' + k">
                <code>{{ imp.channel }}</code> ↔ {{ shortName(imp.peer) }} ({{ imp.count }})
              </li>
            </ul>
          </div>
        </template>

        <template v-else-if="activeSnap">
          <div class="cg-insp-head">
            <span class="cg-insp-title">6 Axes Anti-Goodhart</span>
            <span class="cg-tag-pill">{{ activeSnap.tag }}</span>
          </div>
          <div class="cg-axes">
            <div v-for="ax in axesRows" :key="ax.key" class="cg-axis-row">
              <div class="cg-axis-top">
                <span>{{ ax.label }}</span>
                <strong>{{ ax.val.toFixed(3) }}</strong>
              </div>
              <div class="cg-axis-track">
                <div class="cg-axis-fill" :style="{ width: Math.round(ax.val * 100) + '%', background: ax.color }" />
              </div>
            </div>
          </div>

          <div class="cg-insp-sec">
            <div class="cg-insp-sub">Légende {{ colorLens === 'layer' ? 'Couches (9)' : 'Micro-Paradigmes (9)' }}</div>
            <div class="cg-palette">
              <span v-for="item in activePalette" :key="item.name" class="cg-swatch">
                <i :style="{ background: item.color }" />{{ item.name }}
              </span>
            </div>
          </div>
          <p class="cg-hint">
            Cliquez sur un nœud pour l'inspecter, ou <strong>glissez-le</strong> en mode Organique pour tirer sur ses ressorts.
          </p>
        </template>
      </aside>
    </div>

    <!-- Timeline + C_struct Sparkline -->
    <div v-if="allSnapshotsMeta.length > 0" class="cg-timeline">
      <div class="cg-tl-head">
        <button type="button" class="cg-btn cg-play" @click="togglePlay">
          {{ playing ? '⏸ Pause' : '▶ Lecture' }}
        </button>
        <span class="cg-tl-tag">
          <strong>{{ activeSnap?.tag }}</strong>
          <small v-if="activeSnap?.commit">({{ activeSnap.commit }} · {{ activeSnap.date }})</small>
        </span>
        <input
          v-model.number="activeIdx"
          type="range"
          class="cg-slider"
          :min="0"
          :max="Math.max(0, allSnapshotsMeta.length - 1)"
          @input="onSliderInput"
        />
        <span class="cg-tl-count">{{ activeIdx + 1 }} / {{ allSnapshotsMeta.length }}</span>
        <button
          type="button"
          class="cg-btn cg-scale-btn"
          :class="{ active: sparkAutoZoom }"
          data-cg-spark-zoom
          @click="sparkAutoZoom = !sparkAutoZoom"
        >
          {{ sparkAutoZoom ? 'Zoom auto' : 'Échelle [-1, +1]' }}
        </button>
      </div>

      <svg class="cg-spark" viewBox="0 0 640 86" preserveAspectRatio="none" aria-label="Courbe C_struct historique">
        <!-- Sweet Spot band [+0.60, +0.80] when inside visible Y range -->
        <template v-if="sparkRange.max >= 0.6 && sparkRange.min <= 0.8">
          <rect
            x="34"
            :y="sparkY(Math.min(0.8, sparkRange.max))"
            width="596"
            :height="Math.max(2, sparkY(Math.max(0.6, sparkRange.min)) - sparkY(Math.min(0.8, sparkRange.max)))"
            fill="rgba(34, 197, 94, 0.14)"
          />
          <line
            v-if="0.6 >= sparkRange.min && 0.6 <= sparkRange.max"
            x1="34"
            :y1="sparkY(0.6)"
            x2="630"
            :y2="sparkY(0.6)"
            stroke="#22c55e"
            stroke-dasharray="3 3"
            stroke-opacity="0.55"
          />
          <line
            v-if="0.8 >= sparkRange.min && 0.8 <= sparkRange.max"
            x1="34"
            :y1="sparkY(0.8)"
            x2="630"
            :y2="sparkY(0.8)"
            stroke="#22c55e"
            stroke-dasharray="3 3"
            stroke-opacity="0.55"
          />
          <text x="536" :y="sparkY(Math.min(0.72, sparkRange.max - 0.04))" fill="#4ade80" font-size="8" font-weight="600">
            Sweet Spot
          </text>
        </template>
        <line
          v-if="sparkRange.min <= 0 && sparkRange.max >= 0"
          x1="34"
          :y1="sparkY(0)"
          x2="630"
          :y2="sparkY(0)"
          stroke="#475569"
          stroke-opacity="0.45"
        />
        <text x="4" :y="sparkY(sparkRange.max) + 6" fill="#94a3b8" font-size="8">{{ sparkRange.max.toFixed(2) }}</text>
        <text x="4" :y="sparkY(sparkRange.mid) + 3" fill="#64748b" font-size="8">{{ sparkRange.mid.toFixed(2) }}</text>
        <text x="4" :y="sparkY(sparkRange.min) - 1" fill="#94a3b8" font-size="8">{{ sparkRange.min.toFixed(2) }}</text>
        <polyline
          v-if="sparkPoints"
          :points="sparkPoints"
          fill="none"
          stroke="#38bdf8"
          stroke-width="1.9"
          stroke-linejoin="round"
        />
        <circle
          v-if="activeSparkPoint"
          :cx="activeSparkPoint.x"
          :cy="activeSparkPoint.y"
          r="4"
          fill="#f8fafc"
          stroke="#38bdf8"
          stroke-width="2"
        />
      </svg>
    </div>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue';
import { withBase } from 'vitepress';
import { decompressCoherenceHistoryBinary, expandCoherenceSnapshot } from '../utils/coherenceHistoryCodec.js';
import {
  LAYERS,
  LAYER_HUES,
  PARADIGMS,
  PARADIGM_HUES,
  computeStratifiedLayout,
  computeVisualDiff,
  createMaevynActors,
  createSpringSim,
  hsl,
  nodeHue,
  normalizeImportedSnapshot,
} from '../utils/coherenceGraphLayout.js';

const historyData = shallowRef(null);
const importedSnapshots = shallowRef([]);
const loading = ref(true);
const errorMsg = ref('');
const dragOver = ref(false);

const layoutMode = ref('organic');
const colorLens = ref('layer');
const showImplicit = ref(false);
const showActors = ref(true);
const diffMode = ref(false);
const sparkAutoZoom = ref(true);

const activeIdx = ref(0);
const beforeIdx = ref(0);
const selectedNodeId = ref(null);
const hoveredNode = ref(null);
const draggingNodeId = ref(null);
const tooltipPos = ref({ x: 0, y: 0 });
const playing = ref(false);

const canvasRef = ref(null);
const canvasWrapRef = ref(null);

let canvasW = 820;
let canvasH = 520;
const springEngine = createSpringSim(canvasW, canvasH);
const actorEngine = createMaevynActors(2);

let currentPositions = new Map();
let targetPositions = new Map();
let prevPositions = new Map();
let currentBands = [];
let morphProgress = 1;
let rafId = 0;
let playTimer = 0;
let resizeObserver = null;

// Active undirected adjacency + node map for actors
let cachedAdj = new Map();
let cachedNodeMap = new Map();

// ~700ms impact wave state on snapshot change
let pulseStartMs = 0;
const PULSE_DURATION_MS = 720;
let pulseEvents = { addedIds: new Set(), locShockIds: new Set(), addedEdges: [], removedEdges: [] };

// Pointer drag tracking
let pointerDownPos = null;
let didDragMove = false;

const allSnapshotsMeta = computed(() => {
  const base = (historyData.value?.snapshots || []).map((s, idx) => ({
    idx,
    tag: s.tag,
    commit: s.commit,
    date: s.date,
    c: s.s.c,
    imported: false,
  }));
  const extra = importedSnapshots.value.map((s, i) => ({
    idx: base.length + i,
    tag: s.tag,
    commit: s.commit,
    date: s.date,
    c: s.summary.cStruct,
    imported: true,
  }));
  return [...base, ...extra];
});

function getExpandedSnapshot(idx) {
  const baseCount = historyData.value?.snapshots?.length || 0;
  if (idx < baseCount) return expandCoherenceSnapshot(historyData.value, idx);
  return importedSnapshots.value[idx - baseCount] || null;
}

const activeSnap = computed(() => {
  if (allSnapshotsMeta.value.length === 0) return null;
  return getExpandedSnapshot(activeIdx.value);
});

const beforeSnap = computed(() => {
  if (!diffMode.value || allSnapshotsMeta.value.length === 0) return null;
  return getExpandedSnapshot(beforeIdx.value);
});

const visualDiff = computed(() => {
  if (!diffMode.value || !beforeSnap.value || !activeSnap.value) return null;
  return computeVisualDiff(beforeSnap.value, activeSnap.value);
});

const cStructTone = computed(() => {
  const c = activeSnap.value?.summary?.cStruct ?? 0;
  if (c >= 0.6 && c <= 0.85) return 'ok';
  if (c >= 0.25) return 'warn';
  return 'bad';
});

const axesRows = computed(() => {
  const ax = activeSnap.value?.summary?.axes;
  if (!ax) return [];
  return [
    { key: 'S_tangle', label: 'S_tangle (deg ≤ 7)', val: ax.S_tangle, color: '#38bdf8' },
    { key: 'S_walk', label: 'S_walk (marches)', val: ax.S_walk, color: '#818cf8' },
    { key: 'S_acyclic', label: 'S_acyclic (DAG)', val: ax.S_acyclic, color: '#22c55e' },
    { key: 'S_mass', label: 'S_mass (anti-God)', val: ax.S_mass, color: '#f59e0b' },
    { key: 'S_boundary', label: 'S_boundary (imp.)', val: ax.S_boundary, color: '#c084fc' },
    { key: 'S_cohesion', label: 'S_cohesion (intra)', val: ax.S_cohesion, color: '#2dd4bf' },
  ];
});

const activePalette = computed(() => {
  if (colorLens.value === 'paradigm') {
    return PARADIGMS.map((name) => ({ name, color: hsl(PARADIGM_HUES[name]) }));
  }
  return LAYERS.map((name) => ({ name, color: hsl(LAYER_HUES[name]) }));
});

const selectedNode = computed(() => {
  if (!selectedNodeId.value || !activeSnap.value) return null;
  return activeSnap.value.nodes.find((n) => n.id === selectedNodeId.value) || null;
});

const selectedRelations = computed(() => {
  const id = selectedNodeId.value;
  const snap = activeSnap.value;
  if (!id || !snap) return { outs: [], ins: [], implicits: [] };
  const outs = snap.edges
    .filter((e) => e.from === id)
    .map((e) => e.to)
    .sort();
  const ins = snap.edges
    .filter((e) => e.to === id)
    .map((e) => e.from)
    .sort();
  const implicits = snap.implicitEdges
    .filter((ie) => ie.from === id || ie.to === id)
    .map((ie) => ({ channel: ie.channel, peer: ie.from === id ? ie.to : ie.from, count: ie.count }));
  return { outs, ins, implicits };
});

const tooltipStyle = computed(() => ({
  left: `${Math.min(Math.max(8, tooltipPos.value.x + 12), Math.max(8, canvasW - 240))}px`,
  top: `${Math.max(8, tooltipPos.value.y - 44)}px`,
}));

const sparkRange = computed(() => {
  if (!sparkAutoZoom.value) return { min: -1, max: 1, mid: 0 };
  const vals = allSnapshotsMeta.value.map((s) => s.c);
  if (vals.length === 0) return { min: -0.2, max: 0.85, mid: 0.32 };
  const rawMin = Math.min(...vals);
  const rawMax = Math.max(...vals);
  const pad = Math.max(0.05, (rawMax - rawMin) * 0.16);
  const min = Math.max(-1, rawMin - pad);
  const max = Math.min(1, rawMax + pad);
  return { min, max, mid: (min + max) / 2 };
});

function sparkY(val) {
  const { min, max } = sparkRange.value;
  const span = Math.max(0.05, max - min);
  const clamped = Math.max(min, Math.min(max, val));
  return Number((78 - ((clamped - min) / span) * 70).toFixed(1));
}

const sparkCoords = computed(() => {
  const list = allSnapshotsMeta.value;
  if (list.length === 0) return [];
  const stepX = list.length > 1 ? 596 / (list.length - 1) : 0;
  return list.map((s, i) => ({ x: Number((34 + i * stepX).toFixed(1)), y: sparkY(s.c) }));
});

const sparkPoints = computed(() => sparkCoords.value.map((p) => `${p.x},${p.y}`).join(' '));
const activeSparkPoint = computed(() => sparkCoords.value[activeIdx.value] || null);

function formatLoc(n) {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function shortName(id) {
  const parts = String(id).split('/');
  return parts[parts.length - 1] || id;
}

function rebuildGraphIndex(snap) {
  cachedNodeMap = new Map(snap.nodes.map((n) => [n.id, n]));
  cachedAdj = new Map(snap.nodes.map((n) => [n.id, []]));
  for (const e of snap.edges) {
    cachedAdj.get(e.from)?.push(e.to);
    cachedAdj.get(e.to)?.push(e.from);
  }
}

function syncActiveGraph({ initialSettle = false } = {}) {
  const snap = activeSnap.value;
  if (!snap) return;
  rebuildGraphIndex(snap);

  if (layoutMode.value === 'organic') {
    currentBands = [];
    springEngine.resize(canvasW, canvasH);
    const events = springEngine.syncGraph(snap.nodes, snap.edges, { settleSteps: initialSettle ? 75 : 0 });
    springEngine.toPositionMap(currentPositions);
    if (!initialSettle) {
      pulseEvents = events;
      pulseStartMs = performance.now();
    }
    ensureLoop();
  } else {
    const res = computeStratifiedLayout(snap.nodes, canvasW, canvasH);
    currentBands = res.bands;
    prevPositions = new Map(currentPositions.size > 0 ? currentPositions : res.positions);
    targetPositions = res.positions;
    morphProgress = 0;
    ensureLoop();
  }
}

function ensureLoop() {
  if (rafId) return;
  const tick = (now) => {
    rafId = 0;
    const snap = activeSnap.value;
    if (!snap) return;

    let keepRunning = false;
    if (layoutMode.value === 'organic') {
      springEngine.step(1);
      springEngine.toPositionMap(currentPositions);
      keepRunning = true;
    } else if (morphProgress < 1) {
      morphProgress = Math.min(1, morphProgress + 0.14);
      const t = 1 - (1 - morphProgress) ** 3;
      const next = new Map();
      for (const [id, dst] of targetPositions.entries()) {
        const src = prevPositions.get(id) || dst;
        next.set(id, {
          x: src.x + (dst.x - src.x) * t,
          y: src.y + (dst.y - src.y) * t,
          r: src.r + (dst.r - src.r) * t,
        });
      }
      currentPositions = next;
      keepRunning = true;
    }

    if (showActors.value && !diffMode.value) {
      actorEngine.advance(snap, cachedAdj, cachedNodeMap, currentPositions);
      keepRunning = true;
    }

    if (pulseStartMs > 0 && now - pulseStartMs < PULSE_DURATION_MS) {
      keepRunning = true;
    }

    drawCanvas(now);
    if (keepRunning) rafId = requestAnimationFrame(tick);
  };
  rafId = requestAnimationFrame(tick);
}

function edgeColorFor(status) {
  if (status === 'cycle-scc') return { stroke: '#ff4d6d', width: 2.1, alpha: 0.92 };
  if (status === 'layer-violation') return { stroke: '#f59e0b', width: 2.0, alpha: 0.92 };
  if (status === 'bidirectional-layer') return { stroke: '#facc15', width: 0.9, alpha: 0.28 };
  return { stroke: '#64748b', width: 0.75, alpha: 0.24 };
}

function diffEdgeStyle(type) {
  if (type === '-pruned') return { stroke: '#22c55e', width: 1.8, dash: [5, 3] };
  if (type === '+cycle') return { stroke: '#ff4d6d', width: 2.3, dash: [] };
  if (type === '+violation') return { stroke: '#f59e0b', width: 2.1, dash: [] };
  if (type === '+cross-paradigm') return { stroke: '#a78bfa', width: 1.6, dash: [] };
  return { stroke: '#38bdf8', width: 1.6, dash: [] };
}

function drawCanvas(now = performance.now()) {
  const canvas = canvasRef.value;
  const snap = activeSnap.value;
  if (!canvas || !snap) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (canvas.width !== Math.round(canvasW * dpr) || canvas.height !== Math.round(canvasH * dpr)) {
    canvas.width = Math.round(canvasW * dpr);
    canvas.height = Math.round(canvasH * dpr);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.save();
  ctx.scale(dpr, dpr);

  ctx.fillStyle = '#090d16';
  ctx.fillRect(0, 0, canvasW, canvasH);

  const grad = ctx.createRadialGradient(
    canvasW * 0.5,
    canvasH * 0.48,
    20,
    canvasW * 0.5,
    canvasH * 0.5,
    canvasW * 0.62
  );
  grad.addColorStop(0, 'rgba(30, 41, 59, 0.36)');
  grad.addColorStop(1, 'rgba(9, 13, 22, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, canvasW, canvasH);

  // Stratified bands
  if (layoutMode.value === 'stratified' && currentBands.length > 0) {
    ctx.font = '600 10px ui-monospace, SFMono-Regular, monospace';
    ctx.textBaseline = 'middle';
    for (const b of currentBands) {
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.1)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(64, b.y);
      ctx.lineTo(canvasW - 16, b.y);
      ctx.stroke();
      ctx.fillStyle = hsl(LAYER_HUES[b.layer], 78, 64, 0.92);
      ctx.fillText(b.layer, 10, b.y);
    }
  }

  const focusId = selectedNodeId.value || hoveredNode.value?.id || null;
  const neighbors = new Set();
  if (focusId) {
    neighbors.add(focusId);
    for (const e of snap.edges) {
      if (e.from === focusId) neighbors.add(e.to);
      else if (e.to === focusId) neighbors.add(e.from);
    }
  }

  // Implicit edges overlay
  if (showImplicit.value && !diffMode.value) {
    ctx.save();
    ctx.setLineDash([3, 3]);
    ctx.strokeStyle = 'rgba(192, 132, 252, 0.34)';
    ctx.lineWidth = 0.9;
    for (const ie of snap.implicitEdges) {
      const p1 = currentPositions.get(ie.from);
      const p2 = currentPositions.get(ie.to);
      if (!p1 || !p2) continue;
      if (focusId && ie.from !== focusId && ie.to !== focusId) continue;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Base ESM edges
  for (const e of snap.edges) {
    const p1 = currentPositions.get(e.from);
    const p2 = currentPositions.get(e.to);
    if (!p1 || !p2) continue;
    const isRel = !focusId || e.from === focusId || e.to === focusId;
    const st = edgeColorFor(e.status);
    ctx.strokeStyle = st.stroke;
    ctx.globalAlpha = diffMode.value ? 0.08 : isRel ? (focusId ? Math.max(0.7, st.alpha) : st.alpha) : 0.05;
    ctx.lineWidth = focusId && isRel ? Math.max(1.4, st.width) : st.width;
    ctx.beginPath();
    ctx.moveTo(p1.x, p1.y);
    ctx.lineTo(p2.x, p2.y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Transition impact edge flashes (~700ms)
  const pulseElapsed = pulseStartMs > 0 ? now - pulseStartMs : PULSE_DURATION_MS;
  const pulseFrac = pulseElapsed < PULSE_DURATION_MS ? 1 - pulseElapsed / PULSE_DURATION_MS : 0;
  if (pulseFrac > 0 && !diffMode.value) {
    ctx.save();
    for (const e of pulseEvents.addedEdges) {
      const p1 = currentPositions.get(e.from);
      const p2 = currentPositions.get(e.to);
      if (!p1 || !p2) continue;
      ctx.strokeStyle = `rgba(56, 189, 248, ${(0.85 * pulseFrac).toFixed(2)})`;
      ctx.lineWidth = 2.0 * pulseFrac + 0.6;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
    ctx.setLineDash([4, 3]);
    for (const e of pulseEvents.removedEdges) {
      const p1 = currentPositions.get(e.from);
      const p2 = currentPositions.get(e.to);
      if (!p1 || !p2) continue;
      ctx.strokeStyle = `rgba(34, 197, 94, ${(0.75 * pulseFrac).toFixed(2)})`;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  // Diff edge moves overlay
  if (diffMode.value && visualDiff.value) {
    for (const mv of visualDiff.value.edgeMoves) {
      const p1 = currentPositions.get(mv.from) || prevPositions.get(mv.from);
      const p2 = currentPositions.get(mv.to) || prevPositions.get(mv.to);
      if (!p1 || !p2) continue;
      const st = diffEdgeStyle(mv.type);
      ctx.save();
      ctx.strokeStyle = st.stroke;
      ctx.lineWidth = st.width;
      if (st.dash.length) ctx.setLineDash(st.dash);
      ctx.beginPath();
      ctx.moveTo(p1.x, p1.y);
      ctx.lineTo(p2.x, p2.y);
      ctx.stroke();
      ctx.restore();
    }
  }

  // Nodes + birth / ΔLOC impact ripples
  for (const n of snap.nodes) {
    const p = currentPositions.get(n.id);
    if (!p) continue;
    const isRel = !focusId || neighbors.has(n.id);
    const hue = nodeHue(n, colorLens.value);
    ctx.globalAlpha = isRel ? 1 : 0.2;

    if (pulseFrac > 0 && pulseEvents.addedIds.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + (1 - pulseFrac) * 18, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(56, 189, 248, ${(0.9 * pulseFrac).toFixed(2)})`;
      ctx.lineWidth = 1.8;
      ctx.stroke();
    }
    if (pulseFrac > 0 && pulseEvents.locShockIds.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + (1 - pulseFrac) * 12, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(250, 204, 21, ${(0.85 * pulseFrac).toFixed(2)})`;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    if (n.effectiveDeg > 7) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + 2.5, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(249, 115, 22, 0.74)';
      ctx.lineWidth = 1.25;
      ctx.stroke();
    }

    if (diffMode.value && visualDiff.value?.addedNodes.has(n.id)) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r + 4.2, 0, Math.PI * 2);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    const rBoost = pulseFrac > 0 && pulseEvents.locShockIds.has(n.id) ? 1 + 0.25 * pulseFrac : 1;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.r * rBoost, 0, Math.PI * 2);
    ctx.fillStyle = hsl(hue, 76, 58);
    ctx.fill();
    ctx.strokeStyle = n.id === selectedNodeId.value || n.id === draggingNodeId.value ? '#f8fafc' : '#090d16';
    ctx.lineWidth = n.id === selectedNodeId.value || n.id === draggingNodeId.value ? 2 : 0.9;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Maevyn Actors (luminous pulsing impulses slowed by dwell + travel)
  if (showActors.value && !diffMode.value) {
    const pulse = 0.78 + 0.22 * Math.sin(now * 0.01);
    for (const a of actorEngine.actors) {
      if (a.trail.length === 0) continue;
      for (let i = 1; i < a.trail.length; i++) {
        const alpha = (i / a.trail.length) * 0.65;
        ctx.strokeStyle = hsl(a.hue, 95, 70, alpha);
        ctx.lineWidth = 1.2 + (i / a.trail.length) * 2.2;
        ctx.beginPath();
        ctx.moveTo(a.trail[i - 1].x, a.trail[i - 1].y);
        ctx.lineTo(a.trail[i].x, a.trail[i].y);
        ctx.stroke();
      }
      const head = a.trail[a.trail.length - 1];
      const glow = ctx.createRadialGradient(head.x, head.y, 1, head.x, head.y, 12 * pulse);
      glow.addColorStop(0, '#ffffff');
      glow.addColorStop(0.35, hsl(a.hue, 96, 68, 0.9));
      glow.addColorStop(1, hsl(a.hue, 96, 60, 0));
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(head.x, head.y, 12 * pulse, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

function hitTestNode(clientX, clientY) {
  const canvas = canvasRef.value;
  const snap = activeSnap.value;
  if (!canvas || !snap) return null;
  const rect = canvas.getBoundingClientRect();
  const x = clientX - rect.left;
  const y = clientY - rect.top;
  let best = null;
  let bestDist = Infinity;
  for (const n of snap.nodes) {
    const p = currentPositions.get(n.id);
    if (!p) continue;
    const d = Math.hypot(p.x - x, p.y - y);
    if (d <= p.r + 6 && d < bestDist) {
      best = n;
      bestDist = d;
    }
  }
  return { node: best, x, y };
}

function onPointerDown(ev) {
  const hit = hitTestNode(ev.clientX, ev.clientY);
  if (!hit) return;
  pointerDownPos = { x: hit.x, y: hit.y };
  didDragMove = false;
  if (hit.node && layoutMode.value === 'organic') {
    draggingNodeId.value = hit.node.id;
    ev.currentTarget?.setPointerCapture?.(ev.pointerId);
    springEngine.setDrag(hit.node.id, hit.x, hit.y);
    ensureLoop();
  }
}

function onPointerMove(ev) {
  const hit = hitTestNode(ev.clientX, ev.clientY);
  if (!hit) return;
  tooltipPos.value = { x: hit.x, y: hit.y };
  if (draggingNodeId.value) {
    if (pointerDownPos && Math.hypot(hit.x - pointerDownPos.x, hit.y - pointerDownPos.y) > 4) {
      didDragMove = true;
    }
    springEngine.setDrag(draggingNodeId.value, hit.x, hit.y);
    return;
  }
  const changed = hoveredNode.value?.id !== hit.node?.id;
  hoveredNode.value = hit.node;
  if (changed && !rafId) drawCanvas();
}

function onPointerUp(ev) {
  const hit = hitTestNode(ev.clientX, ev.clientY);
  if (draggingNodeId.value) {
    springEngine.releaseDrag();
    draggingNodeId.value = null;
  }
  if (!didDragMove && hit) {
    selectedNodeId.value = hit.node ? hit.node.id : null;
    if (!rafId) drawCanvas();
  }
  pointerDownPos = null;
  didDragMove = false;
}

function onPointerLeave() {
  if (draggingNodeId.value) {
    springEngine.releaseDrag();
    draggingNodeId.value = null;
  }
  if (hoveredNode.value) {
    hoveredNode.value = null;
    if (!rafId) drawCanvas();
  }
}

function setLayout(mode) {
  layoutMode.value = mode;
  syncActiveGraph({ initialSettle: mode === 'organic' });
}

function setLens(lens) {
  colorLens.value = lens;
  if (!rafId) drawCanvas();
}

function toggleImplicit() {
  showImplicit.value = !showImplicit.value;
  if (!rafId) drawCanvas();
}

function toggleActors() {
  showActors.value = !showActors.value;
  if (showActors.value) ensureLoop();
  else if (!rafId) drawCanvas();
}

function toggleDiffMode() {
  diffMode.value = !diffMode.value;
  if (diffMode.value && beforeIdx.value === activeIdx.value && activeIdx.value > 0) {
    beforeIdx.value = activeIdx.value - 1;
  }
  if (!rafId) drawCanvas();
}

function onSnapshotChange() {
  syncActiveGraph({ initialSettle: false });
}

function onSliderInput() {
  stopPlay();
  syncActiveGraph({ initialSettle: false });
}

function stopPlay() {
  playing.value = false;
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = 0;
  }
}

function togglePlay() {
  if (playing.value) {
    stopPlay();
    return;
  }
  if (activeIdx.value >= allSnapshotsMeta.value.length - 1) activeIdx.value = 0;
  playing.value = true;
  playTimer = setInterval(() => {
    if (activeIdx.value >= allSnapshotsMeta.value.length - 1) {
      stopPlay();
      return;
    }
    activeIdx.value += 1;
    syncActiveGraph({ initialSettle: false });
  }, 620);
}

async function importJsonFile(file) {
  errorMsg.value = '';
  try {
    const raw = JSON.parse(await file.text());
    const snap = normalizeImportedSnapshot(raw, file.name.replace(/\.json$/i, ''));
    const prevIdx = activeIdx.value;
    importedSnapshots.value = [...importedSnapshots.value, snap];
    beforeIdx.value = prevIdx;
    activeIdx.value = allSnapshotsMeta.value.length - 1;
    diffMode.value = true;
    syncActiveGraph({ initialSettle: false });
  } catch (err) {
    errorMsg.value = `Import JSON échoué : ${err?.message || err}`;
  }
}

function onFileInput(ev) {
  const file = ev.target?.files?.[0];
  if (file) importJsonFile(file);
  ev.target.value = '';
}

function onDropFile(ev) {
  dragOver.value = false;
  const file = ev.dataTransfer?.files?.[0];
  if (file) importJsonFile(file);
}

function syncCanvasSize() {
  const wrap = canvasWrapRef.value;
  if (!wrap) return;
  const w = Math.max(280, Math.floor(wrap.clientWidth));
  const h = w < 520 ? 380 : 520;
  if (w !== canvasW || h !== canvasH) {
    canvasW = w;
    canvasH = h;
    springEngine.resize(w, h);
    syncActiveGraph({ initialSettle: layoutMode.value === 'organic' });
  }
}

onMounted(async () => {
  try {
    const res = await fetch(withBase('/data/coherence-history.bin'));
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const decoded = await decompressCoherenceHistoryBinary(await res.arrayBuffer());
    historyData.value = decoded;
    activeIdx.value = Math.max(0, decoded.snapshots.length - 1);
    beforeIdx.value = Math.max(0, decoded.snapshots.length - 2);
  } catch (err) {
    errorMsg.value = `Chargement coherence-history.bin échoué : ${err?.message || err}`;
  } finally {
    loading.value = false;
  }

  syncCanvasSize();
  syncActiveGraph({ initialSettle: true });

  if (typeof ResizeObserver !== 'undefined' && canvasWrapRef.value) {
    resizeObserver = new ResizeObserver(() => syncCanvasSize());
    resizeObserver.observe(canvasWrapRef.value);
  }
});

onBeforeUnmount(() => {
  stopPlay();
  if (rafId) cancelAnimationFrame(rafId);
  if (resizeObserver) resizeObserver.disconnect();
});
</script>

<style scoped>
.cg-shell {
  border: 1px solid #1e293b;
  border-radius: 12px;
  background: #0b1120;
  color: #e2e8f0;
  padding: 12px;
  margin: 16px 0;
  box-sizing: border-box;
  max-width: 100%;
  overflow: hidden;
}
.cg-shell.is-dragover {
  border-color: #38bdf8;
  box-shadow: 0 0 0 2px rgba(56, 189, 248, 0.25);
}
.cg-toolbar,
.cg-diffbar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  justify-content: space-between;
  padding-bottom: 10px;
  border-bottom: 1px solid #1e293b;
  margin-bottom: 10px;
}
.cg-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.cg-lbl {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #94a3b8;
  font-weight: 600;
}
.cg-seg {
  display: inline-flex;
  background: #111827;
  border: 1px solid #1f2937;
  border-radius: 7px;
  padding: 2px;
  gap: 2px;
}
.cg-btn {
  background: #111827;
  color: #cbd5e1;
  border: 1px solid #334155;
  border-radius: 6px;
  padding: 4px 9px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  transition:
    background 0.15s,
    border-color 0.15s,
    color 0.15s;
}
.cg-seg .cg-btn {
  border-color: transparent;
  background: transparent;
}
.cg-btn:hover {
  border-color: #38bdf8;
  color: #f8fafc;
}
.cg-btn.active {
  background: #0369a1;
  border-color: #38bdf8;
  color: #f8fafc;
}
.cg-upload {
  display: inline-flex;
  align-items: center;
}
.cg-scale-btn {
  font-size: 11px;
  padding: 3px 8px;
}
.cg-select {
  background: #111827;
  color: #e2e8f0;
  border: 1px solid #334155;
  border-radius: 6px;
  padding: 4px 8px;
  font-size: 12px;
  max-width: 100%;
}
.cg-arrow {
  color: #38bdf8;
  font-weight: 700;
}
.cg-diff-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.cg-pill {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  background: #1e293b;
}
.cg-pill.ok {
  background: rgba(34, 197, 94, 0.18);
  color: #4ade80;
}
.cg-pill.bad {
  background: rgba(244, 63, 94, 0.18);
  color: #fb7185;
}
.cg-error {
  background: rgba(244, 63, 94, 0.15);
  border: 1px solid #fb7185;
  color: #fecdd3;
  padding: 8px 10px;
  border-radius: 8px;
  font-size: 12px;
  margin-bottom: 10px;
}
.cg-kpis {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 10px;
}
.cg-kpi {
  background: #111827;
  border: 1px solid #1f2937;
  border-radius: 8px;
  padding: 6px 8px;
  text-align: center;
}
.cg-kpi.ok {
  border-color: rgba(34, 197, 94, 0.45);
}
.cg-kpi.warn {
  border-color: rgba(245, 158, 11, 0.45);
}
.cg-kpi.bad {
  border-color: rgba(244, 63, 94, 0.5);
}
.cg-kpi-val {
  font-size: 15px;
  font-weight: 700;
  font-family: ui-monospace, SFMono-Regular, monospace;
}
.cg-kpi-lbl {
  font-size: 11px;
  color: #94a3b8;
  margin-top: 2px;
}
.cg-stage {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 260px;
  gap: 10px;
}
.cg-canvas-wrap {
  position: relative;
  border: 1px solid #1e293b;
  border-radius: 10px;
  overflow: hidden;
  background: #090d16;
  min-width: 0;
}
.cg-canvas {
  display: block;
  width: 100%;
  height: auto;
  cursor: grab;
  touch-action: none;
}
.cg-canvas.is-dragging {
  cursor: grabbing;
}
.cg-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(9, 13, 22, 0.8);
  font-size: 13px;
  color: #94a3b8;
}
.cg-tooltip {
  position: absolute;
  pointer-events: none;
  background: rgba(15, 23, 42, 0.94);
  border: 1px solid #334155;
  border-radius: 7px;
  padding: 6px 8px;
  font-size: 11px;
  max-width: 230px;
  z-index: 4;
}
.cg-tt-id {
  font-weight: 700;
  color: #f8fafc;
  word-break: break-all;
}
.cg-tt-meta {
  color: #94a3b8;
  margin-top: 2px;
}
.cg-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  background: #0d1424;
  border-top: 1px solid #1e293b;
  padding: 6px 10px;
  font-size: 11px;
  color: #cbd5e1;
}
.cg-leg {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.cg-leg i {
  width: 8px;
  height: 8px;
  border-radius: 999px;
  display: inline-block;
}
.cg-inspector {
  background: #111827;
  border: 1px solid #1f2937;
  border-radius: 10px;
  padding: 10px;
  font-size: 12px;
  overflow-y: auto;
  max-height: 552px;
}
.cg-insp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}
.cg-insp-title {
  font-weight: 700;
  font-size: 13px;
  color: #f8fafc;
}
.cg-tag-pill {
  font-size: 11px;
  font-family: ui-monospace, SFMono-Regular, monospace;
  background: #1e293b;
  color: #38bdf8;
  padding: 1px 6px;
  border-radius: 5px;
}
.cg-close {
  background: transparent;
  border: none;
  color: #94a3b8;
  font-size: 16px;
  cursor: pointer;
}
.cg-insp-path {
  font-family: ui-monospace, SFMono-Regular, monospace;
  font-size: 11px;
  color: #38bdf8;
  word-break: break-all;
  margin-bottom: 8px;
}
.cg-insp-grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
  margin-bottom: 10px;
}
.cg-insp-grid > div {
  background: #0b1120;
  border: 1px solid #1e293b;
  border-radius: 6px;
  padding: 5px 6px;
}
.cg-insp-grid span {
  display: block;
  font-size: 11px;
  color: #94a3b8;
}
.cg-insp-grid strong {
  font-size: 11px;
  color: #f1f5f9;
}
.txt-warn {
  color: #fb923c !important;
}
.cg-insp-sec {
  margin-top: 8px;
}
.cg-insp-sub {
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  color: #94a3b8;
  font-weight: 700;
  margin-bottom: 4px;
}
.cg-insp-list {
  list-style: none;
  padding: 0;
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.cg-insp-list li {
  font-family: ui-monospace, SFMono-Regular, monospace;
  font-size: 11px;
  color: #cbd5e1;
  background: #0b1120;
  border-radius: 4px;
  padding: 3px 6px;
  cursor: pointer;
  word-break: break-all;
}
.cg-insp-list li:hover {
  color: #38bdf8;
}
.cg-insp-list li.muted {
  color: #64748b;
  cursor: default;
}
.cg-axes {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 10px;
}
.cg-axis-top {
  display: flex;
  justify-content: space-between;
  font-size: 11px;
  margin-bottom: 2px;
}
.cg-axis-track {
  height: 5px;
  background: #1e293b;
  border-radius: 999px;
  overflow: hidden;
}
.cg-axis-fill {
  height: 100%;
  border-radius: 999px;
  transition: width 0.25s ease;
}
.cg-palette {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
}
.cg-swatch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: #cbd5e1;
}
.cg-swatch i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  display: inline-block;
}
.cg-hint {
  margin: 10px 0 0;
  font-size: 11px;
  color: #94a3b8;
  line-height: 1.4;
}
.cg-timeline {
  margin-top: 10px;
  padding-top: 10px;
  border-top: 1px solid #1e293b;
}
.cg-tl-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}
.cg-tl-tag {
  font-size: 12px;
  color: #f8fafc;
}
.cg-tl-tag small {
  font-size: 11px;
  color: #94a3b8;
  margin-left: 4px;
}
.cg-slider {
  flex: 1 1 160px;
  accent-color: #38bdf8;
}
.cg-tl-count {
  font-size: 11px;
  color: #94a3b8;
  font-family: ui-monospace, SFMono-Regular, monospace;
}
.cg-spark {
  width: 100%;
  height: 86px;
  background: #090d16;
  border: 1px solid #1e293b;
  border-radius: 8px;
  display: block;
}
@media (max-width: 860px) {
  .cg-kpis {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
  .cg-stage {
    grid-template-columns: minmax(0, 1fr);
  }
  .cg-inspector {
    max-height: none;
  }
}
</style>
