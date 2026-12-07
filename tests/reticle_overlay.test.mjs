import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { GAME_STATE } from '../src/core/gameFsm.js';
import { createReticleOverlay } from '../src/ui/reticleOverlay.js';

function makeMockEl(tag = 'div') {
  const segs = Array.from({ length: 5 }, () => ({ style: {} }));
  const el = {
    tagName: tag.toUpperCase(),
    id: '',
    style: {},
    innerHTML: '',
    children: [],
    attrs: {},
    setAttribute(k, v) {
      this.attrs[k] = v;
    },
    appendChild(child) {
      this.children.push(child);
      return child;
    },
    querySelectorAll() {
      return segs;
    },
  };
  return el;
}

test('createReticleOverlay falls back safely without DOM or #hud', () => {
  const prevDoc = globalThis.document;
  try {
    delete globalThis.document;
    const noDom = createReticleOverlay();
    assert.doesNotThrow(() => noDom.update(null, null, null));

    globalThis.document = { getElementById: () => null };
    const noHud = createReticleOverlay();
    assert.doesNotThrow(() => noHud.update(null, null, null));
  } finally {
    globalThis.document = prevDoc;
  }
});

test('createReticleOverlay mounts SVG reticle, projects 3D aim, reacts to hits/lock/boost, and hides cleanly', () => {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const hudEl = makeMockEl('div');
  const bodyClasses = new Set();
  globalThis.document = {
    getElementById: (id) => (id === 'hud' ? hudEl : null),
    createElement: (tag) => makeMockEl(tag),
    body: { classList: { contains: (c) => bodyClasses.has(c) } },
  };
  let resizeCb = null;
  globalThis.window = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener: (ev, fn) => {
      if (ev === 'resize') resizeCb = fn;
    },
  };

  try {
    const overlay = createReticleOverlay();
    assert.equal(hudEl.children.length, 1);
    const root = hudEl.children[0];
    const [farEl, nearEl] = root.children;
    assert.ok(nearEl.children.length > 0 || nearEl.dataset?.svgMounted === '1');

    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 400);
    camera.position.set(0, 8, 12);
    camera.lookAt(0, 8, -50);
    camera.updateMatrixWorld(true);
    camera.updateProjectionMatrix();

    const reticleNear = new THREE.Object3D();
    reticleNear.position.set(0, 8, -20);
    reticleNear.updateMatrixWorld(true);
    const reticleFar = new THREE.Object3D();
    reticleFar.position.set(0, 8, -55);
    reticleFar.updateMatrixWorld(true);
    const arwing = { reticleNear, reticleFar };
    const state = {
      fsm: { current: GAME_STATE.CORRIDOR_PLAY },
      reticleHitTimer: 0.08,
      reticleHitKind: 'vuln',
      lockedTarget: { alive: true },
      boost: 60,
    };

    overlay.update(arwing, camera, state);
    assert.equal(nearEl.style.display, 'block');
    assert.ok(nearEl.style.transform.includes('scale(1.0'));
    assert.ok(farEl.style.transform.includes('translate3d('));

    // Armor hit shrinks scale; boost=100 updates gauge; repeat frame hits transform/opacity caches
    state.reticleHitKind = 'armor';
    state.lockedTarget = null;
    state.boost = 100;
    overlay.update(arwing, camera, state);
    assert.ok(nearEl.style.transform.includes('scale(0.9'));
    overlay.update(arwing, camera, state);
    if (resizeCb) {
      globalThis.window.innerWidth = 1600;
      globalThis.window.innerHeight = 900;
      resizeCb();
    }
    overlay.update({ reticleNear }, camera, { ...state, reticleHitTimer: 0, boost: undefined });

    // Behind camera hides reticle
    reticleNear.position.set(0, 8, 40);
    reticleNear.updateMatrixWorld(true);
    overlay.update(arwing, camera, state);
    assert.equal(nearEl.style.display, 'none');

    // Photo mode hides reticle
    reticleNear.position.set(0, 8, -20);
    reticleNear.updateMatrixWorld(true);
    bodyClasses.add('photo-mode');
    overlay.update(arwing, camera, state);
    assert.equal(nearEl.style.display, 'none');
  } finally {
    globalThis.document = prevDoc;
    globalThis.window = prevWin;
  }
});
