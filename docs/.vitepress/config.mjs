import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';

export default withMermaid(
  defineConfig({
    base: process.env.DOCS_BASE || '/',
    lang: 'fr-FR',
    title: 'IRON BASTION',
    description: 'Documentation technique du rail-shooter WebGL2 Three.js & WebAudio procédural',
    cleanUrls: true,
    themeConfig: {
      nav: [
        { text: 'Accueil', link: '/' },
        { text: 'Contrôles', link: '/guides/quickstart-and-controls' },
        { text: 'Architecture', link: '/architecture/render-and-loop' },
        { text: 'Audio Engine', link: '/architecture/audio-engine' },
        { text: 'Perf Mobile', link: '/architecture/mobile-performance' },
        { text: 'Benchmarks', link: '/architecture/mobile-benchmarks' },
        { text: 'Modèles 3D', link: '/entities/3d-models' },
        { text: 'Plan d’action', link: '/roadmap/action-plan' },
      ],
      sidebar: [
        {
          text: 'Suivi & Roadmap',
          items: [{ text: 'Plan d’action technique', link: '/roadmap/action-plan' }],
        },
        {
          text: 'Guide & Contrôles',
          items: [{ text: 'Quickstart & Contrôles', link: '/guides/quickstart-and-controls' }],
        },
        {
          text: 'Architecture & Moteurs',
          items: [
            { text: 'Boucle & Pipeline WebGL2', link: '/architecture/render-and-loop' },
            { text: 'Mémoire, Batching & Pools', link: '/architecture/memory-and-pools' },
            { text: 'Moteur Audio (SoundEngine)', link: '/architecture/audio-engine' },
            { text: 'Performance Mobile (60-80 FPS)', link: '/architecture/mobile-performance' },
            { text: 'Benchmarks Mobiles Live', link: '/architecture/mobile-benchmarks' },
          ],
        },
        {
          text: 'Entités & Vues 3D Live',
          items: [{ text: 'Inspecteur 3D Interactif', link: '/entities/3d-models' }],
        },
      ],
      search: {
        provider: 'local',
      },
    },
  })
);
