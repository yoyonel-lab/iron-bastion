#!/usr/bin/env node
/**
 * Builds the multi-tag topological coherence history dataset (`IBCG` v1 gzipped binary)
 * across all SemVer Git tags (`v0.*` .. latest) + `HEAD` if distinct.
 * Output: `docs/public/data/coherence-history.bin` (< 150 KiB target, < 10 s).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { LAYERS, PARADIGMS, analyzeGitRef } from './lib/coherence_analyzer.mjs';
import { encodeCoherenceHistoryBinary } from '../docs/.vitepress/theme/utils/coherenceHistoryCodec.js';

const STATUSES = ['dag-ok', 'bidirectional-layer', 'layer-violation', 'cycle-scc'];
const CHANNELS = ['outbox', 'domIds', 'matKeys', 'windowGlobals'];

const LAYER_IDX = Object.fromEntries(LAYERS.map((l, i) => [l, i]));
const PARADIGM_IDX = Object.fromEntries(PARADIGMS.map((p, i) => [p, i]));
const STATUS_IDX = Object.fromEntries(STATUSES.map((s, i) => [s, i]));
const CHANNEL_IDX = Object.fromEntries(CHANNELS.map((c, i) => [c, i]));

const SEMVER_TAG_RE = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

function gitText(rootDir, args) {
  return execFileSync('git', args, { cwd: rootDir, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).trim();
}

export function listPreTagMilestones(rootDir, firstTag, count = 14) {
  if (!firstTag || count <= 0) return [];
  const raw = gitText(rootDir, ['log', '--first-parent', '--reverse', '--format=%h|%cs', firstTag, '--', 'src/']);
  const rows = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [commit, date] = line.split('|');
      return { commit, date };
    });
  if (rows.length <= 1) return [];
  const candidates = rows.slice(0, -1); // exclude firstTag commit itself
  const total = Math.min(count, candidates.length);
  const picked = [];
  const seen = new Set();
  for (let i = 0; i < total; i++) {
    const idx = total === 1 ? 0 : Math.round((i * (candidates.length - 1)) / (total - 1));
    const item = candidates[idx];
    if (!item || seen.has(item.commit)) continue;
    seen.add(item.commit);
    const label = `pre-${String(picked.length + 1).padStart(2, '0')}`;
    picked.push({ ref: item.commit, tag: label, commit: item.commit, date: item.date });
  }
  return picked;
}

export function listHistoryRefs(rootDir) {
  const rawTags = gitText(rootDir, ['tag', '--sort=v:refname'])
    .split(/\r?\n/)
    .map((t) => t.trim())
    .filter((t) => SEMVER_TAG_RE.test(t));

  const preRefs = rawTags.length > 0 ? listPreTagMilestones(rootDir, rawTags[0], 14) : [];

  const refs = [
    ...preRefs,
    ...rawTags.map((tag) => {
      const [commit, date] = gitText(rootDir, ['log', '-1', '--format=%h|%cs', tag]).split('|');
      return { ref: tag, tag, commit, date };
    }),
  ];

  const [headCommit, headDate] = gitText(rootDir, ['log', '-1', '--format=%h|%cs', 'HEAD']).split('|');
  const last = refs[refs.length - 1];
  if (!last || last.commit !== headCommit) {
    refs.push({ ref: 'HEAD', tag: 'HEAD', commit: headCommit, date: headDate });
  }
  return refs;
}

function internModule(modMap, modules, id) {
  let idx = modMap.get(id);
  if (idx === undefined) {
    idx = modules.length;
    modMap.set(id, idx);
    modules.push(id);
  }
  return idx;
}

export function compactSnapshot(refMeta, graph, modMap, modules) {
  const s = graph.summary;
  const ax = s.axes;
  const nodes = graph.nodes.map((n) => [
    internModule(modMap, modules, n.id),
    LAYER_IDX[n.layer] ?? LAYERS.length - 1,
    PARADIGM_IDX[n.paradigm] ?? 0,
    n.loc,
    n.inDeg,
    n.outDeg,
    n.effectiveDeg,
    n.isCoreLeaf ? 1 : 0,
  ]);
  const edges = graph.edges.map((e) => [
    internModule(modMap, modules, e.from),
    internModule(modMap, modules, e.to),
    STATUS_IDX[e.status] ?? 0,
  ]);
  const imp = graph.implicitEdges.map((ie) => [
    internModule(modMap, modules, ie.from),
    internModule(modMap, modules, ie.to),
    CHANNEL_IDX[ie.channel] ?? 0,
    ie.tokens?.length || 1,
  ]);
  const sccs = graph.sccs.map((grp) => grp.map((id) => internModule(modMap, modules, id)));

  return {
    tag: refMeta.tag,
    commit: refMeta.commit,
    date: refMeta.date,
    s: {
      n: s.nodeCount,
      loc: s.totalLoc,
      e: s.edgeCount,
      ie: s.implicitEdgeCount,
      scc: s.sccCount,
      v: s.violationCount,
      bi: s.bidirLayerPairCount,
      tg: s.tangleCount,
      c: s.cStruct,
      wc: s.walkCost,
      ax: [ax.S_tangle, ax.S_walk, ax.S_acyclic, ax.S_mass, ax.S_boundary, ax.S_cohesion],
    },
    nodes,
    edges,
    imp,
    sccs,
  };
}

export function buildCoherenceHistory(rootDir, { refs = null } = {}) {
  const targetRefs = refs ?? listHistoryRefs(rootDir);
  const modMap = new Map();
  const modules = [];
  const snapshots = [];

  for (const meta of targetRefs) {
    const graph = analyzeGitRef(rootDir, meta.ref);
    if (graph.summary.nodeCount === 0) continue;
    snapshots.push(compactSnapshot(meta, graph, modMap, modules));
  }

  return {
    v: 1,
    generatedAt: new Date().toISOString(),
    layers: [...LAYERS],
    paradigms: [...PARADIGMS],
    statuses: STATUSES,
    channels: CHANNELS,
    modules,
    snapshots,
  };
}

function main() {
  const t0 = performance.now();
  const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const rootIdx = process.argv.indexOf('--root');
  const rootDir =
    rootIdx >= 0 && process.argv[rootIdx + 1] ? path.resolve(process.argv[rootIdx + 1]) : defaultRoot;
  const outIdx = process.argv.indexOf('--out');
  const outPath =
    outIdx >= 0 && process.argv[outIdx + 1]
      ? path.resolve(rootDir, process.argv[outIdx + 1])
      : path.join(rootDir, 'docs/public/data/coherence-history.bin');
  const limitIdx = process.argv.indexOf('--limit');
  const limit = limitIdx >= 0 ? Math.max(1, Number.parseInt(process.argv[limitIdx + 1], 10) || 0) : 0;

  let refs = listHistoryRefs(rootDir);
  if (limit > 0) refs = refs.slice(-limit);
  const history = buildCoherenceHistory(rootDir, { refs });
  const rawBin = encodeCoherenceHistoryBinary(history);
  const gzBin = gzipSync(rawBin, { level: 9 });
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, gzBin);

  const elapsedMs = Math.round(performance.now() - t0);
  const first = history.snapshots[0];
  const last = history.snapshots[history.snapshots.length - 1];
  console.log(
    JSON.stringify({
      ok: true,
      out: path.relative(rootDir, outPath).replaceAll(path.sep, '/'),
      snapshots: history.snapshots.length,
      range: `${first.tag} -> ${last.tag}`,
      uniqueModules: history.modules.length,
      rawBytes: rawBin.byteLength,
      gzipBytes: gzBin.byteLength,
      elapsedMs,
    })
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
