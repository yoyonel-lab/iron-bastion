<?php
/**
 * Pure HTML dashboard template (zero SQL, zero inline CSS/JS; strict CSP compatible).
 * Expected variables: $kpis, $hwGroups, $sessions, $allRefs, $days, $deviceFilter, $refFilter, $qsBase, $csrfToken
 */
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Iron Bastion — Telemetry Dashboard</title>
  <link rel="stylesheet" href="assets/dashboard.css">
</head>
<body>
<div class="wrap">
  <header>
    <h1>IRON BASTION // TELEMETRY DASHBOARD</h1>
    <form class="controls" method="get">
      <select name="days" data-auto-submit="1">
        <?php foreach ([1 => '24h', 7 => '7 days', 30 => '30 days', 0 => 'All time'] as $dVal => $dLbl): ?>
          <option value="<?= $dVal ?>" <?= $days === $dVal ? 'selected' : '' ?>><?= ib_h($dLbl) ?></option>
        <?php endforeach; ?>
      </select>
      <select name="device" data-auto-submit="1">
        <?php foreach (['all' => 'All devices', 'mobile' => 'Mobile', 'tablet' => 'Tablet', 'desktop' => 'Desktop'] as $k => $lbl): ?>
          <option value="<?= ib_h($k) ?>" <?= $deviceFilter === $k ? 'selected' : '' ?>><?= ib_h($lbl) ?></option>
        <?php endforeach; ?>
      </select>
      <select name="ref" data-auto-submit="1">
        <option value="">All refs</option>
        <?php foreach ($allRefs as $r): ?>
          <option value="<?= ib_h($r) ?>" <?= $refFilter === $r ? 'selected' : '' ?>>?ref=<?= ib_h($r) ?></option>
        <?php endforeach; ?>
      </select>
      <a class="btn" href="?<?= ib_h($qsBase) ?>&amp;format=csv">Export CSV</a>
      <a class="btn" href="?<?= ib_h($qsBase) ?>&amp;format=json">Export JSON</a>
    </form>
    <form method="post" class="logout-form">
      <input type="hidden" name="action" value="logout">
      <button type="submit">Lock</button>
    </form>
  </header>

  <div class="kpis">
    <div class="kpi">
      <div class="lbl">Sessions</div>
      <div class="val"><?= (int) $kpis['totalSessions'] ?></div>
      <div class="sub"><?= (int) $kpis['playSessions'] ?> played &middot; <?= (int) $kpis['mobileCount'] ?> mob / <?= (int) $kpis['desktopCount'] ?> desk</div>
    </div>
    <div class="kpi">
      <div class="lbl">Median FPS</div>
      <div class="val"><?= $kpis['medFps'] > 0 ? number_format($kpis['medFps'], 1) : '--' ?></div>
      <div class="sub">1% Low med: <?= $kpis['medLow1'] > 0 ? number_format($kpis['medLow1'], 1) : '--' ?></div>
    </div>
    <div class="kpi">
      <div class="lbl">Median Boot TTI</div>
      <div class="val"><?= $kpis['medBoot'] > 0 ? number_format($kpis['medBoot'], 0) . ' ms' : '--' ?></div>
      <div class="sub">menuRevealedMs</div>
    </div>
    <div class="kpi">
      <div class="lbl">Active Playtime</div>
      <div class="val"><?= number_format($kpis['totalPlaySec'] / 60, 1) ?> min</div>
      <div class="sub"><?= number_format($kpis['totalPlaySec'], 0) ?> s total</div>
    </div>
    <div class="kpi">
      <div class="lbl">Error Sessions</div>
      <div class="val"><?= (int) $kpis['errSessions'] ?></div>
      <div class="sub">JS or WebGL context lost</div>
    </div>
  </div>

  <section>
    <h2>Hardware &amp; GPU Breakdown (<?= count($hwGroups) ?>)</h2>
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
          <tr><td colspan="11" class="mut">No sessions yet. Share <code>?ref=name</code> to tag testers.</td></tr>
        <?php endif; ?>
        <?php foreach ($hwGroups as $g):
          $fps = $g['fps_n'] > 0 ? $g['fps_sum'] / $g['fps_n'] : 0.0;
          $low1 = $g['fps_n'] > 0 ? $g['low1_sum'] / $g['fps_n'] : 0.0;
          $boot = $g['boot_n'] > 0 ? $g['boot_sum'] / $g['boot_n'] : 0.0;
        ?>
        <tr>
          <td><span class="gpu" title="<?= ib_h($g['gpu']) ?>"><?= ib_h($g['gpu']) ?></span></td>
          <td><?= ib_h($g['model']) ?></td>
          <td><span class="pill"><?= ib_h($g['preset']) ?></span></td>
          <td><?= (int) $g['count'] ?></td>
          <td><span class="pill <?= $fps > 0 ? ib_fps_cls($fps) : '' ?>"><?= $fps > 0 ? number_format($fps, 1) : '--' ?></span></td>
          <td><span class="pill <?= $low1 > 0 ? ib_fps_cls($low1) : '' ?>"><?= $low1 > 0 ? number_format($low1, 1) : '--' ?></span></td>
          <td><?= (int) $g['spikes'] ?></td>
          <td><?= $boot > 0 ? number_format($boot, 0) . ' ms' : '--' ?></td>
          <td><?= (int) $g['res_min'] ?>%</td>
          <td><?= (int) $g['aud_drop'] ?></td>
          <td><?= number_format($g['play_sec'] / 60, 1) ?></td>
        </tr>
        <?php endforeach; ?>
      </tbody>
    </table>
  </section>

  <section>
    <h2>Recent Sessions (<?= count($sessions) ?>)</h2>
    <table>
      <thead>
        <tr>
          <th>UTC Time</th><th>Ref</th><th>Device &amp; GPU</th><th>Preset / FBO</th>
          <th>FPS / 1% Low / Hist</th><th>Boot</th><th>Play / Sector / Score</th>
          <th>Outcome / Inp</th><th>Err</th><th>Details</th>
        </tr>
      </thead>
      <tbody>
        <?php foreach ($sessions as $s):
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
        ?>
        <tr>
          <td><?= ib_h(substr((string) $s['last_seen_at'], 0, 16)) ?><br><span class="mut"><?= (int) $s['beacons'] ?>b &middot; <?= ib_h($s['last_reason']) ?></span></td>
          <td><?= $s['ref'] !== '' ? '<span class="pill ref">' . ib_h($s['ref']) . '</span>' : '<span class="mut">&mdash;</span>' ?></td>
          <td>
            <?= ib_h($deviceLabel) ?><br>
            <span class="gpu mut" title="<?= ib_h($s['gpu_renderer']) ?>"><?= ib_h($s['gpu_renderer'] ?: 'N/A') ?></span>
            <?php if ($envLine !== ''): ?><br><span class="mut"><?= ib_h($envLine) ?></span><?php endif; ?>
          </td>
          <td><span class="pill"><?= ib_h($s['preset_current']) ?></span> <?= (int) $s['res_scale_min'] ?>%<br><span class="mut"><?= (int) $s['fbo_w'] ?>&times;<?= (int) $s['fbo_h'] ?> @<?= ib_h($s['dpr']) ?>x</span></td>
          <td>
            <span class="pill <?= $fps > 0 ? ib_fps_cls($fps) : '' ?>"><?= number_format($fps, 1) ?></span>
            <span class="pill <?= $low1 > 0 ? ib_fps_cls($low1) : '' ?>">1% <?= number_format($low1, 1) ?></span>
            <span class="hist" title="Frame-time histogram (12 buckets, red >=50ms)">
              <?php for ($i = 0; $i < 12; $i++): $h = max(1, min(17, (int) round(((int) ($buckets[$i] ?? 0) / $bMax) * 16) + 1)); ?>
                <span class="bar <?= $i >= 8 ? 'slow ' : '' ?>h-<?= $h ?>"></span>
              <?php endfor; ?>
            </span>
            <br><span class="mut"><?= ib_h($s['perf_scope']) ?> &middot; <?= (int) $s['frames'] ?>f &middot; spk50:<?= (int) $s['spikes_50ms'] ?> &middot; sim:<?= number_format((float) $s['cpu_sim_avg_ms'], 2) ?>ms</span>
          </td>
          <td><?= $s['boot_menu_ms'] !== null ? number_format((float) $s['boot_menu_ms'], 0) . 'ms' : '--' ?><br><span class="mut">w2:<?= $s['boot_wave2_ms'] !== null ? number_format((float) $s['boot_wave2_ms'], 0) . 'ms' : '--' ?></span></td>
          <td><?= number_format((float) $s['playing_sec'], 0) ?>s (<?= (int) $s['runs_started'] ?>r)<br><span class="mut">S<?= (int) $s['max_level'] ?>P<?= (int) $s['max_phase'] ?> &middot; <?= number_format((int) $s['best_score']) ?> pts</span></td>
          <td><span class="pill"><?= ib_h($s['last_outcome']) ?></span><br><span class="mut"><?= ib_h($s['inputs_csv'] ?: '—') ?></span></td>
          <td><?= $errCount > 0 ? '<span class="pill bad">' . $errCount . '</span>' : '<span class="mut">0</span>' ?></td>
          <td>
            <details>
              <summary>JSON</summary>
              <pre><?= ib_h((string) json_encode($s, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)) ?></pre>
              <form method="post" class="del-form" data-confirm="Delete this telemetry session?">
                <input type="hidden" name="action" value="delete">
                <input type="hidden" name="csrf" value="<?= ib_h($csrfToken) ?>">
                <input type="hidden" name="session_id" value="<?= ib_h($s['session_id']) ?>">
                <button class="del-btn" type="submit">Delete session</button>
              </form>
            </details>
          </td>
        </tr>
        <?php endforeach; ?>
      </tbody>
    </table>
  </section>
</div>
<script src="assets/dashboard.js" defer></script>
</body>
</html>
