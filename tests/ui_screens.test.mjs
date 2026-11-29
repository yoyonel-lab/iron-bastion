import test from 'node:test';
import assert from 'node:assert/strict';
import { createDomMock } from './helpers/mocks.mjs';
import { createEndScreenController } from '../src/ui/endScreen.js';
import { createSectorBannerController } from '../src/ui/sectorBanner.js';
import { createPhotoOverlay } from '../src/ui/photoOverlay.js';
import { computeMissionReport } from '../src/ui/statusStrings.js';
import { createOutbox, SIM_EVENT } from '../src/core/outbox.js';
import { createOutboxConsumer } from '../src/app/outboxConsumer.js';

test('createEndScreenController renders victory/defeat reports and hides cleanly', () => {
  createDomMock();
  const endScreen = createEndScreenController({ doc: document });
  const vicReport = computeMissionReport({
    victory: true,
    retryLevel: 0,
    score: 12400,
    level: 1,
    runTimeSec: 112,
    bestCombo: 4,
    shotsFired: 80,
    shotsHit: 64,
    damageTaken: 10,
    bombsLeft: 2,
  });

  endScreen.show({ victory: true, showRetry: false, report: vicReport });
  assert.equal(document.getElementById('end-screen').classList.contains('active'), true);
  assert.equal(document.getElementById('end-screen').classList.contains('victory'), true);
  assert.equal(document.getElementById('end-rank-badge').textContent, vicReport.rank.letter);
  assert.equal(document.getElementById('btn-next-sector').dataset.nextLevel, '2');

  const defReport = computeMissionReport({
    victory: false,
    retryLevel: 2,
    score: 3400,
    level: 2,
    runTimeSec: 45,
    bestCombo: 2,
    damageTaken: 100,
    bombsLeft: 0,
  });
  endScreen.show({ victory: false, showRetry: true, report: defReport });
  assert.equal(document.getElementById('end-screen').classList.contains('defeat'), true);
  assert.equal(document.getElementById('end-tip-text').textContent, defReport.tip);
  assert.equal(document.getElementById('btn-retry-sector').classList.contains('is-hidden'), false);

  endScreen.hide();
  assert.equal(document.getElementById('end-screen').classList.contains('active'), false);
  assert.equal(document.getElementById('btn-retry-sector').classList.contains('is-hidden'), true);

  // Null-doc safety
  const nullEnd = createEndScreenController({ doc: null });
  nullEnd.show({ victory: true, showRetry: false, report: vicReport });
  nullEnd.hide();
});

test('createSectorBannerController manages sector banner, veil/vignette caching, HUD and title transitions', () => {
  createDomMock();
  const chrome = createSectorBannerController({ doc: document });

  chrome.showMissionHud();
  assert.equal(document.getElementById('hud').classList.contains('visible'), true);
  assert.equal(document.getElementById('start-screen').classList.contains('active'), false);

  chrome.setDamageVignette(0.75);
  chrome.setDamageVignette(0.75); // cached no-op
  assert.equal(document.getElementById('damage-vignette').style.opacity, '0.75');

  chrome.setTransitionVeil(0.5, '#050a12');
  chrome.setTransitionVeil(0.5, '#050a12'); // cached no-op
  assert.equal(document.getElementById('transition-veil').style.opacity, '0.500');
  assert.equal(document.getElementById('transition-veil').style.background, '#050a12');
  chrome.setTransitionVeil(0.001, '');
  assert.equal(document.getElementById('transition-veil').style.opacity, '0');

  chrome.showBanner('SECTOR CLEARED', 'SECTOR 02 // RED CANYON', 4250);
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), true);
  assert.equal(document.getElementById('sector-score-val').textContent, '004250');
  chrome.hideBanner();
  assert.equal(document.getElementById('sector-banner').classList.contains('active'), false);

  chrome.showTitleScreen();
  assert.equal(document.getElementById('hud').classList.contains('visible'), false);
  assert.equal(document.getElementById('start-screen').classList.contains('active'), true);
  assert.equal(document.activeElement, document.getElementById('btn-play'));

  // Null-doc safety
  const nullChrome = createSectorBannerController({ doc: null });
  nullChrome.showMissionHud();
  nullChrome.hideMissionHud();
  nullChrome.showBanner('A', 'B', 10);
  nullChrome.hideBanner();
  nullChrome.setDamageVignette(1);
  nullChrome.setTransitionVeil(1, '#fff');
  nullChrome.showTitleScreen();
});

test('createPhotoOverlay owns photo mode DOM chrome without touching gameplay state', () => {
  createDomMock();
  const overlay = createPhotoOverlay({ doc: document });
  overlay.setActive(true);
  overlay.setSubject('4. IRON BASTION BOSS');
  overlay.syncHint({ isGamepad: true, gamepadFamily: 'playstation' });
  overlay.setChromeHidden(true);
  assert.equal(document.body.classList.contains('photo-mode'), true);
  assert.equal(document.getElementById('photo-banner').classList.contains('active'), true);
  assert.equal(document.getElementById('tel-sim').textContent, 'PAUSED // PHOTO');
  assert.equal(document.getElementById('photo-subject').textContent, '4. IRON BASTION BOSS');
  assert.ok(document.getElementById('photo-keys-hint').textContent.includes('[L2/R2] ZOOM'));
  assert.equal(document.getElementById('hud').classList.contains('chrome-hidden'), true);

  overlay.setActive(false);
  assert.equal(document.body.classList.contains('photo-mode'), false);
  assert.equal(document.getElementById('tel-sim').textContent, 'SIM 60Hz');
  assert.equal(document.getElementById('hud').classList.contains('chrome-hidden'), false);

  const nullOverlay = createPhotoOverlay({ doc: null });
  nullOverlay.setActive(true);
  nullOverlay.setSubject('X');
  nullOverlay.setChromeHidden(true);
});

test('createOutboxConsumer runs completely headless with injected uiScreens (zero DOM)', () => {
  const calls = [];
  const uiScreens = {
    endScreen: {
      show: (p) => calls.push(['end.show', p.victory, p.showRetry]),
      hide: () => calls.push(['end.hide']),
    },
    sectorBanner: {
      showMissionHud: () => calls.push(['hud.show']),
      hideMissionHud: () => calls.push(['hud.hide']),
      showBanner: (a, b, sc) => calls.push(['banner.show', a, b, sc]),
      hideBanner: () => calls.push(['banner.hide']),
      setDamageVignette: (v) => calls.push(['dmg', v]),
      setTransitionVeil: (v, bg) => calls.push(['veil', v, bg]),
    },
  };
  const consumer = createOutboxConsumer({ state: { score: 777, simTime: 10 }, uiScreens });
  const ob = createOutbox(16);
  ob.emit(SIM_EVENT.MISSION_UI_START);
  ob.emit(SIM_EVENT.DAMAGE_VIGNETTE, 0.5);
  ob.emit(SIM_EVENT.TRANSITION_VEIL, 0.8, 0, 0, 0, '#000');
  ob.emit(SIM_EVENT.SECTOR_BANNER, 1, 0, 0, 0, 'CLEAR', 'SECTOR 02 // RED CANYON');
  ob.emit(SIM_EVENT.SECTOR_BANNER, 0);
  ob.emit(SIM_EVENT.MISSION_UI_END, 1, 0, 777, 1);
  consumer.flush(ob);

  assert.deepEqual(calls, [
    ['end.hide'],
    ['hud.show'],
    ['dmg', 0.5],
    ['veil', 0.8, '#000'],
    ['banner.show', 'CLEAR', 'SECTOR 02 // RED CANYON', 777],
    ['banner.hide'],
    ['hud.hide'],
    ['end.show', true, false],
  ]);
});
