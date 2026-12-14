import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PREFS_KEY,
  VALID_TABS,
  pickValidTab,
  extractPrefsPatch,
  resolvePrefsNavigation,
  buildTabNavigationUrl,
} from '../api/assets/dashboard_prefs.js';

test('pickValidTab accepts valid tabs and rejects unknown values', () => {
  assert.equal(PREFS_KEY, 'ib_dash_prefs_v1');
  for (const tab of VALID_TABS) assert.equal(pickValidTab(tab), tab);
  assert.equal(pickValidTab(''), '');
  assert.equal(pickValidTab('evil'), '');
  assert.equal(pickValidTab('SESSIONS'), '');
});

test('extractPrefsPatch captures allowed query keys and ignores unknown or invalid tab', () => {
  assert.deepEqual(extractPrefsPatch('?days=7&per_page=50&r_per_page=10&hw_split=1&tab=hardware&q=foo'), {
    days: '7',
    per_page: '50',
    r_per_page: '10',
    hw_split: '1',
    tab: 'hardware',
  });
  assert.deepEqual(extractPrefsPatch('?tab=bogus&q=foo'), {});
  assert.deepEqual(extractPrefsPatch(''), {});
});

test('resolvePrefsNavigation handles reset=1 and strips reset from clean URL', () => {
  assert.deepEqual(
    resolvePrefsNavigation({ search: '?reset=1', pathname: '/api/dashboard.php', prefs: { days: '0' } }),
    {
      action: 'reset',
      cleanUrl: '/api/dashboard.php',
    }
  );
  assert.deepEqual(resolvePrefsNavigation({ search: '?reset=1&days=7', pathname: '/api/dashboard.php' }), {
    action: 'reset',
    cleanUrl: '/api/dashboard.php?days=7',
  });
});

test('resolvePrefsNavigation saves prefs without redirecting when explicit query string is present', () => {
  const res = resolvePrefsNavigation({
    search: '?days=0&tab=errors&q=webgl',
    hash: '#errors',
    pathname: '/api/dashboard.php',
    prefs: { tab: 'hardware', days: '7' },
  });
  assert.deepEqual(res, { action: 'save', patch: { days: '0', tab: 'errors' } });
});

test('resolvePrefsNavigation restores saved prefs on bare URL and keeps hw_split scoped to hardware tab', () => {
  const hw = resolvePrefsNavigation({
    search: '',
    hash: '',
    pathname: '/api/dashboard.php',
    prefs: { days: '0', per_page: '50', r_per_page: '10', hw_split: '1', tab: 'hardware' },
  });
  assert.deepEqual(hw, {
    action: 'redirect',
    url: '/api/dashboard.php?days=0&per_page=50&r_per_page=10&hw_split=1&tab=hardware#hardware',
  });

  const builds = resolvePrefsNavigation({
    search: '',
    hash: '',
    pathname: '/api/dashboard.php',
    prefs: { days: '7', hw_split: '1', tab: 'builds' },
  });
  assert.deepEqual(builds, {
    action: 'redirect',
    url: '/api/dashboard.php?days=7&tab=builds#builds',
  });

  assert.deepEqual(
    resolvePrefsNavigation({
      search: '',
      hash: '',
      pathname: '/api/dashboard.php',
      prefs: { days: '30', per_page: '20', r_per_page: '20', tab: 'sessions' },
    }),
    { action: 'none' }
  );
  assert.deepEqual(resolvePrefsNavigation({ search: '', hash: '', prefs: null }), { action: 'none' });
});

test('resolvePrefsNavigation prioritizes explicit URL hash over saved prefs.tab (shared anchored links)', () => {
  const sharedBuilds = resolvePrefsNavigation({
    search: '',
    hash: '#builds',
    pathname: '/api/dashboard.php',
    prefs: { tab: 'hardware', days: '7', hw_split: '1' },
  });
  assert.deepEqual(sharedBuilds, {
    action: 'redirect',
    url: '/api/dashboard.php?days=7&tab=builds#builds',
  });

  const sharedSessions = resolvePrefsNavigation({
    search: '',
    hash: '#sessions',
    pathname: '/api/dashboard.php',
    prefs: { tab: 'hardware', hw_split: '1' },
  });
  assert.deepEqual(sharedSessions, { action: 'none' });

  const sharedErrors = resolvePrefsNavigation({
    search: '',
    hash: '#errors',
    pathname: '/api/dashboard.php',
    prefs: {},
  });
  assert.deepEqual(sharedErrors, {
    action: 'redirect',
    url: '/api/dashboard.php?tab=errors#errors',
  });

  const invalidHashFallback = resolvePrefsNavigation({
    search: '',
    hash: '#unknown',
    pathname: '/api/dashboard.php',
    prefs: { days: '7' },
  });
  assert.deepEqual(invalidHashFallback, {
    action: 'redirect',
    url: '/api/dashboard.php?days=7#unknown',
  });
});

test('buildTabNavigationUrl omits tab=sessions and strips hw_split outside hardware', () => {
  assert.equal(
    buildTabNavigationUrl(
      'https://example.test/api/dashboard.php?days=0&tab=hardware&hw_split=1#hardware',
      'errors'
    ),
    '/api/dashboard.php?days=0&tab=errors#errors'
  );
  assert.equal(
    buildTabNavigationUrl(
      'https://example.test/api/dashboard.php?days=0&tab=hardware&hw_split=1#hardware',
      'sessions'
    ),
    '/api/dashboard.php?days=0#sessions'
  );
  assert.equal(
    buildTabNavigationUrl('https://example.test/api/dashboard.php?days=0&hw_split=1#hardware', 'hardware'),
    '/api/dashboard.php?days=0&hw_split=1&tab=hardware#hardware'
  );
});
