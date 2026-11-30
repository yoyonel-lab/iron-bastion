/**
 * Procedural PBR Studio + Horizon IBL Environment (PMREMGenerator) and 3-point lighting
 * for VitePress Labo 3D inspectors (`ThreeModelViewer`, `ThreeArwingInspector`).
 *
 * Ensures high-metalness PBR materials (Gold/Cyan G-Rings, Arwing nozzles, Boss hulls)
 * receive realistic specular environment reflections instead of pure black.
 */
export function createLabStudioEnvironment(THREE, renderer) {
  const pmremGen = new THREE.PMREMGenerator(renderer);
  pmremGen.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x0c1829);

  const disposableGeos = [];
  const disposableMats = [];

  const track = (geo, mat) => {
    disposableGeos.push(geo);
    disposableMats.push(mat);
    return new THREE.Mesh(geo, mat);
  };

  // Gradient sky dome: deep aerospace zenith -> luminous horizon band -> dark floor bounce
  const domeGeo = new THREE.SphereGeometry(28, 24, 16);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 zenith = vec3(0.14, 0.28, 0.56);
        vec3 horizon = vec3(1.15, 0.98, 0.78);
        vec3 nadir = vec3(0.08, 0.14, 0.24);
        vec3 col = y >= 0.0
          ? mix(horizon, zenith, pow(clamp(y, 0.0, 1.0), 0.52))
          : mix(horizon * 0.55, nadir, pow(clamp(-y, 0.0, 1.0), 0.45));
        float band = exp(-pow((y - 0.04) / 0.12, 2.0));
        col += vec3(0.75, 0.58, 0.34) * band;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(track(domeGeo, domeMat));

  // 3 HDR studio softbox panels for crisp metallic highlights (Gold + Titanium + Cyan)
  const addSoftbox = (w, h, pos, target, rgb) => {
    const geo = new THREE.PlaneGeometry(w, h);
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(rgb[0], rgb[1], rgb[2]),
      side: THREE.DoubleSide,
    });
    const m = track(geo, mat);
    m.position.set(pos[0], pos[1], pos[2]);
    m.lookAt(target[0], target[1], target[2]);
    envScene.add(m);
  };

  // Warm key softbox (upper front-left -> lustrous gold speculars)
  addSoftbox(14, 9, [-14, 13, 12], [0, 0, 0], [6.2, 5.1, 3.4]);
  // Cool azure rim softbox (back-right -> silhouette edge definition)
  addSoftbox(12, 8, [15, 8, -13], [0, 0, 0], [2.4, 4.6, 7.2]);
  // Overhead neutral-warm strip
  addSoftbox(16, 5, [0, 18, 2], [0, 0, 0], [3.4, 3.6, 4.2]);
  // Lower warm bounce card (prevents underside of rings/hulls from going dead black)
  addSoftbox(14, 10, [4, -12, 8], [0, 0, 0], [1.4, 1.15, 0.85]);

  const rt = pmremGen.fromScene(envScene, 0.032);
  for (const g of disposableGeos) g.dispose();
  for (const m of disposableMats) m.dispose();
  pmremGen.dispose();
  return rt.texture;
}

/**
 * Adds balanced 3-point studio lighting (warm key + cool rim + subtle warm bounce + hemisphere).
 */
export function createLabStudioLights(THREE, scene) {
  const key = new THREE.DirectionalLight(0xfff1d6, 2.75);
  key.position.set(-14, 18, 14);
  scene.add(key);

  const rim = new THREE.DirectionalLight(0x7fd4ff, 1.45);
  rim.position.set(16, 10, -14);
  scene.add(rim);

  const bounce = new THREE.DirectionalLight(0xffcf88, 0.55);
  bounce.position.set(8, -10, 10);
  scene.add(bounce);

  const hemi = new THREE.HemisphereLight(0xa4cdf2, 0x22364a, 0.85);
  scene.add(hemi);

  return { key, rim, bounce, hemi };
}
