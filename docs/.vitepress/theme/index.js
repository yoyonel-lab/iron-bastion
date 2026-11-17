import DefaultTheme from 'vitepress/theme';
import ThreeModelViewer from './components/ThreeModelViewer.vue';
import ThreeBiomeViewer from './components/ThreeBiomeViewer.vue';
import ThreeAudioStage from './components/ThreeAudioStage.vue';
import ThreeArwingInspector from './components/ThreeArwingInspector.vue';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('ThreeModelViewer', ThreeModelViewer);
    app.component('ThreeBiomeViewer', ThreeBiomeViewer);
    app.component('ThreeAudioStage', ThreeAudioStage);
    app.component('ThreeArwingInspector', ThreeArwingInspector);
  },
};
