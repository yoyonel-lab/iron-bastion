import assert from 'node:assert/strict';

export function describeRef(val, depth = 0) {
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  const t = typeof val;
  if (t !== 'object' && t !== 'function') {
    return String(val);
  }

  const ctor = val.constructor?.name || t;
  const parts = [];

  if (typeof val.name === 'string' && val.name.length > 0) {
    parts.push(`name=${val.name}`);
  }
  if (typeof val.uuid === 'string' && val.uuid.length > 0) {
    parts.push(`uuid=${val.uuid}`);
  }
  if (val.image && typeof val.image.width === 'number' && typeof val.image.height === 'number') {
    parts.push(`${val.image.width}x${val.image.height}`);
  }
  if ('value' in val && depth < 1 && val.value && typeof val.value === 'object') {
    parts.push(`value=${describeRef(val.value, depth + 1)}`);
  }

  return parts.length > 0 ? `${ctor}(${parts.join(', ')})` : ctor;
}

export function assertSameRef(actual, expected, label = '') {
  if (Object.is(actual, expected)) return;
  const actualDesc = describeRef(actual);
  const expectedDesc = describeRef(expected);
  const message = `${label ? `${label}: ` : ''}expected same reference (${expectedDesc}), got ${actualDesc}`;
  throw new assert.AssertionError({
    message,
    actual: actualDesc,
    expected: expectedDesc,
    operator: 'Object.is',
    stackStartFn: assertSameRef,
  });
}

export function assertNotSameRef(actual, unexpected, label = '') {
  if (!Object.is(actual, unexpected)) return;
  const actualDesc = describeRef(actual);
  const unexpectedDesc = describeRef(unexpected);
  const message = `${label ? `${label}: ` : ''}expected not same reference (${unexpectedDesc})`;
  throw new assert.AssertionError({
    message,
    actual: actualDesc,
    expected: `not ${unexpectedDesc}`,
    operator: '!Object.is',
    stackStartFn: assertNotSameRef,
  });
}
