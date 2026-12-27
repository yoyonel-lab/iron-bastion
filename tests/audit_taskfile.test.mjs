import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  auditUnreferencedScripts,
  buildAuditReport,
  classifyTask,
  evaluateTaskfileCheckGate,
  loadTaskfileBundle,
  parseGitTaskHistory,
  parseTaskfileIncludes,
  parseTaskfileSource,
  renderMarkdownReport,
  scanRepoTaskReferences,
} from '../scripts/audit_taskfile.mjs';

function makeTempRepo() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ib-audit-taskfile-'));
}

function writeFile(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, 'utf8');
}

describe('parseTaskfileSource', () => {
  it('parses metadata, aliases, deps, shell/yaml calls, script refs, multiline, and external deps', () => {
    const yaml = [
      'version: "3"',
      'vars:',
      '  PORT: "8080"',
      'tasks:',
      '  play:',
      '    desc: "Launch game"',
      '    summary: Detailed summary',
      '    internal: false',
      '    aliases: [start, run]',
      '    deps: [deps:sync]',
      '    cmds:',
      '      - task: serve',
      '      - ./scripts/play.sh --port 8080',
      '      - task --list',
      '      - task check:fast',
      '',
      '  deps:sync:',
      '    desc: Sync deps',
      '    internal: true',
      '    status:',
      '      - node ./scripts/status_guard.mjs',
      '    preconditions:',
      '      - sh: node ./scripts/pre_guard.mjs',
      '    cmds:',
      '      - node scripts/check_deps_sync.mjs',
      '',
      '  complex:block:',
      '    desc: Multiline task',
      '    vars:',
      '      SHA:',
      '        sh: git rev-parse HEAD',
      '    cmds:',
      '      - |',
      '        set -euo pipefail',
      '        # task ignored-comment',
      '        if [ -n "$HOME" ]; then flatpak run org.blender.Blender; fi',
      '        echo $ANDROID_PROFILER_DIR $RPI4_HOST $O2SWITCH_URL',
      '        obs --version',
      '',
      '  block:list:',
      '    desc: Block list aliases and deps',
      '    aliases:',
      '      - blk',
      '    deps:',
      '      - play',
      '    cmds:',
      '      - echo ok',
      '',
      'other_top_level:',
      '  ignored: true',
    ].join('\n');

    const { tasks, aliasToTask } = parseTaskfileSource(yaml);
    assert.equal(tasks.length, 4);
    assert.equal(aliasToTask.start, 'play');
    assert.equal(aliasToTask.run, 'play');
    assert.equal(aliasToTask.blk, 'block:list');

    const play = tasks.find((t) => t.name === 'play');
    assert.equal(play.desc, 'Launch game');
    assert.equal(play.descLen, 'Launch game'.length);
    assert.equal(play.hasSummary, true);
    assert.equal(play.isInternal, false);
    assert.deepEqual(play.deps, ['deps:sync']);
    assert.deepEqual(play.yamlTaskCalls, ['serve']);
    assert.deepEqual(play.shellTaskCalls, ['check:fast']);
    assert.deepEqual(play.scriptRefs, ['scripts/play.sh']);
    assert.equal(play.hasMultilineBlock, false);
    assert.equal(play.hasInlineShellLogic, false);
    assert.ok(play.endLine >= play.startLine);
    assert.equal(play.loc, play.endLine - play.startLine + 1);

    const depsSync = tasks.find((t) => t.name === 'deps:sync');
    assert.equal(depsSync.isInternal, true);
    assert.deepEqual(depsSync.scriptRefs.sort(), [
      'scripts/check_deps_sync.mjs',
      'scripts/pre_guard.mjs',
      'scripts/status_guard.mjs',
    ]);

    const complex = tasks.find((t) => t.name === 'complex:block');
    assert.equal(complex.hasMultilineBlock, true);
    assert.equal(complex.hasInlineShellLogic, true);
    assert.equal(complex.hasDynamicShVar, true);
    assert.deepEqual(complex.shellTaskCalls, []);
    assert.deepEqual(complex.externalDeps.sort(), [
      '$HOME',
      'ANDROID_PROFILER_DIR',
      'O2SWITCH',
      'RPI4_HOST',
      'flatpak',
      'obs',
    ]);

    const blk = tasks.find((t) => t.name === 'block:list');
    assert.deepEqual(blk.aliases, ['blk']);
    assert.deepEqual(blk.deps, ['play']);
  });

  it('handles - cmd: | multiline, flow cmds, trailing header whitespace, and sh: in desc/comments', () => {
    const yaml = [
      'version: "3"',
      'tasks:',
      '  cmd:multi:   ',
      '    desc: "Avoid false sh: trigger"',
      '    # sh: ignored comment',
      '    cmds:',
      '      - cmd: |',
      '          echo one',
      '          echo two',
      '  flow:cmd:',
      '    desc: "Flow style"',
      '    cmds: ["task play", "node scripts/run.mjs"]',
      '  precond:inline:',
      '    desc: "Dynamic precondition"',
      '    preconditions: [{ sh: "test -f a" }]',
      '    cmds:',
      '      - echo ok',
    ].join('\n');

    const { tasks } = parseTaskfileSource(yaml);
    assert.equal(tasks.length, 3);

    const multi = tasks.find((t) => t.name === 'cmd:multi');
    assert.ok(multi);
    assert.equal(multi.hasMultilineBlock, true);
    assert.equal(multi.hasDynamicShVar, false);

    const flow = tasks.find((t) => t.name === 'flow:cmd');
    assert.deepEqual(flow.shellTaskCalls, ['play']);
    assert.deepEqual(flow.scriptRefs, ['scripts/run.mjs']);
    assert.equal(flow.hasMultilineBlock, false);

    const pre = tasks.find((t) => t.name === 'precond:inline');
    assert.equal(pre.hasDynamicShVar, true);
  });
});

describe('scanRepoTaskReferences', () => {
  it('buckets references across repo and computes doc parity gaps', () => {
    const root = makeTempRepo();
    try {
      writeFile(root, 'Taskfile.yml', 'tasks:\n  play:\n    cmds: [echo hi]\n');
      writeFile(root, '.github/workflows/ci.yml', 'run: |\n  task check\n  task --list\n  task start\n');
      writeFile(root, 'scripts/helper.sh', 'task qa\n');
      writeFile(root, 'README.md', 'Run `task play` and `task qa`.\n');
      writeFile(root, 'GEMINI.md', 'Use `task check`.\n');
      writeFile(root, 'tests/sample.test.mjs', '// task qa\n');
      writeFile(root, 'docs/guide.md', 'Run `task play`.\n');
      writeFile(
        root,
        'docs/reference/commandes-taskfile.md',
        [
          'Prose mentioning `check` and `docs` and `task ghost:prose` must NOT match.',
          '| `task` | default |',
          '| `task play` | run |',
          '| `task start` | alias |',
          '| `qa` | backtick |',
          '| `OFF` | non-task |',
          '| `task ghost:cmd` | missing |',
        ].join('\n')
      );
      writeFile(root, 'node_modules/pkg/index.js', 'task check\n');
      writeFile(root, 'assets/pic.png', 'task check');
      writeFile(root, 'data/bin.dat', 'task\0check');

      const res = scanRepoTaskReferences(root, ['default', 'play', 'check', 'qa'], { start: 'play' });
      assert.equal(res.refs.check.ci, 1);
      assert.equal(res.refs.check.agents, 1);
      assert.equal(res.refs.play.ci, 1);
      assert.equal(res.refs.play.readme, 1);
      assert.equal(res.refs.play.docs, 3);
      assert.equal(res.refs.qa.scripts, 1);
      assert.equal(res.refs.qa.other, 1);
      assert.deepEqual(res.ciByFile['.github/workflows/ci.yml'], ['check', 'play']);
      assert.deepEqual(res.docParity.documented, ['default', 'play', 'qa']);
      assert.deepEqual(res.docParity.undocumentedTasks, ['check']);
      assert.deepEqual(res.docParity.ghostDocTasks, ['ghost:cmd']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('handles missing docs/reference/commandes-taskfile.md cleanly', () => {
    const root = makeTempRepo();
    try {
      const res = scanRepoTaskReferences(root, ['play']);
      assert.deepEqual(res.docParity.documented, []);
      assert.deepEqual(res.docParity.undocumentedTasks, ['play']);
      assert.deepEqual(res.docParity.ghostDocTasks, []);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('parseGitTaskHistory', () => {
  it('computes firstSeen, lastTouched, and unique commitTouches from single git patch stream', () => {
    const patch = [
      '===COMMIT aaa111 2026-12-20===',
      '--- a/Taskfile.yml',
      '+++ b/Taskfile.yml',
      '@@ -10,4 +10,5 @@   play:',
      '   play:',
      '-    desc: Old',
      '+    desc: New',
      '+    aliases: [run]',
      '===COMMIT bbb222 2026-12-01===',
      '--- a/Taskfile.yml',
      '+++ b/Taskfile.yml',
      '@@ -1,2 +1,4 @@',
      '+  play:',
      '+    desc: Old',
      '+  orphan:task:',
      '+    desc: Temp',
    ].join('\n');

    const history = parseGitTaskHistory(patch, ['play', 'orphan:task', 'never:seen']);
    assert.deepEqual(history.play, { firstSeen: '2026-12-01', lastTouched: '2026-12-20', commitTouches: 2 });
    assert.deepEqual(history['orphan:task'], {
      firstSeen: '2026-12-01',
      lastTouched: '2026-12-01',
      commitTouches: 1,
    });
    assert.deepEqual(history['never:seen'], { firstSeen: null, lastTouched: null, commitTouches: 0 });
  });
});

describe('auditUnreferencedScripts', () => {
  it('classifies helper-referenced vs potentially-orphan scripts while excluding scripts/lib', () => {
    const root = makeTempRepo();
    try {
      writeFile(root, 'scripts/used.mjs', 'export const ok = true;\n');
      writeFile(root, 'scripts/helper.mjs', 'export const h = 1;\n');
      writeFile(root, 'scripts/orphan.mjs', 'export const z = 0;\n');
      writeFile(root, 'scripts/lib/internal.mjs', 'export const lib = 1;\n');
      writeFile(root, 'scripts/assets/foo.txt', 'asset');
      writeFile(root, 'tests/helper.test.mjs', "import { h } from '../scripts/helper.mjs';\n");

      const res = auditUnreferencedScripts(root, ['scripts/used.mjs']);
      assert.equal(res.length, 2);
      assert.deepEqual(res[0], {
        script: 'scripts/helper.mjs',
        status: 'helper-referenced',
        callers: ['tests/helper.test.mjs'],
      });
      assert.deepEqual(res[1], {
        script: 'scripts/orphan.mjs',
        status: 'potentially-orphan',
        callers: [],
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('classifyTask and renderMarkdownReport', () => {
  it('covers all 5 actions and all domains cleanly', () => {
    const noRef = { total: 0, ci: 0, scripts: 0, docs: 0, agents: 0, readme: 0, other: 0, ciFiles: [] };
    const docRef = { ...noRef, total: 1, docs: 1 };

    assert.equal(classifyTask({ name: 'play' }, docRef).action, 'keep-public');
    assert.equal(classifyTask({ name: 'play:v2' }, docRef).action, 'keep-public');
    assert.equal(classifyTask({ name: 'play:v2:debug' }, docRef).action, 'group-param');
    assert.equal(classifyTask({ name: 'play:prod' }, docRef).domain, 'ops');
    assert.equal(classifyTask({ name: 'play:ao' }, docRef).action, 'group-param');
    assert.equal(classifyTask({ name: 'gi:bake' }, docRef).action, 'group-param');
    assert.equal(classifyTask({ name: 'blender:biome:s1' }, docRef).action, 'group-param');
    assert.equal(classifyTask({ name: 'probe:shadows' }, docRef).action, 'group-param');
    assert.equal(classifyTask({ name: 'audit:gpu' }, docRef).action, 'deprecate-alias');
    assert.equal(classifyTask({ name: 'perf:archive' }, docRef).action, 'mark-internal');
    assert.equal(classifyTask({ name: 'blender:biomes:view' }, docRef).action, 'group-param');
    assert.equal(classifyTask({ name: 'blender:seed:spike' }, docRef).action, 'remove');
    assert.equal(classifyTask({ name: 'probe:shadow-curve' }, noRef).action, 'remove');
    assert.equal(classifyTask({ name: 'weird:unused' }, noRef, { commitTouches: 1 }).action, 'remove');
    assert.equal(
      classifyTask({ name: 'tools:lint' }, noRef, { commitTouches: 1 }, ['qa:rust']).action,
      'mark-internal'
    );
    assert.equal(classifyTask({ name: 'deps:sync' }, { ...noRef, total: 1, ci: 1 }).action, 'mark-internal');
    assert.equal(classifyTask({ name: 'replay:audit' }, docRef).action, 'mark-internal');
    assert.equal(classifyTask({ name: 'replay:audit' }, docRef).domain, 'replays');
    assert.equal(classifyTask({ name: 'perf:gi' }, docRef).domain, 'perf');
    assert.equal(classifyTask({ name: 'doc:privacy' }, docRef).domain, 'docs');
  });

  it('renders a structured French Markdown report without machine-local paths', () => {
    const md = renderMarkdownReport({
      summary: {
        totalTasks: 2,
        runtimeTasks: 2,
        parseRuntimeMatch: true,
        actions: { 'keep-public': 1, 'group-param': 0, 'mark-internal': 1, 'deprecate-alias': 0, remove: 0 },
        ciTargetsCount: 1,
        multilineBlocksCount: 1,
        unreferencedScriptsCount: 1,
        documentedCount: 1,
        undocumentedCount: 1,
        ghostDocCount: 1,
      },
      domains: [
        {
          domain: 'dev',
          targetFile: 'taskfiles/dev.yml',
          total: 2,
          loc: 12,
          'keep-public': 1,
          'group-param': 0,
          'mark-internal': 1,
          'deprecate-alias': 0,
          remove: 0,
        },
      ],
      ciTargets: [{ task: 'play', refs: 1, files: ['.github/workflows/ci.yml'] }],
      multilineTasks: [{ name: 'play', loc: 8, hasInlineShellLogic: true, externalDeps: ['flatpak'] }],
      unreferencedScripts: [{ script: 'scripts/orphan.mjs', status: 'potentially-orphan', callers: [] }],
      docParity: { documented: ['play'], undocumentedTasks: ['deps:sync'], ghostDocTasks: ['ghost:one'] },
      tasks: [
        {
          name: 'play',
          domain: 'dev',
          loc: 8,
          refs: { ci: 1, scripts: 0, docs: 1, agents: 0 },
          action: 'keep-public',
          proposedName: 'play',
          needsAlias: false,
          targetFile: 'taskfiles/dev.yml',
          reason: 'Core',
        },
      ],
    });
    assert.match(md, /Audit & Rationalisation `Taskfile\.yml`/);
    assert.match(md, /keep-public/);
    assert.match(md, /ghost:one/);
    assert.match(md, /scripts\/orphan\.mjs/);
    assert.equal(md.includes('/home/'), false);
  });

  it('builds a complete report via buildAuditReport on a temp repo', async () => {
    const root = makeTempRepo();
    try {
      writeFile(
        root,
        'Taskfile.yml',
        'version: "3"\ntasks:\n  play:\n    desc: Play\n    cmds:\n      - ./scripts/play.sh\n'
      );
      writeFile(root, 'scripts/play.sh', 'echo play\n');
      writeFile(root, 'scripts/extra.mjs', 'console.log(1)\n');
      const report = await buildAuditReport(root);
      assert.equal(report.summary.totalTasks, 1);
      assert.equal(report.summary.moduleFilesCount, 0);
      assert.equal(report.summary.publicListCount, 1);
      assert.equal(report.summary.hiddenCallableCount, 0);
      assert.equal(report.summary.shellRecursiveCount, 0);
      assert.equal(report.unreferencedScripts.length, 1);
      assert.equal(report.tasks[0].action, 'keep-public');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('supports modular includes with mapped and shorthand syntax and skips included definitions from refs', async () => {
    const root = makeTempRepo();
    try {
      const rootYaml = [
        'version: "3"',
        'includes:',
        '  dev:',
        '    taskfile: ./taskfiles/dev.yml',
        '    dir: .',
        '    flatten: true',
        '  ops: ./taskfiles/ops.yml',
        '  missing: ./taskfiles/missing.yml',
        'tasks:',
        '  default:',
        '    desc: Default',
        '    cmds:',
        '      - task --list',
      ].join('\n');
      assert.deepEqual(parseTaskfileIncludes(rootYaml), [
        'taskfiles/dev.yml',
        'taskfiles/ops.yml',
        'taskfiles/missing.yml',
      ]);
      writeFile(root, 'Taskfile.yml', rootYaml);
      writeFile(
        root,
        'taskfiles/dev.yml',
        [
          'version: "3"',
          'tasks:',
          '  play:',
          '    desc: Play game',
          '    aliases: [start]',
          '    cmds:',
          '      - ./scripts/play.sh',
          '  play:debug:',
          '    summary: Hidden callable debug task',
          '    cmds:',
          '      - task play',
        ].join('\n')
      );
      writeFile(
        root,
        'taskfiles/ops.yml',
        [
          'version: "3"',
          'tasks:',
          '  build:prod:',
          '    summary: Build prod',
          '    internal: true',
          '    cmds:',
          '      - echo build',
        ].join('\n')
      );
      writeFile(root, 'scripts/play.sh', 'echo play\n');
      const report = await buildAuditReport(root);
      assert.equal(report.summary.totalTasks, 4);
      assert.equal(report.summary.moduleFilesCount, 2);
      assert.equal(report.summary.publicListCount, 2);
      assert.equal(report.summary.hiddenCallableCount, 1);
      assert.equal(report.summary.shellRecursiveCount, 1);
      assert.equal(report.summary.rootTaskfileLines, rootYaml.split('\n').length);
      assert.deepEqual(report.summary.missingIncludes, ['taskfiles/missing.yml']);
      assert.equal(report.tasks.find((t) => t.name === 'play').sourceFile, 'taskfiles/dev.yml');
      assert.equal(report.tasks.find((t) => t.name === 'play').refs.other, 0);
      assert.equal(report.tasks.find((t) => t.name === 'build:prod').sourceFile, 'taskfiles/ops.yml');
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('detects escaped includes, missing includes, duplicate tasks, and duplicate/colliding aliases', () => {
    const root = makeTempRepo();
    try {
      writeFile(
        root,
        'Taskfile.yml',
        [
          'version: "3"',
          'includes:',
          '  esc: ../../etc/x.yml',
          '  miss: ./taskfiles/absent.yml',
          '  a: ./taskfiles/a.yml',
          '  b: ./taskfiles/b.yml',
          'tasks:',
          '  root:task:',
          '    aliases: [shared]',
          '    cmds: [echo r]',
        ].join('\n')
      );
      writeFile(
        root,
        'taskfiles/a.yml',
        'version: "3"\ntasks:\n  dup:task:\n    aliases: [shared, root:task]\n    cmds: [echo a]\n'
      );
      writeFile(root, 'taskfiles/b.yml', 'version: "3"\ntasks:\n  dup:task:\n    cmds: [echo b]\n');

      const bundle = loadTaskfileBundle(root);
      assert.deepEqual(bundle.escapedIncludes, ['../../etc/x.yml']);
      assert.deepEqual(bundle.missingIncludes, ['taskfiles/absent.yml']);
      assert.equal(bundle.duplicateTasks.length, 1);
      assert.match(bundle.duplicateTasks[0], /dup:task/);
      assert.equal(bundle.duplicateAliases.length, 2);
      assert.ok(bundle.duplicateAliases.some((d) => d.includes('shared')));
      assert.ok(bundle.duplicateAliases.some((d) => d.includes('root:task')));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('evaluateTaskfileCheckGate', () => {
  function baseReport(overrides = {}, taskOverrides = []) {
    return {
      summary: {
        rootTaskfileLines: 56,
        moduleFilesCount: 9,
        publicListCount: 56,
        totalTasks: 252,
        runtimeTasks: 252,
        parseRuntimeMatch: true,
        multilineBlocksCount: 0,
        shellRecursiveCount: 0,
        documentedCount: 252,
        undocumentedCount: 0,
        ghostDocCount: 0,
        ...overrides,
      },
      tasks: taskOverrides,
    };
  }

  it('passes when all thresholds hold and returns formatted status line', () => {
    const res = evaluateTaskfileCheckGate(baseReport());
    assert.equal(res.ok, true);
    assert.deepEqual(res.failures, []);
    assert.equal(
      res.line,
      '[taskfile:parity] OK (root=56L, modules=9, public=56, total=252, doc=100%, inlines=0)'
    );
  });

  it('skips runtime parity gracefully when task binary is unavailable (null)', () => {
    const res = evaluateTaskfileCheckGate(baseReport({ runtimeTasks: null, parseRuntimeMatch: null }));
    assert.equal(res.ok, true);
  });

  it('flags every failing threshold and integrity error deterministically', () => {
    const cases = [
      [baseReport({ rootTaskfileLines: 181 }), /rootTaskfileLines=181 > 180/],
      [baseReport({ publicListCount: 66 }), /publicListCount=66 > 65/],
      [baseReport({ multilineBlocksCount: 1 }), /multilineBlocksCount=1 > 0/],
      [baseReport({ shellRecursiveCount: 2 }), /shellRecursiveCount=2 > 0/],
      [baseReport({ undocumentedCount: 3 }), /undocumentedCount=3 > 0/],
      [baseReport({ ghostDocCount: 1 }), /ghostDocCount=1 > 0/],
      [baseReport({ runtimeTasks: 250, parseRuntimeMatch: false }), /parseRuntimeMatch=false/],
      [
        baseReport({ runtimeCheckStatus: 'error', runtimeCheckError: 'yaml syntax error' }),
        /runtimeCheckStatus=error \(yaml syntax error\)/,
      ],
      [baseReport({ missingIncludes: ['taskfiles/missing.yml'] }), /missingIncludes=\[taskfiles\/missing\.yml\]/],
      [baseReport({ escapedIncludes: ['../../etc/x.yml'] }), /escapedIncludes=\[\.\.\/\.\.\/etc\/x\.yml\]/],
      [baseReport({ duplicateTasks: ['play (a & b)'] }), /duplicateTasks=\[play \(a & b\)\]/],
      [baseReport({ duplicateAliases: ['p (a & b)'] }), /duplicateAliases=\[p \(a & b\)\]/],
      [baseReport({}, [{ name: 'very:long', desc: 'x'.repeat(115) }]), /descLen\(very:long\)=115 > 110/],
    ];
    for (const [report, pattern] of cases) {
      const res = evaluateTaskfileCheckGate(report);
      assert.equal(res.ok, false);
      assert.ok(
        res.failures.some((f) => pattern.test(f)),
        `Expected ${pattern} in ${JSON.stringify(res.failures)}`
      );
    }
  });

  it('fails gate when task binary exits non-zero (non-ENOENT)', async () => {
    const root = makeTempRepo();
    const binDir = path.join(root, 'fakebin');
    fs.mkdirSync(binDir, { recursive: true });
    const fakeTask = path.join(binDir, 'task');
    fs.writeFileSync(fakeTask, '#!/bin/sh\necho "bad yaml" >&2\nexit 2\n', { mode: 0o755 });
    const prevPath = process.env.PATH;
    process.env.PATH = `${binDir}:${prevPath}`;
    try {
      writeFile(root, 'Taskfile.yml', 'version: "3"\ntasks:\n  play:\n    desc: Play\n    cmds: [echo hi]\n');
      writeFile(root, 'docs/reference/commandes-taskfile.md', '| `task play` | ok |\n');
      const report = await buildAuditReport(root, { withRefs: false });
      assert.equal(report.summary.runtimeCheckStatus, 'error');
      const gate = evaluateTaskfileCheckGate(report);
      assert.equal(gate.ok, false);
      assert.ok(gate.failures.some((f) => /runtimeCheckStatus=error/.test(f)));
    } finally {
      process.env.PATH = prevPath;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('handles empty report safely and supports custom threshold overrides', () => {
    const empty = evaluateTaskfileCheckGate({});
    assert.equal(empty.ok, true);
    assert.equal(empty.stats.docPct, 100);
    const strict = evaluateTaskfileCheckGate(baseReport({ rootTaskfileLines: 60 }), { maxRootLines: 50 });
    assert.equal(strict.ok, false);
  });

  it('supports withRefs=false fast doc scan in buildAuditReport', async () => {
    const root = makeTempRepo();
    try {
      writeFile(
        root,
        'Taskfile.yml',
        'version: "3"\ntasks:\n  play:\n    desc: Play\n    cmds:\n      - echo hi\n'
      );
      writeFile(root, 'docs/reference/commandes-taskfile.md', '| `task play` | ok |\n');
      const report = await buildAuditReport(root, { withRefs: false });
      assert.equal(report.summary.actions, null);
      assert.equal(report.tasks[0].action, null);
      assert.equal(report.summary.undocumentedCount, 0);
      assert.equal(report.summary.ghostDocCount, 0);
      assert.deepEqual(report.unreferencedScripts, []);
      assert.equal(evaluateTaskfileCheckGate(report).ok, true);
      assert.ok(renderMarkdownReport(report).includes('| `keep-public` (cible racine) | N/A |'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('rejects symlinked includes escaping rootDir and bare table backticks outside command cell', () => {
    const root = makeTempRepo();
    const outside = makeTempRepo();
    try {
      const secretFile = path.join(outside, 'secret.yml');
      fs.writeFileSync(secretFile, 'version: "3"\ntasks:\n  leaked:task:\n    cmds: [echo nope]\n', 'utf8');
      fs.mkdirSync(path.join(root, 'taskfiles'), { recursive: true });
      fs.symlinkSync(secretFile, path.join(root, 'taskfiles', 'link.yml'));
      writeFile(
        root,
        'Taskfile.yml',
        'version: "3"\nincludes:\n  ext:\n    taskfile: ./taskfiles/link.yml\ntasks:\n  default:\n    desc: List\n    cmds: [task --list]\n  version:\n    desc: Ver\n    cmds: [echo 1]\n'
      );
      writeFile(root, 'docs/reference/commandes-taskfile.md', '| Note | `version` prose and `task` runner |\n');
      const bundle = loadTaskfileBundle(root);
      assert.deepEqual(bundle.escapedIncludes, ['taskfiles/link.yml']);
      assert.equal(
        bundle.tasks.some((t) => t.name === 'leaked:task'),
        false
      );
      const refs = scanRepoTaskReferences(root, ['default', 'version'], {});
      assert.deepEqual(refs.docParity.documented, []);
      assert.deepEqual(refs.docParity.undocumentedTasks, ['default', 'version']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('fails gate when flatten is dropped (same count, different runtime names) and on missing-binary in CI', async () => {
    const root = makeTempRepo();
    const prevCi = process.env.CI;
    try {
      writeFile(
        root,
        'Taskfile.yml',
        'version: "3"\nincludes:\n  dev:\n    taskfile: ./taskfiles/dev.yml\n    dir: .\n'
      );
      writeFile(root, 'taskfiles/dev.yml', 'version: "3"\ntasks:\n  play:\n    desc: Play\n    cmds: [echo hi]\n');
      writeFile(root, 'docs/reference/commandes-taskfile.md', '| `task play` | ok |\n');
      const report = await buildAuditReport(root, { withRefs: false });
      assert.equal(report.summary.totalTasks, 1);
      assert.equal(report.summary.runtimeTasks, 1);
      assert.equal(report.summary.parseRuntimeMatch, false);
      assert.deepEqual(report.summary.runtimeMissingTasks, ['play']);
      assert.deepEqual(report.summary.runtimeExtraTasks, ['dev:play']);
      const gate = evaluateTaskfileCheckGate(report);
      assert.equal(gate.ok, false);
      assert.ok(gate.failures.some((f) => /missing=\[play\].*extra=\[dev:play\]/.test(f)));

      process.env.CI = 'true';
      const ciMissing = evaluateTaskfileCheckGate(
        baseReport({ runtimeTasks: null, runtimeCheckStatus: 'missing-binary', parseRuntimeMatch: null })
      );
      assert.equal(ciMissing.ok, false);
      assert.ok(ciMissing.failures.some((f) => /missing-binary/.test(f)));
    } finally {
      if (prevCi === undefined) delete process.env.CI;
      else process.env.CI = prevCi;
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
