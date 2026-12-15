import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { describeRef, assertSameRef, assertNotSameRef } from './helpers/assertSameRef.mjs';

test('describeRef formats primitives and objects', () => {
  assert.equal(describeRef(null), 'null');
  assert.equal(describeRef(undefined), 'undefined');
  assert.equal(describeRef(123), '123');
  assert.equal(describeRef('abc'), 'abc');
  const obj = { name: 'testObj', uuid: '1234-5678' };
  assert.equal(describeRef(obj), 'Object(name=testObj, uuid=1234-5678)');
  const tex = new THREE.DataTexture(new Uint8Array(16), 4, 4);
  assert.match(describeRef(tex), /DataTexture\(uuid=.*, 4x4\)/);
  const uniform = { value: tex };
  assert.match(describeRef(uniform), /Object\(value=DataTexture\(.*\)\)/);
});

test('assertSameRef passes on same ref and throws AssertionError on mismatch', () => {
  const a = { x: 1 };
  const b = { x: 1 };
  assertSameRef(a, a);
  assertSameRef(null, null);
  assertSameRef(undefined, undefined);
  assertSameRef(NaN, NaN);

  assert.throws(
    () => {
      assertSameRef(a, b, 'mismatch label');
    },
    (err) => {
      return (
        err instanceof assert.AssertionError &&
        err.message.includes('mismatch label') &&
        typeof err.actual === 'string' &&
        typeof err.expected === 'string'
      );
    }
  );
});

test('assertNotSameRef passes on different ref and throws AssertionError on same ref', () => {
  const a = { x: 1 };
  const b = { x: 1 };
  assertNotSameRef(a, b);

  assert.throws(
    () => {
      assertNotSameRef(a, a, 'same ref label');
    },
    (err) => {
      return err instanceof assert.AssertionError && err.message.includes('same ref label');
    }
  );
});

test('regression: DataTexture memory and performance bounds', () => {
  const tex64 = new THREE.DataTexture(new Uint8Array(64 * 64 * 4), 64, 64);
  const tex32 = new THREE.DataTexture(new Uint8Array(32 * 32 * 4), 32, 32);

  // Warm up JIT/error path & hint GC (when --expose-gc is enabled) to avoid cold-start RSS noise.
  try {
    assertSameRef(tex64, tex32, 'warmup');
  } catch {
    // expected
  }
  globalThis.gc?.();

  const startMem = process.memoryUsage().rss;
  const startTime = performance.now();

  let caughtErr = null;
  try {
    assertSameRef(tex64, tex32, 'ao mismatch');
  } catch (err) {
    caughtErr = err;
  }

  const duration = performance.now() - startTime;
  const endMem = process.memoryUsage().rss;
  const deltaMem = endMem - startMem;

  assert.ok(caughtErr instanceof assert.AssertionError, 'should throw AssertionError');
  assert.ok(duration < 50, `elapsed time ${duration}ms should be < 50ms`);
  assert.ok(deltaMem < 5 * 1024 * 1024, `delta RSS ${deltaMem} bytes should be < 5MB`);
  assert.ok(caughtErr.message.length < 512, `message length ${caughtErr.message.length} should be < 512`);
  assert.ok(caughtErr.message.includes('DataTexture'));
  assert.ok(caughtErr.message.includes('64x64'));
  assert.ok(caughtErr.message.includes('32x32'));
  assert.equal(typeof caughtErr.actual, 'string');
  assert.equal(typeof caughtErr.expected, 'string');
});
