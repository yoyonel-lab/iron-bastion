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
$pageUrl = static function (int $targetPage) use ($filterParams): string {
    $p = $filterParams;
    $p['page'] = (string) $targetPage;
    return '?' . http_build_query($p);
};
$daysUrl = static function (int $targetDays) use ($filterParams): string {
    $p = $filterParams;
    $p['days'] = (string) $targetDays;
    $p['page'] = '1';
    return '?' . http_build_query($p);
};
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

  <section class="filter-bar">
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

  <wa-tab-group id="dash-tabs" class="dash-tabs">
    <wa-tab slot="nav" panel="sessions">Sessions <span class="tab-count mono"><?= $totalSessions ?></span></wa-tab>
    <wa-tab slot="nav" panel="replays">Replays <span class="tab-count mono"><?= (int) ($replaySummary['count'] ?? 0) ?></span></wa-tab>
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
                  <?php $sessReplays = $replaysBySession[$s['session_id']] ?? []; ?>
                  <?php if ($sessReplays): ?>
                    <button type="button" class="chip chip-ok replay-chip" data-watch-replay="<?= (int) $sessReplays[count($sessReplays) - 1]['id'] ?>" title="Watch latest replay in dashboard">&#9654; <?= count($sessReplays) ?></button>
                  <?php endif; ?>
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
                    <?php if ($sessReplays): ?>
                      <div class="replay-strip mono">
                        <span class="mut">Recorded runs:</span>
                        <?php foreach ($sessReplays as $rp):
                          $rpSec = number_format(((int) $rp['total_ticks']) / 60, 1);
                          $rpKb = number_format(((int) $rp['size_bytes']) / 1024, 1);
                          $rpCmd = 'task telemetry:replay -- --id ' . (int) $rp['id'];
                        ?>
                          <span class="replay-pill">
                            <strong>#<?= (int) $rp['run_index'] ?></strong>
                            <span><?= ib_h($rp['outcome']) ?> &middot; <?= $rpSec ?>s &middot; <?= $rpKb ?>KB</span>
                            <button type="button" class="chip chip-ok replay-chip" data-watch-replay="<?= (int) $rp['id'] ?>">&#9654; Watch</button>
                            <a class="commit-link" href="?action=download_replay&amp;id=<?= (int) $rp['id'] ?>">Download</a>
                            <wa-copy-button value="<?= ib_h($rpCmd) ?>" title="Copy local replay CLI command"></wa-copy-button>
                          </span>
                        <?php endforeach; ?>
                      </div>
                    <?php endif; ?>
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
      <div class="panel-surface">
        <div class="panel-hdr">
          <span class="panel-title">Recorded Gameplay Replays</span>
          <span class="pager-meta mono"><?= (int) ($replaySummary['count'] ?? 0) ?> runs &middot; <?= number_format(((int) ($replaySummary['total_bytes'] ?? 0)) / 1024, 1) ?> KB stored</span>
        </div>
        <div class="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Time (UTC)</th><th>Session / Run</th><th>Build</th>
                <th class="num">Duration / KF</th><th class="num">Size</th>
                <th>Outcome</th><th class="num">Err</th><th>Local Replay</th>
              </tr>
            </thead>
            <tbody>
              <?php if (!$recentReplays): ?>
                <tr><td colspan="8" class="empty-cell">
                  <wa-callout variant="neutral" size="s">No gameplay replays recorded yet.</wa-callout>
                </td></tr>
              <?php endif; ?>
              <?php foreach ($recentReplays as $rp):
                $rpId = (int) $rp['id'];
                $rpSec = number_format(((int) $rp['total_ticks']) / 60, 1);
                $rpKb = number_format(((int) $rp['size_bytes']) / 1024, 1);
                $rpOut = (string) ($rp['outcome'] ?? 'PARTIAL');
                $rpCls = $rpOut === 'VICTORY' ? 'chip-ok' : ($rpOut === 'GAME_OVER' ? 'chip-warn' : 'chip-mut');
                $rpCmd = 'task telemetry:replay -- --remote --id ' . $rpId;
              ?>
              <tr>
                <td class="mono"><?= ib_h(substr((string) $rp['updated_at'], 5, 11)) ?></td>
                <td class="mono">
                  <a class="commit-link" href="?q=<?= ib_h(urlencode((string) $rp['session_id'])) ?>"><?= ib_h(substr((string) $rp['session_id'], 0, 18)) ?></a>
                  <span class="chip chip-subtle">run #<?= (int) $rp['run_index'] ?></span>
                </td>
                <td class="mono">
                  <?php if (!empty($rp['app_version'])): ?><span class="chip">v<?= ib_h($rp['app_version']) ?></span><?php endif; ?>
                  <?php if (!empty($rp['git_sha'])): ?> <span class="mut"><?= ib_h($rp['git_sha']) ?></span><?php endif; ?>
                </td>
                <td class="num mono"><?= $rpSec ?>s <span class="mut">(<?= (int) $rp['keyframes'] ?> kf)</span></td>
                <td class="num mono"><?= $rpKb ?> KB</td>
                <td><span class="chip <?= $rpCls ?>"><?= ib_h($rpOut) ?></span></td>
                <td class="num mono"><?= !empty($rp['has_error']) ? '<span class="val-err">ERR</span>' : '<span class="mut">0</span>' ?></td>
                <td class="mono">
                  <wa-button size="s" variant="brand" appearance="outlined" data-watch-replay="<?= $rpId ?>">&#9654; Watch</wa-button>
                  <wa-button size="s" variant="neutral" appearance="outlined" href="?action=download_replay&amp;id=<?= $rpId ?>">Download</wa-button>
                  <wa-copy-button value="<?= ib_h($rpCmd) ?>" title="Copy: <?= ib_h($rpCmd) ?>"></wa-copy-button>
                </td>
              </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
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

<div id="replay-modal" class="replay-modal" hidden role="dialog" aria-modal="true" aria-label="Embedded Replay Player">
  <div id="replay-modal-card" class="replay-modal-card">
    <div class="replay-modal-hdr">
      <div class="detail-meta">
        <strong>Replay Player</strong>
        <span id="replay-modal-meta" class="mut mono">Loading…</span>
      </div>
      <div class="replay-modal-controls">
        <wa-button size="s" variant="danger" appearance="outlined" id="replay-btn-close">Close</wa-button>
      </div>
    </div>
    <div class="replay-frame-wrap">
      <iframe id="replay-iframe" class="replay-iframe" title="Iron Bastion Replay"></iframe>
    </div>
    <div class="replay-vlc-bar">
      <div class="replay-timeline-row">
        <span id="replay-time-cur" class="replay-time mono">00:00</span>
        <div class="replay-scrub-wrap">
          <div id="replay-scrub-markers" class="replay-scrub-markers" aria-hidden="true"></div>
          <input id="replay-scrubber" class="replay-scrubber" type="range" min="0" max="1" value="0" step="1" aria-label="Replay timeline">
        </div>
        <button id="replay-time-total" type="button" class="replay-time replay-time-btn mono" title="Click to toggle remaining time">00:00</button>
      </div>
      <div class="replay-transport-row">
        <div class="replay-transport-group">
          <button type="button" id="replay-btn-pause" class="vlc-btn vlc-btn-primary" title="Play / Pause (Space)" aria-label="Play or Pause">&#9208;</button>
          <button type="button" id="replay-btn-back" class="vlc-btn" title="Back 5s (Left Arrow)" aria-label="Rewind 5 seconds">&#9198;</button>
          <button type="button" id="replay-btn-stop" class="vlc-btn" title="Stop &amp; reset to 00:00" aria-label="Stop">&#9209;</button>
          <button type="button" id="replay-btn-fwd" class="vlc-btn" title="Forward 5s (Right Arrow)" aria-label="Forward 5 seconds">&#9197;</button>
          <button type="button" id="replay-btn-loop" class="vlc-btn" title="Toggle Loop (L)" aria-label="Toggle Loop" aria-pressed="false">&#128257;</button>
          <button type="button" id="replay-btn-fs" class="vlc-btn" title="Fullscreen (F)" aria-label="Toggle Fullscreen">&#9974;</button>
        </div>
        <div class="replay-transport-group">
          <button type="button" class="vlc-btn vlc-spd" data-rp-speed="0.25">0.25&times;</button>
          <button type="button" class="vlc-btn vlc-spd" data-rp-speed="0.5">0.5&times;</button>
          <button type="button" class="vlc-btn vlc-spd is-active" data-rp-speed="1">1&times;</button>
          <button type="button" class="vlc-btn vlc-spd" data-rp-speed="2">2&times;</button>
        </div>
        <div class="replay-vol-group">
          <button type="button" id="replay-btn-mute" class="vlc-btn" title="Mute / Unmute (M)" aria-label="Toggle Mute">&#128266;</button>
          <input id="replay-vol" class="replay-vol-slider" type="range" min="0" max="100" value="50" step="1" aria-label="Volume">
          <span id="replay-vol-pct" class="replay-vol-pct mono">50%</span>
        </div>
      </div>
    </div>
    <div id="replay-markers-bar" class="replay-markers-bar mono"></div>
  </div>
</div>
</body>
</html>
