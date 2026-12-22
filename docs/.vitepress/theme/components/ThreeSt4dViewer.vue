<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount } from 'vue';
import { startViewportLoop, disposeThreeViewer } from '../utils/threeViewerLifecycle.js';
import { loadSt4dTelemetry } from '../utils/st4dTelemetry.js';

const props = defineProps({
  height: { type: Number, default: 520 },
});

const runs = ref([]);
const bindings = ref({ bx: { min: -26, max: 26 }, by: { min: 2.2, max: 20.5 }, stageT: 50 });

const selectedRunIdx = ref(0);
const repere = ref('plane');
const camMode = ref('orbit');
const playing = ref(false);
const playSpeed = ref(1);
const playhead = ref(0);
const selMode = ref('none');
const sectionA = ref(0);
const sectionB = ref(1);
const voxelThresh = ref(2);
const pastWindow = ref(110);
const futureWindow = ref(110);
const reachDt = ref(0.6);
const showContours = ref(true);

const layersVis = reactive({
  tubes: true,
  obstacles: true,
  needles: true,
  veils: true,
  tele: false,
  voxels: true,
  safes: true,
  ship: true,
  giProbes: true,
  giBvhDebug: false,
  pvsVisibility: false,
});

const pvsCounts = reactive({
  useful: 0,
  secondary: 0,
  dead: 0,
  totalEntities: 0,
  wastedTris: 0,
  totalTris: 0,
});

const pvsTooltip = reactive({
  visible: false,
  x: 0,
  y: 0,
  data: null,
});

const giCounts = reactive({
  total: 640,
  axis: 0,
  inner: 0,
  outer: 0,
  top: 0,
  relocated: 0,
  near: 0,
  blocked: 0,
  backfaceBad: 0,
  minClearanceM: 0,
  solidTris: 0,
  bvhLeaves: 0,
  emitters: 0,
});

const kindLegend = ref([]);
const hiddenKinds = ref(new Set());

function toggleKind(kind) {
  const next = new Set(hiddenKinds.value);
  if (next.has(kind)) next.delete(kind);
  else next.add(kind);
  hiddenKinds.value = next;
  rebuildVolume();
}

const diag = reactive({
  phase: '—',
  floorY: '0 u',
  speed: '—',
  threats: '0',
  density: '—',
  worstSafe: '—',
  unfairLabel: '—',
  unfairTone: 'good',
  unfairSlicesTotal: 0,
});

const glCanvasRef = ref(null);
const timelineRef = ref(null);
const timelineHoverX = ref(null);
const timelineCursor = ref('text');
let timelineDrag = null;

const activeRun = computed(() => runs.value[selectedRunIdx.value] || null);
const runDuration = computed(() => {
  const f = activeRun.value?.frames;
  return f?.length ? f[f.length - 1].t : 1;
});

let THREE = null;
let ST4D_VIEW = null;
let projectPointFn = null;
let computeSt4dGridFn = null;
let buildSt4dSceneGroupFn = null;
let disposeSubtreeFn = null;
let renderer = null;
let scene = null;
let camera = null;
let controls = null;
let raycaster = null;
let sceneRoot = null;
let layerMap = {};
let cutPlane = null;
let sliceB = null;
let cutMarks = null;
let cutMarksCap = 0;
let cutMarkMat4 = null;
let currentGrid = null;
let clipPlanes = null;
const abUniforms = {
  uRangeMinZ: { value: -1e6 },
  uRangeMaxZ: { value: 1e6 },
  uOutFactor: { value: 0.08 },
  uContours: { value: 1 },
};
let viewerLoop = null;
let resizeObs = null;
let cleanupPointerHandlers = null;

function applyLayerVisibility() {
  for (const [k, vis] of Object.entries(layersVis)) {
    if (layerMap[k]) layerMap[k].visible = vis;
  }
}

function updateClipPlaneConstants() {
  if (!clipPlanes || !ST4D_VIEW) return;
  const TS = ST4D_VIEW.timeUnitsPerSecond;
  const z = playhead.value * TS;
  const past = pastWindow.value >= 110 ? 9999 : pastWindow.value;
  const future = futureWindow.value >= 110 ? 9999 : futureWindow.value;
  clipPlanes[0].constant = -Math.max(-0.05, z - past * TS);
  clipPlanes[1].constant = Math.min(runDuration.value * TS + 0.05, z + future * TS);
}

function updateAbRange() {
  if (!ST4D_VIEW) return;
  const active = selMode.value === 'range';
  const TS = ST4D_VIEW.timeUnitsPerSecond;
  const minT = Math.min(sectionB.value, Math.max(sectionA.value, playhead.value));
  abUniforms.uRangeMinZ.value = active ? minT * TS - 0.05 : -1e6;
  abUniforms.uRangeMaxZ.value = active ? sectionB.value * TS + 0.05 : 1e6;
  if (sliceB) {
    sliceB.visible = active;
    sliceB.position.z = sectionB.value * TS;
  }
}

function snapTime(v) {
  const T = runDuration.value || 1;
  const c = Math.min(T, Math.max(0, Number.isFinite(v) ? v : 0));
  return Math.round(c * 20) / 20;
}

function setSectionPoint(t) {
  const s = snapTime(t);
  selMode.value = 'point';
  sectionA.value = s;
  sectionB.value = s;
  playhead.value = s;
  updateAbRange();
  updateClipPlaneConstants();
  updateCutSlice();
  drawTimeline();
}

function setSectionRange(t1, t2) {
  const a = snapTime(t1);
  const b = snapTime(t2);
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (hi - lo < 0.05) {
    setSectionPoint(lo);
    return;
  }
  selMode.value = 'range';
  sectionA.value = lo;
  sectionB.value = hi;
  playhead.value = lo;
  updateAbRange();
  updateClipPlaneConstants();
  updateCutSlice();
  drawTimeline();
}

function resetSectionAB() {
  playing.value = false;
  selMode.value = 'none';
  sectionA.value = 0;
  sectionB.value = runDuration.value || 1;
  playhead.value = 0;
  updateAbRange();
  updateClipPlaneConstants();
  updateCutSlice();
  drawTimeline();
}

function rebuildVolume() {
  if (!THREE || !scene || !clipPlanes || !activeRun.value) return;
  if (sceneRoot) {
    scene.remove(sceneRoot);
    disposeSubtreeFn(sceneRoot);
    sceneRoot = null;
  }
  const run = activeRun.value;
  const isSerp = run.level === 3;
  currentGrid = computeSt4dGridFn(run.frames, repere.value, bindings.value, isSerp, 8);
  const built = buildSt4dSceneGroupFn({
    level: run.level,
    frames: run.frames,
    grid: currentGrid,
    repere: repere.value,
    bindings: bindings.value,
    threshold: Number(voxelThresh.value),
    clipPlanes,
    hiddenKinds: hiddenKinds.value,
    abUniforms,
    includePvs: layersVis.pvsVisibility,
  });
  sceneRoot = built.root;
  layerMap = built.layers;
  kindLegend.value = built.kindLegend;
  if (built.giProbeCounts) Object.assign(giCounts, built.giProbeCounts);
  if (built.pvsCounts) Object.assign(pvsCounts, built.pvsCounts);
  scene.add(sceneRoot);
  applyLayerVisibility();
  updateClipPlaneConstants();
  updateAbRange();

  const worst = currentGrid.safes[0];
  diag.worstSafe = worst ? `${worst.dur.toFixed(1)} s` : 'aucune ≥ 8 s';
  diag.unfairSlicesTotal = currentGrid.unfair.filter((u) => u.freeFrac < 0.15).length;
  drawTimeline();
}

function frameAtTime(t) {
  const frames = activeRun.value?.frames || [];
  if (!frames.length) return null;
  const T = runDuration.value || 1;
  const idx = Math.min(frames.length - 1, Math.max(0, Math.round((t / T) * (frames.length - 1))));
  return frames[idx];
}

function updateCutSlice() {
  if (!THREE || !cutPlane || !ST4D_VIEW) return;
  cutPlane.visible = selMode.value !== 'none';
  const fr = frameAtTime(playhead.value);
  if (!fr) return;
  const { timeUnitsPerSecond: TS, hw: HW, hh: HH } = ST4D_VIEW;
  const b = bindings.value;
  cutPlane.position.z = playhead.value * TS;

  const p = projectPointFn(fr.ship.x, fr.ship.y, fr.ship.z, fr, repere.value, b);
  const shipDot = cutPlane.children[2];
  const reach = cutPlane.children[3];
  if (p) {
    shipDot.visible = camMode.value !== 'fly';
    reach.visible = true;
    shipDot.position.set(p.nx * HW, p.ny * HH, 0);
    const rx = Math.min(2, (b.steerVx * reachDt.value) / b.w2);
    const ry = Math.min(2, (b.steerVy * reachDt.value) / b.h2);
    reach.position.set(p.nx * HW, p.ny * HH, 0);
    reach.scale.set(rx * HW, ry * HH, 1);
  } else {
    shipDot.visible = false;
    reach.visible = false;
  }

  const maxMarks = fr.enemies.length + (fr.beamCode === 2 ? fr.beams.length * 13 : 0);
  if (maxMarks > cutMarksCap) {
    if (cutMarks) {
      cutPlane.remove(cutMarks);
      cutMarks.geometry.dispose();
      cutMarks.material.dispose();
      cutMarks.dispose?.();
      cutMarks = null;
    }
    cutMarksCap = Math.max(maxMarks, 64);
    cutMarks = new THREE.InstancedMesh(
      new THREE.RingGeometry(0.82, 1.0, 24),
      new THREE.MeshBasicMaterial({
        color: 0xf87171,
        transparent: true,
        opacity: 0.72,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
      cutMarksCap
    );
    cutMarks.frustumCulled = false;
    cutPlane.add(cutMarks);
  }
  if (cutMarks) {
    if (maxMarks === 0) {
      cutMarks.count = 0;
      cutMarks.visible = false;
    } else {
      if (!cutMarkMat4) cutMarkMat4 = new THREE.Matrix4();
      const m4 = cutMarkMat4;
      let n = 0;
      for (const e of fr.enemies) {
        if (!(e.flags & 1)) continue;
        const q = projectPointFn(e.x, e.y, e.z, fr, repere.value, b);
        if (!q) continue;
        const r =
          repere.value === 'plane' ? (e.r / b.w2) * HW : Math.max(0.5, (e.r / Math.max(4, fr.cam.cz - e.z)) * HW);
        m4.makeScale(r, r, 1);
        m4.setPosition(q.nx * HW, q.ny * HH, 0.2);
        cutMarks.setMatrixAt(n++, m4);
      }
      if (fr.beamCode === 2) {
        for (const bm of fr.beams) {
          const s = projectPointFn(bm.ox, bm.oy, bm.oz, fr, repere.value, b);
          const e2 = projectPointFn(bm.tx, bm.ty, bm.tz, fr, repere.value, b);
          if (!s || !e2) continue;
          for (let i = 0; i <= 12; i++) {
            const u = i / 12;
            m4.makeScale(0.7, 0.7, 1);
            m4.setPosition((s.nx + (e2.nx - s.nx) * u) * HW, (s.ny + (e2.ny - s.ny) * u) * HH, 0.3);
            cutMarks.setMatrixAt(n++, m4);
          }
        }
      }
      cutMarks.count = n;
      cutMarks.visible = n > 0;
      cutMarks.instanceMatrix.needsUpdate = true;
    }
  }

  diag.phase =
    fr.phase === 1 ? 'Couloir (P1)' : fr.phase === 2 ? `Boss (P2${fr.bossSub === 2 ? ' noyau' : ''})` : '—';
  diag.floorY = `${(fr.floorY || 0).toFixed(1)} u`;
  diag.speed = `${fr.speed.toFixed(0)} u/s`;
  diag.threats = String(fr.enemies.filter((e) => e.flags & 1).length + fr.bolts.filter((bl) => !bl.fp).length);
  if (currentGrid) {
    const k = Math.min(currentGrid.Rt - 1, Math.max(0, Math.floor(playhead.value / currentGrid.cellT)));
    const pMax = Math.max(1, ...currentGrid.pacing);
    diag.density = `${((currentGrid.pacing[k] / pMax) * 100).toFixed(0)} %`;
    const u = currentGrid.unfair[k];
    const pct = u ? (u.freeFrac * 100).toFixed(0) : '100';
    diag.unfairLabel = `${pct} % libre${u && u.freeFrac < 0.15 ? ' (MUR)' : ''}`;
    diag.unfairTone = u && u.freeFrac < 0.15 ? 'bad' : u && u.freeFrac < 0.3 ? 'warn' : 'good';
  }
}

function drawTimeline() {
  const c = timelineRef.value;
  if (!c || !activeRun.value) return;
  const ctx = c.getContext('2d');
  const Wc = c.width;
  const Hc = c.height;
  const T = runDuration.value || 1;
  ctx.fillStyle = '#0a1120';
  ctx.fillRect(0, 0, Wc, Hc);

  const pacing = currentGrid?.pacing;
  if (pacing) {
    const max = Math.max(1, ...pacing);
    ctx.beginPath();
    for (let k = 0; k < pacing.length; k++) {
      const x = (k / pacing.length) * Wc;
      const y = Hc - 6 - (pacing[k] / max) * (Hc - 14);
      k ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    }
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.lineTo(Wc, Hc);
    ctx.lineTo(0, Hc);
    ctx.closePath();
    ctx.fillStyle = 'rgba(56,189,248,0.12)';
    ctx.fill();
  }
  for (const [t, name] of activeRun.value.events) {
    const col = name === 'AUDIO_BOSS_BEAM_FIRE' ? '#f87171' : name === 'AUDIO_BOSS_BEAM_CHARGE' ? '#fbbf24' : null;
    if (!col) continue;
    ctx.fillStyle = col;
    ctx.fillRect((t / T) * Wc - 1, 0, 2, Hc);
  }
  if (currentGrid?.unfair) {
    ctx.fillStyle = 'rgba(248,113,113,0.9)';
    for (const u of currentGrid.unfair) {
      if (u.freeFrac < 0.15) ctx.fillRect(((u.k * currentGrid.cellT) / T) * Wc - 1, Hc - 5, 2, 5);
    }
  }
  let prevPhase = -1;
  ctx.font = '600 11px system-ui, sans-serif';
  for (const fr of activeRun.value.frames) {
    if (fr.phase !== prevPhase) {
      const px0 = Math.max(4, (fr.t / T) * Wc + 4);
      ctx.fillStyle = fr.phase === 2 ? '#fbbf24' : '#cbd5e1';
      ctx.fillText(fr.phase === 1 ? 'P1 Couloir' : 'P2 Boss', px0, 12);
      prevPhase = fr.phase;
    }
  }
  const xA = (sectionA.value / T) * Wc;
  const xB = (sectionB.value / T) * Wc;
  const drawAbHandle = (x, label, color, alignRight) => {
    const cx = Math.min(Wc - 1, Math.max(1, x));
    ctx.fillStyle = color;
    ctx.fillRect(cx - 1, 0, 2, Hc);
    const bw = 14;
    const bx = alignRight ? Math.min(Wc - bw, cx) : Math.max(0, cx - bw);
    ctx.fillRect(bx, Hc - 14, bw, 14);
    ctx.fillStyle = '#06101d';
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.fillText(label, bx + 3.5, Hc - 3);
  };

  if (selMode.value === 'range') {
    const px = Math.min(xB, Math.max(xA, (playhead.value / T) * Wc));
    ctx.fillStyle = 'rgba(56, 189, 248, 0.22)';
    ctx.fillRect(px, 0, Math.max(1, xB - px), Hc);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.65)';
    ctx.fillRect(px, 0, Math.max(1, xB - px), 2);
    if (px > 0.5) {
      ctx.fillStyle = 'rgba(4, 8, 16, 0.72)';
      ctx.fillRect(0, 0, px, Hc);
    }
    if (xB < Wc - 0.5) {
      ctx.fillStyle = 'rgba(4, 8, 16, 0.72)';
      ctx.fillRect(xB, 0, Wc - xB, Hc);
    }
    drawAbHandle(xA, 'A', '#22f3a8', true);
    drawAbHandle(xB, 'B', '#fbbf24', false);
    if (Math.abs(px - xA) > 2) {
      ctx.fillStyle = '#57e6ff';
      ctx.fillRect(px - 1, 0, 2, Hc);
    }
  } else if (selMode.value === 'point') {
    drawAbHandle(xA, 'A', '#22f3a8', true);
  }

  if (timelineHoverX.value !== null) {
    const hx = timelineHoverX.value * Wc;
    ctx.fillStyle = 'rgba(226, 232, 240, 0.45)';
    ctx.fillRect(hx - 0.5, 0, 1, Hc);
  }
}

function timelineMetrics(ev) {
  const c = timelineRef.value;
  if (!c) return { px: 0, width: 0, ratio: 0, t: 0, edge: null };
  const rect = c.getBoundingClientRect();
  if (rect.width <= 0) return { px: 0, width: 0, ratio: 0, t: 0, edge: null };
  const px = ev.clientX - rect.left;
  const ratio = Math.min(1, Math.max(0, px / rect.width));
  const T = runDuration.value || 1;
  let edge = null;
  if (selMode.value === 'range') {
    const xA = (sectionA.value / T) * rect.width;
    const xB = (sectionB.value / T) * rect.width;
    const dA = Math.abs(px - xA);
    const dB = Math.abs(px - xB);
    const HIT_PX = 8;
    if (dA <= HIT_PX && dB <= HIT_PX) edge = px <= xA ? 'A' : 'B';
    else if (dA <= HIT_PX) edge = 'A';
    else if (dB <= HIT_PX) edge = 'B';
  }
  return { px, width: rect.width, ratio, t: ratio * T, edge };
}

function onTimelinePointerDown(ev) {
  if (ev.button !== 0 && ev.pointerType === 'mouse') return;
  const m = timelineMetrics(ev);
  ev.currentTarget?.setPointerCapture?.(ev.pointerId);
  timelineHoverX.value = m.ratio;
  if (m.edge) {
    const anchorT = m.edge === 'A' ? sectionB.value : sectionA.value;
    timelineDrag = { mode: 'edge', anchorT, clickT: m.t, downPx: m.px, moved: false };
    timelineCursor.value = 'ew-resize';
    return;
  }
  timelineDrag = { mode: 'sweep', anchorT: m.t, clickT: m.t, downPx: m.px, moved: false };
  timelineCursor.value = 'text';
  setSectionPoint(m.t);
}

function onTimelinePointerMove(ev) {
  const m = timelineMetrics(ev);
  timelineHoverX.value = m.ratio;
  if (!timelineDrag) {
    timelineCursor.value = m.edge ? 'ew-resize' : 'text';
    drawTimeline();
    return;
  }
  if (!timelineDrag.moved && Math.abs(m.px - timelineDrag.downPx) >= 4) {
    timelineDrag.moved = true;
  }
  if (timelineDrag.moved) {
    timelineCursor.value = 'ew-resize';
    setSectionRange(timelineDrag.anchorT, m.t);
  }
}

function onTimelinePointerUp(ev) {
  if (!timelineDrag) return;
  const d = timelineDrag;
  timelineDrag = null;
  const m = timelineMetrics(ev);
  if (d.mode === 'edge' && !d.moved) {
    setSectionPoint(d.clickT);
  }
  timelineCursor.value = m.edge ? 'ew-resize' : 'text';
  ev.currentTarget?.releasePointerCapture?.(ev.pointerId);
}

function onTimelinePointerLeave() {
  timelineHoverX.value = null;
  if (!timelineDrag) {
    timelineCursor.value = 'text';
    drawTimeline();
  }
}

function onTimelineDblClick() {
  resetSectionAB();
}

function frameOrbitCamera() {
  if (!camera || !controls || !ST4D_VIEW) return;
  const L = runDuration.value * ST4D_VIEW.timeUnitsPerSecond;
  controls.target.set(0, 0, L / 2);
  camera.position.set(L * 0.62, L * 0.42, -L * 0.05);
  camera.lookAt(0, 0, L / 2);
  controls.maxDistance = Math.max(250, L * 2.4);
  controls.update();
}

function pickWorldPointUnderCursor(clientX, clientY) {
  if (!THREE || !raycaster || !camera || !glCanvasRef.value || !ST4D_VIEW) return null;
  const rect = glCanvasRef.value.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const ndc = new THREE.Vector2(
    ((clientX - rect.left) / rect.width) * 2 - 1,
    -((clientY - rect.top) / rect.height) * 2 + 1
  );
  raycaster.setFromCamera(ndc, camera);
  if (layerMap.tubes?.visible) {
    const hits = raycaster.intersectObject(layerMap.tubes, true);
    if (hits.length > 0) return hits[0].point;
  }
  const { hw: HW, hh: HH, timeUnitsPerSecond: TS } = ST4D_VIEW;
  const box = new THREE.Box3(new THREE.Vector3(-HW, -HH, 0), new THREE.Vector3(HW, HH, runDuration.value * TS));
  const pt = new THREE.Vector3();
  return raycaster.ray.intersectBox(box, pt);
}

function calibrateCursorDepth(clientX, clientY) {
  if (!THREE || !camera || !controls || camMode.value !== 'orbit') return;
  const hit = pickWorldPointUnderCursor(clientX, clientY);
  if (!hit) return;
  const forward = new THREE.Vector3().subVectors(controls.target, camera.position).normalize();
  const depth = new THREE.Vector3().subVectors(hit, camera.position).dot(forward);
  if (depth >= controls.minDistance && depth <= controls.maxDistance) {
    controls.target.copy(camera.position).addScaledVector(forward, depth);
  }
}

function focusCursorTarget(clientX, clientY) {
  if (!THREE || !camera || !controls || camMode.value !== 'orbit') return;
  const hit = pickWorldPointUnderCursor(clientX, clientY);
  if (!hit) return;
  const offset = new THREE.Vector3().subVectors(camera.position, controls.target);
  const nextDist = Math.min(controls.maxDistance, Math.max(controls.minDistance, offset.length() * 0.72));
  offset.setLength(nextDist);
  controls.target.copy(hit);
  camera.position.copy(hit).add(offset);
  controls.update();
}

let pvsHoverNdc = null;
let pvsHoverRaf = 0;
let pvsPendingClientX = 0;
let pvsPendingClientY = 0;

function updatePvsTooltip(clientX, clientY) {
  if (
    !THREE ||
    !raycaster ||
    !camera ||
    !glCanvasRef.value ||
    !layersVis.pvsVisibility ||
    !layerMap.pvsVisibility?.visible
  ) {
    pvsTooltip.visible = false;
    return;
  }
  const rect = glCanvasRef.value.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    pvsTooltip.visible = false;
    return;
  }
  if (!pvsHoverNdc) pvsHoverNdc = new THREE.Vector2();
  pvsHoverNdc.set(((clientX - rect.left) / rect.width) * 2 - 1, -((clientY - rect.top) / rect.height) * 2 + 1);
  raycaster.setFromCamera(pvsHoverNdc, camera);
  const hits = raycaster.intersectObject(layerMap.pvsVisibility, true);
  const hit = hits.find(
    (h) =>
      h.object?.userData?.pvsMetrics &&
      (!clipPlanes || clipPlanes.every((pl) => pl.distanceToPoint(h.point) >= -0.05))
  );
  if (!hit) {
    pvsTooltip.visible = false;
    return;
  }
  pvsTooltip.data = hit.object.userData.pvsMetrics;
  pvsTooltip.x = Math.min(Math.max(8, clientX - rect.left + 12), Math.max(8, rect.width - 240));
  pvsTooltip.y = Math.min(Math.max(8, clientY - rect.top + 12), Math.max(8, rect.height - 155));
  pvsTooltip.visible = true;
}

watch(selectedRunIdx, () => {
  selMode.value = 'none';
  playhead.value = 0;
  sectionA.value = 0;
  sectionB.value = runDuration.value || 1;
  hiddenKinds.value = new Set();
  pvsTooltip.visible = false;
  rebuildVolume();
  if (camMode.value === 'orbit') frameOrbitCamera();
});
watch([repere, voxelThresh], rebuildVolume);
watch(camMode, () => {
  pvsTooltip.visible = false;
});
watch(layersVis, applyLayerVisibility, { deep: true });
watch(
  () => layersVis.pvsVisibility,
  (vis) => {
    if (!vis) {
      pvsTooltip.visible = false;
      return;
    }
    if (layerMap.pvsVisibility && layerMap.pvsVisibility.children.length === 0) {
      rebuildVolume();
    }
  }
);
watch([pastWindow, futureWindow], updateClipPlaneConstants);
watch(showContours, (val) => {
  abUniforms.uContours.value = val ? 1 : 0;
});

onMounted(async () => {
  const canvas = glCanvasRef.value;
  if (!canvas) return;
  const [threeMod, { OrbitControls }, constantsMod, tData, modelMod, builderMod] = await Promise.all([
    import('../utils/viewerSharedDeps.js').then((m) => m.THREE),
    import('three/addons/controls/OrbitControls.js'),
    import('../../../data/st4d.constants.json'),
    loadSt4dTelemetry(),
    import('../utils/st4dModel.js'),
    import('../utils/st4dSceneBuilder.js'),
  ]);
  THREE = threeMod;
  ST4D_VIEW = modelMod.ST4D_VIEW;
  projectPointFn = modelMod.projectPoint;
  computeSt4dGridFn = modelMod.computeSt4dGrid;
  buildSt4dSceneGroupFn = builderMod.buildSt4dSceneGroup;
  disposeSubtreeFn = builderMod.disposeSubtree;

  const cData = constantsMod.default || constantsMod;
  bindings.value = modelMod.extractBindings(cData);
  runs.value = tData.runs.map((r) => ({
    ...r,
    frames: modelMod.decodeTelemetryRun(r, tData.kindList, tData.obsKindList),
  }));
  sectionA.value = 0;
  sectionB.value = runDuration.value || 1;

  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.localClippingEnabled = true;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const wrap = canvas.parentElement;
  const w = wrap?.clientWidth || 720;
  const h = Math.max(props.height, wrap?.clientHeight || props.height);
  renderer.setSize(w, h, false);
  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x050a12);
  scene.fog = new THREE.Fog(0x050a12, 520, 1700);
  scene.add(new THREE.HemisphereLight(0xdbeafe, 0x0f172a, 0.95));
  const dirLight = new THREE.DirectionalLight(0xffffff, 1.15);
  dirLight.position.set(80, 140, -60);
  scene.add(dirLight);
  camera = new THREE.PerspectiveCamera(55, w / h, 0.1, 2200);
  raycaster = new THREE.Raycaster();
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.14;
  controls.screenSpacePanning = true;
  controls.zoomToCursor = true;
  controls.rotateSpeed = 0.62;
  controls.panSpeed = 1.0;
  controls.zoomSpeed = 0.9;
  controls.minDistance = 8;
  controls.mouseButtons = {
    LEFT: THREE.MOUSE.ROTATE,
    MIDDLE: THREE.MOUSE.PAN,
    RIGHT: THREE.MOUSE.PAN,
  };

  const onPointerDown = (ev) => {
    calibrateCursorDepth(ev.clientX, ev.clientY);
  };
  const onDblClick = (ev) => focusCursorTarget(ev.clientX, ev.clientY);
  const onPointerMove = (ev) => {
    pvsPendingClientX = ev.clientX;
    pvsPendingClientY = ev.clientY;
    if (pvsHoverRaf) return;
    pvsHoverRaf = requestAnimationFrame(() => {
      pvsHoverRaf = 0;
      updatePvsTooltip(pvsPendingClientX, pvsPendingClientY);
    });
  };
  const onPointerLeave = () => {
    if (pvsHoverRaf) {
      cancelAnimationFrame(pvsHoverRaf);
      pvsHoverRaf = 0;
    }
    pvsTooltip.visible = false;
  };
  canvas.addEventListener('pointerdown', onPointerDown, true);
  canvas.addEventListener('dblclick', onDblClick);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', onPointerLeave);
  cleanupPointerHandlers = () => {
    if (pvsHoverRaf) {
      cancelAnimationFrame(pvsHoverRaf);
      pvsHoverRaf = 0;
    }
    canvas.removeEventListener('pointerdown', onPointerDown, true);
    canvas.removeEventListener('dblclick', onDblClick);
    canvas.removeEventListener('pointermove', onPointerMove);
    canvas.removeEventListener('pointerleave', onPointerLeave);
  };

  clipPlanes = [
    new THREE.Plane(new THREE.Vector3(0, 0, 1), 9999),
    new THREE.Plane(new THREE.Vector3(0, 0, -1), 9999),
  ];

  const addSliceQuad = (grp, fillHex, edgeHex, HW2, HH2, edgeOpacity) => {
    grp.add(
      new THREE.Mesh(
        new THREE.PlaneGeometry(HW2 * 2, HH2 * 2),
        new THREE.MeshBasicMaterial({
          color: fillHex,
          transparent: true,
          opacity: 0.1,
          side: THREE.DoubleSide,
          depthWrite: false,
        })
      ),
      new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(HW2 * 2, HH2 * 2)),
        new THREE.LineBasicMaterial({ color: edgeHex, transparent: true, opacity: edgeOpacity })
      )
    );
  };

  cutPlane = new THREE.Group();
  const { hw: HW, hh: HH, colors: COL } = ST4D_VIEW;
  addSliceQuad(cutPlane, 0x38bdf8, 0x57e6ff, HW, HH, 0.7);
  cutPlane.add(
    new THREE.Mesh(new THREE.SphereGeometry(0.9, 12, 12), new THREE.MeshBasicMaterial({ color: 0xffffff })),
    new THREE.Mesh(
      new THREE.RingGeometry(0.98, 1.0, 48),
      new THREE.MeshBasicMaterial({
        color: COL.reach,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      })
    )
  );
  sliceB = new THREE.Group();
  addSliceQuad(sliceB, 0xfbbf24, 0xfbbf24, HW, HH, 0.78);
  sliceB.visible = false;
  scene.add(cutPlane, sliceB);

  rebuildVolume();
  frameOrbitCamera();

  resizeObs = new ResizeObserver(() => {
    if (!renderer || !camera || !canvas.parentElement) return;
    const nw = canvas.parentElement.clientWidth || 720;
    const nh = Math.max(props.height, canvas.parentElement.clientHeight || props.height);
    camera.aspect = nw / nh;
    camera.updateProjectionMatrix();
    renderer.setSize(nw, nh, false);
  });
  resizeObs.observe(canvas.parentElement);

  let last = performance.now();
  viewerLoop = startViewportLoop(canvas, (now) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const T = runDuration.value;
    if (playing.value) {
      if (selMode.value === 'none') selMode.value = 'point';
      let next = playhead.value + dt * playSpeed.value;
      if (selMode.value === 'range') {
        if (next > sectionB.value) next = sectionA.value;
        if (next < sectionA.value) next = sectionB.value;
      } else {
        if (next > T) next = 0;
        if (next < 0) next = T;
        sectionA.value = next;
        sectionB.value = next;
      }
      playhead.value = next;
    }
    updateAbRange();
    updateClipPlaneConstants();
    updateCutSlice();
    drawTimeline();
    if (camMode.value === 'fly') {
      const fr = frameAtTime(playhead.value);
      if (fr) {
        const p = projectPointFn(fr.ship.x, fr.ship.y, fr.ship.z, fr, repere.value, bindings.value);
        const nx = p ? p.nx : 0;
        const ny = p ? p.ny : 0;
        const tz = playhead.value * ST4D_VIEW.timeUnitsPerSecond;
        camera.position.set(nx * HW * 0.9, ny * HH * 0.9, tz - 1.5);
        controls.target.set(0, 0, tz + 30);
      }
    }
    controls.update();
    renderer.render(scene, camera);
  });
});

onBeforeUnmount(() => {
  cleanupPointerHandlers?.();
  if (sceneRoot && disposeSubtreeFn) disposeSubtreeFn(sceneRoot);
  if (cutPlane && disposeSubtreeFn) disposeSubtreeFn(cutPlane);
  if (sliceB && disposeSubtreeFn) disposeSubtreeFn(sliceB);
  cutMarks = null;
  cutMarksCap = 0;
  cutMarkMat4 = null;
  disposeThreeViewer({ loop: viewerLoop, resizeObserver: resizeObs, controls, scene, renderer });
});
</script>

<template>
  <div class="st4d-card">
    <div class="st4d-toolbar">
      <label class="st4d-ctrl">
        <span>Secteur</span>
        <select v-model.number="selectedRunIdx">
          <option v-for="(r, i) in runs" :key="r.level" :value="i">{{ r.label }}</option>
        </select>
      </label>
      <label class="st4d-ctrl">
        <span>Repère</span>
        <select v-model="repere">
          <option value="plane">Plan de manœuvre (x, y)</option>
          <option value="ndc">Trame écran (NDC)</option>
        </select>
      </label>
      <div class="st4d-ctrl">
        <button
          type="button"
          :class="{ active: camMode === 'orbit' }"
          @click="
            camMode = 'orbit';
            frameOrbitCamera();
          "
        >
          Orbite
        </button>
        <button type="button" :class="{ active: camMode === 'fly' }" @click="camMode = 'fly'">Vol</button>
        <button
          type="button"
          title="Recadrer le volume Ω entier"
          @click="
            camMode = 'orbit';
            frameOrbitCamera();
          "
        >
          Recadrer
        </button>
      </div>
      <div class="st4d-bindings">
        Ω: x ∈ [{{ bindings.bx.min }}, {{ bindings.bx.max }}] u · y ∈ [{{ bindings.by.min }},
        {{ bindings.by.max }}] u (plancher+) · T = {{ bindings.stageT }} s ·
        <span style="opacity: 0.8"
          >Gauche: orbiter · Droit/Maj: pan 1:1 · Molette: zoom curseur · 2×clic: centrer</span
        >
      </div>
    </div>

    <div class="st4d-body">
      <div class="st4d-canvas-wrap" :style="{ minHeight: height + 'px' }">
        <canvas ref="glCanvasRef" class="st4d-gl-canvas"></canvas>
        <div
          v-if="pvsTooltip.visible && pvsTooltip.data"
          class="st4d-pvs-tooltip"
          :style="{ left: pvsTooltip.x + 'px', top: pvsTooltip.y + 'px' }"
        >
          <div class="st4d-pvs-tt-head">
            <b>{{ pvsTooltip.data.entityId }}</b>
            <span class="st4d-pvs-badge" :class="pvsTooltip.data.classification.toLowerCase()">{{
              pvsTooltip.data.classification
            }}</span>
          </div>
          <div class="st4d-pvs-tt-sub">{{ pvsTooltip.data.kind }} · {{ pvsTooltip.data.regime }}</div>
          <div class="st4d-pvs-tt-grid">
            <span>PVS Primary</span><b>{{ (pvsTooltip.data.pvsPrimary * 100).toFixed(1) }} %</b>
            <span>PVS Shadow</span><b>{{ (pvsTooltip.data.pvsShadow * 100).toFixed(1) }} %</b> <span>PVS Refl</span
            ><b>{{ (pvsTooltip.data.pvsRefl * 100).toFixed(1) }} %</b> <span>Triangles</span
            ><b>{{ pvsTooltip.data.tris }}</b> <span>WasteScore</span
            ><b>{{ Math.round(pvsTooltip.data.wasteScore) }}</b>
          </div>
        </div>
      </div>

      <aside class="st4d-side">
        <div class="st4d-group">
          <strong>Couches</strong>
          <label><input v-model="layersVis.tubes" type="checkbox" /> Trajectoires (tubes)</label>
          <div v-if="layersVis.tubes && kindLegend.length" class="st4d-kind-legend">
            <button
              v-for="item in kindLegend"
              :key="item.kind"
              type="button"
              class="st4d-kind-chip"
              :class="{ off: hiddenKinds.has(item.kind) }"
              :title="'Afficher/masquer ' + item.kind"
              @click="toggleKind(item.kind)"
            >
              <span class="sw" :style="{ background: item.color }"></span>
              <span>{{ item.kind }} ({{ item.count }})</span>
            </button>
            <div class="st4d-kind-hint">dégradé clair ● spawn → sombre ▸ fin</div>
          </div>
          <label><input v-model="layersVis.obstacles" type="checkbox" /> Obstacles décor (portiques)</label>
          <label><input v-model="layersVis.needles" type="checkbox" /> Tirs ennemis (aiguilles)</label>
          <label><input v-model="layersVis.veils" type="checkbox" /> Laser boss (voile)</label>
          <label><input v-model="layersVis.tele" type="checkbox" /> Télégraphies (charge)</label>
          <label><input v-model="layersVis.voxels" type="checkbox" /> Densité (isosurface)</label>
          <label><input v-model="layersVis.safes" type="checkbox" /> Zones mortes (≥8 s)</label>
          <label><input v-model="showContours" type="checkbox" /> Contours volumes (isolignes)</label>
          <label><input v-model="layersVis.ship" type="checkbox" /> Vaisseau &amp; atteignable</label>
          <label><input v-model="layersVis.giProbes" type="checkbox" /> Probes GI (5×4×32 · C8 BVH)</label>
          <div
            v-if="layersVis.giProbes"
            style="font-size: 11px; line-height: 1.5; margin: 4px 0 2px 16px; opacity: 0.92"
          >
            <div>
              <span style="color: #fde047">●</span> Axe central : <b>{{ giCounts.axis }}</b>
            </div>
            <div>
              <span style="color: #4ade80">●</span> Intérieur portique : <b>{{ giCounts.inner }}</b>
            </div>
            <div>
              <span style="color: #22d3ee">●</span> Côtés extérieurs : <b>{{ giCounts.outer }}</b>
            </div>
            <div>
              <span style="color: #c084fc">●</span> Plafond Ω : <b>{{ giCounts.top }}</b>
            </div>
            <div>
              <span style="color: #f97316">●</span> Relocalisées BVH :
              <b style="color: #f97316">{{ giCounts.relocated }}</b>
            </div>
            <div>
              <span style="color: #ef4444">●</span> Bloquées / BF&gt;25% :
              <b style="color: #ef4444">{{ giCounts.blocked }} / {{ giCounts.backfaceBad }}</b>
            </div>
            <div style="opacity: 0.78">
              Total 1 période (355m) : <b>{{ giCounts.total }}</b> · garde min
              <b>{{ giCounts.minClearanceM }}m</b> (proches &lt;1m : {{ giCounts.near }})
            </div>
          </div>
          <label><input v-model="layersVis.giBvhDebug" type="checkbox" /> Debug BVH &amp; Émissifs GI</label>
          <div
            v-if="layersVis.giBvhDebug"
            style="font-size: 11px; line-height: 1.5; margin: 4px 0 2px 16px; opacity: 0.92"
          >
            <div>
              <span style="color: #94a3b8">■</span> Maillages Three.js : <b>{{ giCounts.solidTris }}</b> tris
            </div>
            <div>
              <span style="color: #34d399">□</span> Feuilles BVH (Ω) : <b>{{ giCounts.bvhLeaves }}</b> boîtes
            </div>
            <div>
              <span style="color: #fb923c">●</span> Émetteurs HDR :
              <b>{{ giCounts.emitters }}</b> (flare/strobe/lanterne)
            </div>
          </div>
          <label><input v-model="layersVis.pvsVisibility" type="checkbox" /> Couche Visibilité PVS</label>
          <div
            v-if="layersVis.pvsVisibility"
            style="font-size: 11px; line-height: 1.5; margin: 4px 0 2px 16px; opacity: 0.92"
          >
            <div>
              <span style="color: #22c55e">■</span> Utile (HERO/LOW_ROI) : <b>{{ pvsCounts.useful }}</b>
            </div>
            <div>
              <span style="color: #f59e0b">■</span> Secondaire / Photo : <b>{{ pvsCounts.secondary }}</b>
            </div>
            <div>
              <span style="color: #ef4444">■</span> Mort 0 % (DEAD) :
              <b style="color: #ef4444">{{ pvsCounts.dead }}</b>
            </div>
            <div style="opacity: 0.8">
              Tris gaspillés : <b>{{ pvsCounts.wastedTris }}</b> / {{ pvsCounts.totalTris }}
            </div>
          </div>
        </div>

        <div class="st4d-group">
          <strong>Paramètres</strong>
          <label
            >Seuil densité: <b>{{ voxelThresh }}</b>
            <input v-model.number="voxelThresh" type="range" min="1" max="8" step="1" />
          </label>
          <label
            >Passé: <b>{{ pastWindow >= 110 ? 'tout' : pastWindow + ' s' }}</b>
            <input v-model.number="pastWindow" type="range" min="1" max="110" step="1" />
          </label>
          <label
            >Futur: <b>{{ futureWindow >= 110 ? 'tout' : futureWindow + ' s' }}</b>
            <input v-model.number="futureWindow" type="range" min="1" max="110" step="1" />
          </label>
          <label
            >Réaction Δt: <b>{{ reachDt.toFixed(2) }} s</b>
            <input v-model.number="reachDt" type="range" min="0" max="2" step="0.05" />
          </label>
        </div>

        <div class="st4d-group st4d-diag">
          <strong>Diagnostics coupe</strong>
          <div>
            <span>Phase</span><b>{{ diag.phase }}</b>
          </div>
          <div>
            <span>Plancher</span><b>{{ diag.floorY }}</b>
          </div>
          <div>
            <span>Vitesse</span><b>{{ diag.speed }}</b>
          </div>
          <div>
            <span>Menaces</span><b>{{ diag.threats }}</b>
          </div>
          <div>
            <span>Densité P(t)</span><b>{{ diag.density }}</b>
          </div>
          <div>
            <span>Pire zone morte</span><b>{{ diag.worstSafe }}</b>
          </div>
          <div>
            <span>Espace libre</span><b :class="diag.unfairTone">{{ diag.unfairLabel }}</b>
          </div>
          <div>
            <span>Murs (&lt;15%)</span><b>{{ diag.unfairSlicesTotal }} tranches</b>
          </div>
        </div>
      </aside>
    </div>

    <div class="st4d-timeline">
      <div class="st4d-tl-row">
        <button type="button" @click="playing = !playing">{{ playing ? 'Pause' : 'Lecture' }}</button>
        <button
          type="button"
          :class="{ active: playSpeed === -1 }"
          @click="
            playSpeed = -1;
            playing = true;
          "
        >
          &lt;&lt;
        </button>
        <button
          type="button"
          :class="{ active: playSpeed === 0.25 }"
          @click="
            playSpeed = 0.25;
            playing = true;
          "
        >
          ×0,25
        </button>
        <button
          type="button"
          :class="{ active: playSpeed === 1 }"
          @click="
            playSpeed = 1;
            playing = true;
          "
        >
          ×1
        </button>
        <input
          v-model.number="playhead"
          type="range"
          min="0"
          :max="runDuration"
          step="0.05"
          class="st4d-scrub"
          @input="setSectionPoint(playhead)"
        />
        <span class="st4d-tinfo">t = {{ playhead.toFixed(1) }} / {{ runDuration.toFixed(1) }} s</span>
      </div>
      <div class="st4d-ab-row">
        <template v-if="selMode === 'range'">
          <span class="st4d-ab-tag a">A</span>
          <span class="st4d-tinfo st4d-ab-val">{{ sectionA.toFixed(1) }} s</span>
          <span class="st4d-tinfo">→</span>
          <span class="st4d-ab-tag b">B</span>
          <span class="st4d-tinfo st4d-ab-val">{{ sectionB.toFixed(1) }} s</span>
          <span class="st4d-tinfo">(Δ {{ (sectionB - sectionA).toFixed(1) }} s)</span>
        </template>
        <template v-else-if="selMode === 'point'">
          <span class="st4d-ab-tag a">A</span>
          <span class="st4d-tinfo st4d-ab-val">{{ sectionA.toFixed(1) }} s</span>
          <span class="st4d-tinfo">(1 slice)</span>
        </template>
        <span v-else class="st4d-tinfo st4d-ab-empty">Aucune sélection (0 slice)</span>
        <button
          v-if="selMode !== 'none'"
          type="button"
          title="Effacer la sélection (0 slice)"
          @click="resetSectionAB"
        >
          Effacer (0)
        </button>
        <span class="st4d-tinfo st4d-ab-hint"
          >Clic : A (efface l'ancien) · Cliquer-glisser : [A..B] · Double-clic : effacer</span
        >
      </div>
      <canvas
        ref="timelineRef"
        width="1200"
        height="64"
        class="st4d-tl-canvas"
        :style="{ cursor: timelineCursor }"
        title="Clic: placer t · Cliquer-glisser (gauche/droite): sélectionner [A..B] · Double-clic: Tout [0..T]"
        @pointerdown="onTimelinePointerDown"
        @pointermove="onTimelinePointerMove"
        @pointerup="onTimelinePointerUp"
        @pointercancel="onTimelinePointerUp"
        @pointerleave="onTimelinePointerLeave"
        @dblclick="onTimelineDblClick"
      ></canvas>
    </div>
  </div>
</template>
