import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  LIVE_FLAG,
  SIM_COMPAT_VERSION,
  checkSimVersionCompat,
  computeCrc32,
  decodeReplayBinary,
  decompressReplayBinary,
  encodeReplayBinary,
  hashBuildTag,
  parseCloudReplayParam,
  quantizeAxis,
  quantizeUnit,
} from '../src/core/replayFormat.js';
import { createReplayCloudClient } from '../src/app/replayCloud.js';
import { createReplayRecorder } from '../src/app/replayRecorder.js';
import { INPUT_SOURCE } from '../src/core/tickInputQueue.js';
import { createHeadlessGame } from '../scripts/st4d/bootstrap.mjs';
import {
  CHECKPOINT_BGM_TRACKS,
  CHECKPOINT_FSM_STATES,
  SECTOR_CHECKPOINT_BYTES,
  base64ToCheckpointBytes,
  checkpointBytesToBase64,
  decodeSectorCheckpoint,
  encodeSectorCheckpoint,
} from '../src/core/sectorCheckpoint.js';
import { GAME_STATE } from '../src/core/gameFsm.js';

const _textDecoder = new TextDecoder();

function parseYamlScalar(raw) {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    return s
      .slice(1, -1)
      .split(',')
      .map((x) => Number(x.trim()));
  }
  if (/^(0x[0-9a-f]+|\d+)$/i.test(s)) return Number(s);
  return s;
}

function parseSeqItems(lines, startIdx, itemIndent) {
  const items = [];
  let cur = null;
  let i = startIdx;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const indent = line.search(/\S/);
    if (indent < itemIndent) break;
    if (indent === itemIndent && line.slice(indent).startsWith('- id:')) {
      cur = { id: line.slice(indent + 5).trim() };
      items.push(cur);
    } else if (cur && indent === itemIndent + 2) {
      const m = line.slice(indent).match(/^([a-z0-9_-]+):\s*(.*)$/i);
      if (m && m[1] !== 'doc' && m[2]) cur[m[1]] = parseYamlScalar(m[2]);
    }
    i++;
  }
  return { items, nextIdx: i };
}

function parseKsyDocument(text) {
  const lines = text.split(/\r?\n/);
  const doc = { seq: [], types: {} };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line === 'seq:') {
      const res = parseSeqItems(lines, i + 1, 2);
      doc.seq = res.items;
      i = res.nextIdx;
    } else if (line === 'types:') {
      i = parseTypesBlock(lines, i + 1, doc.types);
    } else {
      i++;
    }
  }
  return doc;
}

function parseTypesBlock(lines, startIdx, typesOut) {
  let curType = null;
  let i = startIdx;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const indent = line.search(/\S/);
    if (indent === 0) break;
    if (indent === 2 && line.endsWith(':')) {
      curType = { bitEndian: null, seq: [] };
      typesOut[line.trim().slice(0, -1)] = curType;
    } else if (curType && indent === 6 && line.trim().startsWith('bit-endian:')) {
      curType.bitEndian = line.split(':')[1].trim();
    } else if (curType && indent === 4 && line.trim() === 'seq:') {
      const res = parseSeqItems(lines, i + 1, 6);
      curType.seq = res.items;
      i = res.nextIdx;
      continue;
    }
    i++;
  }
  return i;
}

function resolveSizeExpr(expr, root) {
  if (typeof expr === 'number') return expr;
  const pathStr = String(expr).replace(/^_root\./, '');
  return pathStr.split('.').reduce((acc, k) => acc[k], root);
}

function readPrimitive(type, view, cursor) {
  const off = cursor.pos;
  if (type === 'u1') {
    cursor.pos += 1;
    return view.getUint8(off);
  }
  if (type === 'u2') {
    cursor.pos += 2;
    return view.getUint16(off, true);
  }
  if (type === 'u4') {
    cursor.pos += 4;
    return view.getUint32(off, true);
  }
  if (type === 'f4') {
    cursor.pos += 4;
    return view.getFloat32(off, true);
  }
  if (type === 'f8') {
    cursor.pos += 8;
    return view.getFloat64(off, true);
  }
  throw new Error(`Unsupported KSY primitive type: ${type}`);
}

function readBitfieldStruct(typeDef, bytes, cursor) {
  assert.equal(typeDef.bitEndian, 'le', 'Only bit-endian: le bitfields are supported');
  const rawByte = bytes[cursor.pos++];
  const out = {};
  let bitPos = 0;
  for (const field of typeDef.seq) {
    const width = Number(String(field.type).slice(1));
    const mask = (1 << width) - 1;
    const val = (rawByte >>> bitPos) & mask;
    out[field.id] = width === 1 ? val === 1 : val;
    bitPos += width;
  }
  assert.equal(bitPos, 8, 'Bitfield struct must sum to 8 bits');
  return out;
}

function readContents(expected, bytes, cursor) {
  const expBytes = Array.isArray(expected) ? expected : [...new TextEncoder().encode(expected)];
  const actual = [...bytes.subarray(cursor.pos, cursor.pos + expBytes.length)];
  assert.deepEqual(actual, expBytes, `KSY contents mismatch at offset ${cursor.pos}`);
  cursor.pos += expBytes.length;
  return actual;
}

function readKsyField(field, doc, bytes, view, cursor, root) {
  if (field.contents !== undefined) return readContents(field.contents, bytes, cursor);
  if (field.size !== undefined) {
    const n = resolveSizeExpr(field.size, root);
    const slice = bytes.subarray(cursor.pos, cursor.pos + n);
    cursor.pos += n;
    return field.type === 'str' ? _textDecoder.decode(slice) : new Uint8Array(slice);
  }
  if (field['repeat-expr'] !== undefined) {
    const out = [];
    for (let k = 0; k < field['repeat-expr']; k++) out.push(readPrimitive(field.type, view, cursor));
    return out;
  }
  const nested = doc.types[field.type];
  if (nested) {
    return nested.bitEndian
      ? readBitfieldStruct(nested, bytes, cursor)
      : readKsySeq(nested.seq, doc, bytes, view, cursor, root);
  }
  return readPrimitive(field.type, view, cursor);
}

function readKsySeq(seq, doc, bytes, view, cursor, rootRef) {
  const out = {};
  const root = rootRef || out;
  for (const field of seq) {
    out[field.id] = readKsyField(field, doc, bytes, view, cursor, root);
  }
  return out;
}

function executeKsySpec(ksyPath, bytes) {
  const doc = parseKsyDocument(fs.readFileSync(ksyPath, 'utf8'));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cursor = { pos: 0 };
  const parsed = readKsySeq(doc.seq, doc, bytes, view, cursor, null);
  return { parsed, bytesConsumed: cursor.pos };
}

function decodeDeltaPlanesFromKsy(hi, lo) {
  const out = new Int16Array(hi.length);
  let prev = 0;
  for (let i = 0; i < hi.length; i++) {
    const diff = (hi[i] << 8) | lo[i];
    prev = (prev + diff) & 0xffff;
    out[i] = (prev << 16) >> 16;
  }
  return out;
}

function validateJsonValueAgainstSchema(val, schema, pathLabel) {
  const types = Array.isArray(schema.type) ? schema.type : [schema.type];
  const actualType = val === null ? 'null' : Number.isInteger(val) ? 'integer' : typeof val;
  assert.ok(types.includes(actualType), `${pathLabel}: type "${actualType}" not in [${types.join(', ')}]`);
  if (typeof val === 'number' && schema.minimum !== undefined) {
    assert.ok(val >= schema.minimum, `${pathLabel}: ${val} < minimum ${schema.minimum}`);
  }
  if (typeof val === 'string') {
    if (schema.minLength !== undefined) assert.ok(val.length >= schema.minLength, `${pathLabel}: too short`);
    if (schema.maxLength !== undefined) assert.ok(val.length <= schema.maxLength, `${pathLabel}: too long`);
    if (schema.pattern) assert.match(val, new RegExp(schema.pattern), `${pathLabel}: pattern mismatch`);
  }
}

function validateMetaAgainstSchema(metaObj, schema) {
  assert.equal(typeof metaObj, 'object');
  for (const [k, v] of Object.entries(metaObj)) {
    const propSchema = schema.properties[k];
    if (!propSchema) continue;
    validateJsonValueAgainstSchema(v, propSchema, `meta.${k}`);
    if (k === 'sectorCheckpoints') {
      const keyRe = new RegExp(Object.keys(propSchema.patternProperties)[0]);
      const entrySchema = Object.values(propSchema.patternProperties)[0];
      for (const [lvl, b64] of Object.entries(v)) {
        assert.match(lvl, keyRe, `meta.sectorCheckpoints invalid key "${lvl}"`);
        validateJsonValueAgainstSchema(b64, entrySchema, `meta.sectorCheckpoints.${lvl}`);
      }
    }
  }
}

function buildDistinctCheckpointSnapshot() {
  return {
    tick: 4123,
    level: 2,
    fsmState: GAME_STATE.CORRIDOR_PLAY,
    bombs: 2,
    weaponTier: 3,
    score: 27450,
    rngState: 0x11223344,
    vfxRngState: 0x55667788,
    simTime: 68.71666666666667,
    worldScrollZ: 4912.375,
    worldSpeed: 84.125,
    shipPosX: -3.25,
    shipPosY: 7.875,
    shipVelX: 1.625,
    shipVelY: -2.125,
    shield: 83.5,
    boost: 61.25,
    biomeMix: 0.75,
    jungleMix: 0.125,
    pitch: 0.15,
    pitchVel: -0.05,
    yaw: -0.22,
    yawVel: 0.08,
    bank: 0.34,
    bankVel: -0.19,
    rollAngle: 1.25,
    rollTimer: 0.25,
    rollCooldown: 0.5,
    fireCooldown: 0.125,
    trauma: 0.375,
    traumaTime: 4.5,
    wasBoosting: true,
    wasBraking: false,
    rmbHeld: true,
    replayPrevLock: false,
    rollDir: -1,
    rollBufferDir: 1,
    shipDetachedMask: 0x25,
    bgm: {
      trackKey: 'level2',
      level: 2,
      isBoss: false,
      playing: true,
      trackStartSimTime: 65.5,
      xfadeUntilSimTime: 69.96666666666667,
      xfadeDurSec: 1.5,
    },
    shipPartHp: [99, 51, 49, 37, 35, 21, 19],
    runStats: {
      enemiesSpawned: 41,
      enemiesKilled: 39,
      ringsSpawned: 8,
      ringsCollected: 7,
      barbettesDestroyed: 4,
      gensDestroyed: 3,
      bossesDefeated: 1,
      bombsUsed: 2,
      deaths: 0,
      minShield: 64,
    },
    damageVfxTimer: 0.25,
    rollDuration: 0.42,
    rollBufferTimer: 0.11,
    fireHoldTime: 0.33,
    rmbHoldTime: 0.44,
    phaseInvulnTimer: 0.55,
  };
}

test('Executable Spec Conformance: docs/specs/ibr2_sector_checkpoint.ksy decodes real 192 B buffer field-by-field', () => {
  const snap = buildDistinctCheckpointSnapshot();
  const raw = encodeSectorCheckpoint(snap);
  const jsDecoded = decodeSectorCheckpoint(raw);
  const { parsed: ksy, bytesConsumed } = executeKsySpec('docs/specs/ibr2_sector_checkpoint.ksy', raw);

  assert.equal(bytesConsumed, SECTOR_CHECKPOINT_BYTES, 'KSY must consume all 192 bytes');
  assert.equal(ksy.level, jsDecoded.level);
  assert.equal(CHECKPOINT_FSM_STATES[ksy.fsm_state_id], jsDecoded.fsmState);
  assert.equal(ksy.bombs, jsDecoded.bombs);
  assert.equal(ksy.weapon_tier, jsDecoded.weaponTier);
  assert.equal(CHECKPOINT_BGM_TRACKS[ksy.bgm_track_id], jsDecoded.bgm.trackKey);
  assert.equal(ksy.ship_detached_mask, jsDecoded.shipDetachedMask);
  assert.equal(ksy.tick, jsDecoded.tick);
  assert.equal(ksy.score, jsDecoded.score);
  assert.equal(ksy.rng_state, jsDecoded.rngState);
  assert.equal(ksy.vfx_rng_state, jsDecoded.vfxRngState);

  assert.equal(ksy.sim_time, jsDecoded.simTime);
  assert.equal(ksy.world_scroll_z, jsDecoded.worldScrollZ);
  assert.equal(ksy.world_speed, jsDecoded.worldSpeed);
  assert.equal(ksy.ship_pos_x, jsDecoded.shipPosX);
  assert.equal(ksy.ship_pos_y, jsDecoded.shipPosY);
  assert.equal(ksy.ship_vel_x, jsDecoded.shipVelX);
  assert.equal(ksy.ship_vel_y, jsDecoded.shipVelY);
  assert.equal(ksy.bgm_track_start_sim_time, jsDecoded.bgm.trackStartSimTime);

  assert.equal(ksy.shield, jsDecoded.shield);
  assert.equal(ksy.boost, jsDecoded.boost);
  assert.equal(ksy.biome_mix, jsDecoded.biomeMix);
  assert.equal(ksy.jungle_mix, jsDecoded.jungleMix);
  assert.equal(ksy.pitch, jsDecoded.pitch);
  assert.equal(ksy.pitch_vel, jsDecoded.pitchVel);
  assert.equal(ksy.yaw, jsDecoded.yaw);
  assert.equal(ksy.yaw_vel, jsDecoded.yawVel);
  assert.equal(ksy.bank, jsDecoded.bank);
  assert.equal(ksy.bank_vel, jsDecoded.bankVel);
  assert.equal(ksy.roll_angle, jsDecoded.rollAngle);
  assert.equal(ksy.roll_timer, jsDecoded.rollTimer);
  assert.equal(ksy.roll_cooldown, jsDecoded.rollCooldown);
  assert.equal(ksy.fire_cooldown, jsDecoded.fireCooldown);
  assert.equal(ksy.trauma, jsDecoded.trauma);
  assert.equal(ksy.trauma_time, jsDecoded.traumaTime);
  assert.ok(Math.abs(ksy.bgm_xfade_rem_sec - (jsDecoded.bgm.xfadeUntilSimTime - jsDecoded.simTime)) < 1e-5);
  assert.equal(ksy.bgm_xfade_dur_ms / 1000, jsDecoded.bgm.xfadeDurSec);

  assert.equal(ksy.flags.was_boosting, jsDecoded.wasBoosting);
  assert.equal(ksy.flags.was_braking, jsDecoded.wasBraking);
  assert.equal(ksy.flags.rmb_held, jsDecoded.rmbHeld);
  assert.equal(ksy.flags.replay_prev_lock, jsDecoded.replayPrevLock);
  assert.equal(ksy.flags.roll_dir_pos ? 1 : -1, jsDecoded.rollDir);
  assert.equal(ksy.flags.roll_buf_dir_pos ? 1 : -1, jsDecoded.rollBufferDir);
  assert.equal(ksy.flags.bgm_playing, jsDecoded.bgm.playing);
  assert.equal(ksy.flags.bgm_is_boss, jsDecoded.bgm.isBoss);

  assert.deepEqual(ksy.ship_part_hp, jsDecoded.shipPartHp);
  assert.equal(ksy.min_shield, jsDecoded.runStats.minShield);
  assert.equal(ksy.enemies_spawned, jsDecoded.runStats.enemiesSpawned);
  assert.equal(ksy.enemies_killed, jsDecoded.runStats.enemiesKilled);
  assert.equal(ksy.rings_spawned, jsDecoded.runStats.ringsSpawned);
  assert.equal(ksy.rings_collected, jsDecoded.runStats.ringsCollected);
  assert.equal(ksy.barbettes_destroyed, jsDecoded.runStats.barbettesDestroyed);
  assert.equal(ksy.gens_destroyed, jsDecoded.runStats.gensDestroyed);
  assert.equal(ksy.bosses_defeated, jsDecoded.runStats.bossesDefeated);
  assert.equal(ksy.bombs_used, jsDecoded.runStats.bombsUsed);
  assert.equal(ksy.deaths, jsDecoded.runStats.deaths);
  assert.equal(ksy.damage_vfx_timer_ticks / 60, jsDecoded.damageVfxTimer);
  assert.equal(ksy.roll_duration_ms / 1000, jsDecoded.rollDuration);
  assert.equal(ksy.roll_buffer_timer_ms / 1000, jsDecoded.rollBufferTimer);
  assert.equal(ksy.fire_hold_time_ms / 1000, jsDecoded.fireHoldTime);
  assert.equal(ksy.rmb_hold_time_ms / 1000, jsDecoded.rmbHoldTime);
  assert.equal(ksy.phase_invuln_ms / 1000, jsDecoded.phaseInvulnTimer);
});

test('Executable Spec Conformance: docs/specs/ibr2.ksy + ibr2-meta.schema.json decode real IBR2 buffer 1-to-1', () => {
  const cpBytes = encodeSectorCheckpoint(buildDistinctCheckpointSnapshot());
  const cpB64 = checkpointBytesToBase64(cpBytes);
  const allFlagBits = Object.values(LIVE_FLAG);

  const recording = {
    seed: 0xcafebabe,
    startLevel: 2,
    tickHz: 60,
    debrisBudgetMode: 'mobile',
    jumpToBoss: true,
    fixedVisualStep: false,
    totalTicks: allFlagBits.length,
    meta: {
      simVersion: SIM_COMPAT_VERSION,
      runId: 'run_spec_conformance_01',
      gpuProfile: 'DESKTOP_HIGH',
      buildVersion: '0.1.0',
      commitShort: '65a9af5',
      recordedAt: '2026-12-02T10:30:00.000Z',
      finalScore: 27450,
      endFsm: 'VICTORY',
      sectorCheckpoints: { 2: cpB64 },
    },
    sx: Int16Array.from(allFlagBits, (_, i) => quantizeAxis((i - 6) / 6)),
    sy: Int16Array.from(allFlagBits, (_, i) => quantizeAxis((5 - i) / 6)),
    boost: Uint8Array.from(allFlagBits, (_, i) => quantizeUnit(i / (allFlagBits.length - 1))),
    brake: Uint8Array.from(allFlagBits, (_, i) => quantizeUnit(1 - i / (allFlagBits.length - 1))),
    flags: Uint16Array.from(allFlagBits),
  };

  const raw = encodeReplayBinary(recording);
  const jsDecoded = decodeReplayBinary(raw);
  const { parsed: ksy, bytesConsumed } = executeKsySpec('docs/specs/ibr2.ksy', raw);

  assert.equal(bytesConsumed, raw.byteLength, 'KSY must consume exact IBR2 file length');
  assert.equal(ksy.header.version, jsDecoded.version);
  assert.equal(ksy.header.header_flags.mobile_debris, jsDecoded.debrisBudgetMode === 'mobile');
  assert.equal(ksy.header.header_flags.jump_to_boss, jsDecoded.jumpToBoss);
  assert.equal(ksy.header.header_flags.fixed_visual_step, jsDecoded.fixedVisualStep);
  assert.equal(ksy.header.header_flags.reserved_bits, 0);
  assert.equal(ksy.header.start_level, jsDecoded.startLevel);
  assert.equal(ksy.header.tick_hz, jsDecoded.tickHz);
  assert.equal(ksy.header.seed, jsDecoded.seed);
  assert.equal(ksy.header.total_ticks, jsDecoded.totalTicks);
  assert.equal(ksy.header.build_hash, hashBuildTag('65a9af5'));
  assert.equal(ksy.header.payload_crc32, computeCrc32(raw, 32, raw.byteLength));
  assert.equal(ksy.header.reserved, 0);

  const metaObj = JSON.parse(ksy.meta_json);
  const metaSchema = JSON.parse(fs.readFileSync('docs/specs/ibr2-meta.schema.json', 'utf8'));
  validateMetaAgainstSchema(metaObj, metaSchema);
  assert.deepEqual(metaObj, jsDecoded.meta);

  const embeddedCp = base64ToCheckpointBytes(metaObj.sectorCheckpoints['2']);
  const { bytesConsumed: cpConsumed } = executeKsySpec('docs/specs/ibr2_sector_checkpoint.ksy', embeddedCp);
  assert.equal(cpConsumed, SECTOR_CHECKPOINT_BYTES);

  const sxDecoded = decodeDeltaPlanesFromKsy(ksy.columns.sx_delta_hi, ksy.columns.sx_delta_lo);
  const syDecoded = decodeDeltaPlanesFromKsy(ksy.columns.sy_delta_hi, ksy.columns.sy_delta_lo);
  const flagsDecoded = Uint16Array.from(ksy.columns.flags_hi, (hi, i) => (hi << 8) | ksy.columns.flags_lo[i]);

  assert.deepEqual([...sxDecoded], [...jsDecoded.sx]);
  assert.deepEqual([...syDecoded], [...jsDecoded.sy]);
  assert.deepEqual([...ksy.columns.boost], [...jsDecoded.boost]);
  assert.deepEqual([...ksy.columns.brake], [...jsDecoded.brake]);
  assert.deepEqual([...flagsDecoded], [...jsDecoded.flags]);
});

test('Deterministic parity: .ibr2 uploaded via multipart FormData then redownloaded replays bit-for-bit identical', async () => {
  assert.equal(parseCloudReplayParam('cloud:abcdef0123456789abcdef01'), 'abcdef0123456789abcdef01');
  assert.equal(parseCloudReplayParam('cloud:../etc/passwd'), null);
  assert.equal(checkSimVersionCompat(SIM_COMPAT_VERSION).compatible, true);
  assert.equal(checkSimVersionCompat(SIM_COMPAT_VERSION + 1).compatible, false);

  const runDeterministicSim = (replayBytes = null) => {
    const { state, kin, keys, sim, scene } = createHeadlessGame({ seed: 1 });
    let tickHook = null;
    let afterHook = null;
    const loopRef = {
      setTickInputHandler: (fn) => (tickHook = fn),
      setAfterPhysicsTick: (fn) => (afterHook = fn),
      flushResumeClock: () => {},
    };
    const rec = createReplayRecorder({
      state,
      keys,
      sim,
      scene,
      rawStartMission: sim.startMission,
      getLoopRef: () => loopRef,
      getVersionInfo: () => ({ version: '0.5.0', commitShort: 'abc1234' }),
      getGpuProfile: () => 'DESKTOP_HIGH',
    });

    const snapshotState = () => ({
      score: state.score,
      shield: state.shield,
      shipX: kin.shipPos.x,
      shipY: kin.shipPos.y,
      shipVelX: kin.shipVel.x,
      shipVelY: kin.shipVel.y,
      scrollZ: state.worldScrollZ,
      fsm: state.fsm.current,
      simTime: state.simTime,
    });

    const step = () => {
      scene.updateMatrixWorld(true);
      tickHook?.();
      sim.stepPhysics(1 / 60);
      afterHook?.();
    };

    if (replayBytes) {
      rec.startReplay(replayBytes, { fixedVisualStep: true });
      for (let i = 0; i < 180; i++) step();
      return snapshotState();
    }

    rec.startRecording({ seed: 0x13579bdf, startLevel: 1, fixedVisualStep: true });
    state.autoFire = false;
    const queue = rec.getTickInputQueue();
    for (let i = 0; i < 180; i++) {
      keys.clear();
      if (i % 30 < 15) keys.add('KeyD');
      else keys.add('KeyA');
      if (i % 45 < 10) keys.add('Space');
      queue.setFire(INPUT_SOURCE.KB, i % 12 < 6);
      step();
    }
    const snapshot = rec.snapshotRecordingCopy();
    return {
      snapshot,
      finalState: snapshotState(),
    };
  };

  const live = runDeterministicSim(null);
  assert.equal(live.snapshot.totalTicks, 180);
  assert.equal(live.snapshot.meta.simVersion, SIM_COMPAT_VERSION);

  // Simulate multipart upload & binary download transport through createReplayCloudClient
  let storedBlobBytes = null;
  const cloudId = 'deadbeef0123456789abcdef';
  const memStorage = new Map();
  const storage = {
    getItem: (k) => memStorage.get(k) ?? null,
    setItem: (k, v) => memStorage.set(k, String(v)),
    removeItem: (k) => memStorage.delete(k),
  };
  const fakeFetch = async (url, init) => {
    if (init.method === 'POST') {
      const file = init.body.get('replay');
      storedBlobBytes = new Uint8Array(await file.arrayBuffer());
      return {
        ok: true,
        status: 201,
        json: async () => ({ ok: true, created: true, replay: { id: cloudId, run_id: init.body.get('run_id') } }),
      };
    }
    if (String(url).includes('action=download')) {
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'X-IB-Replay-Sim-Version': String(SIM_COMPAT_VERSION) }),
        arrayBuffer: async () =>
          storedBlobBytes.buffer.slice(
            storedBlobBytes.byteOffset,
            storedBlobBytes.byteOffset + storedBlobBytes.byteLength
          ),
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const cloud = createReplayCloudClient({
    settings: { replayCloud: true },
    urlParams: new URLSearchParams('replayCloud=1'),
    win: { location: { protocol: 'https:', hostname: 'example.com' } },
    nav: { onLine: true },
    storage,
    fetchFn: fakeFetch,
  });

  const up = await cloud.uploadNow({ recording: live.snapshot });
  assert.equal(up.ok, true);
  assert.ok(storedBlobBytes && storedBlobBytes.byteLength > 32);

  const dl = await cloud.downloadReplay(cloudId);
  assert.equal(dl.ok, true);
  assert.deepEqual([...dl.bytes], [...storedBlobBytes]);

  const decoded = await decompressReplayBinary(dl.bytes);
  const replayed = runDeterministicSim(decoded);
  assert.deepEqual(replayed, live.finalState);
  cloud.dispose();
});
