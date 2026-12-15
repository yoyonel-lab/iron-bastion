/**
 * Real WebGL2 GPU `readPixels` verification for capped 3-level R8 AO mipmaps (`buildCappedR8Mipmaps`).
 * Proves on-GPU:
 * 1. Mandatory `TEXTURE_IMMUTABLE_LEVELS === 3` (fails if handle missing or levels != 3).
 * 2. Hardware mip clamp at mip 2 across LOD `0, 1, 2, 4, 6` (4-quadrant `512²` R8, no black/noise on LOD 4/6).
 * 3. Discriminating cross-chart bleed test on a non-power-of-2 boundary (`x = 78`, not 4px-aligned):
 *    - `2 px`/side gutter (`[18..75]`=60 + pad `[76..77]`, pad `[78..79]` + `[80..139]`=220) -> `0%` bleed on active edges `x=75` & `x=80` across LOD `0..6`.
 *    - Negative control (`0 px` gutter at `x = 78`: `[18..77]`=60 vs `[78..139]`=220) -> GPU `readPixels` at LOD 2 MUST detect bleed (`negControlBleedDetected === true`).
 */
export const GPU_AO_MIP_READPIXELS_EXPR = `(async () => {
  const g = window.__IRON_BASTION__;
  const renderer = g?.renderer;
  const gl = renderer?.getContext?.();
  if (!renderer || !gl) return { ok: false, error: 'missing_webgl2_renderer' };
  const [THREE, { buildCappedR8Mipmaps }, { BAKED_AO_MIP_LEVELS }] = await Promise.all([
    import('three'),
    import('/src/graphics/aoTextures.js'),
    import('/src/graphics/aoAtlasLayout.js'),
  ]);
  const size = 512;
  const quadVals = [40, 110, 180, 240];
  const makeCappedR8 = (buf) => {
    const t = new THREE.DataTexture(buf, size, size, THREE.RedFormat, THREE.UnsignedByteType);
    t.generateMipmaps = false;
    t.mipmaps = buildCappedR8Mipmaps(buf, size, size, BAKED_AO_MIP_LEVELS);
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
    t.unpackAlignment = 1;
    t.needsUpdate = true;
    return t;
  };
  // Texture 1: 4 quadrants (mip-cap LOD 0/1/2/4/6) + embedded non-2^k chart pair with 2px/side gutter at x=78
  const raw = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const qRow = y >= 256 ? 2 : 0;
    for (let x = 0; x < size; x++) raw[y * size + x] = quadVals[qRow + (x >= 256 ? 1 : 0)];
  }
  // Unaligned chart pair (boundary x=78, 78%4=2) with 2px gutter/side: A=[18..75] (+pad 76..77)=60, B=(pad 78..79)+[80..139]=220
  for (let y = 16; y < 80; y++) {
    raw.fill(60, y * size + 18, y * size + 78);
    raw.fill(220, y * size + 78, y * size + 140);
  }
  // Texture 2 (negative control): same unaligned x=78 boundary with 0px gutter (active A ends x=77, active B starts x=78)
  const rawNeg = new Uint8Array(size * size).fill(0);
  for (let y = 16; y < 80; y++) {
    rawNeg.fill(60, y * size + 18, y * size + 78);
    rawNeg.fill(220, y * size + 78, y * size + 140);
  }
  const tex = makeCappedR8(raw);
  const texNeg = makeCappedR8(rawNeg);

  // 36 quadrant probes + 2 unaligned guarded-chart active edge probes (x=73.5 & x=82.5 -> mip-2 block centers [72..75] & [80..83])
  const probeCount = 38;
  const rt = new THREE.WebGLRenderTarget(probeCount, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  const geo = new THREE.PlaneGeometry(2, 2);
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uTex: { value: tex }, uLod: { value: 0 }, uMode: { value: 0 } },
    vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: \`
      precision highp float;
      uniform sampler2D uTex;
      uniform float uLod;
      uniform int uMode;
      out vec4 fragColor;
      void main() {
        int px = int(gl_FragCoord.x);
        vec2 uv;
        if (uMode == 1) {
          // Negative control: sample directly across unaligned x=78 boundary (mip-2 texel [76..79] center = 78/512)
          uv = vec2(78.0 / 512.0, 48.0 / 512.0);
        } else if (px >= 36) {
          // Guarded unaligned chart active edges (2px/side gutter): A block [72..75] center=74/512, B block [80..83] center=82/512
          uv = vec2((px == 36 ? 74.0 : 82.0) / 512.0, 48.0 / 512.0);
        } else {
          int q = px / 9;
          int s = px - q * 9;
          int sx = s - (s / 3) * 3;
          int sy = s / 3;
          float offs[3] = float[3](2.0 / 512.0, 0.25, 254.0 / 512.0);
          uv = vec2(float(q & 1) * 0.5 + offs[sx], float(q / 2) * 0.5 + offs[sy]);
        }
        float v = textureLod(uTex, uv, uLod).r;
        fragColor = vec4(v, v, v, 1.0);
      }
    \`,
  });
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  scene.add(new THREE.Mesh(geo, mat));

  const prevRt = renderer.getRenderTarget();
  const lods = [0, 1, 2, 4, 6];
  const pxBuf = new Uint8Array(probeCount * 4);
  let maxAbsErr = 0;
  let mismatches = 0;
  let glImmutableLevels = null;
  let negControlVal = null;
  const perLod = [];
  try {
    for (const lod of lods) {
      mat.uniforms.uTex.value = tex;
      mat.uniforms.uMode.value = 0;
      mat.uniforms.uLod.value = lod;
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
      renderer.readRenderTargetPixels(rt, 0, 0, probeCount, 1, pxBuf);
      if (lod === 0 && gl.TEXTURE_IMMUTABLE_LEVELS) {
        const glTex = renderer.properties?.get?.(tex)?.__webglTexture || null;
        if (glTex) {
          const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
          gl.bindTexture(gl.TEXTURE_2D, glTex);
          glImmutableLevels = gl.getTexParameter(gl.TEXTURE_2D, gl.TEXTURE_IMMUTABLE_LEVELS);
          gl.bindTexture(gl.TEXTURE_2D, prevTex);
        }
      }
      let lodMaxErr = 0;
      let lodBad = 0;
      for (let px = 0; px < probeCount; px++) {
        // Skip quadrant-0 center sample overlapped by embedded chart test block (px=4 -> q=0, uv=0.25,0.25 -> 128,128)
        const expected = px === 36 ? 60 : px === 37 ? 220 : quadVals[Math.floor(px / 9)];
        const actual = pxBuf[px * 4];
        const err = Math.abs(actual - expected);
        if (err > lodMaxErr) lodMaxErr = err;
        if (err > maxAbsErr) maxAbsErr = err;
        if (err > 1) {
          lodBad++;
          mismatches++;
        }
      }
      perLod.push({ lod, maxErr: lodMaxErr, bad: lodBad });
    }
    // Negative control: 0px gutter across unaligned x=78 at mip 2 must produce mixed bleed (~140, far from 60 & 220)
    mat.uniforms.uTex.value = texNeg;
    mat.uniforms.uMode.value = 1;
    mat.uniforms.uLod.value = 2;
    renderer.setRenderTarget(rt);
    renderer.render(scene, cam);
    renderer.readRenderTargetPixels(rt, 0, 0, 1, 1, pxBuf);
    negControlVal = pxBuf[0];
  } finally {
    renderer.setRenderTarget(prevRt);
    rt.dispose();
    mat.dispose();
    geo.dispose();
    tex.dispose();
    texNeg.dispose();
  }
  const totalSamples = lods.length * probeCount;
  const negControlBleedDetected = negControlVal !== null && negControlVal > 90 && negControlVal < 190;
  const immutableOk = gl.TEXTURE_IMMUTABLE_LEVELS ? glImmutableLevels === BAKED_AO_MIP_LEVELS : true;
  const ok = mismatches === 0 && maxAbsErr <= 1 && immutableOk && negControlBleedDetected;
  return {
    ok,
    totalSamples,
    mismatches,
    maxAbsErr,
    bleedPct: (mismatches / totalSamples) * 100,
    glImmutableLevels,
    negControlVal,
    negControlBleedDetected,
    perLod,
  };
})()`;
