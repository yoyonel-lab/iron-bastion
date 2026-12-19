import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as espree from 'espree';

export const LAYERS = Object.freeze([
  'core',
  'physics',
  'entities',
  'gameplay',
  'graphics',
  'audio',
  'input',
  'ui',
  'app',
]);

export const PARADIGMS = Object.freeze([
  'pure-math-spec',
  'fsm-sim-outbox',
  'binary-codec',
  'glsl-shader-material',
  'three-material-patch',
  'procedural-baker',
  'dom-ui-view',
  'debug-inspector',
  'orchestrator-app',
]);

export const GOLDEN_ANGLE = 137.508;

export const LAYER_HUES = Object.freeze(
  Object.fromEntries(LAYERS.map((l, i) => [l, Number(((i * GOLDEN_ANGLE) % 360).toFixed(2))]))
);

export const PARADIGM_HUES = Object.freeze(
  Object.fromEntries(PARADIGMS.map((p, i) => [p, Number((((i + 0.5) * GOLDEN_ANGLE) % 360).toFixed(2))]))
);

export const WEIGHTS = Object.freeze({
  tangle: 0.25,
  walk: 0.25,
  acyclic: 0.2,
  mass: 0.15,
  boundary: 0.1,
  cohesion: 0.05,
});

export const FORBIDDEN_LAYER_EDGES = Object.freeze({
  core: new Set(['physics', 'entities', 'gameplay', 'graphics', 'audio', 'input', 'ui', 'app']),
  physics: new Set(['graphics', 'audio', 'ui', 'app', 'input', 'entities']),
  entities: new Set(['gameplay', 'audio', 'ui', 'app', 'input']),
  gameplay: new Set(['audio', 'ui', 'graphics', 'app']),
  graphics: new Set(['audio', 'input', 'app', 'gameplay', 'ui', 'entities']),
  audio: new Set(['graphics', 'physics', 'gameplay', 'ui', 'app', 'entities']),
  input: new Set(['gameplay', 'audio', 'ui', 'graphics', 'app', 'physics']),
  ui: new Set(['gameplay', 'physics', 'entities', 'graphics', 'audio', 'input', 'app']),
  app: new Set(),
});

const GAMEPLAY_FORBIDDEN_INPUT = /^src\/input\/(haptics|gamepad|touchControls|keyboardMouse)/;
const LAYER_EXCEPTIONS = new Set(['src/ui/shadowInspectorPanel.js']);

const CONTROL_NODES = new Set([
  'IfStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
  'SwitchStatement',
  'ConditionalExpression',
  'CatchClause',
]);

export function hueDistance(h1, h2) {
  const d = Math.abs((h1 ?? 0) - (h2 ?? 0)) % 360;
  return d > 180 ? 360 - d : d;
}

export function resolveLayer(relPath) {
  const norm = relPath.replace(/\\/g, '/');
  if (norm === 'src/main.js') return 'app';
  const m = norm.match(/^src\/([^/]+)\//);
  if (m && LAYERS.includes(m[1])) return m[1];
  return 'app';
}

export function classifyParadigm(relPath, src, layer) {
  if (/Debug|Inspector|Viz|vramAudit/i.test(relPath)) return 'debug-inspector';
  if (layer === 'app' || /(?:GraphicEngine|AudioEngine|SoundEngine)\.js$/.test(relPath)) {
    return 'orchestrator-app';
  }
  if (layer === 'ui' || /\bdocument\.(getElementById|querySelector|createElement)\b/.test(src)) {
    return 'dom-ui-view';
  }
  if (/\bShaderMaterial\b/.test(src)) return 'glsl-shader-material';
  if (/\bonBeforeCompile\b/.test(src)) return 'three-material-patch';
  const codeNoComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
  if (/\bnew\s+DataView\b/.test(codeNoComments) || /(?:Binary|Format|Codec)\.js$|\/replay\.js$/i.test(relPath)) {
    return 'binary-codec';
  }
  if (
    /Baker|Bake|Unwrap|textures\.js|scenery|Atlas|ProcTex|Geometry/i.test(relPath) ||
    /\b(CanvasTexture|DataTexture|Data3DTexture|BufferGeometry)\b/.test(src)
  ) {
    return 'procedural-baker';
  }
  if (layer === 'gameplay' || layer === 'physics' || /\boutbox\b/.test(src)) return 'fsm-sim-outbox';
  return 'pure-math-spec';
}

function collectAstMetrics(ast, relPath) {
  const imports = [];
  let cognitiveEst = 0;

  function visit(node, depth) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, depth);
      return;
    }
    recordImportNode(node, relPath, imports);
    let nextDepth = depth;
    if (CONTROL_NODES.has(node.type)) {
      cognitiveEst += 1 + depth;
      nextDepth = depth + 1;
    } else if (node.type === 'LogicalExpression') {
      cognitiveEst += 1;
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'start' || key === 'end') continue;
      const val = node[key];
      if (val && typeof val === 'object') visit(val, nextDepth);
    }
  }

  visit(ast, 0);
  return { imports, cognitiveEst };
}

function recordImportNode(node, relPath, imports) {
  if (node.type === 'ImportDeclaration' && node.source?.value) {
    imports.push({
      spec: node.source.value,
      kind: 'static',
      symbols: Math.max(1, node.specifiers?.length || 1),
    });
  } else if (node.type === 'ExportNamedDeclaration' && node.source?.value) {
    imports.push({
      spec: node.source.value,
      kind: 'static',
      symbols: Math.max(1, node.specifiers?.length || 1),
    });
  } else if (node.type === 'ExportAllDeclaration' && node.source?.value) {
    imports.push({ spec: node.source.value, kind: 'static', symbols: 2 });
  } else if (
    node.type === 'ImportExpression' &&
    node.source?.type === 'Literal' &&
    typeof node.source.value === 'string'
  ) {
    imports.push({ spec: node.source.value, kind: 'dynamic', symbols: 1 });
  }
}

function extractImplicitSignals(src) {
  const outbox = new Set();
  const domIds = new Set();
  const matKeys = new Set();
  const windowGlobals = new Set();

  for (const m of src.matchAll(/\btype\s*:\s*['"]([a-zA-Z0-9_:-]+)['"]/g)) outbox.add(m[1]);
  for (const m of src.matchAll(/\bcase\s+['"]([a-zA-Z0-9_:-]+)['"]\s*:/g)) outbox.add(m[1]);
  for (const m of src.matchAll(/\bgetElementById\(\s*['"]([a-zA-Z0-9_-]+)['"]\s*\)/g)) domIds.add(m[1]);
  for (const m of src.matchAll(/(?:\.|['"])([a-z][a-zA-Z0-9_]*Mat)\b/g)) matKeys.add(m[1]);
  for (const m of src.matchAll(/\bwindow\.(__[a-zA-Z0-9_]+)\b/g)) windowGlobals.add(m[1]);

  return {
    outbox: [...outbox],
    domIds: [...domIds],
    matKeys: [...matKeys],
    windowGlobals: [...windowGlobals],
  };
}

export function parseModuleSource(relPath, src) {
  const lines = src.split(/\r?\n/);
  const loc = lines.filter((l) => l.trim().length > 0).length;
  const layer = resolveLayer(relPath);
  const paradigm = classifyParadigm(relPath, src, layer);

  let ast;
  try {
    ast = espree.parse(src, { ecmaVersion: 2024, sourceType: 'module', loc: false });
  } catch {
    return {
      id: relPath,
      layer,
      paradigm,
      loc,
      totalLines: lines.length,
      cognitiveEst: 0,
      rawImports: [],
      signals: extractImplicitSignals(src),
    };
  }

  const { imports, cognitiveEst } = collectAstMetrics(ast, relPath);
  return {
    id: relPath,
    layer,
    paradigm,
    loc,
    totalLines: lines.length,
    cognitiveEst,
    rawImports: imports,
    signals: extractImplicitSignals(src),
  };
}

function walkJsFiles(rootDir, subDir, extSet) {
  const base = path.join(rootDir, subDir);
  if (!fs.existsSync(base)) return [];
  const out = [];
  const stack = [base];
  while (stack.length > 0) {
    const dir = stack.pop();
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) stack.push(full);
      else if (extSet.has(path.extname(ent.name))) {
        out.push(path.relative(rootDir, full).replace(/\\/g, '/'));
      }
    }
  }
  return out.sort();
}

export function readWorkspaceFiles(rootDir, { includeScripts = false } = {}) {
  const files = walkJsFiles(rootDir, 'src', new Set(['.js']));
  if (includeScripts) {
    files.push(...walkJsFiles(rootDir, 'scripts', new Set(['.mjs', '.js'])));
    files.push(...walkJsFiles(rootDir, 'api', new Set(['.js'])));
  }
  const map = new Map();
  for (const rel of files) {
    map.set(rel, fs.readFileSync(path.join(rootDir, rel), 'utf8'));
  }
  return map;
}

export function readGitRefFiles(rootDir, ref, { includeScripts = false } = {}) {
  const paths = includeScripts ? ['src', 'scripts', 'api'] : ['src'];
  const listOut = execFileSync('git', ['ls-tree', '-r', '--name-only', ref, ...paths], {
    cwd: rootDir,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const files = listOut
    .split(/\r?\n/)
    .filter((f) => f && (f.endsWith('.js') || (includeScripts && f.endsWith('.mjs'))))
    .sort();
  if (files.length === 0) return new Map();

  const batchInput = files.map((f) => `${ref}:${f}`).join('\n') + '\n';
  const raw = execFileSync('git', ['cat-file', '--batch'], {
    cwd: rootDir,
    input: batchInput,
    maxBuffer: 64 * 1024 * 1024,
  });

  return parseCatFileBatch(raw, files);
}

function parseCatFileBatch(buf, files) {
  const map = new Map();
  let offset = 0;
  for (const rel of files) {
    const nl = buf.indexOf(0x0a, offset);
    if (nl < 0) break;
    const header = buf.subarray(offset, nl).toString('utf8');
    offset = nl + 1;
    if (header.endsWith(' missing')) continue;
    const size = Number(header.split(' ')[2]);
    if (!Number.isFinite(size)) break;
    map.set(rel, buf.subarray(offset, offset + size).toString('utf8'));
    offset += size + 1;
  }
  return map;
}

function resolveImportPath(fromId, spec, nodeSet) {
  if (!spec.startsWith('./') && !spec.startsWith('../')) return null;
  const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromId), spec));
  if (nodeSet.has(resolved)) return resolved;
  if (nodeSet.has(`${resolved}.js`)) return `${resolved}.js`;
  return null;
}

function isLayerViolation(srcNode, dstNode) {
  if (LAYER_EXCEPTIONS.has(srcNode.id)) return false;
  if (srcNode.layer === 'gameplay' && GAMEPLAY_FORBIDDEN_INPUT.test(dstNode.id)) return true;
  const forbidden = FORBIDDEN_LAYER_EDGES[srcNode.layer];
  return forbidden ? forbidden.has(dstNode.layer) : false;
}

export function findSccs(nodeIds, adj) {
  let index = 0;
  const indices = new Map();
  const lowlink = new Map();
  const onStack = new Set();
  const stack = [];
  const cycles = [];

  function strongConnect(v) {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const w of adj.get(v) || []) {
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v), lowlink.get(w)));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v), indices.get(w)));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const comp = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        comp.push(w);
      } while (w !== v);
      if (comp.length > 1 || (adj.get(v)?.has(v) ?? false)) {
        cycles.push(comp.sort());
      }
    }
  }

  for (const id of nodeIds) {
    if (!indices.has(id)) strongConnect(id);
  }
  return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

function addChannelPairs(edgeMap, owners, ch, tok) {
  for (let i = 0; i < owners.length; i++) {
    for (let j = i + 1; j < owners.length; j++) {
      const key = `${owners[i]}|${owners[j]}|${ch}`;
      const prev = edgeMap.get(key);
      if (prev) prev.tokens.push(tok);
      else edgeMap.set(key, { from: owners[i], to: owners[j], channel: ch, tokens: [tok] });
    }
  }
}

function indexNodeSignals(tokenIndex, node, channels) {
  for (const ch of channels) {
    const bucket = tokenIndex[ch];
    for (const tok of node.signals[ch]) {
      const list = bucket.get(tok);
      if (list) list.push(node.id);
      else bucket.set(tok, [node.id]);
    }
  }
}

function buildImplicitEdges(nodes) {
  const channels = ['outbox', 'domIds', 'matKeys', 'windowGlobals'];
  const edgeMap = new Map();
  const tokenIndex = Object.fromEntries(channels.map((c) => [c, new Map()]));
  for (const n of nodes) indexNodeSignals(tokenIndex, n, channels);
  for (const ch of channels) {
    for (const [tok, owners] of tokenIndex[ch].entries()) {
      if (owners.length >= 2 && owners.length <= 16) addChannelPairs(edgeMap, owners, ch, tok);
    }
  }
  return [...edgeMap.values()];
}

function computeCoChangeEdges(rootDir, nodeSet, { limit = 100, minCount = 5 } = {}) {
  let out;
  try {
    out = execFileSync('git', ['log', '-n', String(limit), '--name-only', '--pretty=format:---'], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
  } catch {
    return [];
  }
  const counts = new Map();
  for (const chunk of out.split('---')) {
    const files = [...new Set(chunk.split(/\r?\n/).filter((f) => nodeSet.has(f)))].sort();
    if (files.length < 2 || files.length > 25) continue;
    for (let i = 0; i < files.length; i++) {
      for (let j = i + 1; j < files.length; j++) {
        const k = `${files[i]}|${files[j]}`;
        counts.set(k, (counts.get(k) || 0) + 1);
      }
    }
  }
  const edges = [];
  for (const [k, count] of counts.entries()) {
    if (count < minCount) continue;
    const [from, to] = k.split('|');
    edges.push({ from, to, count });
  }
  return edges.sort((a, b) => b.count - a.count);
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function nodeDwell(effectiveDeg) {
  const excess = Math.max(0, effectiveDeg - 7) / 6;
  return (1 + effectiveDeg / 3) * (1 + 5 * excess ** 1.8);
}

export function edgeTravel(u, v) {
  const dLayer = hueDistance(LAYER_HUES[u.layer], LAYER_HUES[v.layer]);
  const dPara = hueDistance(PARADIGM_HUES[u.paradigm], PARADIGM_HUES[v.paradigm]);
  return 1.5 + (0.5 * dLayer + 0.5 * dPara) / 90;
}

export function simulateWalkCost(nodeMap, undirAdj, startIds, { walks = 200, seed = 0x1b570001 } = {}) {
  const candidates = startIds.filter((id) => nodeMap.has(id));
  if (candidates.length === 0) return 0;
  const rng = mulberry32(seed);
  const pActive = new Set([...nodeMap.values()].map((n) => n.paradigm)).size;
  let totalCost = 0;

  for (let w = 0; w < walks; w++) {
    let cur = candidates[Math.floor(rng() * candidates.length)];
    const steps = 4 + Math.floor(rng() * 7);
    const seenParadigms = new Set([nodeMap.get(cur).paradigm]);
    let walkCost = nodeDwell(nodeMap.get(cur).effectiveDeg);

    for (let s = 0; s < steps; s++) {
      const neighbors = undirAdj.get(cur);
      if (!neighbors || neighbors.length === 0) break;
      const next = neighbors[Math.floor(rng() * neighbors.length)];
      const u = nodeMap.get(cur);
      const v = nodeMap.get(next);
      walkCost += edgeTravel(u, v) + nodeDwell(v.effectiveDeg);
      seenParadigms.add(v.paradigm);
      cur = next;
    }

    const integration = 1.02 ** Math.max(0, seenParadigms.size - 1) * 1.002 ** Math.max(0, pActive - 1);
    totalCost += walkCost * integration;
  }

  return Number((totalCost / walks).toFixed(3));
}

function buildUndirectedAdj(nodeIds, edges) {
  const map = new Map(nodeIds.map((id) => [id, new Set()]));
  for (const e of edges) {
    map.get(e.from)?.add(e.to);
    map.get(e.to)?.add(e.from);
  }
  return new Map([...map.entries()].map(([k, s]) => [k, [...s].sort()]));
}

function computeScores(nodes, edges, implicitEdges, sccs, bidirPairs, undirAdj) {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const totalLoc = Math.max(
    1,
    nodes.reduce((s, n) => s + n.loc, 0)
  );

  const avgTanglePenalty =
    nodes.reduce((s, n) => s + (Math.max(0, n.effectiveDeg - 7) / 6) ** 1.8, 0) / Math.max(1, nodes.length);
  const sTangle = 1 / (1 + avgTanglePenalty * 0.45);

  const walkCost = simulateWalkCost(
    nodeMap,
    undirAdj,
    nodes.map((n) => n.id)
  );
  const sWalk = 1 / (1 + Math.log10(1 + Math.max(0, walkCost - 15)) * 0.35);

  const violations = edges.filter((e) => e.status === 'layer-violation');
  const sAcyclic = Math.max(0, 1 - 0.35 * sccs.length - 0.3 * violations.length - 0.08 * bidirPairs.length);

  let heavyLoc = 0;
  let highCogCount = 0;
  let microWrapperCount = 0;
  for (const n of nodes) {
    if (n.loc > 1000) heavyLoc += n.loc * 1.6;
    else if (n.loc > 600) heavyLoc += n.loc;
    if (n.cognitiveEst > 120) highCogCount += 1;
    if (n.loc < 35 && !n.isCoreLeaf && n.outDeg >= 1) microWrapperCount += 1;
  }
  const nCount = Math.max(1, nodes.length);
  const sMass = Math.max(
    0,
    1 - (heavyLoc / totalLoc) * 0.65 - (highCogCount / nCount) * 0.35 - (microWrapperCount / nCount) * 0.35
  );

  const extremeFanOut = nodes.reduce((s, n) => s + Math.max(0, n.outDeg - 20) / 20, 0);
  const implicitRatio = implicitEdges.length / Math.max(1, edges.length + implicitEdges.length);
  const sBoundary = Math.max(0, 1 - extremeFanOut * 0.08 - implicitRatio * 0.45);

  let nonLeafEdges = 0;
  let intraEdges = 0;
  for (const e of edges) {
    const u = nodeMap.get(e.from);
    const v = nodeMap.get(e.to);
    if (v.isCoreLeaf) continue;
    nonLeafEdges += 1;
    if (u.layer === v.layer || u.paradigm === v.paradigm) intraEdges += 1;
  }
  const sCohesion = nonLeafEdges > 0 ? intraEdges / nonLeafEdges : 1;

  const axes = {
    S_tangle: Number(sTangle.toFixed(4)),
    S_walk: Number(sWalk.toFixed(4)),
    S_acyclic: Number(sAcyclic.toFixed(4)),
    S_mass: Number(sMass.toFixed(4)),
    S_boundary: Number(sBoundary.toFixed(4)),
    S_cohesion: Number(sCohesion.toFixed(4)),
  };
  const weighted =
    WEIGHTS.tangle * axes.S_tangle +
    WEIGHTS.walk * axes.S_walk +
    WEIGHTS.acyclic * axes.S_acyclic +
    WEIGHTS.mass * axes.S_mass +
    WEIGHTS.boundary * axes.S_boundary +
    WEIGHTS.cohesion * axes.S_cohesion;

  return {
    cStruct: Number((2 * weighted - 1).toFixed(4)),
    walkCost,
    axes,
    violationsCount: violations.length,
    microWrapperCount,
  };
}

function annotateEdgesAndDegrees(nodes, rawEdges, sccs) {
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const sccMemberSets = sccs.map((c) => new Set(c));
  const layerPairs = new Set();
  for (const e of rawEdges) {
    const u = nodeMap.get(e.from);
    const v = nodeMap.get(e.to);
    if (u.layer !== v.layer) layerPairs.add(`${u.layer}->${v.layer}`);
  }
  const bidirSet = new Set();
  const bidirPairs = [];
  for (const p of layerPairs) {
    const [a, b] = p.split('->');
    if (a < b && layerPairs.has(`${b}->${a}`)) {
      bidirSet.add(`${a}->${b}`);
      bidirSet.add(`${b}->${a}`);
      bidirPairs.push([a, b]);
    }
  }

  const edges = rawEdges.map((e) => {
    const u = nodeMap.get(e.from);
    const v = nodeMap.get(e.to);
    const inCycle = sccMemberSets.some((s) => s.has(e.from) && s.has(e.to));
    let status = 'dag-ok';
    if (inCycle) status = 'cycle-scc';
    else if (isLayerViolation(u, v)) status = 'layer-violation';
    else if (u.layer !== v.layer && bidirSet.has(`${u.layer}->${v.layer}`)) status = 'bidirectional-layer';
    return { ...e, status };
  });

  for (const n of nodes) {
    n.inDeg = 0;
    n.outDeg = 0;
  }
  for (const e of edges) {
    nodeMap.get(e.from).outDeg += 1;
    nodeMap.get(e.to).inDeg += 1;
  }
  for (const n of nodes) {
    n.isCoreLeaf = n.layer === 'core' && n.outDeg <= 1;
    n.deg = n.inDeg + n.outDeg;
    n.effectiveDeg = n.isCoreLeaf ? n.outDeg : n.deg;
  }

  return { edges, bidirPairs };
}

export function analyzeCodebase({ rootDir, includeScripts = false, withCochange = false, filesMap = null } = {}) {
  const sourceMap = filesMap ?? readWorkspaceFiles(rootDir, { includeScripts });
  const nodeIds = [...sourceMap.keys()].sort();
  const nodeSet = new Set(nodeIds);
  const parsed = nodeIds.map((id) => parseModuleSource(id, sourceMap.get(id)));

  const adj = new Map(nodeIds.map((id) => [id, new Set()]));
  const rawEdges = [];
  for (const n of parsed) {
    const seenTargets = new Map();
    for (const imp of n.rawImports) {
      const target = resolveImportPath(n.id, imp.spec, nodeSet);
      if (!target || target === n.id) continue;
      adj.get(n.id).add(target);
      const prev = seenTargets.get(target);
      if (prev) prev.symbols += imp.symbols;
      else seenTargets.set(target, { from: n.id, to: target, kind: imp.kind, symbols: imp.symbols });
    }
    rawEdges.push(...seenTargets.values());
  }

  const sccs = findSccs(nodeIds, adj);
  const { edges, bidirPairs } = annotateEdgesAndDegrees(parsed, rawEdges, sccs);
  const implicitEdges = buildImplicitEdges(parsed);
  const coChangeEdges = withCochange && rootDir ? computeCoChangeEdges(rootDir, nodeSet) : [];
  const undirAdj = buildUndirectedAdj(nodeIds, edges);
  const scores = computeScores(parsed, edges, implicitEdges, sccs, bidirPairs, undirAdj);

  const nodes = parsed.map(({ rawImports: _r, ...rest }) => rest);
  const tangleNodes = nodes.filter((n) => n.effectiveDeg > 7);

  return {
    version: 1,
    timestamp: new Date().toISOString(),
    summary: {
      nodeCount: nodes.length,
      totalLoc: nodes.reduce((s, n) => s + n.loc, 0),
      edgeCount: edges.length,
      implicitEdgeCount: implicitEdges.length,
      coChangeEdgeCount: coChangeEdges.length,
      sccCount: sccs.length,
      violationCount: scores.violationsCount,
      bidirLayerPairCount: bidirPairs.length,
      tangleCount: tangleNodes.length,
      microWrapperCount: scores.microWrapperCount,
      cStruct: scores.cStruct,
      walkCost: scores.walkCost,
      axes: scores.axes,
    },
    sccs,
    bidirPairs,
    nodes,
    edges,
    implicitEdges,
    coChangeEdges,
  };
}

export function analyzeGitRef(rootDir, ref, opts = {}) {
  const filesMap = readGitRefFiles(rootDir, ref, opts);
  return analyzeCodebase({ rootDir, ...opts, filesMap });
}

function verdictFor(delta, direction, eps = 0.0005) {
  if (Math.abs(delta) <= eps) return 'Neutre (=)';
  const improved = direction === '↑' ? delta > 0 : delta < 0;
  return improved ? 'Progression (+)' : 'Régression (-)';
}

function collectTwoHop(seedIds, undirAdj) {
  const visited = new Set(seedIds);
  let frontier = [...seedIds];
  for (let hop = 0; hop < 2; hop++) {
    const next = [];
    for (const id of frontier) {
      for (const nb of undirAdj.get(id) || []) {
        if (!visited.has(nb)) {
          visited.add(nb);
          next.push(nb);
        }
      }
    }
    frontier = next;
  }
  return [...visited].sort();
}

function recordExistingNodeMoves(id, bn, an, nodeMoves, touchedIds) {
  const deltaLoc = an.loc - bn.loc;
  const deltaDeg = an.effectiveDeg - bn.effectiveDeg;
  if (deltaLoc !== 0 || deltaDeg !== 0 || an.paradigm !== bn.paradigm) touchedIds.add(id);
  if (an.paradigm !== bn.paradigm)
    nodeMoves.push({ id, type: 'PARADIGM_SHIFTED', from: bn.paradigm, to: an.paradigm });
  if (bn.effectiveDeg <= 7 && an.effectiveDeg > 7) nodeMoves.push({ id, type: 'NEW_TANGLE_HUB', deltaDeg });
  else if (bn.effectiveDeg > 7 && an.effectiveDeg <= 7) nodeMoves.push({ id, type: 'UNTANGLED', deltaDeg });
  if (deltaLoc >= 40) nodeMoves.push({ id, type: 'SWELLED', deltaLoc });
  else if (deltaLoc <= -40) nodeMoves.push({ id, type: 'SLIMMED', deltaLoc });
}

function collectNodeMoves(bNodes, aNodes, touchedIds) {
  const nodeMoves = [];
  for (const [id, an] of aNodes.entries()) {
    const bn = bNodes.get(id);
    if (!bn) {
      nodeMoves.push({ id, type: 'ADDED', deltaLoc: an.loc, deltaDeg: an.effectiveDeg });
      touchedIds.add(id);
    } else {
      recordExistingNodeMoves(id, bn, an, nodeMoves, touchedIds);
    }
  }
  for (const [id, bn] of bNodes.entries()) {
    if (!aNodes.has(id)) {
      nodeMoves.push({ id, type: 'REMOVED', deltaLoc: -bn.loc, deltaDeg: -bn.effectiveDeg });
      touchedIds.add(id);
    }
  }
  return nodeMoves;
}

function classifyAddedEdge(ae, aNodes) {
  if (ae.status === 'cycle-scc') return '+cycle';
  if (ae.status === 'layer-violation') return '+violation';
  return aNodes.get(ae.from).paradigm !== aNodes.get(ae.to).paradigm ? '+cross-paradigm' : '+dag-ok';
}

function collectEdgeMoves(bEdges, aEdges, aNodes, touchedIds) {
  const edgeMoves = [];
  for (const [k, ae] of aEdges.entries()) {
    if (bEdges.has(k)) continue;
    edgeMoves.push({ from: ae.from, to: ae.to, type: classifyAddedEdge(ae, aNodes), status: ae.status });
    touchedIds.add(ae.from);
    touchedIds.add(ae.to);
  }
  for (const [k, be] of bEdges.entries()) {
    if (aEdges.has(k)) continue;
    edgeMoves.push({ from: be.from, to: be.to, type: '-pruned', status: be.status });
    touchedIds.add(be.from);
    touchedIds.add(be.to);
  }
  return edgeMoves;
}

export function diffGraphs(before, after) {
  const bNodes = new Map(before.nodes.map((n) => [n.id, n]));
  const aNodes = new Map(after.nodes.map((n) => [n.id, n]));
  const bEdges = new Map(before.edges.map((e) => [`${e.from}->${e.to}`, e]));
  const aEdges = new Map(after.edges.map((e) => [`${e.from}->${e.to}`, e]));

  const touchedIds = new Set();
  const nodeMoves = collectNodeMoves(bNodes, aNodes, touchedIds);
  const edgeMoves = collectEdgeMoves(bEdges, aEdges, aNodes, touchedIds);

  const bAdj = buildUndirectedAdj(
    before.nodes.map((n) => n.id),
    before.edges
  );
  const aAdj = buildUndirectedAdj(
    after.nodes.map((n) => n.id),
    after.edges
  );
  const touchedBefore = collectTwoHop(
    [...touchedIds].filter((id) => bNodes.has(id)),
    bAdj
  );
  const touchedAfter = collectTwoHop(
    [...touchedIds].filter((id) => aNodes.has(id)),
    aAdj
  );

  const walkBefore = simulateWalkCost(bNodes, bAdj, touchedBefore, { walks: 160, seed: 0x2c0ffee1 });
  const walkAfter = simulateWalkCost(aNodes, aAdj, touchedAfter, { walks: 160, seed: 0x2c0ffee1 });
  const deltaWalkTouched = Number((walkAfter - walkBefore).toFixed(3));

  const metricSpecs = [
    ['C_struct', before.summary.cStruct, after.summary.cStruct, '↑'],
    ['S_tangle', before.summary.axes.S_tangle, after.summary.axes.S_tangle, '↑'],
    ['S_walk', before.summary.axes.S_walk, after.summary.axes.S_walk, '↑'],
    ['S_acyclic', before.summary.axes.S_acyclic, after.summary.axes.S_acyclic, '↑'],
    ['S_mass', before.summary.axes.S_mass, after.summary.axes.S_mass, '↑'],
    ['S_boundary', before.summary.axes.S_boundary, after.summary.axes.S_boundary, '↑'],
    ['S_cohesion', before.summary.axes.S_cohesion, after.summary.axes.S_cohesion, '↑'],
    ['WalkCost_touched', walkBefore, walkAfter, '↓'],
    ['Cycles_SCC', before.summary.sccCount, after.summary.sccCount, '↓'],
    ['DAG_Violations', before.summary.violationCount, after.summary.violationCount, '↓'],
    ['Tangle_Hubs_gt7', before.summary.tangleCount, after.summary.tangleCount, '↓'],
    ['microWrappers', before.summary.microWrapperCount ?? 0, after.summary.microWrapperCount ?? 0, '↓'],
  ];

  const metrics = metricSpecs.map(([name, bVal, aVal, dir]) => {
    const delta = Number((aVal - bVal).toFixed(4));
    return { name, before: bVal, after: aVal, delta, direction: dir, verdict: verdictFor(delta, dir) };
  });

  return {
    deltaCStruct: Number((after.summary.cStruct - before.summary.cStruct).toFixed(4)),
    deltaWalkCostTouched: deltaWalkTouched,
    walkBefore,
    walkAfter,
    touchedCount: touchedIds.size,
    metrics,
    nodeMoves,
    edgeMoves,
  };
}

function collectTargetImplicitSummaries(id, implicitEdges) {
  const byPeer = new Map();
  for (const ie of implicitEdges) {
    if (ie.from !== id && ie.to !== id) continue;
    const peer = ie.from === id ? ie.to : ie.from;
    const key = `${ie.channel}|${peer}`;
    if (!byPeer.has(key)) byPeer.set(key, { channel: ie.channel, peer, tokens: new Set() });
    for (const tok of ie.tokens) byPeer.get(key).tokens.add(tok);
  }
  return [...byPeer.values()]
    .slice(0, 4)
    .map(
      ({ channel, peer, tokens }) =>
        `${channel}->${path.posix.basename(peer)}(${[...tokens].slice(0, 2).join(',')})`
    );
}

function formatTargetContext(id, n, graph, outMap, inMap) {
  const outs = (outMap.get(id) || []).map((e) => e.to);
  const ins = (inMap.get(id) || []).map((e) => e.from);
  const alerts = [];
  if (n.effectiveDeg > 7) alerts.push(`TANGLE(d_eff=${n.effectiveDeg})`);
  if (n.loc > 600) alerts.push(`HEAVY(${n.loc} LOC)`);
  if (graph.sccs.some((c) => c.includes(id))) alerts.push('IN_SCC_CYCLE');
  const forbidden = [...(FORBIDDEN_LAYER_EDGES[n.layer] || [])];
  const implicit = collectTargetImplicitSummaries(id, graph.implicitEdges);

  const lines = [
    `## ${id} [${n.layer} | ${n.paradigm}] loc=${n.loc} deg=${n.inDeg}in/${n.outDeg}out${alerts.length ? ` ALERTS:${alerts.join(',')}` : ''}`,
    `- imports(${outs.length}): ${outs.slice(0, 6).join(', ') || 'none'}`,
    `- importedBy(${ins.length}): ${ins.slice(0, 6).join(', ') || 'none'}`,
  ];
  if (implicit.length) lines.push(`- implicit: ${implicit.join(' | ')}`);
  if (forbidden.length) lines.push(`- forbiddenLayers: ${forbidden.join(', ')}`);
  return lines;
}

export function buildContextPack(graph, targetFiles) {
  const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
  const targets = targetFiles.map((f) => f.replace(/\\/g, '/').replace(/^\.\//, '')).filter((f) => nodeMap.has(f));
  if (targets.length === 0) return ['# Coherence Context Pack', 'No matching modules in graph.'].join('\n');

  const outMap = new Map();
  const inMap = new Map();
  for (const e of graph.edges) {
    if (!outMap.has(e.from)) outMap.set(e.from, []);
    if (!inMap.has(e.to)) inMap.set(e.to, []);
    outMap.get(e.from).push(e);
    inMap.get(e.to).push(e);
  }

  const lines = [
    `# Coherence Context Pack (C_struct=${graph.summary.cStruct.toFixed(3)}, SCC=${graph.summary.sccCount}, DAG_leaks=${graph.summary.violationCount})`,
  ];
  for (const id of targets.slice(0, 6)) {
    lines.push(...formatTargetContext(id, nodeMap.get(id), graph, outMap, inMap));
  }
  return lines.slice(0, 40).join('\n');
}
