export const PREFS_KEY = 'ib_dash_prefs_v1';
export const VALID_TABS = ['sessions', 'replays', 'errors', 'builds', 'hardware', 'cd'];

export function pickValidTab(val) {
  return VALID_TABS.includes(val) ? val : '';
}

export function extractPrefsPatch(search) {
  const sp = new URLSearchParams(search || '');
  const patch = {};
  for (const key of ['days', 'per_page', 'r_per_page', 'hw_split']) {
    if (sp.has(key)) patch[key] = sp.get(key);
  }
  const tab = pickValidTab(sp.get('tab') || '');
  if (tab) patch.tab = tab;
  return patch;
}

export function resolvePrefsNavigation({ search = '', hash = '', pathname = '/api/dashboard.php', prefs = {} }) {
  const sp = new URLSearchParams(search || '');
  if (sp.get('reset') === '1') {
    sp.delete('reset');
    return { action: 'reset', cleanUrl: `${pathname}${sp.toString() ? `?${sp}` : ''}` };
  }
  if (search && search !== '?') {
    return { action: 'save', patch: extractPrefsPatch(search) };
  }
  const safePrefs = prefs && typeof prefs === 'object' ? prefs : {};
  const urlHashTab = pickValidTab((hash || '').replace(/^#/, ''));
  const targetTab = urlHashTab || pickValidTab(safePrefs.tab || '');
  const q = new URLSearchParams();
  if (safePrefs.days && String(safePrefs.days) !== '30') q.set('days', String(safePrefs.days));
  if (safePrefs.per_page && String(safePrefs.per_page) !== '20') q.set('per_page', String(safePrefs.per_page));
  if (safePrefs.r_per_page && String(safePrefs.r_per_page) !== '20') q.set('r_per_page', String(safePrefs.r_per_page));
  if (String(safePrefs.hw_split) === '1' && targetTab === 'hardware') q.set('hw_split', '1');
  if (targetTab && targetTab !== 'sessions') q.set('tab', targetTab);
  if ([...q.keys()].length > 0) {
    const outHash = targetTab ? `#${targetTab}` : hash || '';
    return { action: 'redirect', url: `${pathname}?${q}${outHash}` };
  }
  return { action: 'none' };
}

export function buildTabNavigationUrl(currentHref, tabName) {
  const u = new URL(currentHref);
  if (tabName === 'sessions') u.searchParams.delete('tab');
  else u.searchParams.set('tab', tabName);
  if (tabName !== 'hardware') u.searchParams.delete('hw_split');
  u.hash = `#${tabName}`;
  return `${u.pathname}${u.search}${u.hash}`;
}
