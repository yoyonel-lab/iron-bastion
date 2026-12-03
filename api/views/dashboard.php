<?php
/**
 * Telemetry dashboard view powered by self-hosted Web Awesome 3.15 (zero SQL, zero inline CSS/JS; strict CSP).
 */
$fpsDotClass = static function (float $fps): string {
    if ($fps <= 0) return 'dot-muted';
    if ($fps >= 55) return 'dot-ok';
    if ($fps >= 40) return 'dot-warn';
    return 'dot-err';
};

$fromRow = $totalSessions > 0 ? ($offset + 1) : 0;
$toRow = min($totalSessions, $offset + count($pagedSessions));
$rFromRow = $totalReplays > 0 ? ($replayOffset + 1) : 0;
$rToRow = min($totalReplays, $replayOffset + count($pagedReplays));
$pageUrl = static function (int $targetPage) use ($filterParams): string {
    $p = $filterParams;
    $p['page'] = (string) $targetPage;
    return '?' . http_build_query($p);
};
$replayPageUrl = static function (int $targetPage) use ($replayFilterParams): string {
    $p = $replayFilterParams;
    $p['r_page'] = (string) $targetPage;
    return '?' . http_build_query($p) . '#replays';
};
$daysUrl = static function (int $targetDays) use ($filterParams, $replayFilterParams, $activeTab): string {
    if ($activeTab === 'replays') {
        $p = $replayFilterParams;
        $p['days'] = (string) $targetDays;
        $p['r_page'] = '1';
        return '?' . http_build_query($p) . '#replays';
    }
    $p = $filterParams;
    $p['days'] = (string) $targetDays;
    $p['page'] = '1';
    return '?' . http_build_query($p);
};
$replayResetUrl = '?' . http_build_query(['days' => (string) $days, 'tab' => 'replays']) . '#replays';
$replayDiskPct = $replayQuotas['maxTotalBytes'] > 0
    ? min(100.0, ($replayStats['unique_bytes'] / $replayQuotas['maxTotalBytes']) * 100.0)
    : 0.0;
$replayOutcomeChoices = array_values(array_unique(array_merge(['VICTORY', 'GAME_OVER'], $replayOptions['outcomes'])));
$hasSecondaryFilters = $refFilter !== '' || $commitFilter !== '' || $presetFilter !== '' || $perPage !== 20;
?>
<!doctype html>
<html lang="en" class="wa-dark wa-theme-default">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Iron Bastion — Telemetry</title>
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23111114'/%3E%3Cpath d='M16 5l9 19-9-4-9 4z' fill='%23e4e4e7'/%3E%3C/svg%3E">
  <link rel="stylesheet" href="<?= ib_h($waCssUrl ?? '../vendor/webawesome/styles/webawesome.css') ?>">
  <link rel="stylesheet" href="<?= ib_h($dashCssUrl ?? 'assets/dashboard.css') ?>">
  <script type="module" src="<?= ib_h($dashJsUrl ?? 'assets/dashboard.js') ?>"></script>
</head>
<body>
<div class="wrap">
  <header class="topbar">
    <div class="brand">
      <span class="brand-mark" aria-hidden="true"></span>
      <h1 class="dash-title">Iron Bastion</h1>
      <span class="brand-sep">/</span>
      <span class="brand-sub">Telemetry</span>
    </div>
    <div class="topbar-right">
      <nav class="seg-group" aria-label="Time window">
        <?php foreach ([1 => '24h', 7 => '7d', 30 => '30d', 0 => 'All'] as $dVal => $dLbl): ?>
          <a class="seg-btn<?= $days === $dVal ? ' is-active' : '' ?>" href="<?= ib_h($daysUrl($dVal)) ?>"><?= ib_h($dLbl) ?></a>
        <?php endforeach; ?>
      </nav>
      <div class="header-actions">
        <wa-button size="s" variant="neutral" appearance="outlined" href="?<?= ib_h($qsBase) ?>&amp;format=csv">CSV</wa-button>
        <wa-button size="s" variant="neutral" appearance="outlined" href="?<?= ib_h($qsBase) ?>&amp;format=json">JSON</wa-button>
        <form method="post" class="logout-form">
          <input type="hidden" name="action" value="logout">
          <input type="hidden" name="csrf" value="<?= ib_h($csrfToken) ?>">
          <wa-button type="submit" size="s" variant="neutral" appearance="outlined">Lock</wa-button>
        </form>
      </div>
    </div>
  </header>

  <section class="kpi-strip" aria-label="Summary metrics">
    <div class="kpi-cell">
      <div class="kpi-lbl">Sessions</div>
      <div class="kpi-val mono"><?= (int) $kpis['totalSessions'] ?></div>
      <div class="kpi-sub"><?= (int) $kpis['playSessions'] ?> played &middot; <?= (int) $kpis['mobileCount'] ?> mob<?php if ((int) ($kpis['tabletCount'] ?? 0) > 0): ?> / <?= (int) $kpis['tabletCount'] ?> tab<?php endif; ?> / <?= (int) $kpis['desktopCount'] ?> desk</div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl">Median FPS</div>
      <div class="kpi-val mono">
        <span class="dot <?= $fpsDotClass((float) $kpis['medFps']) ?>"></span><?= $kpis['medFps'] > 0 ? number_format($kpis['medFps'], 1) : '—' ?>
      </div>
      <div class="kpi-sub">1% Low med: <span class="mono"><?= $kpis['medLow1'] > 0 ? number_format($kpis['medLow1'], 1) : '—' ?></span></div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl">Median Boot TTI</div>
      <div class="kpi-val mono"><?= $kpis['medBoot'] > 0 ? number_format($kpis['medBoot'], 0) . ' ms' : '—' ?></div>
      <div class="kpi-sub">menuRevealedMs</div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl">Active Playtime</div>
      <div class="kpi-val mono"><?= number_format($kpis['totalPlaySec'] / 60, 1) ?> min</div>
      <div class="kpi-sub"><?= number_format($kpis['totalPlaySec'], 0) ?> s total</div>
    </div>
    <div class="kpi-cell">
      <div class="kpi-lbl">Error Sessions</div>
      <div class="kpi-val mono<?= (int) $kpis['errSessions'] > 0 ? ' val-err' : '' ?>"><?= (int) $kpis['errSessions'] ?></div>
      <div class="kpi-sub">JS or WebGL context lost</div>
    </div>
  </section>

  <section id="sessions-filter-bar" class="filter-bar"<?= $activeTab === 'replays' ? ' hidden' : '' ?>>
    <form method="get" id="filter-form" class="filter-form">
      <input type="hidden" name="days" value="<?= (int) $days ?>">
      <input type="hidden" name="page" value="1" id="filter-page-input">
      <div class="controls-row">
        <wa-input
          class="filter-search"
          name="q"
          size="s"
          value="<?= ib_h($searchQuery) ?>"
          placeholder="Search GPU, device, commit, ref, error…"
          with-clear
          data-auto-clear-submit="1"
          aria-label="Search sessions"
        ></wa-input>
        <wa-select class="filter-select" name="device" size="s" value="<?= ib_h($deviceFilter) ?>" data-auto-submit="1" aria-label="Device filter">
          <?php foreach (['all' => 'All devices', 'mobile' => 'Mobile', 'tablet' => 'Tablet', 'desktop' => 'Desktop'] as $k => $lbl): ?>
            <wa-option value="<?= ib_h($k) ?>" <?= $deviceFilter === $k ? 'selected' : '' ?>><?= ib_h($lbl) ?></wa-option>
          <?php endforeach; ?>
        </wa-select>
        <wa-select class="filter-select" name="ver" size="s" value="<?= ib_h($versionFilter) ?>" data-auto-submit="1" aria-label="Game version filter">
          <wa-option value="" <?= $versionFilter === '' ? 'selected' : '' ?>>All versions</wa-option>
          <?php foreach ($allVersions as $v): ?>
            <wa-option value="<?= ib_h($v) ?>" <?= $versionFilter === $v ? 'selected' : '' ?>>v<?= ib_h($v) ?></wa-option>
          <?php endforeach; ?>
        </wa-select>
        <wa-select class="filter-select" name="outcome" size="s" value="<?= ib_h($outcomeFilter) ?>" data-auto-submit="1" aria-label="Outcome filter">
          <?php foreach (['' => 'All outcomes', 'played' => 'Played only', 'VICTORY' => 'Victory', 'GAME_OVER' => 'Game Over', 'ATTRACT_ONLY' => 'Attract only'] as $oKey => $oLbl): ?>
            <wa-option value="<?= ib_h($oKey) ?>" <?= $outcomeFilter === $oKey ? 'selected' : '' ?>><?= ib_h($oLbl) ?></wa-option>
          <?php endforeach; ?>
        </wa-select>
        <wa-select class="filter-select" name="errors" size="s" value="<?= ib_h($errorsFilter) ?>" data-auto-submit="1" aria-label="Error filter">
          <?php foreach (['' => 'All health', 'only' => 'Errors only', 'clean' => 'Clean only'] as $eKey => $eLbl): ?>
            <wa-option value="<?= ib_h($eKey) ?>" <?= $errorsFilter === $eKey ? 'selected' : '' ?>><?= ib_h($eLbl) ?></wa-option>
          <?php endforeach; ?>
        </wa-select>
        <wa-select class="filter-select" name="sort" size="s" value="<?= ib_h($sortKey) ?>" data-auto-submit="1" aria-label="Sort order">
          <?php foreach (['newest' => 'Newest', 'fps_asc' => 'Lowest FPS', 'fps_desc' => 'Highest FPS', 'spikes_desc' => 'Most spikes', 'play_desc' => 'Longest play', 'errors_desc' => 'Errors first'] as $sKey => $sLbl): ?>
            <wa-option value="<?= ib_h($sKey) ?>" <?= $sortKey === $sKey ? 'selected' : '' ?>><?= ib_h($sLbl) ?></wa-option>
          <?php endforeach; ?>
        </wa-select>
        <wa-button type="submit" size="s" variant="neutral" appearance="filled">Apply</wa-button>
        <?php if ($hasActiveFilters): ?>
          <wa-button size="s" variant="neutral" appearance="plain" href="<?= ib_h($selfPath) ?>">Reset</wa-button>
        <?php endif; ?>
      </div>

      <wa-details class="more-filters" appearance="plain" summary="More filters (ref, commit, preset, page size)"<?= $hasSecondaryFilters ? ' open' : '' ?>>
        <div class="controls-row controls-secondary">
          <wa-select class="filter-select" name="ref" size="s" value="<?= ib_h($refFilter) ?>" data-auto-submit="1" aria-label="Cohort ref filter">
            <wa-option value="" <?= $refFilter === '' ? 'selected' : '' ?>>All refs</wa-option>
            <?php foreach ($allRefs as $r): ?>
              <wa-option value="<?= ib_h($r) ?>" <?= $refFilter === $r ? 'selected' : '' ?>>?ref=<?= ib_h($r) ?></wa-option>
            <?php endforeach; ?>
          </wa-select>
          <wa-select class="filter-select" name="commit" size="s" value="<?= ib_h($commitFilter) ?>" data-auto-submit="1" aria-label="Commit filter">
            <wa-option value="" <?= $commitFilter === '' ? 'selected' : '' ?>>All commits</wa-option>
            <?php foreach ($allCommits as $sha): ?>
              <wa-option value="<?= ib_h($sha) ?>" <?= $commitFilter === $sha ? 'selected' : '' ?>><?= ib_h($sha) ?></wa-option>
            <?php endforeach; ?>
          </wa-select>
          <wa-select class="filter-select" name="preset" size="s" value="<?= ib_h($presetFilter) ?>" data-auto-submit="1" aria-label="Preset filter">
            <wa-option value="" <?= $presetFilter === '' ? 'selected' : '' ?>>All presets</wa-option>
            <?php foreach ($allPresets as $p): ?>
              <wa-option value="<?= ib_h($p) ?>" <?= $presetFilter === $p ? 'selected' : '' ?>><?= ib_h($p) ?></wa-option>
            <?php endforeach; ?>
          </wa-select>
          <wa-select class="filter-select filter-per-page" name="per_page" size="s" value="<?= (int) $perPage ?>" data-auto-submit="1" aria-label="Rows per page">
            <?php foreach ($allowedPerPage as $pp): ?>
              <wa-option value="<?= $pp ?>" <?= $perPage === $pp ? 'selected' : '' ?>><?= $pp ?> / page</wa-option>
            <?php endforeach; ?>
          </wa-select>
        </div>
      </wa-details>
    </form>
  </section>

  <wa-tab-group id="dash-tabs" class="dash-tabs"<?= $activeTab !== '' ? (' active="' . ib_h($activeTab) . '"') : '' ?>>
    <wa-tab slot="nav" panel="sessions">Sessions <span class="tab-count mono"><?= $totalSessions ?></span></wa-tab>
    <wa-tab slot="nav" panel="replays">Replays <span class="tab-count mono"><?= (int) $totalReplays ?></span></wa-tab>
    <wa-tab slot="nav" panel="builds">Builds <span class="tab-count mono"><?= count($versionGroups) ?></span></wa-tab>
    <wa-tab slot="nav" panel="hardware">Hardware <span class="tab-count mono"><?= count($hwGroups) ?></span></wa-tab>

    <wa-tab-panel name="sessions">
      <div class="panel-surface">
        <div class="panel-hdr">
          <span class="panel-title">Recent Sessions</span>
          <span class="pager-meta mono">Showing <?= $fromRow ?>&ndash;<?= $toRow ?> of <?= $totalSessions ?> &middot; Page <?= $page ?> / <?= $totalPages ?></span>
        </div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Time (UTC)</th><th>Build</th><th>Device &amp; GPU</th><th>Preset</th>
                <th class="num">FPS / 1% Low</th><th class="num">Boot</th><th class="num">Play / Score</th>
                <th>Outcome</th><th class="num">Err</th><th></th>
              </tr>
            </thead>
            <tbody>
              <?php if (!$pagedSessions): ?>
                <tr><td colspan="10" class="empty-cell">
                  <wa-callout variant="neutral" size="s">No sessions match the active filters.</wa-callout>
                </td></tr>
              <?php endif; ?>
              <?php foreach ($pagedSessions as $idx => $s):
                $fps = (float) ($s['fps_avg'] ?? 0);
                $low1 = (float) ($s['fps_low1'] ?? 0);
                $buckets = json_decode((string) ($s['buckets_json'] ?? '[]'), true);
                if (!is_array($buckets)) $buckets = [];
                $bMax = max(1, ...(array_map('intval', $buckets) ?: [1]));
                $browserTag = trim(((string) $s['browser']) . ' ' . ((string) ($s['browser_version'] ?? '')));
                $osTag = trim(((string) $s['platform']) . ' ' . ((string) ($s['platform_version'] ?? '')) . ' ' . ((string) ($s['cpu_arch'] ?? '')));
                $deviceLabel = ($s['device_model'] !== '' ? ($s['device_model'] . ' · ' . $browserTag) : trim($osTag . ' · ' . $browserTag));
                $envBits = [$s['device_type']];
                if ($s['ref'] !== '') $envBits[] = '?ref=' . $s['ref'];
                if (!empty($s['net_type'])) $envBits[] = (string) $s['net_type'] . ($s['net_rtt_ms'] !== null ? (' ' . (int) $s['net_rtt_ms'] . 'ms') : '');
                if (isset($s['battery_pct']) && $s['battery_pct'] !== null) $envBits[] = 'bat ' . (int) $s['battery_pct'] . '%' . (!empty($s['battery_charging']) ? '+' : '');
                if (isset($s['js_heap_mb']) && $s['js_heap_mb'] !== null) $envBits[] = number_format((float) $s['js_heap_mb'], 0) . 'MB';
                $envLine = implode(' · ', $envBits);
                $errCount = (int) $s['js_errors'] + (int) $s['webgl_context_lost'];
                $outcome = (string) ($s['last_outcome'] ?? 'ATTRACT_ONLY');
                $outcomeCls = $outcome === 'VICTORY' ? 'chip-ok' : ($outcome === 'GAME_OVER' ? 'chip-warn' : 'chip-mut');
                $preId = 'sess-json-' . (int) $idx;
                $detailRowId = 'sess-detail-' . (int) $idx;
                $histRowId = 'sess-hist-' . (int) $idx;
                $histBtnId = 'hist-btn-' . (int) $idx;
              ?>
              <tr>
                <td class="mono">
                  <?= ib_h(substr((string) $s['last_seen_at'], 5, 11)) ?><br>
                  <span class="mut"><?= (int) $s['beacons'] ?>b &middot; <?= ib_h($s['last_reason']) ?></span>
                </td>
                <td class="mono">
                  <?php if (!empty($s['app_version'])): ?>
                    <span class="chip">v<?= ib_h($s['app_version']) ?></span>
                    <?php if (!empty($s['git_sha'])): ?><br><a class="commit-link mut" href="?<?= ib_h(http_build_query(array_merge($filterParams, ['commit' => $s['git_sha'], 'page' => 1]))) ?>"><?= ib_h($s['git_sha']) ?></a><?php endif; ?>
                  <?php else: ?>
                    <span class="mut">—</span>
                  <?php endif; ?>
                </td>
                <td>
                  <span class="primary-txt"><?= ib_h($deviceLabel) ?></span>
                  <?php if (!empty($s['gpu_profile_id'])): ?>
                    <span class="chip chip-subtle"><?= ib_h($s['gpu_profile_id']) ?></span>
                  <?php endif; ?>
                  <br>
                  <span class="gpu mut" title="<?= ib_h($s['gpu_renderer']) ?>"><?= ib_h($s['gpu_renderer'] ?: 'N/A') ?></span>
                  <br><span class="mut"><?= ib_h($envLine) ?></span>
                </td>
                <td class="mono">
                  <span class="primary-txt"><?= ib_h($s['preset_current']) ?></span> <span class="mut"><?= (int) $s['res_scale_min'] ?>%</span><br>
                  <span class="mut"><?= (int) $s['fbo_w'] ?>&times;<?= (int) $s['fbo_h'] ?> @<?= ib_h($s['dpr']) ?>x</span>
                  <?php
                    $cfgBits = [];
                    if ((int) ($s['effective_msaa'] ?? 0) > 0) $cfgBits[] = 'MSAA' . (int) $s['effective_msaa'] . 'x';
                    if (!empty($s['fxaa'])) $cfgBits[] = 'FXAA';
                    if (!empty($s['specular_aa'])) $cfgBits[] = 'SpecAA';
                    if (!empty($s['bloom_mode'])) $cfgBits[] = (string) $s['bloom_mode'];
                  ?>
                  <?php if ($cfgBits): ?><br><span class="mut"><?= ib_h(implode(' · ', $cfgBits)) ?></span><?php endif; ?>
                </td>
                <td class="num mono">
                  <div class="perf-row">
                    <span class="metric-inline"><span class="dot <?= $fpsDotClass($fps) ?>"></span><strong><?= number_format($fps, 1) ?></strong></span>
                    <span class="mut">/ <?= number_format($low1, 1) ?></span>
                    <button
                      type="button"
                      id="<?= ib_h($histBtnId) ?>"
                      class="hist-btn"
                      title="Frame-time histogram (12 buckets) — click to expand"
                      data-toggle-hist="<?= ib_h($histRowId) ?>"
                      aria-expanded="false"
                      aria-controls="<?= ib_h($histRowId) ?>"
                    >
                      <span class="hist">
                        <?php for ($i = 0; $i < 12; $i++): $h = max(1, min(17, (int) round(((int) ($buckets[$i] ?? 0) / $bMax) * 16) + 1)); ?>
                          <span class="bar <?= $i >= 8 ? 'slow ' : '' ?>h-<?= $h ?>"></span>
                        <?php endfor; ?>
                      </span>
                    </button>
                  </div>
                  <br><span class="mut"><?= (int) $s['frames'] ?>f &middot; spk:<?= (int) $s['spikes_50ms'] ?> &middot; sim:<?= number_format((float) $s['cpu_sim_avg_ms'], 1) ?>ms</span>
                </td>
                <td class="num mono">
                  <?= $s['boot_menu_ms'] !== null ? number_format((float) $s['boot_menu_ms'], 0) . 'ms' : '—' ?><br>
                  <span class="mut">w2:<?= $s['boot_wave2_ms'] !== null ? number_format((float) $s['boot_wave2_ms'], 0) . 'ms' : '—' ?></span>
                </td>
                <td class="num mono">
                  <?= number_format((float) $s['playing_sec'], 0) ?>s <span class="mut">(<?= (int) $s['runs_started'] ?>r)</span><br>
                  <span class="mut">S<?= (int) $s['max_level'] ?>P<?= (int) $s['max_phase'] ?> &middot; <?= number_format((int) $s['best_score']) ?></span>
                </td>
                <td>
                  <span class="chip <?= $outcomeCls ?>"><?= ib_h($outcome) ?></span><br>
                  <span class="mut"><?= ib_h($s['inputs_csv'] ?: '—') ?></span>
                </td>
                <td class="num mono">
                  <?= $errCount > 0 ? '<span class="val-err">' . $errCount . '</span>' : '<span class="mut">0</span>' ?>
                </td>
                <td class="num">
                  <wa-button
                    size="s"
                    variant="neutral"
                    appearance="plain"
                    data-toggle-detail="<?= ib_h($detailRowId) ?>"
                    aria-expanded="false"
                    aria-controls="<?= ib_h($detailRowId) ?>"
                  >JSON</wa-button>
                </td>
              </tr>
              <tr id="<?= ib_h($histRowId) ?>" class="detail-row" hidden>
                <td colspan="10" class="detail-cell">
                  <div class="detail-panel">
                    <div class="json-actions">
                      <div class="detail-meta">
                        <strong>Frame-Time Histogram</strong>
                        <span class="mut">12 buckets &middot; <?= (int) $s['frames'] ?> frames (<?= ib_h($s['perf_scope']) ?>)</span>
                      </div>
                      <div class="hist-controls">
                        <wa-button size="s" variant="brand" appearance="outlined" data-hist-scale="linear" data-hist-target="<?= ib_h($histRowId) ?>">Linear</wa-button>
                        <wa-button size="s" variant="neutral" appearance="outlined" data-hist-scale="log" data-hist-target="<?= ib_h($histRowId) ?>">Log</wa-button>
                      </div>
                    </div>
                    <div class="hist-stats mono">
                      <span><strong>FPS</strong> <?= number_format($fps, 1) ?> avg / <?= number_format((float) ($s['fps_median'] ?? 0), 1) ?> med / <?= number_format($low1, 1) ?> 1% / <?= number_format((float) ($s['fps_low01'] ?? 0), 1) ?> 0.1%</span>
                      <span><strong>dt</strong> <?= number_format((float) ($s['avg_dt_ms'] ?? 0), 2) ?>ms avg / <?= number_format((float) ($s['max_dt_ms'] ?? 0), 1) ?>ms max</span>
                      <span><strong>Spikes</strong> &ge;50ms: <?= (int) $s['spikes_50ms'] ?> / &ge;100ms: <?= (int) ($s['spikes_100ms'] ?? 0) ?></span>
                      <span><strong>CPU</strong> sim <?= number_format((float) $s['cpu_sim_avg_ms'], 2) ?>ms (max <?= number_format((float) ($s['cpu_sim_max_ms'] ?? 0), 1) ?>) &middot; prep <?= number_format((float) ($s['cpu_prep_avg_ms'] ?? 0), 2) ?>ms &middot; sub <?= number_format((float) ($s['cpu_sub_avg_ms'] ?? 0), 2) ?>ms</span>
                      <span><strong>Render</strong> <?= number_format((float) ($s['draw_calls_avg'] ?? 0), 1) ?> DC &middot; <?= number_format((int) ($s['triangles_avg'] ?? 0)) ?> tris</span>
                    </div>
                    <div
                      class="hist-chart"
                      data-hist-buckets="<?= ib_h(json_encode(array_slice(array_pad(array_map('intval', $buckets), 12, 0), 0, 12))) ?>"
                      data-hist-frames="<?= (int) $s['frames'] ?>"
                    ></div>
                  </div>
                </td>
              </tr>
              <tr id="<?= ib_h($detailRowId) ?>" class="detail-row" hidden>
                <td colspan="10" class="detail-cell">
                  <div class="detail-panel">
                    <div class="json-actions">
                      <div class="detail-meta">
                        <strong>Session</strong>
                        <code class="mono"><?= ib_h($s['session_id']) ?></code>
                        <wa-copy-button from="<?= ib_h($preId) ?>"></wa-copy-button>
                      </div>
                      <form method="post" class="del-form" data-confirm="Delete this telemetry session?">
                        <input type="hidden" name="action" value="delete">
                        <input type="hidden" name="csrf" value="<?= ib_h($csrfToken) ?>">
                        <input type="hidden" name="session_id" value="<?= ib_h($s['session_id']) ?>">
                        <wa-button type="submit" size="s" variant="danger" appearance="outlined">Delete session</wa-button>
                      </form>
                    </div>
                    <pre id="<?= ib_h($preId) ?>" class="json-pre" data-json-highlight="1"><?= ib_h((string) json_encode($s, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) ?></pre>
                  </div>
                </td>
              </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
        <?php if ($totalPages > 1): ?>
        <nav class="pager-bar" aria-label="Sessions pagination">
          <div class="pager-info mono">Showing <?= $fromRow ?>&ndash;<?= $toRow ?> of <?= $totalSessions ?></div>
          <div class="pager-controls">
            <?php if ($page > 1): ?>
              <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($pageUrl($page - 1)) ?>">&larr; Prev</wa-button>
            <?php else: ?>
              <wa-button size="s" variant="neutral" appearance="outlined" disabled>&larr; Prev</wa-button>
            <?php endif; ?>
            <?php
              $winStart = max(1, $page - 2);
              $winEnd = min($totalPages, $page + 2);
              if ($winStart > 1): ?>
                <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($pageUrl(1)) ?>">1</wa-button>
                <?php if ($winStart > 2): ?><span class="pager-ellipsis">&hellip;</span><?php endif; ?>
              <?php endif;
              for ($p = $winStart; $p <= $winEnd; $p++): ?>
                <wa-button size="s" variant="<?= $p === $page ? 'brand' : 'neutral' ?>" appearance="<?= $p === $page ? 'filled' : 'outlined' ?>" href="<?= ib_h($pageUrl($p)) ?>"><?= $p ?></wa-button>
              <?php endfor;
              if ($winEnd < $totalPages): ?>
                <?php if ($winEnd < $totalPages - 1): ?><span class="pager-ellipsis">&hellip;</span><?php endif; ?>
                <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($pageUrl($totalPages)) ?>"><?= $totalPages ?></wa-button>
              <?php endif; ?>
            <?php if ($page < $totalPages): ?>
              <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($pageUrl($page + 1)) ?>">Next &rarr;</wa-button>
            <?php else: ?>
              <wa-button size="s" variant="neutral" appearance="outlined" disabled>Next &rarr;</wa-button>
            <?php endif; ?>
          </div>
        </nav>
        <?php endif; ?>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="replays">
      <div class="replays-stack">
        <section class="replay-stats-bar" aria-label="Replay storage summary">
          <div class="replay-stat-cell">
            <div class="kpi-lbl">Stored Replays</div>
            <div class="replay-stat-val mono"><?= (int) $replayStats['total_replays'] ?> <span class="mut">/ <?= number_format((int) $replayQuotas['maxFiles']) ?></span></div>
            <div class="kpi-sub">TTL <?= (int) $replayQuotas['ttlDays'] ?>d &middot; max <?= (int) $replayQuotas['maxPerPlayer'] ?> / player</div>
          </div>
          <div class="replay-stat-cell">
            <div class="kpi-lbl">Unique Blobs (SHA-256)</div>
            <div class="replay-stat-val mono"><?= (int) $replayStats['unique_blobs'] ?></div>
            <div class="kpi-sub">Avg <?= ib_h(ib_format_bytes((int) $replayStats['avg_bytes'])) ?> / replay</div>
          </div>
          <div class="replay-stat-cell">
            <div class="kpi-lbl">Disk Usage</div>
            <div class="replay-stat-val mono"><?= ib_h(ib_format_bytes((int) $replayStats['unique_bytes'])) ?> <span class="mut">/ <?= ib_h(ib_format_bytes((int) $replayQuotas['maxTotalBytes'])) ?></span></div>
            <div class="kpi-sub"><?= number_format($replayDiskPct, 1) ?>% of quota &middot; off-webroot 0600</div>
          </div>
          <div class="replay-stat-cell">
            <div class="kpi-lbl">Sim Baseline</div>
            <div class="replay-stat-val mono"><span class="chip chip-ok">SIM v<?= (int) IB_REPLAY_CURRENT_SIM_VERSION ?></span></div>
            <div class="kpi-sub">Admin cookie playback &middot; zero public URL</div>
          </div>
        </section>

        <section class="filter-bar replay-filter-bar" aria-label="Player replays filters">
          <form method="get" id="replay-filter-form" class="filter-form">
            <input type="hidden" name="tab" value="replays">
            <input type="hidden" name="days" value="<?= (int) $days ?>">
            <input type="hidden" name="r_page" value="1" id="replay-page-input">
            <div class="controls-row">
              <wa-input
                class="filter-search"
                name="r_q"
                size="s"
                value="<?= ib_h($rQuery) ?>"
                placeholder="Search replay ID, run_id, session, git SHA…"
                with-clear
                data-auto-clear-submit="1"
                aria-label="Search replays"
              ></wa-input>
              <wa-input
                class="filter-player mono"
                name="r_player"
                size="s"
                value="<?= ib_h($rPlayer) ?>"
                placeholder="player_hash prefix…"
                with-clear
                data-auto-clear-submit="1"
                aria-label="Filter by player_hash prefix"
              ></wa-input>
              <wa-select class="filter-select" name="r_sector" size="s" value="<?= (int) $rSector ?>" data-auto-submit="1" aria-label="Sector filter">
                <wa-option value="0" <?= $rSector === 0 ? 'selected' : '' ?>>All sectors</wa-option>
                <wa-option value="1" <?= $rSector === 1 ? 'selected' : '' ?>>S1 · Orbital</wa-option>
                <wa-option value="2" <?= $rSector === 2 ? 'selected' : '' ?>>S2 · Canyon</wa-option>
                <wa-option value="3" <?= $rSector === 3 ? 'selected' : '' ?>>S3 · Amazon</wa-option>
              </wa-select>
              <wa-input
                class="filter-score mono"
                name="r_min_score"
                type="number"
                min="0"
                step="100"
                size="s"
                value="<?= $rMinScore > 0 ? (int) $rMinScore : '' ?>"
                placeholder="Min score"
                with-clear
                data-auto-clear-submit="1"
                aria-label="Minimum score filter"
              ></wa-input>
              <wa-select class="filter-select" name="r_outcome" size="s" value="<?= ib_h($rOutcome) ?>" data-auto-submit="1" aria-label="Replay outcome filter">
                <wa-option value="" <?= $rOutcome === '' ? 'selected' : '' ?>>All outcomes</wa-option>
                <?php foreach ($replayOutcomeChoices as $oVal): ?>
                  <wa-option value="<?= ib_h($oVal) ?>" <?= $rOutcome === $oVal ? 'selected' : '' ?>><?= ib_h($oVal) ?></wa-option>
                <?php endforeach; ?>
              </wa-select>
              <wa-select class="filter-select" name="r_vis" size="s" value="<?= ib_h($rVis) ?>" data-auto-submit="1" aria-label="Player visibility filter">
                <wa-option value="" <?= $rVis === '' ? 'selected' : '' ?>>All visibility</wa-option>
                <wa-option value="active" <?= $rVis === 'active' ? 'selected' : '' ?>>Visible to player</wa-option>
                <wa-option value="hidden" <?= $rVis === 'hidden' ? 'selected' : '' ?>>Hidden by user</wa-option>
              </wa-select>
            </div>
            <div class="controls-row">
              <wa-select class="filter-select" name="r_ver" size="s" value="<?= ib_h($rAppVer) ?>" data-auto-submit="1" aria-label="App version filter">
                <wa-option value="" <?= $rAppVer === '' ? 'selected' : '' ?>>All app versions</wa-option>
                <?php foreach ($replayOptions['app_versions'] as $rv): ?>
                  <wa-option value="<?= ib_h($rv) ?>" <?= $rAppVer === $rv ? 'selected' : '' ?>>v<?= ib_h($rv) ?></wa-option>
                <?php endforeach; ?>
              </wa-select>
              <wa-select class="filter-select" name="r_sim" size="s" value="<?= (int) $rSimVer ?>" data-auto-submit="1" aria-label="Sim version filter">
                <wa-option value="0" <?= $rSimVer === 0 ? 'selected' : '' ?>>All sim versions</wa-option>
                <?php foreach ($replayOptions['sim_versions'] as $sv):
                  $svCompat = ib_replay_sim_compat((int) $sv, IB_REPLAY_CURRENT_SIM_VERSION);
                ?>
                  <wa-option value="<?= (int) $sv ?>" <?= $rSimVer === (int) $sv ? 'selected' : '' ?>><?= ib_h($svCompat['badge']) ?></wa-option>
                <?php endforeach; ?>
              </wa-select>
              <wa-select class="filter-select" name="r_gpu" size="s" value="<?= ib_h($rGpu) ?>" data-auto-submit="1" aria-label="GPU profile filter">
                <wa-option value="" <?= $rGpu === '' ? 'selected' : '' ?>>All GPU profiles</wa-option>
                <?php foreach ($replayOptions['gpu_profiles'] as $gp): ?>
                  <wa-option value="<?= ib_h($gp) ?>" <?= $rGpu === $gp ? 'selected' : '' ?>><?= ib_h($gp) ?></wa-option>
                <?php endforeach; ?>
              </wa-select>
              <wa-select class="filter-select" name="r_sort" size="s" value="<?= ib_h($rSort) ?>" data-auto-submit="1" aria-label="Replay sort order">
                <?php foreach (['newest' => 'Newest', 'score_desc' => 'Highest score', 'duration_desc' => 'Longest run', 'size_desc' => 'Largest file', 'oldest' => 'Oldest'] as $rsKey => $rsLbl): ?>
                  <wa-option value="<?= ib_h($rsKey) ?>" <?= $rSort === $rsKey ? 'selected' : '' ?>><?= ib_h($rsLbl) ?></wa-option>
                <?php endforeach; ?>
              </wa-select>
              <wa-select class="filter-select filter-per-page" name="r_per_page" size="s" value="<?= (int) $rPerPage ?>" data-auto-submit="1" aria-label="Replays per page">
                <?php foreach ($allowedPerPage as $pp): ?>
                  <wa-option value="<?= $pp ?>" <?= $rPerPage === $pp ? 'selected' : '' ?>><?= $pp ?> / page</wa-option>
                <?php endforeach; ?>
              </wa-select>
              <wa-button type="submit" size="s" variant="neutral" appearance="filled">Apply</wa-button>
              <?php if ($hasActiveReplayFilters): ?>
                <wa-button size="s" variant="neutral" appearance="plain" href="<?= ib_h($replayResetUrl) ?>">Reset</wa-button>
              <?php endif; ?>
            </div>
          </form>
        </section>

        <div class="panel-surface">
          <div class="panel-hdr">
            <span class="panel-title">Replays Joueurs (.ibr2)</span>
            <span class="pager-meta mono">Showing <?= $rFromRow ?>&ndash;<?= $rToRow ?> of <?= $totalReplays ?> &middot; Page <?= $rPage ?> / <?= $rTotalPages ?></span>
          </div>
          <div class="table-scroll">
            <table id="replays-table">
              <thead>
                <tr>
                  <th>Time (UTC)</th><th>Player</th><th>Sector / Outcome</th><th class="num">Score</th>
                  <th class="num">Duration</th><th>Build / Sim</th><th>Device / GPU</th><th class="num">Size</th>
                  <th class="num">Actions</th>
                </tr>
              </thead>
              <tbody>
                <?php if (!$pagedReplays): ?>
                  <tr><td colspan="9" class="empty-cell">
                    <wa-callout variant="neutral" size="s">No player replays match the active filters.</wa-callout>
                  </td></tr>
                <?php endif; ?>
                <?php foreach ($pagedReplays as $rIdx => $r):
                  $rId = (string) $r['id'];
                  $rOut = (string) ($r['outcome'] ?? 'UNKNOWN');
                  $rOutCls = $rOut === 'VICTORY' ? 'chip-ok' : ($rOut === 'GAME_OVER' ? 'chip-warn' : 'chip-mut');
                  $rCompat = ib_replay_sim_compat((int) ($r['sim_version'] ?? 1), IB_REPLAY_CURRENT_SIM_VERSION);
                  $rPlayerShort = (string) ($r['player_id_short'] ?? '');
                  $rPlayerFilterUrl = '?' . http_build_query(array_merge($replayFilterParams, ['r_player' => $rPlayerShort, 'r_page' => '1'])) . '#replays';
                  $rWatchUrl = '../index.html?replay=cloud:' . rawurlencode($rId) . '&scope=admin';
                  $rDownloadUrl = 'replays.php?action=download&id=' . rawurlencode($rId);
                  $rDetailRowId = 'replay-detail-' . (int) $rIdx;
                  $rJsonPreId = 'replay-json-' . (int) $rIdx;
                  $rCliId = 'replay-cli-' . (int) $rIdx;
                  $rCliCmd = 'task replay:inspect FILE=~/Downloads/iron-bastion-' . $rId . '.ibr2';
                ?>
                <tr data-replay-row="<?= ib_h($rId) ?>">
                  <td class="mono">
                    <?= ib_h(substr((string) $r['created_at'], 5, 11)) ?><br>
                    <span class="mut" title="<?= ib_h($r['run_id']) ?>"><?= ib_h(substr($rId, 0, 10)) ?></span>
                  </td>
                  <td class="mono">
                    <?php if ($rPlayerShort !== ''): ?>
                      <a class="player-link" href="<?= ib_h($rPlayerFilterUrl) ?>" title="Filter replays by player_hash prefix"><?= ib_h($rPlayerShort) ?></a>
                    <?php else: ?>
                      <span class="mut">—</span>
                    <?php endif; ?>
                    <?php if (!empty($r['session_id'])): ?>
                      <br><a class="commit-link mut" href="?<?= ib_h(http_build_query(['days' => (string) $days, 'q' => $r['session_id'], 'tab' => 'sessions'])) ?>#sessions" title="Open linked telemetry session"><?= ib_h(substr((string) $r['session_id'], 0, 16)) ?></a>
                    <?php endif; ?>
                  </td>
                  <td>
                    <span class="chip"><?= ib_h(ib_replay_sector_label((int) $r['sector_id'])) ?></span><br>
                    <span class="chip <?= $rOutCls ?>"><?= ib_h($rOut) ?></span>
                    <?php if (!empty($r['player_deleted_at'])): ?>
                      <span class="chip chip-mut" data-player-hidden="1" title="Soft-deleted by player at <?= ib_h($r['player_deleted_at']) ?> (preserved on server)">HIDDEN</span>
                    <?php endif; ?>
                  </td>
                  <td class="num mono">
                    <strong class="primary-txt"><?= number_format((int) $r['score']) ?></strong><br>
                    <span class="mut">seed <?= ib_h(dechex((int) $r['seed'])) ?></span>
                  </td>
                  <td class="num mono">
                    <?= ib_h(ib_format_duration_ms((int) $r['duration_ms'])) ?><br>
                    <span class="mut"><?= number_format((int) $r['total_ticks']) ?>t @<?= (int) $r['tick_hz'] ?>Hz</span>
                  </td>
                  <td class="mono">
                    <?php if (!empty($r['app_version'])): ?>
                      <span class="chip">v<?= ib_h($r['app_version']) ?></span>
                    <?php else: ?>
                      <span class="mut">—</span>
                    <?php endif; ?>
                    <span class="chip <?= $rCompat['compatible'] ? 'chip-ok' : 'chip-warn' ?>"<?= $rCompat['warning'] !== '' ? (' title="' . ib_h($rCompat['warning']) . '"') : '' ?>><?= ib_h($rCompat['badge']) ?></span>
                    <?php if (!empty($r['git_sha'])): ?>
                      <br><span class="mut"><?= ib_h($r['git_sha']) ?></span>
                    <?php endif; ?>
                  </td>
                  <td>
                    <?php if (!empty($r['gpu_profile'])): ?>
                      <span class="chip"><?= ib_h($r['gpu_profile']) ?></span>
                    <?php else: ?>
                      <span class="mut">—</span>
                    <?php endif; ?>
                    <br><span class="mut mono"><?= ib_h(($r['device_type'] ?: 'unknown') . ' · ' . ($r['debris_mode'] ?: 'desktop')) ?></span>
                  </td>
                  <td class="num mono">
                    <?= ib_h(ib_format_bytes((int) $r['size_bytes'])) ?><br>
                    <span class="mut"><?= !empty($r['is_gzip']) ? 'gz' : 'raw' ?> &middot; cp:<?= (int) $r['checkpoint_count'] ?></span>
                  </td>
                  <td class="num">
                    <div class="replay-actions">
                      <wa-button
                        size="s"
                        variant="brand"
                        appearance="filled"
                        href="<?= ib_h($rWatchUrl) ?>"
                        target="_blank"
                        rel="noopener"
                        data-replay-watch="<?= ib_h($rId) ?>"
                      >Watch</wa-button>
                      <wa-button
                        size="s"
                        variant="neutral"
                        appearance="outlined"
                        href="<?= ib_h($rDownloadUrl) ?>"
                        data-replay-download="<?= ib_h($rId) ?>"
                      >.ibr2</wa-button>
                      <wa-button
                        size="s"
                        variant="neutral"
                        appearance="plain"
                        data-toggle-detail="<?= ib_h($rDetailRowId) ?>"
                        aria-expanded="false"
                        aria-controls="<?= ib_h($rDetailRowId) ?>"
                      >JSON</wa-button>
                    </div>
                  </td>
                </tr>
                <tr id="<?= ib_h($rDetailRowId) ?>" class="detail-row" hidden>
                  <td colspan="9" class="detail-cell">
                    <div class="detail-panel">
                      <div class="json-actions">
                        <div class="detail-meta">
                          <strong>Replay</strong>
                          <code class="mono"><?= ib_h($rId) ?></code>
                          <wa-copy-button from="<?= ib_h($rJsonPreId) ?>"></wa-copy-button>
                          <?php if (!$rCompat['compatible']): ?>
                            <span class="chip chip-warn"><?= ib_h($rCompat['warning']) ?></span>
                          <?php endif; ?>
                        </div>
                        <form method="post" class="del-form" data-confirm="Delete this player replay (.ibr2)?" data-replay-delete-form="<?= ib_h($rId) ?>">
                          <input type="hidden" name="action" value="delete_replay">
                          <input type="hidden" name="csrf" value="<?= ib_h($csrfToken) ?>">
                          <input type="hidden" name="replay_id" value="<?= ib_h($rId) ?>">
                          <wa-button type="submit" size="s" variant="danger" appearance="outlined">Delete replay</wa-button>
                        </form>
                      </div>
                      <div class="cli-hint">
                        <span class="mut">CLI inspect:</span>
                        <code id="<?= ib_h($rCliId) ?>" class="mono"><?= ib_h($rCliCmd) ?></code>
                        <wa-copy-button from="<?= ib_h($rCliId) ?>"></wa-copy-button>
                      </div>
                      <pre id="<?= ib_h($rJsonPreId) ?>" class="json-pre" data-json-highlight="1"><?= ib_h((string) json_encode($r, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) ?></pre>
                    </div>
                  </td>
                </tr>
                <?php endforeach; ?>
              </tbody>
            </table>
          </div>
          <?php if ($rTotalPages > 1): ?>
          <nav class="pager-bar" aria-label="Replays pagination">
            <div class="pager-info mono">Showing <?= $rFromRow ?>&ndash;<?= $rToRow ?> of <?= $totalReplays ?></div>
            <div class="pager-controls">
              <?php if ($rPage > 1): ?>
                <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($replayPageUrl($rPage - 1)) ?>">&larr; Prev</wa-button>
              <?php else: ?>
                <wa-button size="s" variant="neutral" appearance="outlined" disabled>&larr; Prev</wa-button>
              <?php endif; ?>
              <?php
                $rWinStart = max(1, $rPage - 2);
                $rWinEnd = min($rTotalPages, $rPage + 2);
                if ($rWinStart > 1): ?>
                  <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($replayPageUrl(1)) ?>">1</wa-button>
                  <?php if ($rWinStart > 2): ?><span class="pager-ellipsis">&hellip;</span><?php endif; ?>
                <?php endif;
                for ($rp = $rWinStart; $rp <= $rWinEnd; $rp++): ?>
                  <wa-button size="s" variant="<?= $rp === $rPage ? 'brand' : 'neutral' ?>" appearance="<?= $rp === $rPage ? 'filled' : 'outlined' ?>" href="<?= ib_h($replayPageUrl($rp)) ?>"><?= $rp ?></wa-button>
                <?php endfor;
                if ($rWinEnd < $rTotalPages): ?>
                  <?php if ($rWinEnd < $rTotalPages - 1): ?><span class="pager-ellipsis">&hellip;</span><?php endif; ?>
                  <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($replayPageUrl($rTotalPages)) ?>"><?= $rTotalPages ?></wa-button>
                <?php endif; ?>
              <?php if ($rPage < $rTotalPages): ?>
                <wa-button size="s" variant="neutral" appearance="outlined" href="<?= ib_h($replayPageUrl($rPage + 1)) ?>">Next &rarr;</wa-button>
              <?php else: ?>
                <wa-button size="s" variant="neutral" appearance="outlined" disabled>Next &rarr;</wa-button>
              <?php endif; ?>
            </div>
          </nav>
          <?php endif; ?>
        </div>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="builds">
      <div class="panel-surface">
        <div class="panel-hdr">
          <span class="panel-title">Build &amp; Release Breakdown</span>
          <span class="pager-meta">Click a commit to filter sessions</span>
        </div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Version</th><th>Commit</th><th>Release</th><th class="num">Sess</th>
                <th class="num">Avg FPS</th><th class="num">1% Low</th><th class="num">Errors</th><th class="num">Play min</th>
              </tr>
            </thead>
            <tbody>
              <?php if (!$versionGroups): ?>
                <tr><td colspan="8" class="empty-cell">
                  <wa-callout variant="neutral" size="s">No builds recorded for current filters.</wa-callout>
                </td></tr>
              <?php endif; ?>
              <?php foreach ($versionGroups as $vg):
                $vFps = $vg['fps_n'] > 0 ? $vg['fps_sum'] / $vg['fps_n'] : 0.0;
                $vLow1 = $vg['fps_n'] > 0 ? $vg['low1_sum'] / $vg['fps_n'] : 0.0;
                $vLabel = $vg['version'] === 'dev' ? 'dev' : ('v' . $vg['version']);
              ?>
              <tr>
                <td class="mono"><span class="chip"><?= ib_h($vLabel) ?></span></td>
                <td class="mono">
                  <?php if (!empty($vg['sha'])): ?>
                    <a class="commit-link" href="?<?= ib_h(http_build_query(array_merge($filterParams, ['commit' => $vg['sha'], 'page' => 1]))) ?>"><?= ib_h($vg['sha']) ?></a>
                  <?php else: ?>
                    <span class="mut">—</span>
                  <?php endif; ?>
                </td>
                <td class="mono mut"><?= ib_h($vg['release_id'] ?: '—') ?></td>
                <td class="num mono"><?= (int) $vg['count'] ?></td>
                <td class="num mono"><span class="dot <?= $fpsDotClass($vFps) ?>"></span><?= $vFps > 0 ? number_format($vFps, 1) : '—' ?></td>
                <td class="num mono"><span class="dot <?= $fpsDotClass($vLow1) ?>"></span><?= $vLow1 > 0 ? number_format($vLow1, 1) : '—' ?></td>
                <td class="num mono"><?= (int) $vg['err_count'] > 0 ? '<span class="val-err">' . (int) $vg['err_count'] . '</span>' : '<span class="mut">0</span>' ?></td>
                <td class="num mono"><?= number_format($vg['play_sec'] / 60, 1) ?></td>
              </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
      </div>
    </wa-tab-panel>

    <wa-tab-panel name="hardware">
      <div class="panel-surface">
        <div class="panel-hdr">
          <span class="panel-title">Hardware &amp; GPU Breakdown</span>
          <span class="pager-meta mono"><?= count($hwGroups) ?> profiles</span>
        </div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>GPU Renderer</th><th>Device / OS</th><th>Preset</th><th class="num">Sess</th>
                <th class="num">Avg FPS</th><th class="num">1% Low</th><th class="num">Spikes</th><th class="num">Boot TTI</th>
                <th class="num">Min Res</th><th class="num">Aud Drop</th><th class="num">Play min</th>
              </tr>
            </thead>
            <tbody>
              <?php if (!$hwGroups): ?>
                <tr><td colspan="11" class="empty-cell">
                  <wa-callout variant="neutral" size="s">No hardware profiles for current filters.</wa-callout>
                </td></tr>
              <?php endif; ?>
              <?php foreach ($hwGroups as $g):
                $fps = $g['fps_n'] > 0 ? $g['fps_sum'] / $g['fps_n'] : 0.0;
                $low1 = $g['fps_n'] > 0 ? $g['low1_sum'] / $g['fps_n'] : 0.0;
                $boot = $g['boot_n'] > 0 ? $g['boot_sum'] / $g['boot_n'] : 0.0;
              ?>
              <tr>
                <td><span class="gpu" title="<?= ib_h($g['gpu']) ?>"><?= ib_h($g['gpu']) ?></span></td>
                <td><?= ib_h($g['model']) ?></td>
                <td class="mono"><span class="chip"><?= ib_h($g['preset']) ?></span></td>
                <td class="num mono"><?= (int) $g['count'] ?></td>
                <td class="num mono"><span class="dot <?= $fpsDotClass($fps) ?>"></span><?= $fps > 0 ? number_format($fps, 1) : '—' ?></td>
                <td class="num mono"><span class="dot <?= $fpsDotClass($low1) ?>"></span><?= $low1 > 0 ? number_format($low1, 1) : '—' ?></td>
                <td class="num mono"><?= (int) $g['spikes'] ?></td>
                <td class="num mono"><?= $boot > 0 ? number_format($boot, 0) . ' ms' : '—' ?></td>
                <td class="num mono"><?= (int) $g['res_min'] ?>%</td>
                <td class="num mono"><?= (int) $g['aud_drop'] ?></td>
                <td class="num mono"><?= number_format($g['play_sec'] / 60, 1) ?></td>
              </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
      </div>
    </wa-tab-panel>
  </wa-tab-group>
</div>
</body>
</html>
