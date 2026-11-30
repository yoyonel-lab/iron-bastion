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
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='6' fill='%23111114'/%3E%3Cpath d='M16 5l9 19-9-4-9 4z' fill='%23e4e4e7'/%3E%3C/svg%3E">
  <link rel="stylesheet" href="../vendor/webawesome/styles/webawesome.css">
  <link rel="stylesheet" href="assets/dashboard.css">
  <script type="module" src="assets/dashboard.js"></script>
</head>
<body class="login-page">
  <wa-card class="login-card">
    <h1 slot="header" class="login-title">Iron Bastion &middot; Telemetry</h1>
    <p class="login-sub">Private performance &amp; session dashboard.</p>
    <form class="login-form" method="post">
      <?php if ($loginError !== ''): ?>
        <wa-callout variant="danger" size="s"><?= ib_h($loginError) ?></wa-callout>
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
