/**
 * Reads baked Vertex AO (`aAoOcc` Uint8 normalized, inverted `1 - ao`) and `aoMap`
 * attachments on a Three.js object subtree for live Labo 3D telemetry.
 */
export function computeGeometryAoStats(root) {
  if (!root) {
    return { verts: 0, bakedVerts: 0, bytes: 0, minAo: 1, meanAo: 1, maxAo: 1, aoMapCount: 0 };
  }
  const seenGeos = new Set();
  const seenMats = new Set();
  let verts = 0;
  let bakedVerts = 0;
  let minAo = 1;
  let maxAo = 0;
  let sumAo = 0;
  let aoMapCount = 0;

  root.traverse((obj) => {
    if (!obj.isMesh || !obj.visible) return;
    const geo = obj.geometry;
    if (geo && !seenGeos.has(geo)) {
      seenGeos.add(geo);
      const pos = geo.attributes?.position;
      const count = pos ? pos.count : 0;
      verts += count;
      const occ = geo.attributes?.aAoOcc;
      if (occ && occ.count > 0) {
        bakedVerts += occ.count;
        for (let i = 0; i < occ.count; i++) {
          const ao = Math.max(0, Math.min(1, 1 - occ.getX(i)));
          if (ao < minAo) minAo = ao;
          if (ao > maxAo) maxAo = ao;
          sumAo += ao;
        }
      }
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      if (!m || seenMats.has(m)) continue;
      seenMats.add(m);
      if (m.aoMap) aoMapCount++;
    }
  });

  if (bakedVerts === 0) {
    return { verts, bakedVerts: 0, bytes: 0, minAo: 1, meanAo: 1, maxAo: 1, aoMapCount };
  }
  return {
    verts,
    bakedVerts,
    bytes: bakedVerts, // Uint8BufferAttribute = 1 byte / vertex
    minAo,
    meanAo: sumAo / bakedVerts,
    maxAo,
    aoMapCount,
  };
}
