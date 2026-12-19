/**
 * Pure deterministic layout, 0-GC live spring simulation, Maevyn actor walker & diff engine
 * for `CoherenceGraphViewer.vue`. Zero external dependencies.
 */

export const LAYERS = ['core', 'physics', 'entities', 'gameplay', 'graphics', 'audio', 'input', 'ui', 'app'];

export const PARADIGMS = [
  'pure-math-spec',
  'fsm-sim-outbox',
  'binary-codec',
  'glsl-shader-material',
  'three-material-patch',
  'procedural-baker',
  'dom-ui-view',
  'debug-inspector',
  'orchestrator-app',
];

export const GOLDEN_ANGLE = 137.508;

export const LAYER_HUES = Object.fromEntries(
  LAYERS.map((l, i) => [l, Number(((i * GOLDEN_ANGLE) % 360).toFixed(2))])
);

export const PARADIGM_HUES = Object.fromEntries(
  PARADIGMS.map((p, i) => [p, Number((((i + 0.5) * GOLDEN_ANGLE) % 360).toFixed(2))])
);

export function hueDistance(h1, h2) {
  const d = Math.abs((h1 ?? 0) - (h2 ?? 0)) % 360;
  return d > 180 ? 360 - d : d;
}

export function nodeHue(node, lens) {
  return lens === 'paradigm' ? (PARADIGM_HUES[node.paradigm] ?? 200) : (LAYER_HUES[node.layer] ?? 200);
}

export function hsl(hue, sat = 74, light = 58, alpha = 1) {
  return alpha < 1 ? `hsla(${hue}, ${sat}%, ${light}%, ${alpha})` : `hsl(${hue}, ${sat}%, ${light}%)`;
}

export function nodeRadius(loc) {
  return Math.max(3.5, Math.min(13.5, 2.8 + Math.log2(Math.max(8, loc || 16)) * 0.92));
}

export function maevynDwell(effectiveDeg) {
  const excess = Math.max(0, (effectiveDeg || 0) - 7) / 6;
  return (1 + (effectiveDeg || 0) / 3) * (1 + 5 * excess ** 1.8);
}

export function maevynTravel(u, v) {
  const dLayer = hueDistance(LAYER_HUES[u?.layer], LAYER_HUES[v?.layer]);
  const dPara = hueDistance(PARADIGM_HUES[u?.paradigm], PARADIGM_HUES[v?.paradigm]);
  return 1.5 + (0.5 * dLayer + 0.5 * dPara) / 90;
}

function hashStr(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

function seedCoordsForNode(node, width, height) {
  const cx = width / 2;
  const cy = height / 2;
  const rx = Math.max(40, width * 0.32);
  const ry = Math.max(40, height * 0.32);
  const li = Math.max(0, LAYERS.indexOf(node.layer));
  const baseAngle = (li / LAYERS.length) * Math.PI * 2 - Math.PI / 2;
  const h = hashStr(node.id);
  const jitterA = ((h & 0xffff) / 65535 - 0.5) * 0.85;
  const radial = 0.24 + (((h >>> 16) & 0xffff) / 65535) * 0.52;
  return {
    ax: cx + Math.cos(baseAngle) * rx * 0.46,
    ay: cy + Math.sin(baseAngle) * ry * 0.46,
    x: cx + Math.cos(baseAngle + jitterA) * rx * radial,
    y: cy + Math.sin(baseAngle + jitterA) * ry * radial,
  };
}

/** Computes stratified 9-layer DAG layout (core -> app) matching `coherence_svg.mjs`. */
export function computeStratifiedLayout(nodes, width, height) {
  const padY = 30;
  const leftPad = Math.max(66, Math.min(82, width * 0.14));
  const rightPad = 24;
  const byLayer = new Map(LAYERS.map((l) => [l, []]));
  for (const n of nodes) (byLayer.get(n.layer) || byLayer.get('app')).push(n);

  const active = LAYERS.filter((l) => (byLayer.get(l)?.length || 0) > 0);
  const usableH = Math.max(60, height - padY * 2);
  const usableW = Math.max(60, width - leftPad - rightPad);
  const positions = new Map();
  const bands = [];

  active.forEach((layer, li) => {
    const rows = byLayer
      .get(layer)
      .slice()
      .sort((a, b) => b.effectiveDeg - a.effectiveDeg || a.id.localeCompare(b.id));
    const yBase = padY + (active.length === 1 ? usableH / 2 : (li / (active.length - 1)) * usableH);
    bands.push({ layer, y: yBase, count: rows.length });
    const jitterAmp = Math.min(10, usableH / Math.max(10, active.length * 2.6));
    rows.forEach((n, idx) => {
      const frac = rows.length === 1 ? 0.5 : idx / (rows.length - 1);
      const jitter = ((idx % 3) - 1) * jitterAmp;
      positions.set(n.id, {
        x: leftPad + frac * usableW,
        y: Math.max(padY, Math.min(height - padY, yBase + jitter)),
        r: nodeRadius(n.loc),
      });
    });
  });

  return { positions, bands };
}

function fitBoundingBox(xs, ys, count, width, height, pad = 26) {
  if (count === 0) return;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < count; i++) {
    if (xs[i] < minX) minX = xs[i];
    if (xs[i] > maxX) maxX = xs[i];
    if (ys[i] < minY) minY = ys[i];
    if (ys[i] > maxY) maxY = ys[i];
  }
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const usableW = Math.max(40, width - pad * 2);
  const usableH = Math.max(40, height - pad * 2);
  const cx = width / 2;
  const cy = height / 2;
  for (let i = 0; i < count; i++) {
    xs[i] = count > 1 ? pad + ((xs[i] - minX) / spanX) * usableW : cx;
    ys[i] = count > 1 ? pad + ((ys[i] - minY) / spanY) * usableH : cy;
  }
}

function stepPhysicsArrays(sim, dtScale) {
  const { count, xs, ys, vx, vy, anchorX, anchorY, edgeU, edgeV, edgeCount, width, height, dragIdx } = sim;
  if (count === 0) return;
  const cx = width / 2;
  const cy = height / 2;
  const area = Math.max(12000, width * height);
  const k = Math.sqrt(area / Math.max(10, count)) * 0.72;
  const repulse = k * k * 0.28;
  const pad = 26;

  for (let i = 0; i < count; i++) {
    vx[i] *= 0.84;
    vy[i] *= 0.84;
    vx[i] += ((anchorX[i] - xs[i]) * 0.016 + (cx - xs[i]) * 0.015) * dtScale;
    vy[i] += ((anchorY[i] - ys[i]) * 0.016 + (cy - ys[i]) * 0.015) * dtScale;
  }

  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      const dx = xs[i] - xs[j];
      const dy = ys[i] - ys[j];
      const d2 = dx * dx + dy * dy + 22;
      const f = (repulse / d2) * 0.042 * dtScale;
      vx[i] += dx * f;
      vy[i] += dy * f;
      vx[j] -= dx * f;
      vy[j] -= dy * f;
    }
  }

  for (let e = 0; e < edgeCount; e++) {
    const u = edgeU[e];
    const v = edgeV[e];
    const dx = xs[v] - xs[u];
    const dy = ys[v] - ys[u];
    const dist = Math.hypot(dx, dy) || 1;
    const pull = ((dist - k * 0.58) / dist) * 0.036 * dtScale;
    vx[u] += dx * pull;
    vy[u] += dy * pull;
    vx[v] -= dx * pull;
    vy[v] -= dy * pull;
  }

  // Soft elastic boundary margin (no hard wall pinning!)
  for (let i = 0; i < count; i++) {
    if (i === dragIdx) {
      vx[i] = 0;
      vy[i] = 0;
      continue;
    }
    const maxV = 12;
    const sp = Math.hypot(vx[i], vy[i]);
    if (sp > maxV) {
      const s = maxV / sp;
      vx[i] *= s;
      vy[i] *= s;
    }
    xs[i] += vx[i];
    ys[i] += vy[i];
    if (xs[i] < pad) vx[i] += (pad - xs[i]) * 0.14;
    else if (xs[i] > width - pad) vx[i] -= (xs[i] - (width - pad)) * 0.14;
    if (ys[i] < pad) vy[i] += (pad - ys[i]) * 0.14;
    else if (ys[i] > height - pad) vy[i] -= (ys[i] - (height - pad)) * 0.14;
  }
}

/** Creates a 0-GC live damped spring simulation for Organic mode (60 fps + drag + kinetic shocks). */
export function createSpringSim(width = 820, height = 520) {
  const sim = {
    width,
    height,
    count: 0,
    edgeCount: 0,
    ids: [],
    idxMap: new Map(),
    xs: new Float64Array(0),
    ys: new Float64Array(0),
    vx: new Float64Array(0),
    vy: new Float64Array(0),
    anchorX: new Float64Array(0),
    anchorY: new Float64Array(0),
    radii: new Float64Array(0),
    locs: new Float64Array(0),
    edgeU: new Int32Array(0),
    edgeV: new Int32Array(0),
    prevEdgeKeys: new Set(),
    dragIdx: -1,
  };

  function resize(w, h) {
    if (w === sim.width && h === sim.height) return;
    const sx = sim.width > 0 ? w / sim.width : 1;
    const sy = sim.height > 0 ? h / sim.height : 1;
    sim.width = w;
    sim.height = h;
    for (let i = 0; i < sim.count; i++) {
      sim.xs[i] *= sx;
      sim.ys[i] *= sy;
      sim.anchorX[i] *= sx;
      sim.anchorY[i] *= sy;
    }
  }

  function syncGraph(nodes, edges, { settleSteps = 0 } = {}) {
    const prevPos = new Map();
    const prevLoc = new Map();
    for (let i = 0; i < sim.count; i++) {
      prevPos.set(sim.ids[i], [sim.xs[i], sim.ys[i], sim.vx[i], sim.vy[i]]);
      prevLoc.set(sim.ids[i], sim.locs[i]);
    }
    const hadPrev = sim.count > 0;
    const nCount = nodes.length;
    sim.count = nCount;
    sim.ids = nodes.map((n) => n.id);
    sim.idxMap = new Map(sim.ids.map((id, i) => [id, i]));
    sim.xs = new Float64Array(nCount);
    sim.ys = new Float64Array(nCount);
    sim.vx = new Float64Array(nCount);
    sim.vy = new Float64Array(nCount);
    sim.anchorX = new Float64Array(nCount);
    sim.anchorY = new Float64Array(nCount);
    sim.radii = new Float64Array(nCount);
    sim.locs = new Float64Array(nCount);
    sim.dragIdx = -1;

    const addedIds = new Set();
    const locShockIds = new Set();

    for (let i = 0; i < nCount; i++) {
      const n = nodes[i];
      const seed = seedCoordsForNode(n, sim.width, sim.height);
      sim.anchorX[i] = seed.ax;
      sim.anchorY[i] = seed.ay;
      sim.radii[i] = nodeRadius(n.loc);
      sim.locs[i] = n.loc;
      const prev = prevPos.get(n.id);
      if (prev) {
        sim.xs[i] = prev[0];
        sim.ys[i] = prev[1];
        sim.vx[i] = prev[2] * 0.5;
        sim.vy[i] = prev[3] * 0.5;
        const oldLoc = prevLoc.get(n.id) || 1;
        if (Math.abs(n.loc - oldLoc) / Math.max(10, oldLoc) > 0.1) {
          locShockIds.add(n.id);
          const ang = (hashStr(n.id) % 360) * (Math.PI / 180);
          sim.vx[i] += Math.cos(ang) * 4.5;
          sim.vy[i] += Math.sin(ang) * 4.5;
        }
      } else {
        sim.xs[i] = seed.x;
        sim.ys[i] = seed.y;
        if (hadPrev) {
          addedIds.add(n.id);
          const ang = (hashStr(n.id) % 360) * (Math.PI / 180);
          sim.vx[i] = Math.cos(ang) * 5.2;
          sim.vy[i] = Math.sin(ang) * 5.2;
        }
      }
    }

    const pairs = [];
    const nextEdgeKeys = new Set();
    const addedEdges = [];
    for (const e of edges) {
      const u = sim.idxMap.get(e.from);
      const v = sim.idxMap.get(e.to);
      if (u === undefined || v === undefined || u === v) continue;
      pairs.push([u, v]);
      const key = `${e.from}->${e.to}`;
      nextEdgeKeys.add(key);
      if (hadPrev && !sim.prevEdgeKeys.has(key)) {
        addedEdges.push(e);
        sim.vx[u] += (sim.xs[v] - sim.xs[u]) * 0.03;
        sim.vy[u] += (sim.ys[v] - sim.ys[u]) * 0.03;
      }
    }
    const removedEdges = [];
    if (hadPrev) {
      for (const oldKey of sim.prevEdgeKeys) {
        if (!nextEdgeKeys.has(oldKey)) {
          const [from, to] = oldKey.split('->');
          removedEdges.push({ from, to });
        }
      }
    }
    sim.prevEdgeKeys = nextEdgeKeys;
    sim.edgeCount = pairs.length;
    sim.edgeU = new Int32Array(pairs.length);
    sim.edgeV = new Int32Array(pairs.length);
    for (let i = 0; i < pairs.length; i++) {
      sim.edgeU[i] = pairs[i][0];
      sim.edgeV[i] = pairs[i][1];
    }

    if (settleSteps > 0) {
      for (let s = 0; s < settleSteps; s++) stepPhysicsArrays(sim, 1);
      fitBoundingBox(sim.xs, sim.ys, sim.count, sim.width, sim.height, 26);
    }

    return { addedIds, locShockIds, addedEdges, removedEdges };
  }

  function step(dtScale = 1) {
    stepPhysicsArrays(sim, dtScale);
  }

  function setDrag(id, x, y) {
    const idx = sim.idxMap.get(id);
    if (idx === undefined) return;
    sim.dragIdx = idx;
    sim.xs[idx] = Math.max(18, Math.min(sim.width - 18, x));
    sim.ys[idx] = Math.max(18, Math.min(sim.height - 18, y));
    sim.vx[idx] = 0;
    sim.vy[idx] = 0;
  }

  function releaseDrag() {
    sim.dragIdx = -1;
  }

  function toPositionMap(out = new Map()) {
    out.clear();
    for (let i = 0; i < sim.count; i++) {
      out.set(sim.ids[i], { x: sim.xs[i], y: sim.ys[i], r: sim.radii[i] });
    }
    return out;
  }

  return { sim, resize, syncGraph, step, setDrag, releaseDrag, toPositionMap };
}

/** Deterministic organic layout (one-shot wrapper over the spring solver + soft bounding-box fit). */
export function computeOrganicLayout(nodes, edges, width, height, { iterations = 80 } = {}) {
  const engine = createSpringSim(width, height);
  engine.syncGraph(nodes, edges, { settleSteps: iterations });
  return { positions: engine.toPositionMap(), bands: [] };
}

/** Creates 1-2 Maevyn actor light-impulses moving at speed ∝ 1 / (dwell(d_eff) + travel(Δhue)). */
export function createMaevynActors(count = 2) {
  const actors = [];
  for (let i = 0; i < count; i++) {
    actors.push({
      id: i,
      fromId: null,
      toId: null,
      progress: 0,
      speed: 0.015,
      hue: i === 0 ? 195 : 320,
      cost: 3,
      trail: [],
    });
  }

  function pickNextEdge(actor, snap, adj, nodeMap) {
    if (!snap || snap.nodes.length === 0) return;
    let cur = actor.toId && nodeMap.has(actor.toId) ? actor.toId : null;
    if (!cur) {
      const idx = (actor.id * 37 + 7) % snap.nodes.length;
      cur = snap.nodes[idx].id;
    }
    const neighbors = adj.get(cur);
    if (!neighbors || neighbors.length === 0) {
      actor.fromId = cur;
      actor.toId = cur;
      actor.progress = 0;
      return;
    }
    const nextIdx = Math.floor(Math.random() * neighbors.length);
    const next = neighbors[nextIdx];
    const u = nodeMap.get(cur);
    const v = nodeMap.get(next);
    const cost = maevynDwell(u?.effectiveDeg) + maevynTravel(u, v);
    actor.fromId = cur;
    actor.toId = next;
    actor.progress = 0;
    actor.cost = cost;
    // Speed inversely proportional to real Maevyn cognitive cost (clamped for visual clarity)
    actor.speed = Math.max(0.004, Math.min(0.048, 0.14 / Math.max(2.5, cost)));
  }

  function advance(snap, adj, nodeMap, positions) {
    for (const a of actors) {
      if (!a.fromId || !a.toId || !positions.has(a.fromId) || !positions.has(a.toId)) {
        pickNextEdge(a, snap, adj, nodeMap);
      }
      a.progress += a.speed;
      if (a.progress >= 1) pickNextEdge(a, snap, adj, nodeMap);
      const p1 = positions.get(a.fromId);
      const p2 = positions.get(a.toId);
      if (p1 && p2) {
        const x = p1.x + (p2.x - p1.x) * a.progress;
        const y = p1.y + (p2.y - p1.y) * a.progress;
        a.trail.push({ x, y });
        if (a.trail.length > 10) a.trail.shift();
      }
    }
    return actors;
  }

  return { actors, advance };
}

/** Computes visual diff between two expanded snapshots (for Morphing & Diff mode). */
export function computeVisualDiff(before, after) {
  const bNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const aNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const bEdges = new Map(before.edges.map((e) => [`${e.from}->${e.to}`, e]));
  const aEdges = new Map(after.edges.map((e) => [`${e.from}->${e.to}`, e]));

  const addedNodes = new Set();
  const removedNodes = new Set();
  for (const id of aNodes.keys()) if (!bNodes.has(id)) addedNodes.add(id);
  for (const id of bNodes.keys()) if (!aNodes.has(id)) removedNodes.add(id);

  const edgeMoves = [];
  for (const [key, ae] of aEdges.entries()) {
    if (bEdges.has(key)) continue;
    let type = '+dag-ok';
    if (ae.status === 'cycle-scc') type = '+cycle';
    else if (ae.status === 'layer-violation') type = '+violation';
    else if (aNodes.get(ae.from)?.paradigm !== aNodes.get(ae.to)?.paradigm) type = '+cross-paradigm';
    edgeMoves.push({ from: ae.from, to: ae.to, type });
  }
  for (const [key, be] of bEdges.entries()) {
    if (!aEdges.has(key)) edgeMoves.push({ from: be.from, to: be.to, type: '-pruned' });
  }

  return {
    deltaCStruct: Number((after.summary.cStruct - before.summary.cStruct).toFixed(4)),
    deltaScc: after.summary.sccCount - before.summary.sccCount,
    deltaViolations: after.summary.violationCount - before.summary.violationCount,
    deltaTangle: after.summary.tangleCount - before.summary.tangleCount,
    addedNodes,
    removedNodes,
    edgeMoves,
  };
}

/** Normalizes an imported local snapshot JSON (`coherence:snap:pre` or `coherence:report --json`). */
export function normalizeImportedSnapshot(raw, label = 'Import JSON') {
  const src = raw?.after?.nodes ? raw.after : raw;
  if (!src || !Array.isArray(src.nodes) || !Array.isArray(src.edges) || !src.summary) {
    throw new Error('JSON invalide : attendu un snapshot IBCG (nodes, edges, summary)');
  }
  return {
    tag: label,
    commit: 'local',
    date: (src.timestamp || '').slice(0, 10) || 'local',
    summary: src.summary,
    sccs: src.sccs || [],
    nodes: src.nodes,
    edges: src.edges,
    implicitEdges: src.implicitEdges || [],
  };
}
