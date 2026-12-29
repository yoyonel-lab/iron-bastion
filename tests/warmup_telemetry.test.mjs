import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  isWarmupTelemetryEnabled,
  setWarmupTelemetryEnabled,
  resetWarmupTelemetry,
  recordWarmupEvent,
  beginWarmupSpan,
  setWarmupReadiness,
  getWarmupTelemetrySnapshot,
} from '../src/core/warmupTelemetry.js';

const MODULE_URL = new URL('../src/core/warmupTelemetry.js', import.meta.url).href;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const origWindow = globalThis.window;

afterEach(() => {
  setWarmupTelemetryEnabled(false);
  resetWarmupTelemetry();
  if (origWindow === undefined) delete globalThis.window;
  else globalThis.window = origWindow;
});

describe('warmupTelemetry', () => {
  it('stays disabled by default with zero-allocation NOOP spans', () => {
    assert.equal(isWarmupTelemetryEnabled(), false);
    const s1 = beginWarmupSpan('test', 'a');
    const s2 = beginWarmupSpan('test', 'b', { k: 1 });
    assert.equal(s1, s2);
    s1({ done: true });
    recordWarmupEvent('test', 'ev', 1, 5, { x: 1 });
    setWarmupReadiness('photo', { ready: true });
    const snap = getWarmupTelemetrySnapshot();
    assert.equal(snap.enabled, false);
    assert.equal(snap.eventCount, 0);
    assert.deepEqual(snap.events, []);
    assert.deepEqual(snap.readiness, {});
  });

  it('mounts and unmounts globalThis.window.__WARMUP_TELEMETRY__ on toggle', () => {
    const win = { location: { search: '' } };
    globalThis.window = win;
    assert.equal(setWarmupTelemetryEnabled(true), true);
    assert.equal(typeof win.__WARMUP_TELEMETRY__?.getSnapshot, 'function');
    assert.equal(typeof win.__WARMUP_TELEMETRY__?.reset, 'function');
    recordWarmupEvent('boot', 'x', 10, 12.345, { ok: true });
    assert.equal(win.__WARMUP_TELEMETRY__.getSnapshot().eventCount, 1);
    win.__WARMUP_TELEMETRY__.reset();
    assert.equal(win.__WARMUP_TELEMETRY__.getSnapshot().eventCount, 0);
    assert.equal(setWarmupTelemetryEnabled(false), false);
    assert.equal(win.__WARMUP_TELEMETRY__, undefined);
  });

  it('auto-enables when ?warmupProbe=1 is present at module load and ignores other values', () => {
    const probeScript = `
      globalThis.window = { location: { search: process.argv[1] } };
      const mod = await import(${JSON.stringify(MODULE_URL)});
      console.log(JSON.stringify({ enabled: mod.isWarmupTelemetryEnabled(), hasGlobal: typeof globalThis.window.__WARMUP_TELEMETRY__?.getSnapshot === 'function' }));
    `;
    const run = (search) =>
      JSON.parse(
        execFileSync(process.execPath, ['--input-type=module', '-e', probeScript, search], {
          cwd: REPO_ROOT,
          encoding: 'utf8',
        }).trim()
      );
    assert.deepEqual(run('?foo=bar&warmupProbe=1'), { enabled: true, hasGlobal: true });
    assert.deepEqual(run('?warmupProbe=0'), { enabled: false, hasGlobal: false });
  });

  it('records events with rounded timestamps, monotonic ids, and handles non-finite inputs', () => {
    setWarmupTelemetryEnabled(true);
    recordWarmupEvent('bakedAo', 'fetch', 1.234, 4.567, { id: 'rock_s1' });
    recordWarmupEvent('bakedAo', 'badTs', Number.NaN, Number.POSITIVE_INFINITY);
    const snap = getWarmupTelemetrySnapshot();
    assert.equal(snap.eventCount, 2);
    assert.deepEqual(snap.events[0], {
      id: 1,
      subsystem: 'bakedAo',
      name: 'fetch',
      startMs: 1.23,
      endMs: 4.57,
      durMs: 3.33,
      meta: { id: 'rock_s1' },
    });
    assert.equal(snap.events[1].id, 2);
    assert.equal(snap.events[1].startMs, 0);
    assert.equal(snap.events[1].endMs, 0);
    assert.equal(snap.events[1].durMs, 0);
    assert.equal(snap.events[1].meta, null);
  });

  it('beginWarmupSpan merges metadata and is one-shot', () => {
    setWarmupTelemetryEnabled(true);
    const end = beginWarmupSpan('photogrammetry', 'loadWebp', { url: 'a.webp' });
    end({ ok: true, w: 512 });
    end({ ok: false, duplicate: true });
    const endNoMeta = beginWarmupSpan('wave2', 'envS1Tex');
    endNoMeta();
    const endOnlyInit = beginWarmupSpan('wave2', 'envS1Ring', { didWork: false });
    endOnlyInit();
    const snap = getWarmupTelemetrySnapshot();
    assert.equal(snap.eventCount, 3);
    assert.equal(snap.events[0].subsystem, 'photogrammetry');
    assert.equal(snap.events[0].name, 'loadWebp');
    assert.ok(snap.events[0].durMs >= 0);
    assert.deepEqual(snap.events[0].meta, { url: 'a.webp', ok: true, w: 512 });
    assert.equal(snap.events[1].meta, null);
    assert.deepEqual(snap.events[2].meta, { didWork: false });
  });

  it('caps stored events at 2500', () => {
    setWarmupTelemetryEnabled(true);
    for (let i = 0; i < 2600; i++) recordWarmupEvent('cap', 'tick', i, i + 1, { i });
    const snap = getWarmupTelemetrySnapshot();
    assert.equal(snap.eventCount, 2500);
    assert.equal(snap.events[0].id, 1);
    assert.equal(snap.events[2499].id, 2500);
    assert.equal(snap.events[2499].meta.i, 2499);
  });

  it('tracks readiness, supports keepReadiness on reset, and returns shallow copies', () => {
    setWarmupTelemetryEnabled(true);
    setWarmupReadiness('pmremBiome', 2);
    setWarmupReadiness('wave2Done', true);
    recordWarmupEvent('pmrem', 'bake', 0, 12);

    const s1 = getWarmupTelemetrySnapshot();
    s1.events.push({ id: 999 });
    s1.readiness.pmremBiome = 99;
    assert.equal(getWarmupTelemetrySnapshot().eventCount, 1);
    assert.equal(getWarmupTelemetrySnapshot().readiness.pmremBiome, 2);

    resetWarmupTelemetry({ keepReadiness: true });
    assert.equal(isWarmupTelemetryEnabled(), true);
    assert.equal(getWarmupTelemetrySnapshot().eventCount, 0);
    assert.deepEqual(getWarmupTelemetrySnapshot().readiness, { pmremBiome: 2, wave2Done: true });
    recordWarmupEvent('pmrem', 'bake', 1, 2);
    assert.equal(getWarmupTelemetrySnapshot().events[0].id, 1);

    resetWarmupTelemetry();
    assert.deepEqual(getWarmupTelemetrySnapshot().readiness, {});
  });
});
