import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as fc from 'fast-check';

import '../src/entities/scenery.js';
import {
  GI_BIN_HEADER_BYTES,
  GI_BIN_MAGIC,
  GI_BIN_VERSION,
  parsePrebakedGiBinary,
  evalCpuCurvilinearGiHalf,
} from '../src/graphics/giBinary.js';
import { loadSettings, STORAGE_KEY } from '../src/core/settings.js';
import { ARWING_LIVERIES, ARWING_FINISHES } from '../src/core/arwingLiveries.js';
import { createReplayPlayer, validateHumanReplay, compressStickTimeline } from '../src/core/replay.js';

const NUM_RUNS = Number(process.env.FUZZ_RUNS || 300);
const GI_BIN_PATH = path.resolve(process.cwd(), 'assets/gi/sectors.gi.bin');
const REAL_GI_BYTES = fs.existsSync(GI_BIN_PATH) ? new Uint8Array(fs.readFileSync(GI_BIN_PATH)) : null;

describe('fast-check property-based security fuzzing', () => {
  it('parsePrebakedGiBinary rejects arbitrary byte streams without uncaught RangeError/TypeError', async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 512 }), (bytes) => {
        try {
          const parsed = parsePrebakedGiBinary(bytes);
          assert.ok(parsed && parsed.sectors instanceof Map);
        } catch (err) {
          assert.ok(err instanceof Error);
          assert.ok(
            !(err instanceof RangeError) && !(err instanceof TypeError),
            `Uncaught ${err.name}: ${err.message}`
          );
        }
      }),
      { numRuns: NUM_RUNS, seed: 20260401 }
    );
  });

  it('parsePrebakedGiBinary resists mutated headers, bit-flips, and zeroed checksums on real IBGI v2', async () => {
    assert.ok(REAL_GI_BYTES && REAL_GI_BYTES.length > GI_BIN_HEADER_BYTES, 'sectors.gi.bin required');
    await fc.assert(
      fc.property(
        fc.array(
          fc.record({
            offset: fc.integer({ min: 0, max: REAL_GI_BYTES.length - 1 }),
            xorMask: fc.integer({ min: 1, max: 255 }),
          }),
          { minLength: 1, maxLength: 8 }
        ),
        fc.boolean(),
        (mutations, zeroChecksum) => {
          const copy = new Uint8Array(REAL_GI_BYTES);
          for (const { offset, xorMask } of mutations) {
            copy[offset] ^= xorMask;
          }
          if (zeroChecksum) {
            const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
            dv.setUint32(0, GI_BIN_MAGIC, true);
            dv.setUint32(4, GI_BIN_VERSION, true);
            dv.setUint32(16, 0, true);
          }
          try {
            const parsed = parsePrebakedGiBinary(copy);
            for (const entry of parsed.variants.values()) {
              const rgb = evalCpuCurvilinearGiHalf(entry, 2, [0, 8, -50], [0, 1, 0]);
              assert.equal(rgb.length, 3);
            }
          } catch (err) {
            assert.ok(err instanceof Error);
            assert.ok(
              !(err instanceof RangeError) && !(err instanceof TypeError),
              `Uncaught ${err.name}: ${err.message}`
            );
          }
        }
      ),
      { numRuns: NUM_RUNS, seed: 20260402 }
    );
  });

  it('loadSettings resists hostile localStorage JSON & prototype-key collisions', async () => {
    const prevStorage = globalThis.localStorage;
    const protoKeys = fc.constantFrom(
      '__proto__',
      'constructor',
      'prototype',
      'toString',
      'valueOf',
      'hasOwnProperty'
    );
    const hostileValue = fc.oneof(
      protoKeys,
      fc.string({ maxLength: 64 }),
      fc.double({ noDefaultInfinity: false }),
      fc.integer(),
      fc.boolean(),
      fc.constant(null),
      fc.array(fc.anything({ maxDepth: 1 }), { maxLength: 4 })
    );
    const hostilePayloadArb = fc.oneof(
      fc.string({ maxLength: 120 }),
      fc
        .record({
          preset: hostileValue,
          hudStyle: hostileValue,
          shipLivery: hostileValue,
          shipFinish: hostileValue,
          shipPrimary: hostileValue,
          shipSecondary: hostileValue,
          shipAccent: hostileValue,
          shipTrim: hostileValue,
          shipCanopy: hostileValue,
          hudBgOpacity: hostileValue,
          uiModalOpacity: hostileValue,
          replayBgOpacity: hostileValue,
          giMode: hostileValue,
          giQuality: hostileValue,
          giIntensity: hostileValue,
        })
        .map((obj) => JSON.stringify(obj))
    );

    try {
      await fc.assert(
        fc.property(hostilePayloadArb, (raw) => {
          globalThis.localStorage = {
            getItem: (k) => (k === STORAGE_KEY ? raw : null),
            setItem: () => {},
          };
          const s = loadSettings({ matchMedia: () => ({ matches: false }) });
          assert.ok(
            s.shipLivery === 'CUSTOM' || Object.hasOwn(ARWING_LIVERIES, s.shipLivery),
            `Invalid shipLivery leaked: ${String(s.shipLivery)}`
          );
          assert.ok(
            Object.hasOwn(ARWING_FINISHES, s.shipFinish),
            `Invalid shipFinish leaked: ${String(s.shipFinish)}`
          );
          for (const colorKey of ['shipPrimary', 'shipSecondary', 'shipAccent', 'shipTrim', 'shipCanopy']) {
            assert.match(s[colorKey], /^#[0-9a-f]{6}$/i, `Invalid hex ${colorKey}=${String(s[colorKey])}`);
          }
          assert.ok(Number.isFinite(s.hudBgOpacity) && s.hudBgOpacity >= 0 && s.hudBgOpacity <= 1);
          assert.ok(Number.isFinite(s.uiModalOpacity) && s.uiModalOpacity >= 0.35 && s.uiModalOpacity <= 1);
          assert.ok(Number.isFinite(s.replayBgOpacity) && s.replayBgOpacity >= 0 && s.replayBgOpacity <= 0.95);
          assert.ok(['MINIMAL', 'GLASS', 'SOLID', 'CUSTOM'].includes(s.hudStyle));
        }),
        { numRuns: NUM_RUNS, seed: 20260403 }
      );
    } finally {
      globalThis.localStorage = prevStorage;
    }
  });

  it('replay codec & validator tolerate arbitrary malformed structures and timelines', async () => {
    const stickFrameArb = fc.record({
      f: fc.integer({ min: 0, max: 10000 }),
      x: fc.double({ min: -2, max: 2, noNaN: true }),
      y: fc.double({ min: -2, max: 2, noNaN: true }),
    });

    await fc.assert(
      fc.property(fc.array(stickFrameArb, { minLength: 0, maxLength: 60 }), (frames) => {
        const sorted = [...frames].sort((a, b) => a.f - b.f);
        const compressed = compressStickTimeline(sorted, 1);
        assert.ok(Array.isArray(compressed));
        assert.ok(compressed.length <= sorted.length);
      }),
      { numRuns: NUM_RUNS, seed: 20260404 }
    );

    const weirdReplayArb = fc.oneof(
      fc.constant(null),
      fc.constant({}),
      fc.record({
        schema: fc.oneof(fc.constant('iron-bastion.replay.v1'), fc.string({ maxLength: 24 })),
        totalFrames: fc.oneof(fc.integer({ min: -10, max: 1000 }), fc.double(), fc.constant(null)),
        frames: fc.oneof(fc.array(fc.anything({ maxDepth: 1 }), { maxLength: 10 }), fc.constant(null)),
      })
    );

    await fc.assert(
      fc.property(weirdReplayArb, (data) => {
        try {
          const audit = validateHumanReplay(data);
          assert.equal(typeof audit.ok, 'boolean');
        } catch (err) {
          assert.ok(err instanceof Error);
        }
        try {
          const player = createReplayPlayer(data);
          if (player && typeof player.sample === 'function') {
            player.sample(0);
          }
        } catch (err) {
          assert.ok(err instanceof Error);
        }
      }),
      { numRuns: NUM_RUNS, seed: 20260405 }
    );
  });
});
