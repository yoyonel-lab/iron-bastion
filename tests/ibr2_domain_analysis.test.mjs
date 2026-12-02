import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { LIVE_FLAG, encodeReplayBinary, quantizeAxis, quantizeUnit } from '../src/core/replayFormat.js';
import { checkpointBytesToBase64, encodeSectorCheckpoint } from '../src/core/sectorCheckpoint.js';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { unpackIbr2Bytes } from '../scripts/lib/leveldb_ibr2.mjs';
import {
  ARWING_PART_SPECS,
  SPARK_CHARS,
  analyzeBinaryAnatomy,
  analyzeIbr2Replay,
  buildSparkline,
  decodeInlineCheckpoints,
  formatHex32,
  formatTimestamp,
} from '../scripts/lib/ibr2_domain_analysis.mjs';
import {
  parseKeyTokens,
  renderAnatomyView,
  renderCheckpointsView,
  renderDomainTree,
  renderTimelineView,
  renderTuiFrame,
  runInteractiveTui,
  shouldUseColor,
  truncateAnsi,
} from '../scripts/lib/ibr2_tui.mjs';
import { formatMissingCheckpointHint, parseArgs, resolveViewMode } from '../scripts/inspect_ibr2.mjs';

const hasAnsi = (str) => str.includes('\x1b[');

function makeCheckpointB64(overrides = {}) {
  const bytes = encodeSectorCheckpoint({
    tick: 120,
    level: 2,
    fsmState: GAME_STATE.STAGE_WARP,
    bombs: 2,
    weaponTier: 3,
    score: 14500,
    rngState: 0x12345678,
    vfxRngState: 0x9abcdef0,
    simTime: 72.5,
    worldScrollZ: 3600.25,
    worldSpeed: 72,
    shipPosX: 1.5,
    shipPosY: 6.2,
    shipVelX: 0.4,
    shipVelY: -0.2,
    shield: 68.5,
    boost: 84,
    biomeMix: 1,
    jungleMix: 0,
    shipPartHp: [100, 48, 54, 30, 38, 0, 22],
    shipDetachedMask: 1 << 5, // wing_tip_l detached
    runStats: {
      enemiesSpawned: 40,
      enemiesKilled: 32,
      ringsSpawned: 10,
      ringsCollected: 8,
      barbettesDestroyed: 2,
      gensDestroyed: 3,
      bossesDefeated: 1,
      bombsUsed: 1,
      deaths: 0,
      minShield: 35,
    },
    bgm: {
      trackKey: 'level2',
      playing: true,
      isBoss: false,
      trackStartSimTime: 70,
      xfadeUntilSimTime: 73,
      xfadeDurSec: 0.8,
    },
    ...overrides,
  });
  return checkpointBytesToBase64(bytes);
}

const PULSE_FLAGS_BY_TICK = Object.freeze({
  65: LIVE_FLAG.CANCEL_INPUTS,
  80: LIVE_FLAG.BOMB,
  90: LIVE_FLAG.ROLL_L,
  100: LIVE_FLAG.ROLL_R,
  110: LIVE_FLAG.RETRY_SECTOR,
  130: LIVE_FLAG.SKIP_TRANSITION,
  140: LIVE_FLAG.BOSS_DEBUG_JUMP,
});

function computeTickFlags(i) {
  let f = PULSE_FLAGS_BY_TICK[i] || 0;
  if (i < 120) f |= LIVE_FLAG.FIRE;
  if ((i >= 20 && i < 35) || (i >= 55 && i < 65)) f |= LIVE_FLAG.LOCK;
  if (i >= 150 && i < 160) f |= LIVE_FLAG.BANK_L | LIVE_FLAG.AUTO_FIRE;
  if (i >= 160 && i < 170) f |= LIVE_FLAG.BANK_R;
  return f;
}

function buildRichReplayColumns(totalTicks) {
  const sx = new Int16Array(totalTicks);
  const sy = new Int16Array(totalTicks);
  const boost = new Uint8Array(totalTicks);
  const brake = new Uint8Array(totalTicks);
  const flags = new Uint16Array(totalTicks);

  for (let i = 0; i < totalTicks; i++) {
    sx[i] = quantizeAxis(Math.sin((i / Math.max(1, totalTicks)) * Math.PI * 2));
    sy[i] = quantizeAxis(Math.cos((i / Math.max(1, totalTicks)) * Math.PI));
    boost[i] = i >= 10 && i < 30 ? quantizeUnit(0.8) : 0;
    brake[i] = i >= 40 && i < 50 ? quantizeUnit(0.5) : 0;
    flags[i] = computeTickFlags(i);
  }
  if (totalTicks > 6) {
    sx[5] = quantizeAxis(-1);
    sx[6] = quantizeAxis(1);
  }
  return { sx, sy, boost, brake, flags };
}

function makeRichReplay({ withCheckpoints = true, totalTicks = 240, corruptCp = false } = {}) {
  const { sx, sy, boost, brake, flags } = buildRichReplayColumns(totalTicks);

  const sectorCheckpoints = {};
  if (withCheckpoints) {
    sectorCheckpoints['2'] = makeCheckpointB64({ tick: 120, level: 2, score: 14500 });
    sectorCheckpoints['3'] = corruptCp
      ? 'not-valid-base64'
      : makeCheckpointB64({
          tick: 210,
          level: 3,
          score: 29800,
          shield: 42,
          shipDetachedMask: 0,
          shipPartHp: [100, 54, 54, 38, 38, 22, 22],
          bgm: {
            trackKey: 'boss2',
            playing: true,
            isBoss: true,
            trackStartSimTime: 180,
            xfadeUntilSimTime: 0,
            xfadeDurSec: 0,
          },
        });
  }

  const raw = encodeReplayBinary({
    seed: 987654321,
    startLevel: 1,
    tickHz: 60,
    totalTicks,
    debrisBudgetMode: 'mobile',
    jumpToBoss: false,
    fixedVisualStep: true,
    meta: {
      buildVersion: '0.5.0',
      commitShort: 'abc1234',
      recordedAt: '2026-12-02T12:00:00.000Z',
      inputDevice: 'gamepad',
      finalScore: 31200,
      endFsm: 'VICTORY',
      sectorCheckpoints,
    },
    sx,
    sy,
    boost,
    brake,
    flags,
  });
  const gz = gzipSync(raw);
  return {
    raw,
    gz,
    candidate: { ...unpackIbr2Bytes(gz), packedBytes: gz.byteLength, source: 'file', sourcePath: 'sample.ibr2' },
  };
}

test('ibr2_domain_analysis: formatTimestamp, formatHex32 and buildSparkline cover all edge cases', () => {
  assert.equal(formatTimestamp(0, 60), '00:00.00');
  assert.equal(formatTimestamp(-5, 60), '00:00.00');
  assert.equal(formatTimestamp(3660, 60), '01:01.00');
  assert.equal(formatTimestamp(4267, 60), '01:11.11');
  assert.equal(formatHex32(0x1234), '0x00001234');
  assert.equal(formatHex32(0xffffffff), '0xffffffff');

  assert.equal(buildSparkline([], 16), '');
  assert.equal(buildSparkline([0.5], 0), '');
  assert.equal(buildSparkline([0, 0.5, 1], 10), '▁▅█');
  assert.equal(buildSparkline([0, 0, 0, 1], 2, { min: 0, max: 1, mode: 'max' }), '▁█');
  assert.equal(buildSparkline([0, 0, 0, 1], 2, { min: 0, max: 1, mode: 'avg' }), '▁▅');
  assert.equal(buildSparkline([5, 5], 2, { min: 5, max: 5 }), `${SPARK_CHARS[0]}${SPARK_CHARS[0]}`);
});

test('ibr2_domain_analysis: analyzes full multi-sector replay (CRC32, sparklines, combat, timeline, 192B checkpoints)', () => {
  const { raw, candidate } = makeRichReplay({ withCheckpoints: true });
  const a = analyzeIbr2Replay(candidate, { sparklineBuckets: 24 });

  assert.equal(a.header.seed, 987654321);
  assert.equal(a.header.sectorName, 'S1 Orbital');
  assert.equal(a.header.totalTicks, 240);
  assert.equal(a.header.duration, '00:04.00');
  assert.equal(a.header.debrisBudgetMode, 'mobile');
  assert.equal(a.header.fixedVisualStep, true);
  assert.equal(a.meta.inputDevice, 'gamepad');

  assert.equal(a.storage.wasGzip, true);
  assert.equal(a.storage.rawBytes, raw.byteLength);
  assert.ok(a.storage.compressionRatio > 1);
  assert.equal(a.storage.crc32.verified, true);
  assert.equal(a.storage.crc32.valid, true);
  assert.match(a.storage.crc32.hex, /^0x[0-9a-f]{8}$/);

  assert.equal(a.sparklines.buckets, 24);
  assert.equal(a.sparklines.steerX.length, 24);
  assert.equal(a.sparklines.steerY.length, 24);
  assert.equal(a.sparklines.boost.length, 24);
  assert.equal(a.sparklines.brake.length, 24);
  assert.equal(a.sparklines.fire.length, 24);
  assert.equal(a.sparklines.lock.length, 24);

  assert.equal(a.telemetry.firePct, 50);
  assert.equal(a.telemetry.counts.bombs, 1);
  assert.equal(a.telemetry.counts.rollL, 1);
  assert.equal(a.telemetry.counts.rollR, 1);
  assert.equal(a.telemetry.counts.rollsTotal, 2);
  // Lock at 20..34 releases at 35; lock at 55..64 is canceled by CANCEL_INPUTS at 65 -> exact 1 release.
  assert.equal(a.telemetry.counts.lockReleases, 1);
  assert.equal(a.telemetry.counts.retrySector, 1);
  assert.equal(a.telemetry.counts.skipTransition, 1);
  assert.equal(a.telemetry.counts.bossDebugJump, 1);
  assert.ok(a.telemetry.stick.peakSpeedX >= 119.9);
  assert.equal(a.telemetry.stick.peakSpeedTick, 6);

  const types = a.timeline.map((e) => e.type);
  assert.deepEqual(types, [
    'LOCK_RELEASE',
    'BOMB',
    'ROLL_L',
    'ROLL_R',
    'RETRY_SECTOR',
    'SECTOR_BOUNDARY',
    'SKIP_TRANSITION',
    'BOSS_DEBUG_JUMP',
    'SECTOR_BOUNDARY',
  ]);
  assert.equal(a.timeline.find((e) => e.tick === 120).label, 'Secteur S1 -> S2');
  assert.equal(a.timeline.find((e) => e.tick === 210).label, 'Secteur S2 -> S3');

  assert.equal(a.checkpoints.length, 2);
  const cp2 = a.checkpoints[0];
  assert.equal(cp2.sector, 2);
  assert.equal(cp2.score, 14500);
  assert.equal(cp2.shield, 68.5);
  assert.equal(cp2.minShield, 35);
  assert.equal(cp2.weaponTier, 3);
  assert.equal(cp2.parts.length, ARWING_PART_SPECS.length);
  assert.deepEqual(cp2.detachedParts, ['L-tip']);
  assert.equal(cp2.runStats.enemiesKilled, 32);
  assert.equal(cp2.runStats.enemiesSpawned, 40);
  assert.equal(cp2.runStats.killPct, 80);
  assert.equal(cp2.bgm.trackKey, 'level2');
  assert.equal(cp2.bgm.xfadeDurMs, 800);
  assert.equal(cp2.prng.rngHex, '0x12345678');
  assert.equal(cp2.prng.vfxRngHex, '0x9abcdef0');

  // Direct Uint8Array input also works (zero I/O)
  const fromRaw = analyzeIbr2Replay(raw);
  assert.equal(fromRaw.storage.wasGzip, false);
  assert.equal(fromRaw.header.seed, 987654321);
});

test('ibr2_domain_analysis: handles 0-tick run without checkpoints, corrupt checkpoints, and invalid args', () => {
  const emptyRaw = encodeReplayBinary({
    seed: 1,
    startLevel: 1,
    tickHz: 60,
    totalTicks: 0,
    meta: {},
    sx: new Int16Array(0),
    sy: new Int16Array(0),
    boost: new Uint8Array(0),
    brake: new Uint8Array(0),
    flags: new Uint16Array(0),
  });
  const empty = analyzeIbr2Replay(emptyRaw);
  assert.equal(empty.header.totalTicks, 0);
  assert.equal(empty.sparklines.steerX, '');
  assert.equal(empty.timeline.length, 0);
  assert.equal(empty.checkpoints.length, 0);
  assert.equal(empty.telemetry.firePct, 0);
  assert.equal(empty.storage.bytesPerTickRaw, 0);

  const { candidate } = makeRichReplay({ withCheckpoints: true, corruptCp: true });
  const cps = decodeInlineCheckpoints(candidate.decoded, 60);
  assert.equal(cps.length, 2);
  assert.ok(cps[1].error);

  assert.throws(() => analyzeIbr2Replay(null), /expects a decoded candidate/);
});

test('ibr2_tui: renders ANSI and NO_COLOR domain tree, timeline, checkpoints, and TUI frames cleanly', () => {
  assert.equal(shouldUseColor({ isTTY: false, env: {} }), false);
  assert.equal(shouldUseColor({ isTTY: true, env: { NO_COLOR: '1' } }), false);
  assert.equal(shouldUseColor({ isTTY: true, env: { TERM: 'dumb' } }), false);
  assert.equal(shouldUseColor({ isTTY: true, env: {} }), true);

  const { candidate } = makeRichReplay({ withCheckpoints: true, corruptCp: true });
  const analysis = analyzeIbr2Replay(candidate, { sparklineBuckets: 20 });

  const plainTree = renderDomainTree(analysis, {
    color: false,
    rawPath: '/tmp/a.raw.ibr2',
    cpFiles: { 2: '/tmp/cp2.bin' },
    timelinePreview: 3,
  });
  assert.equal(hasAnsi(plainTree), false, 'Plain domain tree must contain zero ANSI escape sequences');
  assert.ok(plainTree.includes('├─ Conteneur & Intégrité'));
  assert.ok(plainTree.includes('CRC32 ✓'));
  assert.ok(plainTree.includes('... +5 événement(s)'));
  assert.ok(plainTree.includes('S2 Canyon'));
  assert.ok(plainTree.includes('invalide'));

  const coloredTree = renderDomainTree(analysis, { color: true });
  assert.equal(hasAnsi(coloredTree), true, 'Colored tree must emit ANSI codes');

  const timelineStr = renderTimelineView(analysis, { color: false, scrollOffset: 1, pageSize: 4 });
  assert.ok(timelineStr.includes('Timeline Chronologique'));
  assert.ok(timelineStr.includes('PgUp/PgDn'));

  const cpStr = renderCheckpointsView(analysis, { color: false, selectedSector: '2', showCpHex: true });
  assert.ok(cpStr.includes('▶   S2 Canyon (S2) ') || cpStr.includes('S2 Canyon (S2)'));
  assert.ok(cpStr.includes('L-tip:DETACHED'));
  assert.ok(cpStr.includes('Jauges'));
  assert.ok(cpStr.includes('Hexdump 192 o'));
  assert.ok(cpStr.includes('Header & PRNG'));
  assert.ok(cpStr.includes('PRNG'));
  assert.ok(cpStr.includes('Erreur décodage'));

  const validBoth = analyzeIbr2Replay(makeRichReplay({ withCheckpoints: true, corruptCp: false }).candidate);
  const cpDelta = renderCheckpointsView(validBoth, { color: false, selectedSector: '2' });
  assert.ok(cpDelta.includes('Δ S2 → S3'), 'Tab 3 must render inter-sector delta between consecutive checkpoints');

  const emptyAnalysis = analyzeIbr2Replay(makeRichReplay({ withCheckpoints: false, totalTicks: 0 }).raw);
  assert.ok(renderDomainTree(emptyAnalysis, { color: false }).includes('Aucun checkpoint'));
  assert.ok(renderTimelineView(emptyAnalysis, { color: false }).includes('Aucun événement clé'));
  assert.ok(renderCheckpointsView(emptyAnalysis, { color: false }).includes('Aucun mini-checkpoint 192 o'));

  const frame = renderTuiFrame(
    analysis,
    { tab: 3, scrollOffset: 0, pageSize: 10, rows: 24, cols: 90, selectedSector: '2', status: 'OK' },
    { color: true }
  );
  assert.ok(frame.includes('1 Synthèse'));
  assert.ok(frame.includes('[←/→] Onglets'));
  assert.ok(frame.includes('[↑/↓/Pg]'));
  assert.ok(frame.includes('▸ OK'));
  assert.ok(frame.split('\n').length <= 24, 'Tab 3 frame must never exceed terminal rows');

  const tab2Frame = renderTuiFrame(
    analysis,
    {
      tab: 2,
      timelineCursor: 1,
      rows: 24,
      cols: 90,
      filterIdx: 0,
      showTickHex: true,
      selectedSector: '2',
      status: '',
    },
    { color: false }
  );
  assert.ok(tab2Frame.startsWith('◀  1 Synthèse'), 'Tab 2 header must stay pinned on row 1');
  assert.ok(tab2Frame.split('\n').length <= 24, 'Tab 2 frame must never exceed terminal rows');
  assert.ok(tab2Frame.includes('▲'), 'Tab 2 sparkline ruler must show synced playhead');
  assert.ok(tab2Frame.includes('Octets bruts Tick t=80'), 'Tab 2 inline hex panel must show active tick');
  assert.ok(tab2Frame.includes('→ FIRE | BOMB'), 'Tab 2 inline hex panel must decode LIVE_FLAG names');

  const tickBin = analysis.inspectTick(80);
  assert.equal(tickBin.planes.length, 8);
  assert.deepEqual(tickBin.flagNames, ['FIRE', 'BOMB']);

  const anat = analyzeBinaryAnatomy(candidate.raw, candidate.decoded, {
    packedBytes: candidate.packedBytes,
    wasGzip: true,
  });
  assert.equal(anat.sections.length, 10);
  assert.equal(anat.budgets.length, 5);
  assert.ok(anat.soaVsAos.aosGzipBytes > 0 && anat.soaVsAos.soaGzipBytes > 0);
  assert.equal(analyzeBinaryAnatomy(null, candidate.decoded), null);
  const noRaw = analyzeIbr2Replay({ decoded: candidate.decoded, source: 'mem', sourcePath: '' });
  assert.equal(noRaw.storage.crc32.verified, false);
  assert.equal(noRaw.getBinaryAnatomy(), null);
  assert.equal(noRaw.inspectTick(0).tick, 0);
  assert.ok(renderAnatomyView(noRaw, { color: false }).includes('Payload brut indisponible'));
  const tab4Frame = renderTuiFrame(
    analysis,
    { tab: 4, anatomyCursor: 2, rows: 28, cols: 96, showAnatomyDetail: true, selectedSector: '2', status: '' },
    { color: false }
  );
  assert.ok(tab4Frame.startsWith('◀  1 Synthèse'), 'Tab 4 header must stay pinned on row 1');
  assert.ok(tab4Frame.split('\n').length <= 28, 'Tab 4 frame must never exceed terminal rows');
  assert.ok(tab4Frame.includes('Profil plan "sx_hi"'));
  assert.ok(renderAnatomyView(analysis, { color: false }).includes('Preuve A/B Live'));

  assert.equal(truncateAnsi('abcdef', 10), 'abcdef');
  assert.equal(truncateAnsi('abcdefghij', 5), 'abcd…');
  assert.equal(truncateAnsi('\x1b[32mabcdefghij\x1b[0m', 5), '\x1b[32mabcd…\x1b[0m');
});

test('replays/campaign.reference.ibr2: canonical 3-sector reference decodes cleanly with S2/S3 CPs and SoA gain', () => {
  const refPath = path.resolve('replays/campaign.reference.ibr2');
  assert.ok(fs.existsSync(refPath), 'Missing canonical reference replays/campaign.reference.ibr2');
  const packed = fs.readFileSync(refPath);
  const cand = {
    ...unpackIbr2Bytes(packed),
    packedBytes: packed.byteLength,
    source: 'file',
    sourcePath: 'replays/campaign.reference.ibr2',
  };
  const a = analyzeIbr2Replay(cand);
  assert.equal(a.header.totalTicks, 15288);
  assert.equal(a.meta.finalScore, 92900);
  assert.equal(a.meta.endFsm, 'VICTORY');
  assert.equal(a.checkpoints.length, 2);
  assert.equal(a.checkpoints[0].sector, 2);
  assert.equal(a.checkpoints[1].sector, 3);
  const anat = a.getBinaryAnatomy();
  assert.ok(
    anat.soaVsAos.fileGainRatio > 1.8,
    `Expected SoA+Delta > 1.8x vs AoS, got ${anat.soaVsAos.fileGainRatio}`
  );
});

test('ibr2_tui: parseKeyTokens + runInteractiveTui cover arrows, PgUp/PgDn, Home/End, Enter drill-down, filters, pivots & Ctrl+C', async () => {
  assert.deepEqual(parseKeyTokens('\x1b[A\x1b[6~\x1bOBq'), ['\x1b[A', '\x1b[6~', '\x1bOB', 'q']);

  const { candidate } = makeRichReplay({ withCheckpoints: true });
  const analysis = analyzeIbr2Replay(candidate, { sparklineBuckets: 16 });

  const makeMockTty = (rows = 24) => {
    const stdin = new EventEmitter();
    const rawHistory = [];
    stdin.isTTY = true;
    stdin.setRawMode = (v) => rawHistory.push(v);
    stdin.resume = () => {};
    stdin.pause = () => {};
    const stdout = new EventEmitter();
    stdout.isTTY = true;
    stdout.rows = rows;
    stdout.columns = 90;
    const writes = [];
    stdout.write = (s) => writes.push(s);
    return { stdin, stdout, rawHistory, writes };
  };

  const tty = makeMockTty(24);
  const pivots = [];
  const tuiPromise = runInteractiveTui(analysis, {
    stdin: tty.stdin,
    stdout: tty.stdout,
    env: {},
    rawPath: '/tmp/test.raw.ibr2',
    cpFiles: { 2: '/tmp/cp2.bin', 3: '/tmp/cp3.bin' },
    onPivotKsv: () => {
      pivots.push('ksv');
      return { ok: true, message: 'Retour ksv OK' };
    },
    onPivotCheckpoint: (sec) => {
      pivots.push(`cp:${sec}`);
      return { ok: true, message: `Retour CP S${sec}` };
    },
  });

  // Tab 1: Down onto Conteneur & Intégrité -> Enter opens ksv; PgDn/End/Home navigate tree
  tty.stdin.emit('data', '\x1b[B\r'); // cursor 1 (Conteneur) -> Enter -> pivot ksv
  tty.stdin.emit('data', '\x1b[6~\x1b[F\x1b[H'); // PgDn, End, Home on Tab 1
  // Right arrow -> Tab 2 (Timeline); PgDn/PgUp/End/Home + filter 'f' (Secteurs) + Enter -> Tab 3
  tty.stdin.emit('data', '\x1b[C\x1b[6~\x1b[5~\x1b[F\x1b[H');
  tty.stdin.emit('data', 'f\r'); // filter Secteurs -> S1->S2 -> Enter jumps to Tab 3 (S2)
  // Tab 3: Down selects S3, Enter opens ksv on S3; Left arrow -> Tab 2 -> Left arrow -> Tab 1 -> quit
  tty.stdin.emit('data', '\x1b[B\r');
  tty.stdin.emit('data', '\x1b[D\x1b[Dq');

  const finalState = await tuiPromise;
  assert.equal(finalState.tab, 1);
  assert.equal(finalState.selectedSector, '3');
  assert.deepEqual(pivots, ['ksv', 'cp:3']);
  assert.deepEqual(tty.rawHistory, [true, false, true, false, true, false]);
  assert.ok(tty.writes[0].includes('\x1b[?1049h'));
  assert.ok(tty.writes.at(-1).includes('\x1b[?1049l'));

  // Test Ctrl+C exit + missing checkpoint notice
  const noCpAnalysis = analyzeIbr2Replay(makeRichReplay({ withCheckpoints: false, totalTicks: 10 }).raw);
  const tty2 = makeMockTty(24);
  const p2 = runInteractiveTui(noCpAnalysis, { stdin: tty2.stdin, stdout: tty2.stdout, env: { NO_COLOR: '1' } });
  tty2.stdin.emit('data', 'c\x03');
  const st2 = await p2;
  assert.ok(st2.status.includes('Aucun checkpoint 192 o'));
  assert.deepEqual(tty2.rawHistory, [true, false]);
});

test('inspect_ibr2 CLI: parseArgs, resolveViewMode, hints, and non-TTY subprocess execution', () => {
  const opts = parseArgs(['--file', 'a.ibr2', '--source', 'downloads', '--view', 'summary', '--sector', '2']);
  assert.deepEqual(opts, {
    file: 'a.ibr2',
    source: 'downloads',
    view: 'summary',
    outDir: '/tmp/iron-bastion-inspect',
    sector: '2',
  });

  assert.equal(resolveViewMode('auto', { isInteractiveTty: true }), 'tui');
  assert.equal(resolveViewMode('auto', { isInteractiveTty: false }), 'domain');
  assert.equal(resolveViewMode('tui', { isInteractiveTty: false }), 'domain');
  assert.equal(resolveViewMode('summary', { isInteractiveTty: true }), 'domain');
  assert.equal(resolveViewMode('ksv', { isInteractiveTty: true }), 'ksv');
  assert.throws(() => resolveViewMode('unknown', { isInteractiveTty: false }), /VIEW inconnu/);

  const { gz, candidate } = makeRichReplay({ withCheckpoints: true });
  const hintAvail = formatMissingCheckpointHint(candidate, { 2: '/tmp/cp2.bin' }, '3');
  assert.ok(hintAvail.includes('disponibles : S2'));

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ib-cli-test-'));
  try {
    const filePath = path.join(tmpDir, 'sample.ibr2');
    const outDir = path.join(tmpDir, 'out');
    fs.writeFileSync(filePath, gz);

    const resDomain = spawnSync(
      process.execPath,
      ['scripts/inspect_ibr2.mjs', '--file', filePath, '--view', 'domain', '--out-dir', outDir],
      { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } }
    );
    assert.equal(resDomain.status, 0, resDomain.stderr);
    assert.equal(hasAnsi(resDomain.stdout), false);
    assert.ok(resDomain.stdout.includes('Iron Bastion IBR2 v2 — Domain Inspector'));
    assert.ok(resDomain.stdout.includes('CRC32 ✓'));
    assert.ok(resDomain.stdout.includes('S2 Canyon'));
    assert.ok(fs.existsSync(path.join(outDir, 'last_replay.raw.ibr2')));
    assert.ok(fs.existsSync(path.join(outDir, 'checkpoint_s2.bin')));

    const resBad = spawnSync(
      process.execPath,
      ['scripts/inspect_ibr2.mjs', '--file', filePath, '--view', 'bogus'],
      { encoding: 'utf8' }
    );
    assert.equal(resBad.status, 1);
    assert.ok(resBad.stderr.includes('VIEW inconnu'));
    assert.equal(resBad.stderr.includes('    at '), false, 'CLI must never leak raw Node stack traces');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
