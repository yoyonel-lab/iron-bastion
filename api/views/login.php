<?php
/**
 * Pure HTML login template powered by self-hosted Web Awesome 3.15 (zero inline CSS/JS).
 * Expected variables: string $loginError
 */
?>
<!doctype html>
<html lang="en" class="wa-dark wa-theme-default">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Iron Bastion — Telemetry Login</title>
  <link rel="stylesheet" href="../vendor/webawesome/styles/webawesome.css">
  <link rel="stylesheet" href="assets/dashboard.css">
  <script type="module" src="assets/dashboard.js"></script>
</head>
<body class="login-page">
  <wa-card class="login-card">
    <h1 slot="header" class="login-title">IRON BASTION // TELEMETRY</h1>
    <p class="login-sub">Private performance &amp; session dashboard.</p>
    <form class="login-form" method="post">
      <?php if ($loginError !== ''): ?>
        <wa-callout variant="danger" size="small"><?= ib_h($loginError) ?></wa-callout>
      <?php endif; ?>
      <input type="hidden" name="action" value="login">
      <wa-input
        name="token"
        type="password"
        label="Access Token"
        autocomplete="current-password"
        password-toggle
        required
        autofocus
      ></wa-input>
      <wa-button type="submit" variant="brand" appearance="accent">Unlock Dashboard</wa-button>
    </form>
  </wa-card>
</body>
</html>
