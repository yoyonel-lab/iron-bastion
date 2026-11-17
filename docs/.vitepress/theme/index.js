import DefaultTheme from 'vitepress/theme';
import ThreeModelViewer from './components/ThreeModelViewer.vue';

export default {
  extends: DefaultTheme,
  enhanceApp({ app }) {
    app.component('ThreeModelViewer', ThreeModelViewer);
  },
};
