import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  analyzeCodebase,
  buildContextPack,
  classifyParadigm,
  diffGraphs,
  edgeTravel,
  findSccs,
  hueDistance,
  mulberry32,
  nodeDwell,
  parseModuleSource,
  resolveLayer,
  simulateWalkCost,
} from '../scripts/lib/coherence_analyzer.mjs';
import { computeDeterministicLayout, renderDiffSvg } from '../scripts/lib/coherence_svg.mjs';
import { runCli } from '../scripts/coherence_graph.mjs';

describe('coherence_analyzer core', () => {
  it('resolves layers, paradigms, hue distances and Maevyn dwell/travel', () => {
    assert.equal(resolveLayer('src/main.js'), 'app');
    assert.equal(resolveLayer('src/core/math.js'), 'core');
    assert.equal(resolveLayer('src/other/foo.js'), 'app');

    assert.equal(classifyParadigm('src/ui/shadowInspectorPanel.js', '', 'ui'), 'debug-inspector');
    assert.equal(classifyParadigm('src/app/boot.js', '', 'app'), 'orchestrator-app');
    assert.equal(
      classifyParadigm(
        'src/graphics/GraphicEngine.js',
        '// references IBGI and IBUV\nexport class G {}',
        'graphics'
      ),
      'orchestrator-app'
    );
    assert.equal(classifyParadigm('src/audio/SoundEngine.js', 'export class S {}', 'audio'), 'orchestrator-app');
    assert.equal(classifyParadigm('src/ui/hud.js', 'document.getElementById("hp")', 'ui'), 'dom-ui-view');
    assert.equal(
      classifyParadigm('src/graphics/water.js', 'new ShaderMaterial({})', 'graphics'),
      'glsl-shader-material'
    );
    assert.equal(
      classifyParadigm('src/graphics/mat.js', 'm.onBeforeCompile = () => {}', 'graphics'),
      'three-material-patch'
    );
    assert.equal(classifyParadigm('src/core/codec.js', 'new DataView(buf)', 'core'), 'binary-codec');
    assert.equal(classifyParadigm('src/graphics/giBinary.js', 'export const x = 1;', 'graphics'), 'binary-codec');
    assert.equal(
      classifyParadigm('src/graphics/aoBaker.js', 'new BufferGeometry()', 'graphics'),
      'procedural-baker'
    );
    assert.equal(classifyParadigm('src/gameplay/loop.js', 'outbox.push({})', 'gameplay'), 'fsm-sim-outbox');
    assert.equal(classifyParadigm('src/core/math.js', 'export const x = 1;', 'core'), 'pure-math-spec');

    assert.equal(hueDistance(10, 350), 20);
    assert.equal(hueDistance(0, 90), 90);
    assert.ok(nodeDwell(12) > nodeDwell(7));
    assert.ok(
      edgeTravel(
        { layer: 'core', paradigm: 'pure-math-spec' },
        { layer: 'graphics', paradigm: 'glsl-shader-material' }
      ) > 1.5
    );

    const rng = mulberry32(42);
    const v1 = rng();
    const v2 = mulberry32(42)();
    assert.equal(v1, v2);
  });

  it('parses static/dynamic/re-export AST imports, implicit signals, and handles syntax errors gracefully', () => {
    const src = `
      import { a, b } from './math.js';
      export { c } from './other.js';
      export * from './all.js';
      async function load() {
        const m = await import('./dyn.js');
        if (a && b) {
          for (let i = 0; i < 2; i++) {
            document.getElementById('hud-score');
            window.__debugState = { type: 'PLAYER_HIT', mat: 'hullMat' };
          }
        }
        return m;
      }
    `;
    const parsed = parseModuleSource('src/ui/test.js', src);
    assert.equal(parsed.rawImports.length, 4);
    assert.ok(parsed.cognitiveEst >= 4);
    assert.deepEqual(parsed.signals.domIds, ['hud-score']);
    assert.deepEqual(parsed.signals.windowGlobals, ['__debugState']);
    assert.ok(parsed.signals.matKeys.includes('hullMat'));
    assert.ok(parsed.signals.outbox.includes('PLAYER_HIT'));

    const broken = parseModuleSource('src/core/broken.js', 'export const = ;');
    assert.equal(broken.rawImports.length, 0);
  });

  it('detects Tarjan SCC cycles and DAG layer violations accurately', () => {
    const filesMap = new Map([
      ['src/core/math.js', 'export const add = (a, b) => a + b;'],
      ['src/core/bad.js', "import { geo } from '../physics/geometry.js'; export const k = geo;"],
      ['src/physics/geometry.js', "import { add } from '../core/math.js'; export const geo = add(1, 2);"],
      ['src/entities/a.js', "import { b } from '../graphics/b.js'; export const a = b;"],
      ['src/graphics/b.js', "import { a } from '../entities/a.js'; export const b = a;"],
      ['src/graphics/c.js', "import { a } from '../entities/a.js'; export const c = a;"],
      ['src/ui/shadowInspectorPanel.js', "import { x } from '../app/boot.js'; export const s = x;"],
      ['src/app/boot.js', "import { a } from '../entities/a.js'; export const x = a;"],
    ]);

    const graph = analyzeCodebase({ filesMap });
    assert.equal(graph.summary.sccCount, 1);
    assert.deepEqual(graph.sccs[0], ['src/entities/a.js', 'src/graphics/b.js']);
    assert.equal(graph.summary.violationCount, 2);
    const badEdge = graph.edges.find((e) => e.from === 'src/core/bad.js');
    assert.equal(badEdge.status, 'layer-violation');
    const badGfxEdge = graph.edges.find((e) => e.from === 'src/graphics/c.js');
    assert.equal(badGfxEdge.status, 'layer-violation');
    const excEdge = graph.edges.find((e) => e.from === 'src/ui/shadowInspectorPanel.js');
    assert.notEqual(excEdge.status, 'layer-violation');
    const mathNode = graph.nodes.find((n) => n.id === 'src/core/math.js');
    assert.equal(mathNode.isCoreLeaf, true);
    assert.equal(mathNode.effectiveDeg, 0);

    const adj = new Map([
      ['a', new Set(['b'])],
      ['b', new Set(['a'])],
      ['c', new Set(['c'])],
    ]);
    assert.equal(findSccs(['a', 'b', 'c'], adj).length, 2);
  });

  it('enforces anti-Goodhart S_mass penalty when merging into a heavy monolith', () => {
    const smallFiles = new Map();
    for (let i = 0; i < 6; i++) {
      smallFiles.set(
        `src/gameplay/m${i}.js`,
        Array.from({ length: 40 }, (_, k) => `export const v${k} = ${k};`).join('\n')
      );
    }
    const monolith = new Map([
      [
        'src/gameplay/god.js',
        Array.from({ length: 1200 }, (_, k) => `export const v${k} = ${k} > 0 ? ${k} : 0;`).join('\n'),
      ],
    ]);
    const gSmall = analyzeCodebase({ filesMap: smallFiles });
    const gMono = analyzeCodebase({ filesMap: monolith });
    assert.ok(gMono.summary.axes.S_mass < gSmall.summary.axes.S_mass);
  });

  it('detects microWrappers (<35 LOC, !isCoreLeaf, outDeg>=1) and penalizes S_mass symmetrically', () => {
    const balanced = new Map([
      ['src/core/leaf.js', 'export const K = 1;'],
      [
        'src/gameplay/a.js',
        "import { K } from '../core/leaf.js';\n" +
          Array.from({ length: 40 }, (_, i) => `export const a${i} = K + ${i};`).join('\n'),
      ],
      [
        'src/gameplay/b.js',
        "import { a0 } from './a.js';\n" +
          Array.from({ length: 40 }, (_, i) => `export const b${i} = a0 + ${i};`).join('\n'),
      ],
    ]);
    const overFragmented = new Map([
      ['src/core/leaf.js', 'export const K = 1;'],
      ['src/core/wrapCore.js', "import { K } from './leaf.js';\nexport const C = K;"],
      ['src/ui/zeroOut.js', 'export const Z = 1;'],
      ['src/gameplay/base.js', Array.from({ length: 40 }, (_, i) => `export const v${i} = ${i};`).join('\n')],
      ['src/gameplay/w0.js', "import { v0 } from './base.js';\nexport { v0 };"],
      ['src/gameplay/w1.js', "import { v1 } from './base.js';\nexport { v1 };"],
      ['src/gameplay/w2.js', "import { v2 } from './base.js';\nexport { v2 };"],
      ['src/gameplay/w3.js', "import { v3 } from './base.js';\nexport { v3 };"],
    ]);

    const gBalanced = analyzeCodebase({ filesMap: balanced });
    const gFrag = analyzeCodebase({ filesMap: overFragmented });
    assert.equal(gBalanced.summary.microWrapperCount, 0);
    assert.equal(gFrag.summary.microWrapperCount, 4);
    assert.ok(gFrag.summary.axes.S_mass < gBalanced.summary.axes.S_mass);

    const diff = diffGraphs(gBalanced, gFrag);
    const mwMetric = diff.metrics.find((m) => m.name === 'microWrappers');
    assert.ok(mwMetric);
    assert.equal(mwMetric.direction, '↓');
    assert.equal(mwMetric.before, 0);
    assert.equal(mwMetric.after, 4);
    assert.equal(mwMetric.verdict, 'Régression (-)');
  });

  it('computes topological diff, context pack, and valid 3-panel SVG', () => {
    const beforeMap = new Map([
      ['src/core/world.js', 'export const Z = -310;'],
      ['src/entities/scenery.js', "import { m } from '../graphics/mat.js'; export const S = m;"],
      ['src/graphics/mat.js', "import { S } from '../entities/scenery.js'; export const m = S;"],
      ['src/ui/hud.js', "document.getElementById('score'); export const h = 1;"],
      ['src/app/main.js', "document.getElementById('score'); export const app = 1;"],
    ]);
    const afterMap = new Map([
      ['src/core/world.js', 'export const Z = -310;'],
      ['src/entities/scenery.js', "import { Z } from '../core/world.js'; export const S = Z;"],
      ['src/graphics/mat.js', "import { Z } from '../core/world.js'; export const m = Z;"],
      ['src/ui/hud.js', "document.getElementById('score'); export const h = 1;"],
      ['src/app/main.js', "document.getElementById('score'); export const app = 1;"],
      ['src/core/extra.js', 'export const e = 1;'],
    ]);

    const gBefore = analyzeCodebase({ filesMap: beforeMap });
    const gAfter = analyzeCodebase({ filesMap: afterMap });
    const diff = diffGraphs(gBefore, gAfter);

    assert.equal(gBefore.summary.sccCount, 1);
    assert.equal(gAfter.summary.sccCount, 0);
    assert.ok(diff.deltaCStruct > 0);
    assert.ok(diff.edgeMoves.some((e) => e.type === '-pruned'));
    assert.ok(diff.nodeMoves.some((m) => m.type === 'ADDED' && m.id === 'src/core/extra.js'));

    const pack = buildContextPack(gBefore, ['src/entities/scenery.js', 'src/ui/hud.js']);
    assert.ok(pack.includes('IN_SCC_CYCLE'));
    assert.ok(pack.includes('domIds->main.js(score)'));
    assert.ok(pack.split('\n').length <= 40);
    assert.ok(buildContextPack(gBefore, ['nonexistent.js']).includes('No matching modules'));

    const layout = computeDeterministicLayout(gAfter.nodes, 500, 500);
    assert.equal(layout.size, gAfter.nodes.length);

    const svg = renderDiffSvg(gBefore, gAfter, diff);
    assert.ok(svg.startsWith('<svg '));
    assert.ok(svg.includes('AVANT (Baseline)'));
    assert.ok(svg.includes('APRÈS (Working Tree)'));
    assert.ok(svg.includes('MOUVEMENTS TOPOLOGIQUES'));
    assert.ok(svg.endsWith('</svg>'));

    assert.equal(simulateWalkCost(new Map(), new Map(), []), 0);
  });

  it('runs CLI subcommands end-to-end on a fixture mini-repo + real-repo smoke check', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-coherence-test-'));
    const fixtureRepo = path.join(tmpDir, 'repo');
    const snapPath = path.join(tmpDir, 'pre.json');
    const diffSnapPath = path.join(tmpDir, 'diff_base.json');
    const highSnapPath = path.join(tmpDir, 'high.json');
    const svgPath = path.join(tmpDir, 'diff.svg');
    const defaultSnap = '/tmp/iron-bastion-coherence-pre.json';
    const createdDefaultSnap = !fs.existsSync(defaultSnap);
    try {
      const fixtureFiles = {
        'src/core/worldSpecs.js': 'export const WORLD_Z = -310;\n',
        'src/physics/collision.js':
          "import { WORLD_Z } from '../core/worldSpecs.js';\nexport const hit = () => WORLD_Z;\n",
        'src/entities/ship.js':
          "import { hit } from '../physics/collision.js';\nexport const ship = () => hit();\n",
        'src/graphics/materials.js':
          "import { WORLD_Z } from '../core/worldSpecs.js';\nexport const mat = () => WORLD_Z;\n",
        'src/ui/hud.js':
          "import { WORLD_Z } from '../core/worldSpecs.js';\ndocument.getElementById('hud-score');\nexport const hud = () => WORLD_Z;\n",
        'src/app/main.js':
          "import { hud } from '../ui/hud.js';\nimport { ship } from '../entities/ship.js';\nimport { mat } from '../graphics/materials.js';\nexport const run = () => [hud(), ship(), mat()];\n",
      };
      for (const [rel, content] of Object.entries(fixtureFiles)) {
        const abs = path.join(fixtureRepo, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content, 'utf8');
      }
      const gitEnv = {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.com',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.com',
      };
      execFileSync('git', ['init', '-q'], { cwd: fixtureRepo, env: gitEnv });
      execFileSync('git', ['add', '.'], { cwd: fixtureRepo, env: gitEnv });
      execFileSync('git', ['commit', '-q', '-m', 'init fixture'], { cwd: fixtureRepo, env: gitEnv });

      const r = ['--root', fixtureRepo];
      assert.equal(runCli(['report', '--json', ...r]), 0);
      assert.equal(runCli(['report', '--with-cochange', ...r]), 0);
      assert.equal(runCli(['snap', '--out', snapPath, ...r]), 0);
      assert.ok(fs.existsSync(snapPath));
      if (createdDefaultSnap) fs.copyFileSync(snapPath, defaultSnap);

      const snapObj = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
      const prunedSnap = { ...snapObj, edges: snapObj.edges.slice(2) };
      fs.writeFileSync(diffSnapPath, JSON.stringify(prunedSnap));
      assert.equal(runCli(['diff', '--base', snapPath, '--json', ...r]), 0);
      assert.equal(runCli(['diff', '--base', diffSnapPath, ...r]), 0);
      assert.equal(runCli(['diff', '--base', 'HEAD', ...r]), 0);
      assert.equal(runCli(['diff', ...r]), 0);
      assert.equal(runCli(['diff-svg', '--base', snapPath, '--out', svgPath, ...r]), 0);
      const svgText = fs.readFileSync(svgPath, 'utf8');
      assert.ok(svgText.includes('<svg '));
      assert.ok(svgText.includes('>core</text>'));
      assert.ok(svgText.includes('>graphics</text>'));
      assert.equal(runCli(['context', 'src/core/worldSpecs.js', ...r]), 0);

      const highSnap = { ...snapObj, summary: { ...snapObj.summary, cStruct: 0.99 } };
      fs.writeFileSync(highSnapPath, JSON.stringify(highSnap));
      assert.equal(runCli(['check', '--base', highSnapPath, '--strict', ...r]), 0);
      assert.equal(runCli(['check', '--base', 'nonexistent-ref-xyz-123', ...r]), 0);
      assert.equal(runCli(['unknown-cmd']), 2);

      // Single fast smoke check on real repo (0 SCC, 0 DAG violations)
      assert.equal(runCli(['check', '--base', 'nonexistent-ref-xyz-123']), 0);
    } finally {
      if (createdDefaultSnap && fs.existsSync(defaultSnap)) fs.rmSync(defaultSnap, { force: true });
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
