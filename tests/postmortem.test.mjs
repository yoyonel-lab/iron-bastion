import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  DOMAINS,
  aggregateSessions,
  analyzeTranscript,
  buildCoherenceCoupling,
  classifyDomains,
  formatPostmortemMarkdown,
  redactLocalPaths,
  scoreUserPrompt,
  unwrapArg,
} from '../scripts/lib/postmortem_analyzer.mjs';

test('postmortem helpers: unwrapArg, redactLocalPaths, classifyDomains & scoreUserPrompt', () => {
  assert.equal(unwrapArg('"src/ui/replayBar.js"'), 'src/ui/replayBar.js');
  assert.deepEqual(unwrapArg('{"a":1}'), { a: 1 });
  assert.equal(unwrapArg('"{broken'), '"{broken');
  assert.equal(unwrapArg(42), 42);

  const sampleHome = ['', 'home', 'alice', 'repo', 'src', 'main.js'].join('/');
  assert.equal(redactLocalPaths(sampleHome), '~/repo/src/main.js');
  assert.equal(
    redactLocalPaths(`file:${'//'}~`.replace('~', ['', 'home', 'bob', 'a.md'].join('/'))),
    'file:~/a.md'
  );
  assert.equal(redactLocalPaths(null), '');

  assert.equal(DOMAINS.includes('UI/UX'), true);
  assert.equal(classifyDomains(['src/ui/replayBar.js', 'styles/main.css'], 'fix HUD opacity')[0], 'UI/UX');
  assert.equal(classifyDomains(['src/graphics/GraphicEngine.js'], 'fix bloom shader')[0], 'RENDERER');
  assert.equal(classifyDomains(['src/gameplay/combatSystem.js'], 'boss hitbox')[0], 'GAMEPLAY');
  assert.equal(classifyDomains(['src/audio/SoundEngine.js'], 'midi latency')[0], 'AUDIO');
  assert.equal(classifyDomains([], 'hello world')[0], 'CORE/TECH');

  const high = scoreUserPrompt(
    '1. Fix UI HUD opacity sur mobile Redmi 198.51.100.42:5555 haptics OFF\n2. Commit + PR + CI/CD',
    2
  );
  assert.equal(high.score, 100);
  assert.equal(high.isRedirect, false);
  assert.equal(high.signals.hasVisual, true);
  assert.equal(high.signals.hasNumberedList, true);

  const redirect = scoreUserPrompt("Qu'est ce que tu fais ? Pourquoi ça prend autant de temps ?", 0);
  assert.equal(redirect.isRedirect, true);
  assert.ok(redirect.score < 50);

  // Pasted review code blocks must not trigger false-positive redirect
  const pasted = scoreUserPrompt('vérifie ce retour :\n```\nFaux positifs écartés\n```', 0);
  assert.equal(pasted.isRedirect, false);
});

test('analyzeTranscript computes 5 axes: TTFF, domain TTFE, cold-start anti-patterns, MTTR & Markdown', () => {
  const records = [
    {
      step_index: 0,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-12-03T10:00:00Z',
      content: '<USER_REQUEST>\n1. Fix UI HUD transparency on mobile\n</USER_REQUEST>',
      media: [{ type: 'image' }],
    },
    {
      step_index: 1,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-03T10:00:05Z',
      input_tokens: 1000,
      cache_read_tokens: 9000,
      output_tokens: 300,
      tool_calls: [
        {
          name: 'read_file',
          args: { Path: JSON.stringify(['', 'home', 'dev', 'repo', 'src', 'ui', 'replayBar.js'].join('/')) },
        },
        {
          name: 'read_file',
          args: { Path: JSON.stringify(['', 'home', 'dev', 'repo', 'src', 'ui', 'settingsPanel.js'].join('/')) },
        },
        {
          name: 'read_file',
          args: { Path: JSON.stringify(['', 'home', 'dev', 'repo', 'src', 'ui', 'pauseMenu.js'].join('/')) },
        },
        {
          name: 'read_file',
          args: { Path: JSON.stringify(['', 'home', 'dev', 'repo', 'src', 'ui', 'uiShell.js'].join('/')) },
        },
        {
          name: 'read_file',
          args: { Path: JSON.stringify(['', 'home', 'dev', 'repo', 'src', 'main.js'].join('/')) },
        },
        { name: 'run_command', args: { CommandLine: '"task qa:fast"' } },
      ],
    },
    {
      step_index: 2,
      source: 'MODEL',
      type: 'GENERIC',
      created_at: '2026-12-03T10:00:35Z',
      content: 'Command exited with code 1\nAssertionError: mismatch',
    },
    {
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-03T10:00:45Z',
      input_tokens: 500,
      cache_read_tokens: 9500,
      output_tokens: 200,
      tool_calls: [
        { name: 'read_file', args: { Path: '"src/ui/replayBar.js"', StartLine: 10, EndLine: 40 } },
        { name: 'edit_file', args: { Path: '"src/ui/replayBar.js"' } },
      ],
    },
    {
      step_index: 4,
      source: 'MODEL',
      type: 'GENERIC',
      created_at: '2026-12-03T10:00:50Z',
      content: 'Applied 1 edit in src/ui/replayBar.js',
    },
    {
      step_index: 5,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-03T10:02:00Z',
      input_tokens: 200,
      cache_read_tokens: 9800,
      output_tokens: 150,
      content: 'Done: UI opacity fixed and verified.',
    },
  ];

  const report = analyzeTranscript(records, { sessionId: 'sess-test-01' });
  assert.equal(report.summary.cycleCount, 1);
  assert.equal(report.summary.avgTtffSec, 120);
  assert.equal(report.summary.maxSilentGapSec, 120);
  assert.equal(report.summary.avgTimeToFirstEditSec, 45);
  assert.equal(report.summary.failureCount, 1);
  assert.equal(report.summary.recoveredCount, 1);
  assert.equal(report.summary.mttrSec, 15);
  assert.equal(report.summary.tokens.cacheHitPct, 94.3);

  const c1 = report.cycles[0];
  assert.equal(c1.primaryDomain, 'UI/UX');
  assert.equal(c1.antiPatterns.includes('PREMATURE_FULL_QA'), true);
  assert.equal(c1.antiPatterns.includes('EXCESSIVE_FULL_READS'), true);
  assert.equal(c1.antiPatterns.includes('LONG_SILENCE_BEFORE_FEEDBACK'), true);

  const md = formatPostmortemMarkdown(report);
  assert.match(md, /Post-Mortem Efficacité Agent/);
  assert.match(md, /UI\/UX/);
  assert.match(md, /PREMATURE_FULL_QA/);
  assert.equal(md.includes(['', 'home', 'dev'].join('/')), false);

  const agg = aggregateSessions([report, analyzeTranscript([], { sessionId: 'empty-subagent' })]);
  assert.equal(agg.sessionCount, 1);
  assert.equal(agg.totalCycles, 1);
  assert.equal(agg.avgMttrSec, 15);

  // Edge branches: tool_error, ci_fail, high MTTR (> 45s) & optimal zero-anti-pattern cycle
  const edgeRecs = [
    {
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      created_at: '2026-12-03T11:00:00Z',
      content: 'Fix shader bloom',
    },
    {
      source: 'MODEL',
      type: 'GENERIC',
      created_at: '2026-12-03T11:00:05Z',
      error: 'tool crashed',
    },
    {
      source: 'MODEL',
      type: 'GENERIC',
      created_at: '2026-12-03T11:01:00Z',
      content: 'Command exited with code 0',
    },
    {
      source: 'MODEL',
      type: 'GENERIC',
      created_at: '2026-12-03T11:01:05Z',
      content: 'CI Checks Summary: [FAIL] Failed: 1',
    },
    {
      source: 'MODEL',
      type: 'GENERIC',
      created_at: '2026-12-03T11:02:10Z',
      content: '[FAIL] Failed: 0',
    },
    {
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      created_at: '2026-12-03T11:02:15Z',
      content: 'Recovered cleanly.',
    },
  ];
  const edgeRep = analyzeTranscript(edgeRecs, { sessionId: 'edge-01' });
  assert.equal(edgeRep.summary.failureCount, 2);
  assert.ok(edgeRep.summary.mttrSec > 45);
  assert.ok(edgeRep.recommendations.agentTips.some((t) => /MTTR/.test(t)));

  const cleanRep = analyzeTranscript(
    [
      {
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-03T12:00:00Z',
        content: '1. [UI/UX] Fix HUD mobile default commit',
        media: [{}],
      },
      {
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-03T12:00:10Z',
        tool_calls: [
          { name: 'edit_file', args: { Path: '"src/ui/hud.js"' } },
          { name: 'run_command', args: { CommandLine: '"node --test tests/hud_design.test.mjs"' } },
        ],
        content: 'Fixed.',
      },
    ],
    { sessionId: 'clean-01' }
  );
  assert.ok(cleanRep.recommendations.agentTips[0].includes('optimales'));
});

test('CLI scripts/postmortem.mjs runs end-to-end on --file, --history and --json', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-postmortem-'));
  try {
    const sessDir = path.join(tmpDir, 'abc12345-test', '.system_generated', 'logs');
    fs.mkdirSync(sessDir, { recursive: true });
    const file = path.join(sessDir, 'transcript.jsonl');
    const lines = [
      JSON.stringify({
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        created_at: '2026-12-03T10:00:00Z',
        content: 'Iron Bastion ADB Redmi 198.51.100.42:5555 test commit',
      }),
      JSON.stringify({
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        created_at: '2026-12-03T10:00:10Z',
        input_tokens: 100,
        cache_read_tokens: 900,
        output_tokens: 80,
        tool_calls: [{ name: 'run_command', args: { CommandLine: '"adb devices"' } }],
        content: 'Connected and verified.',
      }),
      '{invalid trailing json',
    ];
    fs.writeFileSync(file, lines.join('\n'), 'utf8');

    const jsonOut = execFileSync(process.execPath, ['scripts/postmortem.mjs', '--file', file, '--json'], {
      encoding: 'utf8',
    });
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.summary.cycleCount, 1);
    assert.equal(parsed.summary.avgTtffSec, 10);

    const histOut = execFileSync(
      process.execPath,
      ['scripts/postmortem.mjs', '--brain-dir', tmpDir, '--history', '--limit', '5'],
      { encoding: 'utf8' }
    );
    assert.match(histOut, /Post-Mortem Multi-Sessions Iron Bastion \(1 sessions/);
    assert.match(histOut, /CI\/INFRA\/ADB/);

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

    const cohOut = execFileSync(
      process.execPath,
      [
        'scripts/postmortem.mjs',
        '--file',
        file,
        '--with-coherence',
        '--root',
        fixtureRepo,
        '--coherence-pre',
        path.join(tmpDir, 'missing.json'),
      ],
      { encoding: 'utf8' }
    );
    assert.match(cohOut, /## 6\. Cohérence Topologique/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('postmortem coherence coupling detects borrowed speed alert (< -0.02), improvement & neutral', () => {
  assert.equal(buildCoherenceCoupling(null), null);

  const regDiff = {
    deltaCStruct: -0.045,
    deltaWalkCostTouched: 1.25,
    touchedCount: 4,
    metrics: [
      { name: 'C_struct', before: 0.3132, after: 0.2682, delta: -0.045 },
      { name: 'Cycles_SCC', before: 0, after: 1, delta: 1 },
      { name: 'DAG_Violations', before: 0, after: 0, delta: 0 },
    ],
  };
  const repReg = analyzeTranscript([], { sessionId: 'coh-reg', coherenceDiff: regDiff });
  assert.equal(repReg.coherence.borrowedSpeedAlert, true);
  assert.equal(repReg.coherence.status, 'vitesse empruntée à la décohérence');
  assert.ok(repReg.recommendations.agentTips.some((t) => /vitesse empruntée à la décohérence/.test(t)));
  const mdReg = formatPostmortemMarkdown(repReg);
  assert.match(mdReg, /## 6\. Cohérence Topologique/);
  assert.match(mdReg, /vitesse empruntée à la décohérence/);

  const progDiff = {
    deltaCStruct: 0.032,
    deltaWalkCostTouched: -0.5,
    touchedCount: 2,
    metrics: [
      { name: 'C_struct', before: 0.3, after: 0.332, delta: 0.032 },
      { name: 'Cycles_SCC', before: 0, after: 0, delta: 0 },
      { name: 'DAG_Violations', before: 0, after: 0, delta: 0 },
    ],
  };
  const cProg = buildCoherenceCoupling(progDiff, { totalEdits: 5 });
  assert.equal(cProg.borrowedSpeedAlert, false);
  assert.equal(cProg.status, 'vélocité cohérente');
  assert.equal(cProg.verdict, 'Progression (+)');

  const cNeut = buildCoherenceCoupling({ deltaCStruct: 0.001, metrics: [] }, { totalEdits: 1 });
  assert.equal(cNeut.status, 'topologie stable');
  assert.equal(cNeut.verdict, 'Neutre (=)');
});
