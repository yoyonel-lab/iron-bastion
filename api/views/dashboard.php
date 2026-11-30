<?php
/**
 * Pure HTML dashboard template powered by self-hosted Web Awesome 3.15 (zero SQL, zero inline CSS/JS; strict CSP).
 * Expected variables: $kpis, $hwGroups, $sessions, $allRefs, $days, $deviceFilter, $refFilter, $qsBase, $csrfToken
 */
?>
<!doctype html>
<html lang="en" class="wa-dark wa-theme-default">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Iron Bastion — Telemetry Dashboard</title>
  <link rel="stylesheet" href="../vendor/webawesome/styles/webawesome.css">
  <link rel="stylesheet" href="assets/dashboard.css">
  <script type="module" src="assets/dashboard.js"></script>
</head>
<body>
<div class="wrap">
  <header class="dash-header">
    <h1 class="dash-title">IRON BASTION // TELEMETRY DASHBOARD</h1>
    <form class="controls" method="get">
      <wa-select class="filter-select" name="days" size="small" value="<?= (int) $days ?>" data-auto-submit="1" aria-label="Time window">
        <?php foreach ([1 => '24h', 7 => '7 days', 30 => '30 days', 0 => 'All time'] as $dVal => $dLbl): ?>
          <wa-option value="<?= $dVal ?>" <?= $days === $dVal ? 'selected' : '' ?>><?= ib_h($dLbl) ?></wa-option>
        <?php endforeach; ?>
      </wa-select>
      <wa-select class="filter-select" name="device" size="small" value="<?= ib_h($deviceFilter) ?>" data-auto-submit="1" aria-label="Device filter">
        <?php foreach (['all' => 'All devices', 'mobile' => 'Mobile', 'tablet' => 'Tablet', 'desktop' => 'Desktop'] as $k => $lbl): ?>
          <wa-option value="<?= ib_h($k) ?>" <?= $deviceFilter === $k ? 'selected' : '' ?>><?= ib_h($lbl) ?></wa-option>
        <?php endforeach; ?>
      </wa-select>
      <wa-select class="filter-select" name="ref" size="small" value="<?= ib_h($refFilter) ?>" data-auto-submit="1" aria-label="Cohort ref filter">
        <wa-option value="" <?= $refFilter === '' ? 'selected' : '' ?>>All refs</wa-option>
        <?php foreach ($allRefs as $r): ?>
          <wa-option value="<?= ib_h($r) ?>" <?= $refFilter === $r ? 'selected' : '' ?>>?ref=<?= ib_h($r) ?></wa-option>
        <?php endforeach; ?>
      </wa-select>
      <wa-select class="filter-select" name="ver" size="small" value="<?= ib_h($versionFilter) ?>" data-auto-submit="1" aria-label="Game version filter">
        <wa-option value="" <?= $versionFilter === '' ? 'selected' : '' ?>>All versions</wa-option>
        <?php foreach ($allVersions as $v): ?>
          <wa-option value="<?= ib_h($v) ?>" <?= $versionFilter === $v ? 'selected' : '' ?>>v<?= ib_h($v) ?></wa-option>
        <?php endforeach; ?>
      </wa-select>
      <wa-button size="small" variant="neutral" appearance="outlined" href="?<?= ib_h($qsBase) ?>&amp;format=csv">Export CSV</wa-button>
      <wa-button size="small" variant="neutral" appearance="outlined" href="?<?= ib_h($qsBase) ?>&amp;format=json">Export JSON</wa-button>
    </form>
    <form method="post" class="logout-form">
      <input type="hidden" name="action" value="logout">
      <wa-button type="submit" size="small" variant="neutral" appearance="outlined">Lock</wa-button>
    </form>
  </header>

  <div class="kpis">
    <wa-card class="kpi-card">
      <div class="kpi-lbl">Sessions</div>
      <div class="kpi-val"><?= (int) $kpis['totalSessions'] ?></div>
      <div class="kpi-sub"><?= (int) $kpis['playSessions'] ?> played &middot; <?= (int) $kpis['mobileCount'] ?> mob / <?= (int) $kpis['desktopCount'] ?> desk</div>
    </wa-card>
    <wa-card class="kpi-card">
      <div class="kpi-lbl">Median FPS</div>
      <div class="kpi-val"><?= $kpis['medFps'] > 0 ? number_format($kpis['medFps'], 1) : '--' ?></div>
      <div class="kpi-sub">1% Low med: <?= $kpis['medLow1'] > 0 ? number_format($kpis['medLow1'], 1) : '--' ?></div>
    </wa-card>
    <wa-card class="kpi-card">
      <div class="kpi-lbl">Median Boot TTI</div>
      <div class="kpi-val"><?= $kpis['medBoot'] > 0 ? number_format($kpis['medBoot'], 0) . ' ms' : '--' ?></div>
      <div class="kpi-sub">menuRevealedMs</div>
    </wa-card>
    <wa-card class="kpi-card">
      <div class="kpi-lbl">Active Playtime</div>
      <div class="kpi-val"><?= number_format($kpis['totalPlaySec'] / 60, 1) ?> min</div>
      <div class="kpi-sub"><?= number_format($kpis['totalPlaySec'], 0) ?> s total</div>
    </wa-card>
    <wa-card class="kpi-card">
      <div class="kpi-lbl">Error Sessions</div>
      <div class="kpi-val"><?= (int) $kpis['errSessions'] ?></div>
      <div class="kpi-sub">JS or WebGL context lost</div>
    </wa-card>
  </div>

  <?php if (!empty($versionGroups)): ?>
  <wa-card class="section-card">
    <div slot="header">Build &amp; Release Breakdown (<?= count($versionGroups) ?>)</div>
    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Version</th><th>Commit</th><th>Release</th><th>Sess</th>
            <th>Avg FPS</th><th>1% Low</th><th>Err Sess</th><th>Play min</th>
          </tr>
        </thead>
        <tbody>
          <?php foreach ($versionGroups as $vg):
            $vFps = $vg['fps_n'] > 0 ? $vg['fps_sum'] / $vg['fps_n'] : 0.0;
            $vLow1 = $vg['fps_n'] > 0 ? $vg['low1_sum'] / $vg['fps_n'] : 0.0;
            $vLabel = $vg['version'] === 'dev' ? 'dev' : ('v' . $vg['version']);
          ?>
          <tr>
            <td><wa-badge variant="brand" appearance="filled" pill><?= ib_h($vLabel) ?></wa-badge></td>
            <td><code><?= ib_h($vg['sha'] ?: '—') ?></code></td>
            <td><span class="mut"><?= ib_h($vg['release_id'] ?: '—') ?></span></td>
            <td><?= (int) $vg['count'] ?></td>
            <td><wa-badge variant="<?= $vFps > 0 ? ib_fps_variant($vFps) : 'neutral' ?>" appearance="filled" pill><?= $vFps > 0 ? number_format($vFps, 1) : '--' ?></wa-badge></td>
            <td><wa-badge variant="<?= $vLow1 > 0 ? ib_fps_variant($vLow1) : 'neutral' ?>" appearance="filled" pill><?= $vLow1 > 0 ? number_format($vLow1, 1) : '--' ?></wa-badge></td>
            <td><?= (int) $vg['err_count'] > 0 ? '<wa-badge variant="danger" appearance="filled" pill>' . (int) $vg['err_count'] . '</wa-badge>' : '<span class="mut">0</span>' ?></td>
            <td><?= number_format($vg['play_sec'] / 60, 1) ?></td>
          </tr>
          <?php endforeach; ?>
        </tbody>
      </table>
    </div>
  </wa-card>
  <?php endif; ?>

  <wa-card class="section-card">
    <div slot="header">Hardware &amp; GPU Breakdown (<?= count($hwGroups) ?>)</div>
    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>GPU Renderer</th><th>Device / OS</th><th>Preset</th><th>Sess</th>
            <th>Avg FPS</th><th>1% Low</th><th>Spikes &ge;50ms</th><th>Boot TTI</th>
            <th>Min Res%</th><th>Aud Drop</th><th>Play min</th>
          </tr>
        </thead>
        <tbody>
          <?php if (!$hwGroups): ?>
            <tr><td colspan="11" class="empty-cell">
              <wa-callout variant="brand" size="small">No sessions yet. Share <code>?ref=name</code> to tag testers.</wa-callout>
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
            <td><wa-badge variant="neutral" appearance="filled" pill><?= ib_h($g['preset']) ?></wa-badge></td>
            <td><?= (int) $g['count'] ?></td>
            <td><wa-badge variant="<?= $fps > 0 ? ib_fps_variant($fps) : 'neutral' ?>" appearance="filled" pill><?= $fps > 0 ? number_format($fps, 1) : '--' ?></wa-badge></td>
            <td><wa-badge variant="<?= $low1 > 0 ? ib_fps_variant($low1) : 'neutral' ?>" appearance="filled" pill><?= $low1 > 0 ? number_format($low1, 1) : '--' ?></wa-badge></td>
            <td><?= (int) $g['spikes'] ?></td>
            <td><?= $boot > 0 ? number_format($boot, 0) . ' ms' : '--' ?></td>
            <td><?= (int) $g['res_min'] ?>%</td>
            <td><?= (int) $g['aud_drop'] ?></td>
            <td><?= number_format($g['play_sec'] / 60, 1) ?></td>
          </tr>
          <?php endforeach; ?>
        </tbody>
      </table>
    </div>
  </wa-card>

  <wa-card class="section-card">
    <div slot="header">Recent Sessions (<?= count($sessions) ?>)</div>
    <div class="table-scroll">
      <table>
        <thead>
          <tr>
            <th>UTC Time</th><th>Build</th><th>Ref</th><th>Device &amp; GPU</th><th>Preset / FBO</th>
            <th>FPS / 1% Low / Hist</th><th>Boot</th><th>Play / Sector / Score</th>
            <th>Outcome / Inp</th><th>Err</th><th>Details</th>
          </tr>
        </thead>
        <tbody>
          <?php foreach ($sessions as $idx => $s):
            $fps = (float) ($s['fps_avg'] ?? 0);
            $low1 = (float) ($s['fps_low1'] ?? 0);
            $buckets = json_decode((string) ($s['buckets_json'] ?? '[]'), true);
            if (!is_array($buckets)) $buckets = [];
            $bMax = max(1, ...(array_map('intval', $buckets) ?: [1]));
            $browserTag = trim(((string) $s['browser']) . ' ' . ((string) ($s['browser_version'] ?? '')));
            $osTag = trim(((string) $s['platform']) . ' ' . ((string) ($s['platform_version'] ?? '')) . ' ' . ((string) ($s['cpu_arch'] ?? '')));
            $deviceLabel = ($s['device_model'] !== '' ? ($s['device_model'] . ' · ' . $browserTag) : trim($osTag . ' · ' . $browserTag)) . ' (' . $s['device_type'] . ')';
            $envBits = [];
            if (!empty($s['net_type'])) $envBits[] = (string) $s['net_type'] . ($s['net_rtt_ms'] !== null ? (' ' . (int) $s['net_rtt_ms'] . 'ms') : '');
            if (isset($s['battery_pct']) && $s['battery_pct'] !== null) $envBits[] = 'bat ' . (int) $s['battery_pct'] . '%' . (!empty($s['battery_charging']) ? '+' : '');
            if (isset($s['js_heap_mb']) && $s['js_heap_mb'] !== null) $envBits[] = 'heap ' . number_format((float) $s['js_heap_mb'], 0) . 'MB';
            if (!empty($s['gl_aniso_max'])) $envBits[] = 'AF' . (int) $s['gl_aniso_max'] . 'x';
            $envLine = implode(' · ', $envBits);
            $errCount = (int) $s['js_errors'] + (int) $s['webgl_context_lost'];
            $outcome = (string) ($s['last_outcome'] ?? 'ATTRACT_ONLY');
            $outcomeVar = $outcome === 'VICTORY' ? 'success' : ($outcome === 'GAME_OVER' ? 'warning' : 'neutral');
            $preId = 'sess-json-' . (int) $idx;
            $detailRowId = 'sess-detail-' . (int) $idx;
            $histRowId = 'sess-hist-' . (int) $idx;
            $histBtnId = 'hist-btn-' . (int) $idx;
          ?>
          <tr>
            <td><?= ib_h(substr((string) $s['last_seen_at'], 0, 16)) ?><br><span class="mut"><?= (int) $s['beacons'] ?>b &middot; <?= ib_h($s['last_reason']) ?></span></td>
            <td>
              <?php if (!empty($s['app_version'])): ?>
                <wa-badge variant="neutral" appearance="filled" pill>v<?= ib_h($s['app_version']) ?></wa-badge>
                <?php if (!empty($s['git_sha'])): ?><br><span class="mut"><?= ib_h($s['git_sha']) ?></span><?php endif; ?>
              <?php else: ?>
                <span class="mut">&mdash;</span>
              <?php endif; ?>
            </td>
            <td><?= $s['ref'] !== '' ? '<wa-badge variant="brand" appearance="filled" pill>' . ib_h($s['ref']) . '</wa-badge>' : '<span class="mut">&mdash;</span>' ?></td>
            <td>
              <?= ib_h($deviceLabel) ?>
              <?php if (!empty($s['gpu_profile_id'])): ?>
                <wa-badge variant="brand" appearance="outlined" pill><?= ib_h($s['gpu_profile_id']) ?></wa-badge>
              <?php endif; ?>
              <br>
              <span class="gpu mut" title="<?= ib_h($s['gpu_renderer']) ?>"><?= ib_h($s['gpu_renderer'] ?: 'N/A') ?></span>
              <?php if ($envLine !== ''): ?><br><span class="mut"><?= ib_h($envLine) ?></span><?php endif; ?>
            </td>
            <td>
              <wa-badge variant="neutral" appearance="filled" pill><?= ib_h($s['preset_current']) ?></wa-badge>
              <span><?= (int) $s['res_scale_min'] ?>%</span><br>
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
            <td>
              <div class="perf-row">
                <wa-badge variant="<?= $fps > 0 ? ib_fps_variant($fps) : 'neutral' ?>" appearance="filled" pill><?= number_format($fps, 1) ?></wa-badge>
                <wa-badge variant="<?= $low1 > 0 ? ib_fps_variant($low1) : 'neutral' ?>" appearance="filled" pill>1% <?= number_format($low1, 1) ?></wa-badge>
                <button
                  type="button"
                  id="<?= ib_h($histBtnId) ?>"
                  class="hist-btn"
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
                <wa-tooltip for="<?= ib_h($histBtnId) ?>">Frame-time histogram (12 buckets) &mdash; click to expand</wa-tooltip>
              </div>
              <br><span class="mut"><?= ib_h($s['perf_scope']) ?> &middot; <?= (int) $s['frames'] ?>f &middot; spk50:<?= (int) $s['spikes_50ms'] ?> &middot; sim:<?= number_format((float) $s['cpu_sim_avg_ms'], 2) ?>ms</span>
            </td>
            <td><?= $s['boot_menu_ms'] !== null ? number_format((float) $s['boot_menu_ms'], 0) . 'ms' : '--' ?><br><span class="mut">w2:<?= $s['boot_wave2_ms'] !== null ? number_format((float) $s['boot_wave2_ms'], 0) . 'ms' : '--' ?></span></td>
            <td><?= number_format((float) $s['playing_sec'], 0) ?>s (<?= (int) $s['runs_started'] ?>r)<br><span class="mut">S<?= (int) $s['max_level'] ?>P<?= (int) $s['max_phase'] ?> &middot; <?= number_format((int) $s['best_score']) ?> pts</span></td>
            <td>
              <wa-badge variant="<?= $outcomeVar ?>" appearance="filled" pill><?= ib_h($outcome) ?></wa-badge><br>
              <span class="mut"><?= ib_h($s['inputs_csv'] ?: '—') ?></span>
            </td>
            <td><?= $errCount > 0 ? '<wa-badge variant="danger" appearance="filled" pill>' . $errCount . '</wa-badge>' : '<span class="mut">0</span>' ?></td>
            <td>
              <wa-button
                size="small"
                variant="neutral"
                appearance="outlined"
                data-toggle-detail="<?= ib_h($detailRowId) ?>"
                aria-expanded="false"
                aria-controls="<?= ib_h($detailRowId) ?>"
              >JSON</wa-button>
            </td>
          </tr>
          <tr id="<?= ib_h($histRowId) ?>" class="detail-row" hidden>
            <td colspan="11" class="detail-cell">
              <div class="detail-panel">
                <div class="json-actions">
                  <div class="detail-meta">
                    <strong>Frame-Time Histogram</strong>
                    <span>12 buckets &middot; <?= (int) $s['frames'] ?> frames (<?= ib_h($s['perf_scope']) ?>)</span>
                  </div>
                  <div class="hist-controls">
                    <wa-button size="small" variant="brand" appearance="outlined" data-hist-scale="linear" data-hist-target="<?= ib_h($histRowId) ?>">Linear</wa-button>
                    <wa-button size="small" variant="neutral" appearance="outlined" data-hist-scale="log" data-hist-target="<?= ib_h($histRowId) ?>">Log</wa-button>
                  </div>
                </div>
                <div class="hist-stats">
                  <span><strong>FPS</strong> <?= number_format($fps, 1) ?> avg / <?= number_format((float) ($s['fps_median'] ?? 0), 1) ?> med / <?= number_format($low1, 1) ?> 1% / <?= number_format((float) ($s['fps_low01'] ?? 0), 1) ?> 0.1%</span>
                  <span><strong>dt</strong> <?= number_format((float) ($s['avg_dt_ms'] ?? 0), 2) ?>ms avg / <?= number_format((float) ($s['max_dt_ms'] ?? 0), 1) ?>ms max</span>
                  <span><strong>Spikes</strong> &ge;50ms: <?= (int) $s['spikes_50ms'] ?> / &ge;100ms: <?= (int) ($s['spikes_100ms'] ?? 0) ?></span>
                  <span><strong>CPU</strong> sim <?= number_format((float) $s['cpu_sim_avg_ms'], 2) ?>ms (max <?= number_format((float) ($s['cpu_sim_max_ms'] ?? 0), 1) ?>) &middot; prep <?= number_format((float) ($s['cpu_prep_avg_ms'] ?? 0), 2) ?>ms &middot; sub <?= number_format((float) ($s['cpu_sub_avg_ms'] ?? 0), 2) ?>ms</span>
                  <span><strong>Render</strong> <?= number_format((float) ($s['draw_calls_avg'] ?? 0), 1) ?> DC &middot; <?= number_format((int) ($s['triangles_avg'] ?? 0)) ?> tris</span>
                  <span><strong>Boot</strong> gfx <?= $s['boot_gfx_ms'] !== null ? number_format((float) $s['boot_gfx_ms'], 0) . 'ms' : '--' ?> &middot; world <?= $s['boot_world_ms'] !== null ? number_format((float) $s['boot_world_ms'], 0) . 'ms' : '--' ?> &middot; TTI <?= $s['boot_menu_ms'] !== null ? number_format((float) $s['boot_menu_ms'], 0) . 'ms' : '--' ?> &middot; w2 <?= $s['boot_wave2_ms'] !== null ? number_format((float) $s['boot_wave2_ms'], 0) . 'ms' : '--' ?></span>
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
            <td colspan="11" class="detail-cell">
              <div class="detail-panel">
                <div class="json-actions">
                  <div class="detail-meta">
                    <strong>Session</strong>
                    <code><?= ib_h($s['session_id']) ?></code>
                    <wa-copy-button from="<?= ib_h($preId) ?>"></wa-copy-button>
                  </div>
                  <form method="post" class="del-form" data-confirm="Delete this telemetry session?">
                    <input type="hidden" name="action" value="delete">
                    <input type="hidden" name="csrf" value="<?= ib_h($csrfToken) ?>">
                    <input type="hidden" name="session_id" value="<?= ib_h($s['session_id']) ?>">
                    <wa-button type="submit" size="small" variant="danger" appearance="outlined">Delete session</wa-button>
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
  </wa-card>
</div>
</body>
</html>
