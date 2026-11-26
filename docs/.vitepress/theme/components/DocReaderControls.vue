<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { useData } from 'vitepress';

const props = defineProps({
  mode: { type: String, default: 'navbar' },
});

const { frontmatter, page } = useData();

const STORAGE_KEY = 'ib-doc-layout-v1';
const hideSidebar = ref(false);
const hideAside = ref(false);
const isFullscreen = ref(false);

function syncBodyClasses() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('doc-hide-sidebar', hideSidebar.value);
  root.classList.toggle('doc-hide-aside', hideAside.value);
  root.classList.toggle('doc-fullscreen', isFullscreen.value);
}

function persist() {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        hideSidebar: hideSidebar.value,
        hideAside: hideAside.value,
      })
    );
  } catch (_) {}
}

function toggleSidebar() {
  if (isFullscreen.value) {
    isFullscreen.value = false;
    hideSidebar.value = false;
  } else {
    hideSidebar.value = !hideSidebar.value;
  }
  syncBodyClasses();
  persist();
}

function toggleAside() {
  if (isFullscreen.value) {
    isFullscreen.value = false;
    hideAside.value = false;
  } else {
    hideAside.value = !hideAside.value;
  }
  syncBodyClasses();
  persist();
}

function toggleFullscreen(force) {
  isFullscreen.value = typeof force === 'boolean' ? force : !isFullscreen.value;
  syncBodyClasses();
}

function onSyncEvent(ev) {
  const detail = ev?.detail;
  if (!detail) return;
  hideSidebar.value = detail.hideSidebar;
  hideAside.value = detail.hideAside;
  isFullscreen.value = detail.isFullscreen;
}

function broadcastSync() {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('ib-doc-layout-sync', {
      detail: {
        hideSidebar: hideSidebar.value,
        hideAside: hideAside.value,
        isFullscreen: isFullscreen.value,
      },
    })
  );
}

function handleToggleSidebar() {
  toggleSidebar();
  broadcastSync();
}

function handleToggleAside() {
  toggleAside();
  broadcastSync();
}

function handleToggleFullscreen(force) {
  toggleFullscreen(force);
  broadcastSync();
}

function isTypingTarget(target) {
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

function onKeyDown(e) {
  if (props.mode !== 'navbar') return;
  if (e.metaKey || e.ctrlKey || e.altKey || isTypingTarget(e.target)) return;
  if (document.querySelector('.mermaid-card.is-fullscreen')) return;

  if (e.key === 'Escape' && isFullscreen.value) {
    handleToggleFullscreen(false);
    return;
  }
  if (e.key === '[') {
    handleToggleSidebar();
  } else if (e.key === ']') {
    handleToggleAside();
  }
}

onMounted(() => {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      hideSidebar.value = Boolean(parsed.hideSidebar);
      hideAside.value = Boolean(parsed.hideAside);
    }
  } catch (_) {}
  syncBodyClasses();
  window.addEventListener('ib-doc-layout-sync', onSyncEvent);
  window.addEventListener('keydown', onKeyDown);
});

onBeforeUnmount(() => {
  if (typeof window === 'undefined') return;
  window.removeEventListener('ib-doc-layout-sync', onSyncEvent);
  window.removeEventListener('keydown', onKeyDown);
});

const isDocPage = () => !page.value.isNotFound && frontmatter.value.layout !== 'home';
</script>

<template>
  <div v-if="mode === 'navbar' && isDocPage()" class="doc-reader-controls" role="group" aria-label="Disposition lecture">
    <button
      type="button"
      class="doc-ctrl-btn"
      :class="{ active: !hideSidebar && !isFullscreen }"
      title="Afficher / masquer le menu gauche (touche [)"
      @click="handleToggleSidebar"
    >
      ◧ <span class="doc-ctrl-lbl">Menu</span>
    </button>
    <button
      type="button"
      class="doc-ctrl-btn"
      :class="{ active: !hideAside && !isFullscreen }"
      title="Afficher / masquer le plan de page (touche ])"
      @click="handleToggleAside"
    >
      ◨ <span class="doc-ctrl-lbl">Plan</span>
    </button>
    <button
      type="button"
      class="doc-ctrl-btn doc-ctrl-fs"
      :class="{ active: isFullscreen }"
      title="Mode plein écran contenu (Échap pour quitter)"
      @click="handleToggleFullscreen()"
    >
      ⛶ <span class="doc-ctrl-lbl">Plein écran</span>
    </button>
  </div>

  <div v-else-if="mode === 'floating' && isFullscreen" class="doc-fs-floating" role="toolbar" aria-label="Contrôles plein écran">
    <button type="button" class="doc-ctrl-btn" title="Réafficher le menu gauche" @click="handleToggleSidebar">
      ◧ Menu
    </button>
    <button type="button" class="doc-ctrl-btn" title="Réafficher le plan de page" @click="handleToggleAside">
      ◨ Plan
    </button>
    <button
      type="button"
      class="doc-ctrl-btn doc-ctrl-fs active"
      title="Quitter le plein écran (Échap)"
      @click="handleToggleFullscreen(false)"
    >
      ✕ Quitter plein écran
    </button>
  </div>
</template>
