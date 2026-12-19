/**
 * Binary `IBAO` v1 batch encoder for `tools/ib-ao-baker`.
 * Keeps `src/entities/` + `aoAtlasUnwrapper.js` as SSOT in Node while streaming
 * compact Little-Endian geometry + UV2 chart layouts to the pure-Rust raytracer.
 */

const IBAO_MAGIC = 0x4f414249; // "IBAO" in little-endian
const IBAO_VERSION = 1;
const IBAO_FLAG_RAW_ONLY = 1;

class BinaryWriter {
  constructor(initialCap = 65536) {
    this.buf = Buffer.allocUnsafe(initialCap);
    this.pos = 0;
  }

  ensure(extra) {
    const need = this.pos + extra;
    if (need <= this.buf.length) return;
    let cap = this.buf.length;
    while (cap < need) cap *= 2;
    const next = Buffer.allocUnsafe(cap);
    this.buf.copy(next, 0, 0, this.pos);
    this.buf = next;
  }

  u8(v) {
    this.ensure(1);
    this.buf.writeUInt8(v, this.pos);
    this.pos += 1;
  }

  u16(v) {
    this.ensure(2);
    this.buf.writeUInt16LE(v, this.pos);
    this.pos += 2;
  }

  u32(v) {
    this.ensure(4);
    this.buf.writeUInt32LE(v >>> 0, this.pos);
    this.pos += 4;
  }

  f32(v) {
    this.ensure(4);
    this.buf.writeFloatLE(v, this.pos);
    this.pos += 4;
  }

  vec3(v) {
    this.f32(v.x);
    this.f32(v.y);
    this.f32(v.z);
  }

  idString(str) {
    const bytes = Buffer.from(str, 'utf8');
    this.u16(bytes.length);
    this.ensure(bytes.length);
    bytes.copy(this.buf, this.pos);
    this.pos += bytes.length;
  }

  finish() {
    return this.buf.subarray(0, this.pos);
  }
}

export function resolveMemberBvhMapping(member, geoCount, extraCount) {
  if ((member.separateBvhPerGeo || member.bvhGroups) && extraCount > 0) {
    throw new Error(
      `[ao:bake] spec '${member.id}' cannot combine separateBvhPerGeo/bvhGroups with extraOccluders`
    );
  }
  const geoToBvh = new Uint32Array(geoCount);
  if (member.separateBvhPerGeo) {
    for (let gi = 0; gi < geoCount; gi++) geoToBvh[gi] = gi;
    return { bvhCount: Math.max(1, geoCount), geoToBvh };
  }
  if (!member.bvhGroups) return { bvhCount: 1, geoToBvh };
  for (let g = 0; g < member.bvhGroups.length; g++) {
    for (const gi of member.bvhGroups[g]) geoToBvh[gi] = g;
  }
  return { bvhCount: Math.max(1, member.bvhGroups.length), geoToBvh };
}

function writeMemberJob(w, m) {
  w.idString(m.entityId);
  w.u32(m.packSize);
  w.u32(m.dstX0);
  w.u32(m.dstY0);
  w.u32(m.nRays);
  w.f32(m.maxDist);
  w.u8(m.groundPlane ? 1 : 0);
  w.f32(m.groundPlane ? m.groundPlane.y : 0);
  w.f32(m.groundPlane ? m.groundPlane.strength : 0);
  w.u32(m.bvhCount);
  w.u32(m.tris.length);
  w.u32(m.extraTris.length);
  w.u32(m.charts.length);

  for (const t of m.tris) {
    w.u32(m.geoToBvh[t.gi] || 0);
    w.vec3(t.p[0]);
    w.vec3(t.p[1]);
    w.vec3(t.p[2]);
    w.vec3(t.n[0]);
    w.vec3(t.n[1]);
    w.vec3(t.n[2]);
    w.vec3(t.fn);
  }

  for (const occ of m.extraTris) {
    w.u32(0);
    w.vec3(occ.p[0]);
    w.vec3(occ.p[1]);
    w.vec3(occ.p[2]);
    w.vec3(occ.fn);
  }

  for (const ch of m.charts) {
    w.u16(ch.id);
    w.u32(ch.members.length);
    const box = m.placed.get(ch.id);
    for (let mi = 0; mi < ch.members.length; mi++) {
      const luv = ch.localUvs[mi];
      w.u32(ch.members[mi]);
      w.f32(box.ox + luv[0][0] * m.ppm);
      w.f32(box.ox + luv[1][0] * m.ppm);
      w.f32(box.ox + luv[2][0] * m.ppm);
      w.f32(box.oy + luv[0][1] * m.ppm);
      w.f32(box.oy + luv[1][1] * m.ppm);
      w.f32(box.oy + luv[2][1] * m.ppm);
    }
  }
}

export function encodeIbaoBatch(atlases, defaults, { rawOnly = false } = {}) {
  const w = new BinaryWriter(1024 * 1024);
  w.u32(IBAO_MAGIC);
  w.u32(IBAO_VERSION);
  w.u32(atlases.length);
  w.u32(rawOnly ? IBAO_FLAG_RAW_ONLY : 0);

  w.f32(defaults.contactDist);
  w.f32(defaults.broadWeight);
  w.f32(defaults.contactWeight);
  w.f32(defaults.rayBias);
  w.f32(defaults.hemiFloor);
  w.f32(defaults.minAo);
  w.u32(defaults.dilatePasses);
  w.u32(0);

  for (const atlas of atlases) {
    w.idString(atlas.id);
    w.u32(atlas.size);
    w.u32(atlas.members.length);
    for (const member of atlas.members) writeMemberJob(w, member);
  }
  return w.finish();
}
