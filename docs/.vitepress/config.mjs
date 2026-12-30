import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';
import { useMathjaxSvg } from './mathjaxPlugin.mjs';
import { collectBuildVersion } from '../../scripts/lib/build_version.mjs';

const DOCS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REPO_ROOT = path.resolve(DOCS_ROOT, '..');
const GITHUB_REPO_URL = 'https://github.com/yoyonel-lab/iron-bastion';

const buildVer = collectBuildVersion({ env: process.env.CI ? 'ci' : 'local' });
const navVersionLabel = `v${buildVer.version}${buildVer.commitShort ? ` · ${buildVer.commitShort}` : ''}`;
const githubRef =
  process.env.DOCS_GITHUB_REF ||
  process.env.GITHUB_HEAD_REF ||
  (process.env.GITHUB_REF_NAME && !process.env.GITHUB_REF_NAME.endsWith('/merge')
    ? process.env.GITHUB_REF_NAME
    : '') ||
  (buildVer.branch && buildVer.branch !== 'HEAD' ? buildVer.branch : 'main');

/**
 * Rewrites relative Markdown links that escape `docs/` (e.g. `../../src/...`, `../../scripts/...`)
 * into valid GitHub blob/tree URLs so VitePress never serves 404s for repository source links
 * while Markdown files keep clean IDE/GitHub relative paths.
 */
function rewriteRepoSourceLinks(md) {
  const rewriteTokens = (tokens, docDir) => {
    for (const token of tokens) {
      if (token.children) rewriteTokens(token.children, docDir);
      if (token.type !== 'link_open') continue;
      const href = token.attrGet('href');
      if (!href || /^(https?:|mailto:|tel:|#|\/)/i.test(href)) continue;
      const [rawPath, ...hashParts] = href.split('#');
      const cleanPath = rawPath.split('?')[0];
      if (!cleanPath || !cleanPath.startsWith('..')) continue;
      const resolved = path.resolve(docDir, cleanPath);
      const relToDocs = path.relative(DOCS_ROOT, resolved);
      if (!relToDocs.startsWith('..')) continue;
      const relToRepo = path.relative(REPO_ROOT, resolved);
      if (!relToRepo || relToRepo.startsWith('..')) continue;
      const isDir = fs.existsSync(resolved) && fs.statSync(resolved).isDirectory();
      const kind = isDir ? 'tree' : 'blob';
      const suffix = hashParts.length ? `#${hashParts.join('#')}` : '';
      const webPath = relToRepo.split(path.sep).join('/');
      token.attrSet('href', `${GITHUB_REPO_URL}/${kind}/${githubRef}/${webPath}${suffix}`);
    }
  };

  md.core.ruler.after('inline', 'rewrite_repo_source_links', (state) => {
    const filePath = state.env?.realPath || state.env?.path;
    if (!filePath) return;
    rewriteTokens(state.tokens, path.dirname(filePath));
  });
}

export default withMermaid(
  defineConfig({
    base: process.env.DOCS_BASE || '/',
    lang: 'fr-FR',
    title: 'IRON BASTION',
    description: 'Documentation technique du rail-shooter WebGL2 Three.js & WebAudio procédural',
    cleanUrls: true,
    vue: {
      template: {
        compilerOptions: {
          isCustomElement: (tag) => tag.startsWith('mjx-'),
        },
      },
    },
    markdown: {
      config(md) {
        useMathjaxSvg(md);
        rewriteRepoSourceLinks(md);
      },
    },
    head: [
      [
        'link',
        {
          rel: 'icon',
          type: 'image/svg+xml',
          href: "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><polygon points='16,2 30,28 16,22 2,28' fill='%2338bdf8'/></svg>",
        },
      ],
    ],
    vite: {
      build: {
        chunkSizeWarningLimit: 1600,
      },
      optimizeDeps: {
        include: [
          'mermaid',
          'three',
          'three/addons/controls/OrbitControls.js',
          'three/addons/postprocessing/EffectComposer.js',
          'three/addons/postprocessing/OutputPass.js',
          'three/addons/postprocessing/RenderPass.js',
          'three/addons/postprocessing/UnrealBloomPass.js',
        ],
      },
    },
    themeConfig: {
      nav: [
        { text: 'Accueil', link: '/' },
        { text: 'GDD', link: '/gdd/' },
        { text: 'Tutoriels', link: '/tutoriels/premier-vol' },
        { text: 'How-To', link: '/how-to/controles-et-entrees' },
        { text: 'Référence', link: '/reference/commandes-taskfile' },
        { text: 'Explications', link: '/explanation/boucle-et-rendu-webgl2' },
        { text: 'ADR', link: '/adr/' },
        { text: 'Labo 3D', link: '/labo/inspecteur-arwing-et-modeles' },
        { text: 'Roadmap', link: '/roadmap/action-plan' },
        { text: navVersionLabel, link: '/how-to/ci-cd-et-github#versioning-releases' },
      ],
      sidebar: [
        {
          text: 'Game Design (GDD)',
          items: [
            { text: 'Vision, IP & Scope v1.0.0', link: '/gdd/' },
            { text: 'Core Loop & Game Feel', link: '/gdd/core-loop-et-game-feel' },
            { text: 'Campagne & Level Design (S1–S4)', link: '/gdd/campagne-et-level-design' },
            { text: 'Bestiaire & Boss', link: '/gdd/bestiaire-et-boss' },
            { text: 'Direction Artistique & Audio', link: '/gdd/direction-artistique-et-audio' },
            { text: 'Équilibrage & Progression', link: '/gdd/equilibrage-et-progression' },
            { text: 'UX, Écrans & Accessibilité', link: '/gdd/ux-ecrans-et-accessibilite' },
          ],
        },
        {
          text: 'Tutoriels',
          items: [
            { text: 'Premier vol et combat', link: '/tutoriels/premier-vol' },
            { text: 'Campagne benchmark ADB', link: '/tutoriels/campagne-benchmark-adb' },
            { text: 'Blender Studio Quickstart (1-Clic)', link: '/tutoriels/blender-studio-quickstart' },
          ],
        },
        {
          text: 'How-To (Guides)',
          items: [
            { text: 'Contrôles, Tactile & Manette', link: '/how-to/controles-et-entrees' },
            { text: 'Personnaliser & Auditer l’UI', link: '/how-to/personnaliser-et-auditer-ui' },
            { text: 'Profiler, QA & Déploiement', link: '/how-to/profiler-en-local' },
            { text: 'Synchroniser les Multi-OBB 3D', link: '/how-to/synchroniser-hitboxes-obb' },
            { text: 'Inspecteur CLI/TUI IBR2', link: '/how-to/inspecter-replay-ibr2' },
            { text: 'Capture OBS & Upload YouTube', link: '/how-to/capture-obs-et-upload-youtube' },
            { text: 'GitHub Actions & CD o2switch', link: '/how-to/ci-cd-et-github' },
            { text: 'Post-Mortem Efficacité Agent', link: '/how-to/postmortem-efficacite-agent' },
            { text: 'Prompter efficacement par domaine', link: '/how-to/prompter-efficacement-par-domaine' },
            { text: 'Évaluer la Cohérence PR (IBCG)', link: '/how-to/evaluer-coherence-pr' },
            { text: 'Blender 5.3.0 Studio (Authoring 3D)', link: '/how-to/blender-studio-authoring-3d' },
            { text: 'Blender 5.3.0 Studio (Level Editor S1–S4+)', link: '/how-to/blender-studio-level-editor' },
            {
              text: 'Blender 5.3.0 Studio (Biomes & Environnements)',
              link: '/how-to/blender-studio-biome-editor',
            },
            { text: 'Blender 5.3.0 Studio (FX & Post-FX Studio)', link: '/how-to/blender-studio-fx-postfx' },
            { text: 'Blender 5.3.0 Studio (UI/UX & Safe-Zones)', link: '/how-to/blender-studio-ui-ux' },
          ],
        },
        {
          text: 'Référence',
          items: [
            { text: 'Commandes Taskfile (source unique)', link: '/reference/commandes-taskfile' },
            { text: 'Matrice des 9 Couches & APIs', link: '/reference/matrice-couches-et-apis' },
            { text: 'Design System & UI (Deep Flight)', link: '/reference/design-system-et-ui' },
            { text: 'SSOT Focus, Sélection & Désélection UI', link: '/reference/ui-focus-selection-ssot' },
            { text: 'Arwing V2 — Design & Géométrie', link: '/reference/arwing-v2-design-et-geometrie' },
            { text: 'Matériaux, Textures & Éclairage Décors', link: '/reference/materiaux-textures-decors' },
            { text: 'Presets, Pools & Modèles', link: '/reference/presets-et-telemetrie' },
            { text: 'Format Binaire IBR2 (RFC & Kaitai)', link: '/reference/format-binaire-ibr2' },
            { text: 'Benchmarks Multi-Plateformes', link: '/reference/benchmarks-mobiles' },
          ],
        },
        {
          text: 'Explications (Architecture)',
          items: [
            { text: 'Boucle & Rendu WebGL2', link: '/explanation/boucle-et-rendu-webgl2' },
            { text: 'Anti-Aliasing : FXAA 3.11 & Specular AA', link: '/explanation/anti-aliasing-fxaa-specular' },
            { text: 'Caméras, Cinématiques Boss & Arbitrage', link: '/explanation/cameras-et-cinematiques' },
            {
              text: 'Soleil HDR & Optique Atmosphérique (AAA)',
              link: '/explanation/soleil-hdr-et-optique-atmospherique',
            },
            {
              text: 'Ciel & Nuages Panoramiques 2.5D (360°)',
              link: '/explanation/ciel-et-nuages-panoramiques-2-5d',
            },
            { text: 'Ambient Occlusion PBR (3 Couches)', link: '/explanation/ambient-occlusion-pbr' },
            { text: 'Parallax Occlusion Mapping (POM)', link: '/explanation/parallax-occlusion-mapping-pom' },
            { text: 'Ombres Portées (Static & Boss Shadows)', link: '/explanation/static-shadows' },
            {
              text: 'Audit Ombres, Raytracing BVH & Pistes ROI',
              link: '/explanation/ombres-raytracing-groundtruth-et-pistes',
            },
            {
              text: 'Métriques Frontière RT 16 SPP (30 Preuves)',
              link: '/explanation/audit-metriques-frontiere-ombres-16spp',
            },
            {
              text: 'Cache Texture GPU & Méthodologie Bench',
              link: '/explanation/gpu-cache-texture-et-methodologie-bench',
            },
            { text: 'Eau, Sillages & Éclaboussures', link: '/explanation/hydrodynamique-eau-sillages-splashes' },
            {
              text: 'Contact-Hardening & Contact Eau (A/B)',
              link: '/explanation/reflexions-eau-clapotis-contact',
            },
            { text: 'Optimisation Réflexions Eau S3 (A/B)', link: '/explanation/reflexions-eau-s3-optimisation' },
            { text: 'Reflets 360° Arwing & Vues Debug', link: '/explanation/reflexions-vaisseau-360' },
            {
              text: 'Comparaison : Réflexions Eau vs Vaisseau',
              link: '/explanation/comparaison-reflexions-eau-vs-vaisseau',
            },
            { text: 'Mémoire, Batching & Pools', link: '/explanation/memoire-et-pools' },
            { text: 'Moteur Audio Procédural', link: '/explanation/moteur-audio-procedural' },
            { text: 'Architecture Perf Mobile', link: '/explanation/architecture-perf-mobile' },
            { text: 'Architecture UI & Perf Blink', link: '/explanation/architecture-ui-et-perf-blink' },
            { text: 'Cartographie ST4D (Ω)', link: '/explanation/cartographie-spatiotemporelle' },
            { text: 'Placement Sondes GI (Ω & Métriques)', link: '/explanation/placement-sondes-gi-omega' },
            {
              text: 'GI : Calcul Ambient Cube & Stockage IBGI v2',
              link: '/explanation/gi-ambient-cube-calcul-et-stockage',
            },
            { text: 'Collisions & Debug ST4D', link: '/explanation/collisions-et-debug-st4d' },
            { text: 'Machine à États (FSM SSOT)', link: '/explanation/machine-a-etats-fsm' },
            { text: 'Audit Modes & FSM de Session', link: '/explanation/architecture-modes-et-fsm-session' },
            { text: 'Mort, Transitions & Combat', link: '/explanation/mort-transitions-et-combat' },
            { text: 'Pilote Humain & Solveur IA', link: '/explanation/pilote-humain-et-solveur' },
            { text: 'Replays 100 % Humains & Cloud', link: '/explanation/replays-100-humains' },
            {
              text: 'Résilience & FSM Persistance Replays',
              link: '/explanation/resilience-et-fsm-persistance-replays',
            },
            { text: 'Démarrage Progressif & Audit Boot', link: '/explanation/demarrage-progressif-et-boot' },
            { text: 'OBS, Encodage & YouTube', link: '/explanation/encodage-video-obs-et-youtube' },
            {
              text: 'Architecture 9 Couches & Communications',
              link: '/explanation/architecture-couches-et-communications',
            },
            { text: 'Cohérence Topologique & Dette (IBCG)', link: '/explanation/coherence-topologique-et-dette' },
            { text: 'Blender 5.3.0 Studio & Pipeline 3D', link: '/explanation/blender-studio-pipeline-3d' },
          ],
        },
        {
          text: 'Décisions d’Architecture (ADR)',
          items: [
            { text: 'Registre des ADR', link: '/adr/' },
            { text: 'ADR-0001 · GI IBGI v2 & F7 BVH', link: '/adr/0001-ibgi-v2-dual-regime-boss-gi-and-f7-bvh' },
            {
              text: 'ADR-0002 · Camera Director & Boss C²',
              link: '/adr/0002-camera-director-and-boss-cinematics',
            },
            {
              text: 'ADR-0003 · Design System & Perf DOM',
              link: '/adr/0003-design-system-deep-flight-et-perf-dom',
            },
            {
              text: 'ADR-0004 · Architecture Dual-Channel UI/Moteur',
              link: '/adr/0004-architecture-dual-channel-ui-moteur',
            },
            {
              text: 'ADR-0005 · FXAA 3.11 Fusionné & Specular AA',
              link: '/adr/0005-fused-perceptual-fxaa-specular-aa',
            },
            {
              text: 'ADR-0006 · DRS 0-Realloc, Dual-Kawase & 1% Low',
              link: '/adr/0006-zero-realloc-drs-kawase-bloom-honest-1pct',
            },
            {
              text: 'ADR-0007 · Multi-OBB Auto-Dérivés (3D → SAT)',
              link: '/adr/0007-geometry-derived-multi-obb-hitboxes',
            },
            {
              text: 'ADR-0008 · Bundle Prod Rolldown & Cache o2switch',
              link: '/adr/0008-prod-bundle-rolldown-immutable-cache-o2switch',
            },
            {
              text: 'ADR-0009 · Profils GPU & Chemins Runtime',
              link: '/adr/0009-gpu-architecture-profiles',
            },
            {
              text: 'ADR-0010 · Sécurité & SQLite Télémétrie',
              link: '/adr/0010-telemetry-server-security-and-sqlite-architecture',
            },
            {
              text: 'ADR-0011 · Replay Live & Binaire IBR2',
              link: '/adr/0011-live-replay-tick-queue-and-ibr2-binary-format',
            },
            {
              text: 'ADR-0012 · Stockage Replays Cloud & Admin',
              link: '/adr/0012-centralized-ibr2-replay-storage-and-admin-playback',
            },
            {
              text: 'ADR-0013 · Migration 100 % Binaire (IBR2/IBT1/ST4T/IBBH)',
              link: '/adr/0013-full-binary-migration-ibr2-ibt1-st4t-ibbh',
            },
            {
              text: 'ADR-0014 · Pyrotechnie Volumétrique PBR (Lots 1..3)',
              link: '/adr/0014-pyrotechnie-volumetrique-pbr-lots-1-a-3',
            },
            {
              text: 'ADR-0015 · Reflets Dynamiques 360° Arwing',
              link: '/adr/0015-reflets-dynamiques-360-arwing-cubemap-mipmaps',
            },
            {
              text: 'ADR-0016 · Ciel & Nuages Panoramiques 2.5D',
              link: '/adr/0016-ciel-nuages-panoramiques-2-5d',
            },
            {
              text: 'ADR-0017 · Partitions BGM Standard MIDI (.mid)',
              link: '/adr/0017-standard-midi-bgm-assets-and-smf-parser',
            },
            {
              text: 'ADR-0018 · Verrous Transitions S1–S3 & Audit',
              link: '/adr/0018-transition-lifecycle-guards-and-audit',
            },
            {
              text: 'ADR-0019 · Baked AO R8 Atlas Partagés',
              link: '/adr/0019-baked-ao-r8-shared-atlas-binding',
            },
            {
              text: 'ADR-0020 · Pré-baking Boot IBUV v1 & IBTX v1',
              link: '/adr/0020-boot-prebake-ibuv-ibtx-binary-packs',
            },
            {
              text: 'ADR-0021 · Graphe Cohérence Topologique IBCG',
              link: '/adr/0021-topological-coherence-graph-ibcg',
            },
            {
              text: 'ADR-0022 · Google Style Guides (Sélectif)',
              link: '/adr/0022-selective-google-style-conventions',
            },
            {
              text: 'ADR-0023 · Blender 5.3.0 Studio & Pipeline 3D',
              link: '/adr/0023-blender-5-3-studio-live-sync-and-3d-assets-pipeline',
            },
            {
              text: 'ADR-0024 · Level Design v2 & Contrat Altitude',
              link: '/adr/0024-level-design-v2-altitude-contract-and-3d-rail',
            },
            {
              text: 'ADR-0025 · Architecture Modulaire Taskfile & DX',
              link: '/adr/0025-taskfile-modular-architecture-and-dx',
            },
            {
              text: 'ADR-0026 · Stage Warm-up S1–S3 & Entrée Adaptative',
              link: '/adr/0026-stage-warmup-amortization-and-adaptive-entry',
            },
          ],
        },
        {
          text: 'Labo 3D & Audio Interactif',
          items: [
            { text: 'Inspecteur 29 Modèles 3D', link: '/labo/inspecteur-arwing-et-modeles' },
            { text: 'Biomes, Ciel & Océan GGX', link: '/labo/biomes-et-shaders' },
            { text: 'Scène Acoustique 3D', link: '/labo/scene-acoustique-3d' },
            { text: 'Cartographie Spatio-Temporelle 3D', link: '/labo/cartographie-spatiotemporelle-3d' },
            { text: 'Caméras & Cinématiques Boss 3D', link: '/labo/cinematiques-cameras-3d' },
            { text: 'Pyrotechnie 3D (Explosions & Fumées)', link: '/labo/pyrotechnie-3d' },
            { text: 'Observatoire Cohérence Architecture (IBCG)', link: '/labo/graphe-coherence-architecture' },
          ],
        },
        {
          text: 'Suivi & Roadmap',
          items: [
            { text: 'Plan d’action technique', link: '/roadmap/action-plan' },
            {
              text: 'Campagne AO Phase 2 & Rust',
              link: '/roadmap/2026-12-15_09h00-plan-rendu-ao-phase2-et-tooling-rust',
            },
            {
              text: 'Audit Taskfile 253/253 (Phase 1)',
              link: '/roadmap/2026-12-27-audit-taskfile-phase1',
            },
          ],
        },
      ],
      search: {
        provider: 'local',
      },
    },
  })
);
