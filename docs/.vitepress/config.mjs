import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';

export default withMermaid(
  defineConfig({
    lang: 'fr-FR',
    title: 'IRON BASTION',
    description: 'Documentation technique du rail-shooter WebGL2 Three.js',
    cleanUrls: true,
    themeConfig: {
      nav: [
        { text: 'Accueil', link: '/' },
        { text: 'Contrôles', link: '/guides/quickstart-and-controls' },
        { text: 'Architecture', link: '/architecture/memory-and-pools' },
        { text: 'Modèles 3D', link: '/entities/3d-models' },
      ],
      sidebar: [
        {
          text: 'Guide & Contrôles',
          items: [{ text: 'Quickstart & Contrôles', link: '/guides/quickstart-and-controls' }],
        },
        {
          text: 'Architecture',
          items: [
            { text: 'Mémoire & Pools (Arena)', link: '/architecture/memory-and-pools' },
            { text: 'Boucle & Pipeline WebGL2', link: '/architecture/render-and-loop' },
          ],
        },
        {
          text: 'Entités & Vues 3D',
          items: [{ text: 'Inspecteur 3D Interactif', link: '/entities/3d-models' }],
        },
      ],
      search: {
        provider: 'local',
      },
    },
  })
);
