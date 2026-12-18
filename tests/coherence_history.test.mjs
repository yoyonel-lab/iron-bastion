import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  IBCG_HEADER_BYTES,
  IBCG_MAGIC,
  IBCG_VERSION,
  decodeCoherenceHistoryBinary,
  decompressCoherenceHistoryBinary,
  encodeCoherenceHistoryBinary,
  expandCoherenceSnapshot,
} from '../docs/.vitepress/theme/utils/coherenceHistoryCodec.js';
import {
  computeOrganicLayout,
  computeStratifiedLayout,
  computeVisualDiff,
  createMaevynActors,
  createSpringSim,
  hsl,
  maevynDwell,
  maevynTravel,
  nodeHue,
  normalizeImportedSnapshot,
} from '../docs/.vitepress/theme/utils/coherenceGraphLayout.js';
import {
  buildCoherenceHistory,
  compactSnapshot,
  listHistoryRefs,
  listPreTagMilestones,
} from '../scripts/build_coherence_history.mjs';

const REPO_ROOT = process.cwd();

describe('coherenceHistoryCodec (IBCG v1)', () => {
  const sampleHistory = {
    v: 1,
    generatedAt: '2026-12-18T12:00:00.000Z',
    layers: ['core', 'physics', 'app'],
    paradigms: ['pure-math-spec', 'fsm-sim-outbox', 'orchestrator-app'],
    statuses: ['dag-ok', 'bidirectional-layer', 'layer-violation', 'cycle-scc'],
    channels: ['outbox', 'domIds', 'matKeys', 'windowGlobals'],
    modules: ['src/core/a.js', 'src/physics/b.js', 'src/main.js'],
    snapshots: [
      {
        tag: 'v0.1.0',
        commit: 'abc1234',
        date: '2026-01-01',
        s: {
          n: 3,
          loc: 210,
          e: 2,
          ie: 1,
          scc: 0,
          v: 0,
          bi: 0,
          tg: 0,
          c: 0.72,
          wc: 6.5,
          ax: [0.9, 0.8, 1.0, 0.7, 0.8, 0.6],
        },
        nodes: [
          [0, 0, 0, 50, 2, 0, 0, 1],
          [1, 1, 1, 80, 1, 1, 2, 0],
          [2, 2, 2, 80, 0, 2, 2, 0],
        ],
        edges: [
          [1, 0, 0],
          [2, 1, 0],
        ],
        imp: [[2, 1, 0, 2]],
        sccs: [],
      },
    ],
  };

  it('round-trips raw and gzipped IBCG v1 payloads with CRC32 verification', async () => {
    const raw = encodeCoherenceHistoryBinary(sampleHistory);
    assert.ok(raw instanceof Uint8Array);
    assert.ok(raw.byteLength > IBCG_HEADER_BYTES);
    const view = new DataView(raw.buffer);
    assert.equal(view.getUint32(0, true), IBCG_MAGIC);
    assert.equal(view.getUint8(4), IBCG_VERSION);

    assert.deepEqual(decodeCoherenceHistoryBinary(raw), sampleHistory);
    assert.deepEqual(decodeCoherenceHistoryBinary(raw.buffer), sampleHistory);
    assert.deepEqual(decodeCoherenceHistoryBinary(new Int8Array(raw.buffer)), sampleHistory);

    const gz = gzipSync(raw, { level: 9 });
    assert.deepEqual(await decompressCoherenceHistoryBinary(gz), sampleHistory);
    assert.deepEqual(await decompressCoherenceHistoryBinary(raw), sampleHistory);
  });

  it('rejects invalid inputs, truncated buffers, bad magic, unsupported version, bad CRC and oversized gzip', async () => {
    assert.throws(() => decodeCoherenceHistoryBinary('not-bytes'), /Expected ArrayBuffer/);
    assert.throws(() => decodeCoherenceHistoryBinary(new Uint8Array(4)), /truncated/);

    const raw = encodeCoherenceHistoryBinary(sampleHistory);
    const badMagic = new Uint8Array(raw);
    badMagic[0] ^= 0xff;
    assert.throws(() => decodeCoherenceHistoryBinary(badMagic), /Invalid IBCG magic/);

    const badVer = new Uint8Array(raw);
    badVer[4] = 99;
    assert.throws(() => decodeCoherenceHistoryBinary(badVer), /Unsupported IBCG version/);

    const badCrc = new Uint8Array(raw);
    badCrc[raw.byteLength - 1] ^= 0x01;
    assert.throws(() => decodeCoherenceHistoryBinary(badCrc), /CRC32 mismatch/);

    const gz = gzipSync(raw, { level: 9 });
    await assert.rejects(() => decompressCoherenceHistoryBinary(gz, { maxBytes: 16 }), /exceeds safety limit/);
  });

  it('expands compact snapshots cleanly and returns null on out-of-range index', () => {
    assert.equal(expandCoherenceSnapshot(sampleHistory, 99), null);
    const expanded = expandCoherenceSnapshot(sampleHistory, 0);
    assert.equal(expanded.tag, 'v0.1.0');
    assert.equal(expanded.summary.cStruct, 0.72);
    assert.equal(expanded.summary.axes.S_tangle, 0.9);
    assert.equal(expanded.nodes.length, 3);
    assert.equal(expanded.nodes[0].id, 'src/core/a.js');
    assert.equal(expanded.nodes[0].isCoreLeaf, true);
    assert.equal(expanded.edges[0].from, 'src/physics/b.js');
    assert.equal(expanded.edges[0].status, 'dag-ok');
    assert.equal(expanded.implicitEdges[0].channel, 'outbox');
    assert.equal(expanded.implicitEdges[0].count, 2);
  });
});

describe('build_coherence_history generator', () => {
  it('lists SemVer refs and builds compact history for HEAD', () => {
    const refs = listHistoryRefs(REPO_ROOT);
    assert.ok(refs.length >= 1, 'should find at least HEAD');
    const history = buildCoherenceHistory(REPO_ROOT, { refs: [refs[refs.length - 1]] });
    assert.equal(history.v, 1);
    assert.equal(history.snapshots.length, 1);
    assert.ok(history.modules.length > 50);
    const snap = expandCoherenceSnapshot(history, 0);
    assert.ok(snap.nodes.length > 50);
    assert.equal(snap.summary.sccCount, 0);
  });

  it('compacts snapshots deterministically with shared module table', () => {
    const modMap = new Map();
    const modules = [];
    const fakeGraph = {
      summary: {
        nodeCount: 2,
        totalLoc: 90,
        edgeCount: 1,
        implicitEdgeCount: 1,
        sccCount: 1,
        violationCount: 0,
        bidirLayerPairCount: 0,
        tangleCount: 0,
        cStruct: 0.5,
        walkCost: 4.2,
        axes: { S_tangle: 1, S_walk: 0.8, S_acyclic: 0.5, S_mass: 0.9, S_boundary: 0.7, S_cohesion: 0.6 },
      },
      nodes: [
        {
          id: 'src/core/x.js',
          layer: 'core',
          paradigm: 'pure-math-spec',
          loc: 40,
          inDeg: 1,
          outDeg: 0,
          effectiveDeg: 0,
          isCoreLeaf: true,
        },
        {
          id: 'src/app/y.js',
          layer: 'unknown-layer',
          paradigm: 'unknown-para',
          loc: 50,
          inDeg: 0,
          outDeg: 1,
          effectiveDeg: 1,
          isCoreLeaf: false,
        },
      ],
      edges: [
        { from: 'src/app/y.js', to: 'src/core/x.js', status: 'dag-ok' },
        { from: 'src/core/x.js', to: 'src/app/y.js', status: 'unknown-status' },
      ],
      implicitEdges: [
        { from: 'src/app/y.js', to: 'src/core/x.js', channel: 'outbox', tokens: ['a', 'b'] },
        { from: 'src/app/y.js', to: 'src/core/x.js', channel: 'unknown-ch' },
      ],
      sccs: [['src/core/x.js', 'src/app/y.js']],
    };
    const c = compactSnapshot({ tag: 'v0.0.1', commit: '111', date: '2026-01-01' }, fakeGraph, modMap, modules);
    assert.equal(modules.length, 2);
    assert.equal(c.nodes.length, 2);
    assert.equal(c.imp[0][3], 2);
    assert.equal(c.sccs[0].length, 2);
  });

  it('verifies committed docs/public/data/coherence-history.bin integrity and size budget', () => {
    const binPath = path.join(REPO_ROOT, 'docs/public/data/coherence-history.bin');
    assert.ok(fs.existsSync(binPath), 'coherence-history.bin must exist');
    const gzBytes = fs.readFileSync(binPath);
    assert.ok(gzBytes.byteLength < 40 * 1024, `expected < 40 KiB, got ${gzBytes.byteLength}`);
    const decoded = decodeCoherenceHistoryBinary(gunzipSync(gzBytes));
    assert.equal(decoded.v, 1);
    assert.ok(
      decoded.snapshots.length >= 50,
      `expected >= 50 snapshots (pre + tags), got ${decoded.snapshots.length}`
    );
    assert.ok(decoded.snapshots[0].tag.startsWith('pre-'), 'first snapshot should be a pre-v0.6.0 milestone');
    assert.equal(listPreTagMilestones(REPO_ROOT, '', 0).length, 0);
  });

  it('runs build_coherence_history CLI with --root, --out and --limit into a temp file', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ibcg-cli-'));
    try {
      const fixtureRepo = path.join(tmpDir, 'repo');
      fs.mkdirSync(path.join(fixtureRepo, 'src', 'core'), { recursive: true });
      fs.writeFileSync(path.join(fixtureRepo, 'src', 'core', 'a.js'), 'export const A = 1;\n', 'utf8');
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      };
      execFileSync('git', ['init', '-q'], { cwd: fixtureRepo, env: gitEnv });
      execFileSync('git', ['add', '.'], { cwd: fixtureRepo, env: gitEnv });
      execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: fixtureRepo, env: gitEnv });
      execFileSync('git', ['tag', 'v0.1.0'], { cwd: fixtureRepo, env: gitEnv });
      fs.writeFileSync(
        path.join(fixtureRepo, 'src', 'core', 'b.js'),
        "import { A } from './a.js';\nexport const B = A;\n",
        'utf8'
      );
      execFileSync('git', ['add', '.'], { cwd: fixtureRepo, env: gitEnv });
      execFileSync('git', ['commit', '-q', '-m', 'add b'], { cwd: fixtureRepo, env: gitEnv });

      const outPath = path.join(tmpDir, 'out.bin');
      const stdout = execFileSync(
        process.execPath,
        ['scripts/build_coherence_history.mjs', '--root', fixtureRepo, '--limit', '2', '--out', outPath],
        { encoding: 'utf8' }
      );
      const meta = JSON.parse(stdout.trim());
      assert.equal(meta.ok, true);
      assert.equal(meta.snapshots, 2);
      assert.ok(fs.existsSync(outPath));
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe('coherenceGraphLayout engine', () => {
  const before = {
    summary: { cStruct: 0.2, sccCount: 1, violationCount: 1, tangleCount: 2 },
    nodes: [
      { id: 'src/core/a.js', layer: 'core', paradigm: 'pure-math-spec', loc: 60, effectiveDeg: 1 },
      { id: 'src/graphics/b.js', layer: 'graphics', paradigm: 'glsl-shader-material', loc: 300, effectiveDeg: 8 },
      { id: 'src/ui/old.js', layer: 'ui', paradigm: 'dom-ui-view', loc: 120, effectiveDeg: 2 },
    ],
    edges: [
      { from: 'src/graphics/b.js', to: 'src/core/a.js', status: 'dag-ok' },
      { from: 'src/ui/old.js', to: 'src/core/a.js', status: 'dag-ok' },
    ],
  };
  const after = {
    summary: { cStruct: 0.45, sccCount: 0, violationCount: 0, tangleCount: 1 },
    nodes: [
      { id: 'src/core/a.js', layer: 'core', paradigm: 'pure-math-spec', loc: 60, effectiveDeg: 1 },
      { id: 'src/graphics/b.js', layer: 'graphics', paradigm: 'glsl-shader-material', loc: 300, effectiveDeg: 4 },
      { id: 'src/app/c.js', layer: 'app', paradigm: 'orchestrator-app', loc: 180, effectiveDeg: 2 },
    ],
    edges: [
      { from: 'src/graphics/b.js', to: 'src/core/a.js', status: 'dag-ok' },
      { from: 'src/app/c.js', to: 'src/graphics/b.js', status: 'dag-ok' },
      { from: 'src/app/c.js', to: 'src/core/a.js', status: 'layer-violation' },
      { from: 'src/core/a.js', to: 'src/app/c.js', status: 'cycle-scc' },
    ],
  };

  it('computes deterministic organic and stratified layouts + visual diff + JSON import', () => {
    const strat = computeStratifiedLayout(after.nodes, 800, 500);
    assert.equal(strat.positions.size, 3);
    assert.equal(strat.bands.length, 3);

    const org1 = computeOrganicLayout(after.nodes, after.edges, 800, 500, { iterations: 25 });
    const org2 = computeOrganicLayout(after.nodes, after.edges, 800, 500, { iterations: 25 });
    assert.deepEqual([...org1.positions.entries()], [...org2.positions.entries()]);

    const diff = computeVisualDiff(before, after);
    assert.equal(diff.deltaCStruct, 0.25);
    assert.equal(diff.addedNodes.has('src/app/c.js'), true);
    assert.equal(diff.removedNodes.has('src/ui/old.js'), true);
    assert.ok(diff.edgeMoves.some((m) => m.type === '-pruned'));
    assert.ok(diff.edgeMoves.some((m) => m.type === '+violation'));
    assert.ok(diff.edgeMoves.some((m) => m.type === '+cycle'));
    assert.ok(diff.edgeMoves.some((m) => m.type === '+cross-paradigm'));

    assert.ok(hsl(nodeHue(after.nodes[0], 'layer')).startsWith('hsl('));
    assert.ok(hsl(nodeHue(after.nodes[0], 'paradigm'), 70, 55, 0.5).startsWith('hsla('));

    const norm = normalizeImportedSnapshot({ after: { ...after, timestamp: '2026-12-18T00:00:00Z' } }, 'PR-local');
    assert.equal(norm.tag, 'PR-local');
    assert.equal(norm.nodes.length, 3);
    assert.throws(() => normalizeImportedSnapshot({ bad: true }), /JSON invalide/);
  });

  it('runs live spring simulation (birth/LOC shocks, drag/release, resize) and Maevyn actors', () => {
    const engine = createSpringSim(640, 420);
    engine.syncGraph(before.nodes, before.edges, { settleSteps: 10 });
    engine.resize(800, 500);
    engine.setDrag('src/core/a.js', 120, 140);
    engine.step(1);
    engine.releaseDrag();

    const shockedAfter = {
      ...after,
      nodes: after.nodes.map((n) => (n.id === 'src/graphics/b.js' ? { ...n, loc: 900 } : n)),
    };
    const ev = engine.syncGraph(shockedAfter.nodes, shockedAfter.edges, { settleSteps: 0 });
    assert.equal(ev.addedIds.has('src/app/c.js'), true);
    assert.equal(ev.locShockIds.has('src/graphics/b.js'), true);
    assert.ok(ev.addedEdges.length >= 1);
    assert.ok(ev.removedEdges.length >= 1);
    engine.step(1);
    const posMap = engine.toPositionMap();
    assert.equal(posMap.size, 3);

    assert.ok(maevynDwell(12) > maevynDwell(4));
    assert.ok(maevynTravel(after.nodes[0], after.nodes[1]) > 1.5);

    const actors = createMaevynActors(2);
    const adj = new Map(after.nodes.map((n) => [n.id, []]));
    for (const e of after.edges) {
      adj.get(e.from).push(e.to);
      adj.get(e.to).push(e.from);
    }
    const nodeMap = new Map(after.nodes.map((n) => [n.id, n]));
    for (let i = 0; i < 40; i++) actors.advance(after, adj, nodeMap, posMap);
    assert.ok(actors.actors[0].trail.length > 0);
    // Isolated node branch + empty snap guard
    const iso = {
      nodes: [{ id: 'solo', layer: 'core', paradigm: 'pure-math-spec', loc: 10, effectiveDeg: 0 }],
      edges: [],
    };
    createMaevynActors(1).advance(
      iso,
      new Map([['solo', []]]),
      new Map([['solo', iso.nodes[0]]]),
      new Map([['solo', { x: 10, y: 10, r: 4 }]])
    );
  });
});
