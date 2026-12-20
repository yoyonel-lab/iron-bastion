import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
  RELIEF_POM_SPEC,
  applyReliefMapping,
  evalReliefDetailFade,
  evalReliefFade,
  evalReliefFadeFromLod,
  evalReliefLod,
  evalReliefShadowWeight,
} from '../src/graphics/reliefPomShader.js';

function maxSweepStep(lo, hi, step, fn) {
  let prev = fn(lo);
  let maxStep = 0;
  for (let x = lo + step; x <= hi + 1e-9; x += step) {
    const cur = fn(x);
    const d = Math.abs(cur - prev);
    if (d > maxStep) maxStep = d;
    prev = cur;
  }
  return maxStep;
}

test('reliefPomShader GLSL <-> JS SSOT parity and zero binary shadow cutoff', () => {
  const mat = applyReliefMapping(
    new THREE.MeshStandardMaterial(),
    new THREE.DataTexture(new Uint8Array(4), 1, 1),
    {
      value: 0.042,
    }
  );
  const shader = {
    uniforms: {},
    vertexShader: '#include <common>\n#include <uv_vertex>\n#include <fog_vertex>',
    fragmentShader:
      '#include <common>\n#include <clipping_planes_fragment>\n#include <map_fragment>\n#include <roughnessmap_fragment>\n#include <normal_fragment_maps>',
  };
  mat.onBeforeCompile(shader);

  assert.ok(shader.vertexShader.includes('smoothstep(185.0,255.0,length(vViewPosition))'));
  assert.ok(shader.fragmentShader.includes('log2(min(length(_rDdx),length(_rDdy))*512.0+1e-6)'));
  assert.equal(shader.fragmentShader.includes('max(length(_rDdx),length(_rDdy))'), false);
  assert.ok(shader.fragmentShader.includes('smoothstep(6.0,8.0,_rLod)'));
  assert.ok(shader.fragmentShader.includes('float _sFade=smoothstep(0.05,0.65,_rFade);'));
  assert.ok(shader.fragmentShader.includes('_rFade>0.05?traceReliefShadow('));
  assert.ok(shader.fragmentShader.includes(',_sFade,_hLod):1.0;'));
  assert.equal(shader.fragmentShader.includes('_rFade>=0.05'), false);
  assert.equal(shader.fragmentShader.includes('uReliefNoLod'), false);
  assert.equal(shader.uniforms.uReliefNoLod, undefined);
  assert.ok(shader.fragmentShader.includes('smoothstep(140.0,220.0,length(vViewPosition)))*0.30'));
  assert.ok(shader.fragmentShader.includes('_dFade>0.002'));
  assert.ok(shader.fragmentShader.includes('float _hLod=clamp(_rLod*0.5,0.0,2.0);'));
  assert.ok(shader.fragmentShader.includes('textureLod(uReliefHeightMap,cUv,hLod).r'));
  assert.equal(RELIEF_POM_SPEC.distFadeStartM, 185);
  assert.equal(RELIEF_POM_SPEC.distFadeEndM, 255);
  assert.equal(RELIEF_POM_SPEC.lodFadeStart, 6.0);
  assert.equal(RELIEF_POM_SPEC.lodFadeEnd, 8.0);
  assert.equal(RELIEF_POM_SPEC.lodRefSize, 512);
  assert.equal(RELIEF_POM_SPEC.shadowFadeStart, 0.05);
  assert.equal(RELIEF_POM_SPEC.shadowFadeEnd, 0.65);
  assert.equal(RELIEF_POM_SPEC.detailFadeStartM, 140);
  assert.equal(RELIEF_POM_SPEC.detailFadeEndM, 220);
  assert.equal(RELIEF_POM_SPEC.detailStrength, 0.3);
});

test('reliefPomShader C^0 continuity sweep (Delta = 0.002) across dist, _rLod, and _rFade', () => {
  const delta = 0.002;
  const maxFadeDist = maxSweepStep(0, 270, delta, (d) => evalReliefFadeFromLod(d, 2.0));
  const maxShadowDist = maxSweepStep(0, 270, delta, (d) => evalReliefShadowWeight(evalReliefFadeFromLod(d, 2.0)));
  const maxDetailDist = maxSweepStep(0, 270, delta, (d) => evalReliefDetailFade(d));
  const maxFadeLod = maxSweepStep(0, 9, delta, (l) => evalReliefFadeFromLod(35, l));
  const maxShadowLod = maxSweepStep(0, 9, delta, (l) => evalReliefShadowWeight(evalReliefFadeFromLod(35, l)));
  const maxShadowFade = maxSweepStep(0, 1, delta, (f) => evalReliefShadowWeight(f));

  assert.ok(maxFadeDist <= 0.02, `dist fade step ${maxFadeDist} > 0.02`);
  assert.ok(maxShadowDist <= 0.02, `dist shadow weight step ${maxShadowDist} > 0.02`);
  assert.ok(maxDetailDist <= 0.02, `detail fade step ${maxDetailDist} > 0.02`);
  assert.ok(maxFadeLod <= 0.02, `lod fade step ${maxFadeLod} > 0.02`);
  assert.ok(maxShadowLod <= 0.02, `lod shadow weight step ${maxShadowLod} > 0.02`);
  assert.ok(maxShadowFade <= 0.02, `shadow weight step ${maxShadowFade} > 0.02`);

  assert.equal(evalReliefShadowWeight(0.05), 0);
  assert.ok(evalReliefShadowWeight(0.052) < 0.001, 'shadow weight must start smoothly at 0 above 0.05');
  assert.equal(evalReliefShadowWeight(0.65), 1);
  assert.equal(evalReliefDetailFade(221), 0);
  assert.ok(evalReliefDetailFade(140) > 0);
});

test('S2 grazing cliff invariant (35m & 120m, 75 deg) holds _rFade >= 0.99 at 904x406 and 1424x639', () => {
  const fovYRad = (61.9 * Math.PI) / 180;
  const grazingCos = Math.cos((75 * Math.PI) / 180);
  const uvTileM = 5.5;

  for (const distM of [35, 120]) {
    for (const [w, h, label] of [
      [904, 406, 'mobile_904x406_BALANCED_HIGH'],
      [1424, 639, 'mobile_1424x639_ULTRA'],
    ]) {
      const pxSpanM = (2 * distM * Math.tan(fovYRad * 0.5)) / h;
      const ddyLen = pxSpanM / uvTileM;
      const ddxLen = ddyLen / grazingCos;
      const lod = evalReliefLod(ddxLen, ddyLen);
      const rFade = evalReliefFade(distM, ddxLen, ddyLen);
      const sWeight = evalReliefShadowWeight(rFade);
      assert.ok(
        rFade >= 0.99,
        `${label} (${w}x${h}) @ ${distM}m _rFade=${rFade.toFixed(3)} < 0.99 at 75deg (lod=${lod.toFixed(2)})`
      );
      assert.ok(sWeight >= 0.99, `${label} @ ${distM}m _sFade=${sWeight.toFixed(3)} < 0.99`);
    }
  }
});

test('reliefPomShader pure JS helpers handle NaN and negative inputs safely', () => {
  assert.ok(Number.isFinite(evalReliefLod(Number.NaN, -1)));
  assert.ok(evalReliefFadeFromLod(Number.NaN, Number.NaN) >= 0);
  assert.equal(evalReliefShadowWeight(Number.NaN), 0);
  assert.ok(evalReliefDetailFade(Number.NaN) > 0);
});
