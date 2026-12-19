#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeCodebase, analyzeGitRef, buildContextPack, diffGraphs } from './lib/coherence_analyzer.mjs';
import { renderDiffSvg } from './lib/coherence_svg.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SNAP = '/tmp/iron-bastion-coherence-pre.json';
const DEFAULT_SVG = '/tmp/iron-bastion-coherence-diff.svg';

function parseArgs(argv) {
  const cmd = argv[0] || 'report';
  const flags = {
    json: false,
    strict: false,
    includeScripts: false,
    withCochange: false,
    base: null,
    out: null,
    root: null,
  };
  const positional = [];
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') flags.json = true;
    else if (a === '--strict') flags.strict = true;
    else if (a === '--include-scripts') flags.includeScripts = true;
    else if (a === '--with-cochange') flags.withCochange = true;
    else if (a === '--base' && argv[i + 1]) flags.base = argv[++i];
    else if (a === '--out' && argv[i + 1]) flags.out = argv[++i];
    else if (a === '--root' && argv[i + 1]) flags.root = path.resolve(argv[++i]);
    else positional.push(a);
  }
  return { cmd, flags, positional };
}

function loadBaseGraph(baseArg, opts) {
  if (baseArg && fs.existsSync(baseArg)) {
    return JSON.parse(fs.readFileSync(baseArg, 'utf8'));
  }
  if (!baseArg && fs.existsSync(DEFAULT_SNAP)) {
    return JSON.parse(fs.readFileSync(DEFAULT_SNAP, 'utf8'));
  }
  const ref = baseArg || 'origin/main';
  return analyzeGitRef(opts.rootDir || ROOT, ref, opts);
}

function formatReport(graph) {
  const s = graph.summary;
  const topHubs = [...graph.nodes]
    .sort((a, b) => b.effectiveDeg - a.effectiveDeg || b.loc - a.loc)
    .slice(0, 8)
    .map(
      (n) =>
        `  - ${n.id} [${n.layer}/${n.paradigm}] d_eff=${n.effectiveDeg} (${n.inDeg}in/${n.outDeg}out) ${n.loc} LOC`
    );

  const lines = [
    `[coherence] C_struct=${s.cStruct.toFixed(4)} (Sweet Spot [+0.60, +0.80]) | WalkCost=${s.walkCost}`,
    `  Nodes=${s.nodeCount} (${s.totalLoc} LOC) | ESM Edges=${s.edgeCount} | Implicit=${s.implicitEdgeCount} | Tangle(d_eff>7)=${s.tangleCount} | microWrappers=${s.microWrapperCount ?? 0}`,
    `  Axes: S_tangle=${s.axes.S_tangle} S_walk=${s.axes.S_walk} S_acyclic=${s.axes.S_acyclic} S_mass=${s.axes.S_mass} S_boundary=${s.axes.S_boundary} S_cohesion=${s.axes.S_cohesion}`,
    `  SCC Cycles=${s.sccCount} | DAG Violations=${s.violationCount} | Bidir Layer Pairs=${s.bidirLayerPairCount}`,
  ];
  if (graph.sccs.length) {
    lines.push('  Cycles:');
    for (const c of graph.sccs) lines.push(`    * ${c.join(' -> ')}`);
  }
  const violations = graph.edges.filter((e) => e.status === 'layer-violation');
  if (violations.length) {
    lines.push('  DAG Violations:');
    for (const v of violations) lines.push(`    * ${v.from} -> ${v.to}`);
  }
  lines.push('  Top Tangle Hubs:');
  lines.push(...topHubs);
  return lines.join('\n');
}

function formatDiffMarkdown(diff) {
  const lines = [
    '| Métrique | Direction | Avant | Après | Δ | Verdict |',
    '| :--- | :---: | ---: | ---: | ---: | :--- |',
  ];
  for (const m of diff.metrics) {
    const sign = m.delta > 0 ? '+' : '';
    lines.push(`| ${m.name} | ${m.direction} | ${m.before} | ${m.after} | ${sign}${m.delta} | ${m.verdict} |`);
  }
  if (diff.edgeMoves.length) {
    lines.push('', `Edge moves (${diff.edgeMoves.length}):`);
    for (const em of diff.edgeMoves.slice(0, 12)) lines.push(`- ${em.type}: ${em.from} -> ${em.to}`);
    if (diff.edgeMoves.length > 12) lines.push(`- ... (+${diff.edgeMoves.length - 12} more)`);
  }
  return lines.join('\n');
}

function cmdCheck(flags, opts) {
  const after = analyzeCodebase(opts);
  const s = after.summary;
  let deltaWarn = '';
  try {
    const before = loadBaseGraph(flags.base, opts);
    const diff = diffGraphs(before, after);
    if (diff.deltaCStruct < -0.02) {
      deltaWarn = ` [ADVISORY WARNING: ΔC_struct=${diff.deltaCStruct.toFixed(4)} < -0.02]`;
    }
  } catch {
    // No base ref/snapshot available (e.g. shallow clone) — skip advisory delta
  }
  if (s.sccCount > 0 || s.violationCount > 0) {
    console.error(`[coherence:check] FAIL: SCC=${s.sccCount}, DAG_Violations=${s.violationCount}${deltaWarn}`);
    return 1;
  }
  console.log(`[coherence:check] OK: SCC=0, DAG_Violations=0, C_struct=${s.cStruct.toFixed(4)}${deltaWarn}`);
  return 0;
}

const COMMANDS = {
  report(flags, opts) {
    const g = analyzeCodebase(opts);
    console.log(flags.json ? JSON.stringify(g, null, 2) : formatReport(g));
    return 0;
  },
  snap(flags, opts) {
    const g = analyzeCodebase(opts);
    const outPath = flags.out || DEFAULT_SNAP;
    fs.writeFileSync(outPath, JSON.stringify(g, null, 2));
    console.log(
      `[coherence:snap] Saved ${outPath} (C_struct=${g.summary.cStruct.toFixed(4)}, SCC=${g.summary.sccCount}, DAG=${g.summary.violationCount})`
    );
    return 0;
  },
  diff(flags, opts) {
    const before = loadBaseGraph(flags.base, opts);
    const after = analyzeCodebase(opts);
    const diff = diffGraphs(before, after);
    console.log(
      flags.json
        ? JSON.stringify({ before: before.summary, after: after.summary, diff }, null, 2)
        : formatDiffMarkdown(diff)
    );
    return 0;
  },
  'diff-svg'(flags, opts) {
    const before = loadBaseGraph(flags.base, opts);
    const after = analyzeCodebase(opts);
    const diff = diffGraphs(before, after);
    const outPath = flags.out || DEFAULT_SVG;
    fs.writeFileSync(outPath, renderDiffSvg(before, after, diff), 'utf8');
    console.log(
      `[coherence:diff-svg] Wrote ${outPath} (C_struct ${before.summary.cStruct.toFixed(4)} -> ${after.summary.cStruct.toFixed(4)})`
    );
    return 0;
  },
  context(_flags, opts, positional) {
    console.log(buildContextPack(analyzeCodebase(opts), positional));
    return 0;
  },
  check(flags, opts) {
    return cmdCheck(flags, opts);
  },
};

export function runCli(argv = process.argv.slice(2)) {
  const { cmd, flags, positional } = parseArgs(argv);
  const handler = COMMANDS[cmd];
  if (!handler) {
    console.error(`Unknown command: ${cmd}`);
    return 2;
  }
  const opts = {
    rootDir: flags.root || ROOT,
    includeScripts: flags.includeScripts,
    withCochange: flags.withCochange,
  };
  return handler(flags, opts, positional);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(runCli());
}
