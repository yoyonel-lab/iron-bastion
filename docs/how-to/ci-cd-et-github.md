# Comment connecter GitHub Actions (CI/CD automatique o2switch)

Ce guide explique comment configurer le dépôt GitHub distant et activer le pipeline [.github/workflows/ci.yml](../../.github/workflows/ci.yml) pour exécuter automatiquement la QA, la sécurité, VitePress et le déploiement atomique sur o2switch.

## 1. Architecture du workflow (`ci-cd.yml`)

1. **`qa-and-security`** (`push` / `pull_request` sur `main`, et `workflow_dispatch`) :
   - Installe `Task` `3.x`, `gitleaks` `8.30.1` et `Node` `24`.
   - Exécute `task check` (`gitleaks`, `sanitize_docs`, syntaxe, CDN), `task qa` (Prettier, ESLint/SonarJS, complexité cognitive `<= 15`, `npm audit`/OSV, tests unitaires `>= 80 %`), puis `DOCS_BASE=/iron-bastion/docs/ task doc:check`.
   - Variable `offline_audit` (`workflow_dispatch`) active `OFFLINE_AUDIT=1` si l'environnement réseau restreint l'accès npm/OSV/CDN.
2. **`e2e-browser`** (`needs: qa-and-security`) :
   - Construit `docs/` (`task doc:build`) et exécute `task test:e2e`, `task test:e2e:touch` et `task test:e2e:docs` (`dev` + `preview`) dans Chrome headless.
3. **`deploy-o2switch`** (`needs: [qa-and-security, e2e-browser]`, branche `main` uniquement) :
   - S'exécute sur chaque `push` vert sur `main` ou manuellement via `workflow_dispatch` (`deploy_o2switch: true`).
   - Monte une configuration SSH éphémère (`IdentitiesOnly yes`, `known_hosts` épinglé) et invoque `task o2switch:deploy` (release atomique + symlink + contrôle HTTP `200`).
   - Tant que les secrets SSH ne sont pas renseignés sur GitHub, l'étape se termine proprement avec un avertissement sans casser la CI.

## 2. Préparation avant le premier `git push`

- Si le dépôt GitHub est **public** : les anciens commits contiennent encore des occurrences d'IP LAN sur l'historique avant D2. Il est recommandé de créer d'abord un dépôt **privé** ou de purger l'historique (`git filter-repo`) avant publication publique.
- Vérifier localement la chaîne complète :

```sh
task check
task qa
task verify
```

## 3. Secrets GitHub Actions requis pour la CD auto

Dans **Settings → Secrets and variables → Actions → Repository secrets** :

| Secret | Description |
| :--- | :--- |
| `O2SWITCH_SSH_KEY` | Clé privée SSH dédiée au déploiement CI (sans mot de passe) |
| `O2SWITCH_HOST` | Nom d'hôte SSH du serveur o2switch |
| `O2SWITCH_USER` | Compte utilisateur cPanel SSH |
| `O2SWITCH_KNOWN_HOSTS` | Empreinte publique du serveur (`ssh-keyscan <host>`) |
| `O2SWITCH_REMOTE_PUBLIC_HTML` | *(Optionnel)* Chemin cible (défaut `public_html/iron-bastion`) |
| `O2SWITCH_URL` | *(Optionnel)* URL publique pour le smoke check HTTP `200` |
