#!/usr/bin/env node
/**
 * Builds or verifies the canonical deterministic binary campaign replay (`replays/campaign.ibr2`)
 * by driving the real 60 Hz headless simulation and capturing exact 192 B sector-boundary
 * checkpoints (S2 & S3).
 *
 * Usage:
 *   node ./scripts/build_reference_ibr2.mjs [--out replays/campaign.ibr2] [--check]
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { createHeadlessGame } from './st4d/bootstrap.mjs';
import { readIbr2FileSync } from './lib/read_ibr2.mjs';
import { SoundEngine } from '../src/audio/SoundEngine.js';
import { createAudioEngine } from '../src/audio/AudioEngine.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { decodeReplayBinary } from '../src/core/replayFormat.js';
import { base64ToCheckpointBytes, decodeSectorCheckpoint } from '../src/core/sectorCheckpoint.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DEFAULT_SRC = path.join(ROOT, 'replays/campaign.ibr2');
const DEFAULT_OUT = path.join(ROOT, 'replays/campaign.ibr2');
const FIXED_DT = 1 / 60;

function parseArgs(argv) {
  let outPath = DEFAULT_OUT;
  let check = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--out' && argv[i + 1]) outPath = path.resolve(argv[++i]);
    else if (argv[i] === '--check') check = true;
  }
  return { outPath, check };
}

/** Runs the full 3-sector human-bot campaign headless and returns raw + gzip IBR2 bytes + summary. */
export function buildCampaignReferenceIbr2(srcPath = DEFAULT_SRC, { onProgress = null } = {}) {
  const t0 = performance.now();
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const campaign = readIbr2FileSync(srcPath);
  onProgress?.(`Simulation headless (${campaign.totalTicks} ticks, S1→S2→S3)...`);
  const g = createHeadlessGame({ seed: campaign.seed });
  const sound = new SoundEngine({});
  sound.init = () => {};
  const audio = createAudioEngine({}, sound);
  const outbox = createOutboxConsumer({ audioEngine: audio, state: g.state });

  let onTickInput = () => {};
  let onAfterPhysicsTick = () => {};
  const fakeLoop = {
    setTickInputHandler: (fn) => {
      onTickInput = fn || (() => {});
    },
    setAfterPhysicsTick: (fn) => {
      onAfterPhysicsTick = fn || (() => {});
    },
  };

  const recorder = createReplayRecorder({
    state: g.state,
    keys: g.keys,
    sim: g.sim,
    scene: g.scene,
    rawStartMission: (opts) => g.sim.startMission(opts),
    getLoopRef: () => fakeLoop,
    getVersionInfo: () => ({ version: pkg.version || '0.5.0', commitShort: 'st4d-ref' }),
    flushOutbox: () => outbox.flush(g.sim.outbox),
    flushSilentBgm: () => outbox.flushSilentBgm(g.sim.outbox),
    setSilentSeek: (active) => audio.setSilentSeek(active),
    onAudioResync: (simTime) => audio.resyncBgm(simTime),
    getBgmLogicalSnapshot: () => audio.getBgmLogicalSnapshot(),
    restoreBgmLogicalSnapshot: (snap, simTime) => audio.restoreBgmLogicalSnapshot(snap, simTime),
    initialCapacity: Math.max(16384, (campaign.totalTicks || 15288) + 64),
  });

  recorder.startRecording({
    driveFromReplayData: campaign,
    runId: 'st4d_ref_campaign',
    debrisBudgetMode: 'desktop',
    fixedVisualStep: true,
    meta: {
      ...(campaign.meta || {}),
      runId: 'st4d_ref_campaign',
      buildVersion: pkg.version || '0.6.0',
      commitShort: 'st4d-ref',
      recordedAt: '2026-01-01T00:00:00.000Z',
      inputDevice: 'human_bot',
    },
  });

  const maxTicks = (campaign.totalTicks || 15288) + 120;
  let steps = 0;
  let lastSector = g.state.level || 1;
  while (recorder.getStatus().mode === 'record' && steps < maxTicks) {
    onTickInput();
    g.sim.savePrevState?.();
    g.sim.stepPhysics(FIXED_DT);
    outbox.flush(g.sim.outbox);
    onAfterPhysicsTick();
    steps++;
    if (g.state.level !== lastSector) {
      lastSector = g.state.level;
      onProgress?.(`  ↳ Frontière S${lastSector} atteinte @ tick ${steps} (score=${g.state.score})`);
    }
  }

  const raw = recorder.exportBinary();
  const decoded = decodeReplayBinary(raw);
  const cpKeys = Object.keys(decoded.meta?.sectorCheckpoints || {}).sort();
  const checkpoints = cpKeys.map((k) => {
    const cp = decodeSectorCheckpoint(base64ToCheckpointBytes(decoded.meta.sectorCheckpoints[k]));
    return { sector: Number(k), tick: cp.tick, score: cp.score, bgm: cp.bgm.trackKey };
  });
  const expectedScore = campaign.expected?.score;
  if (expectedScore !== undefined && decoded.meta?.finalScore !== expectedScore) {
    throw new Error(`Reference parity mismatch: got score=${decoded.meta?.finalScore}, expected ${expectedScore}`);
  }
  const gzipped = gzipSync(raw, { level: 9 });
  const elapsedMs = Math.round(performance.now() - t0);
  return { raw, gzipped, decoded, checkpoints, elapsedMs };
}

function main() {
  const { outPath, check } = parseArgs(process.argv.slice(2));
  const res = buildCampaignReferenceIbr2(DEFAULT_SRC, { onProgress: (msg) => console.log(msg) });
  if (check) {
    if (!fs.existsSync(outPath)) {
      console.error(`Reference IBR2 missing: ${path.relative(ROOT, outPath)}`);
      process.exit(1);
    }
    const existing = fs.readFileSync(outPath);
    if (!existing.equals(res.gzipped)) {
      console.error(
        `Reference IBR2 drift detected (${path.relative(ROOT, outPath)}). Run \`task replay:reference:build\`.`
      );
      process.exit(1);
    }
    console.log(
      `PASS reference IBR2 in sync (${existing.byteLength} B gzip, ${res.decoded.totalTicks} ticks, ${res.elapsedMs} ms).`
    );
    return;
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, res.gzipped);
  const ratio = (res.raw.byteLength / res.gzipped.byteLength).toFixed(2);
  console.log(
    `✓ Built ${path.relative(ROOT, outPath)}: ${res.gzipped.byteLength} B gzip <- ${res.raw.byteLength} B raw (${ratio}x) | ${res.decoded.totalTicks} ticks | score=${res.decoded.meta.finalScore} | end=${res.decoded.meta.endFsm} | CPs=${res.checkpoints.map((c) => `S${c.sector}@t${c.tick}`).join(', ')} (${res.elapsedMs} ms)`
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
