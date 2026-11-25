<?php
/**
 * Pure HTML login template for telemetry dashboard (zero inline CSS/JS).
 * Expected variables: string $loginError
 */
?>
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Iron Bastion — Telemetry Login</title>
  <link rel="stylesheet" href="assets/dashboard.css">
</head>
<body class="login-page">
  <form class="login-box" method="post">
    <h1>IRON BASTION // TELEMETRY</h1>
    <p>Private performance &amp; session dashboard.</p>
    <?php if ($loginError !== ''): ?>
      <div class="login-err"><?= ib_h($loginError) ?></div>
    <?php endif; ?>
    <input type="hidden" name="action" value="login">
    <input type="password" name="token" autocomplete="current-password" required autofocus>
    <button type="submit">Unlock Dashboard</button>
  </form>
</body>
</html>
