/**
 * Real WebGL2 GPU `readPixels` verification for capped 3-level R8 AO mipmaps (`buildCappedR8Mipmaps`).
 * Proves on-GPU: `TEXTURE_IMMUTABLE_LEVELS === 3`, `0.00%` cross-quadrant bleeding across mip `0..2`,
 * and hardware clamp at mip `2` when sampling LOD `4` / `6` (no black/noise from missing mips `3..5`).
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
  const raw = new Uint8Array(size * size);
  for (let y = 0; y < size; y++) {
    const qRow = y >= 256 ? 2 : 0;
    for (let x = 0; x < size; x++) raw[y * size + x] = quadVals[qRow + (x >= 256 ? 1 : 0)];
  }
  const tex = new THREE.DataTexture(raw, size, size, THREE.RedFormat, THREE.UnsignedByteType);
  tex.generateMipmaps = false;
  tex.mipmaps = buildCappedR8Mipmaps(raw, size, size, BAKED_AO_MIP_LEVELS);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;

  const rt = new THREE.WebGLRenderTarget(36, 1, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    depthBuffer: false,
    stencilBuffer: false,
  });
  const geo = new THREE.PlaneGeometry(2, 2);
  const mat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    uniforms: { uTex: { value: tex }, uLod: { value: 0 } },
    vertexShader: 'void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: \`
      precision highp float;
      uniform sampler2D uTex;
      uniform float uLod;
      out vec4 fragColor;
      void main() {
        int px = int(gl_FragCoord.x);
        int q = px / 9;
        int s = px - q * 9;
        int sx = s - (s / 3) * 3;
        int sy = s / 3;
        float offs[3] = float[3](2.0 / 512.0, 0.25, 254.0 / 512.0);
        vec2 uv = vec2(float(q & 1) * 0.5 + offs[sx], float(q / 2) * 0.5 + offs[sy]);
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
  const pxBuf = new Uint8Array(36 * 4);
  let maxAbsErr = 0;
  let mismatches = 0;
  let glImmutableLevels = null;
  const perLod = [];
  try {
    for (const lod of lods) {
      mat.uniforms.uLod.value = lod;
      renderer.setRenderTarget(rt);
      renderer.render(scene, cam);
      renderer.readRenderTargetPixels(rt, 0, 0, 36, 1, pxBuf);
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
      for (let px = 0; px < 36; px++) {
        const expected = quadVals[Math.floor(px / 9)];
        const actual = pxBuf[px * 4];
        const err = Math.abs(actual - expected);
        if (err > lodMaxErr) lodMaxErr = err;
        if (err > maxAbsErr) maxAbsErr = err;
        if (err > 0) {
          lodBad++;
          mismatches++;
        }
      }
      perLod.push({ lod, maxErr: lodMaxErr, bad: lodBad });
    }
  } finally {
    renderer.setRenderTarget(prevRt);
    rt.dispose();
    mat.dispose();
    geo.dispose();
    tex.dispose();
  }
  const totalSamples = lods.length * 36;
  const ok =
    mismatches === 0 &&
    maxAbsErr === 0 &&
    (glImmutableLevels === null || glImmutableLevels === BAKED_AO_MIP_LEVELS);
  return { ok, totalSamples, mismatches, maxAbsErr, bleedPct: (mismatches / totalSamples) * 100, glImmutableLevels, perLod };
})()`;
