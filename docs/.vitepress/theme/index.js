import { h } from 'vue';
import DefaultTheme from 'vitepress/theme';
import './custom.css';
import ThreeModelViewer from './components/ThreeModelViewer.vue';
import ThreeBiomeViewer from './components/ThreeBiomeViewer.vue';
import ThreeAudioStage from './components/ThreeAudioStage.vue';
import ThreeArwingInspector from './components/ThreeArwingInspector.vue';
import PerfBenchmarkDashboard from './components/PerfBenchmarkDashboard.vue';
import ThreeSt4dViewer from './components/ThreeSt4dViewer.vue';
import ThreeCameraCinematicsViewer from './components/ThreeCameraCinematicsViewer.vue';
import ThreePyroViewer from './components/ThreePyroViewer.vue';
import St4dConstantsPanel from './components/St4dConstantsPanel.vue';
import ReferenceSpecsTables from './components/ReferenceSpecsTables.vue';
import AoMapsGallery from './components/AoMapsGallery.vue';
import WaterMapsGallery from './components/WaterMapsGallery.vue';
import SceneryMaterialsInspector from './components/SceneryMaterialsInspector.vue';
import CoherenceGraphViewer from './components/CoherenceGraphViewer.vue';
import DocReaderControls from './components/DocReaderControls.vue';
import { setupMermaidInteractive } from './utils/mermaidPanZoom.js';
import { setupImageLightbox } from './utils/imageLightbox.js';

export default {
  extends: DefaultTheme,
  Layout() {
    return h(DefaultTheme.Layout, null, {
      'nav-bar-content-after': () => h(DocReaderControls, { mode: 'navbar' }),
      'layout-bottom': () => h(DocReaderControls, { mode: 'floating' }),
    });
  },
  enhanceApp({ app, router }) {
    app.component('ThreeModelViewer', ThreeModelViewer);
    app.component('ThreeBiomeViewer', ThreeBiomeViewer);
    app.component('ThreeAudioStage', ThreeAudioStage);
    app.component('ThreeArwingInspector', ThreeArwingInspector);
    app.component('PerfBenchmarkDashboard', PerfBenchmarkDashboard);
    app.component('ThreeSt4dViewer', ThreeSt4dViewer);
    app.component('ThreeCameraCinematicsViewer', ThreeCameraCinematicsViewer);
    app.component('ThreePyroViewer', ThreePyroViewer);
    app.component('St4dConstantsPanel', St4dConstantsPanel);
    app.component('ReferenceSpecsTables', ReferenceSpecsTables);
    app.component('AoMapsGallery', AoMapsGallery);
    app.component('WaterMapsGallery', WaterMapsGallery);
    app.component('SceneryMaterialsInspector', SceneryMaterialsInspector);
    app.component('CoherenceGraphViewer', CoherenceGraphViewer);

    if (typeof window !== 'undefined') {
      const rescan = setupMermaidInteractive();
      const rescanLightbox = setupImageLightbox();
      const prevAfterRouteChange = router.onAfterRouteChange;
      router.onAfterRouteChange = (to) => {
        prevAfterRouteChange?.(to);
        rescan?.();
        rescanLightbox?.();
      };
    }
  },
};
