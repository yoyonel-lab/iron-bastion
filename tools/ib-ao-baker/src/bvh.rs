//! SAH-partitioned triangle Bounding Volume Hierarchy (BVH) for raytraced AO.
//!
//! Uses a surface-area heuristic (SAH) with 8 bins per axis, compact preorder node
//! layout (left child at `idx + 1`, right child stored inline), and Möller-Trumbore
//! ray-triangle intersection.

/// Parallel-ray determinant epsilon for Möller-Trumbore triangle intersection.
const EPS: f32 = 1e-7;
/// Minimum hit distance along a ray to suppress surface self-intersection.
const MIN_HIT_T: f32 = 1e-4;
/// Maximum number of triangles stored in a single BVH leaf node.
const MAX_LEAF_TRIS: usize = 4;
/// Number of spatial histogram bins per axis when evaluating SAH splits.
const SAH_BINS: usize = 8;
/// Minimum direction component magnitude before clamping its reciprocal in slab tests.
const INV_DIR_EPS: f32 = 1e-12;
/// Fallback reciprocal magnitude used when a ray direction component is near zero.
const INV_DIR_FALLBACK: f32 = 1e12;
/// Minimum centroid bounding span along an axis required to consider an SAH split.
const SAH_MIN_EXTENT: f32 = 1e-6;

#[inline(always)]
fn fmin(a: f32, b: f32) -> f32 {
    if a < b { a } else { b }
}

#[inline(always)]
fn fmax(a: f32, b: f32) -> f32 {
    if a > b { a } else { b }
}

#[derive(Debug, Clone, Copy)]
struct TriBounds {
    bounds: [f32; 6],
    cent: [f32; 3],
}

#[derive(Debug, Clone, Copy)]
struct PackedTri {
    v0: [f32; 3],
    e1: [f32; 3],
    e2: [f32; 3],
}

#[derive(Debug, Clone, Copy)]
struct BvhNode {
    bounds: [f32; 6],
    /// For internal nodes (`tri_count == 0`): right child index (`left` is always `idx + 1`).
    /// For leaf nodes (`tri_count > 0`): start index into `tris`.
    right_or_start: u32,
    /// `0` for internal nodes, `> 0` for leaf triangle count.
    tri_count: u32,
}

/// Compact SAH-accelerated triangle BVH for closest-hit occlusion raycasts.
#[derive(Debug, Clone)]
pub struct TriangleBvh {
    tris: Vec<PackedTri>,
    nodes: Vec<BvhNode>,
}

#[inline(always)]
fn inv_dir(d: f32) -> f32 {
    if d.abs() > INV_DIR_EPS {
        1.0 / d
    } else {
        INV_DIR_FALLBACK
    }
}

#[inline(always)]
fn ray_aabb_near(b: &[f32; 6], origin: [f32; 3], inv: [f32; 3], max_t: f32) -> f32 {
    let tx1 = (b[0] - origin[0]) * inv[0];
    let tx2 = (b[3] - origin[0]) * inv[0];
    let ty1 = (b[1] - origin[1]) * inv[1];
    let ty2 = (b[4] - origin[1]) * inv[1];
    let tz1 = (b[2] - origin[2]) * inv[2];
    let tz2 = (b[5] - origin[2]) * inv[2];
    let tmin = fmax(
        fmax(fmin(tx1, tx2), fmin(ty1, ty2)),
        fmax(fmin(tz1, tz2), 0.0),
    );
    let tmax = fmin(
        fmin(fmax(tx1, tx2), fmax(ty1, ty2)),
        fmin(fmax(tz1, tz2), max_t),
    );
    if tmin <= tmax { tmin } else { f32::INFINITY }
}

#[inline(always)]
fn ray_triangle_t(tri: &PackedTri, origin: [f32; 3], dir: [f32; 3], max_t: f32) -> Option<f32> {
    let [dx, dy, dz] = dir;
    let px = dy * tri.e2[2] - dz * tri.e2[1];
    let py = dz * tri.e2[0] - dx * tri.e2[2];
    let pz = dx * tri.e2[1] - dy * tri.e2[0];
    let det = tri.e1[0] * px + tri.e1[1] * py + tri.e1[2] * pz;
    if det > -EPS && det < EPS {
        return None;
    }
    let inv_det = 1.0 / det;
    let tx = origin[0] - tri.v0[0];
    let ty = origin[1] - tri.v0[1];
    let tz = origin[2] - tri.v0[2];
    let u = (tx * px + ty * py + tz * pz) * inv_det;
    if !(0.0..=1.0).contains(&u) {
        return None;
    }
    let qx = ty * tri.e1[2] - tz * tri.e1[1];
    let qy = tz * tri.e1[0] - tx * tri.e1[2];
    let qz = tx * tri.e1[1] - ty * tri.e1[0];
    let v = (dx * qx + dy * qy + dz * qz) * inv_det;
    if v < 0.0 || u + v > 1.0 {
        return None;
    }
    let t = (tri.e2[0] * qx + tri.e2[1] * qy + tri.e2[2] * qz) * inv_det;
    if t > MIN_HIT_T && t < max_t {
        Some(t)
    } else {
        None
    }
}

const EMPTY_BOUNDS: [f32; 6] = [
    f32::INFINITY,
    f32::INFINITY,
    f32::INFINITY,
    f32::NEG_INFINITY,
    f32::NEG_INFINITY,
    f32::NEG_INFINITY,
];

#[inline(always)]
fn grow_bounds(a: [f32; 6], b: &[f32; 6]) -> [f32; 6] {
    [
        fmin(a[0], b[0]),
        fmin(a[1], b[1]),
        fmin(a[2], b[2]),
        fmax(a[3], b[3]),
        fmax(a[4], b[4]),
        fmax(a[5], b[5]),
    ]
}

#[inline(always)]
fn half_area(b: &[f32; 6]) -> f32 {
    let dx = fmax(0.0, b[3] - b[0]);
    let dy = fmax(0.0, b[4] - b[1]);
    let dz = fmax(0.0, b[5] - b[2]);
    dx * dy + dy * dz + dz * dx
}

fn compute_range_bounds(order: &[usize], tb: &[TriBounds]) -> ([f32; 6], [f32; 6]) {
    let mut b = EMPTY_BOUNDS;
    let mut c = EMPTY_BOUNDS;
    for &t in order {
        let Some(item) = tb.get(t) else {
            continue;
        };
        b = grow_bounds(b, &item.bounds);
        c[0] = fmin(c[0], item.cent[0]);
        c[1] = fmin(c[1], item.cent[1]);
        c[2] = fmin(c[2], item.cent[2]);
        c[3] = fmax(c[3], item.cent[0]);
        c[4] = fmax(c[4], item.cent[1]);
        c[5] = fmax(c[5], item.cent[2]);
    }
    (b, c)
}

fn find_best_sah_split(
    order: &[usize],
    tb: &[TriBounds],
    cbounds: &[f32; 6],
) -> Option<(usize, f32)> {
    let mut best_cost = f32::INFINITY;
    let mut best_axis = 0usize;
    let mut best_pos = 0.0f32;
    let mut found = false;

    for axis in 0..3 {
        let cmin = cbounds[axis];
        let cmax = cbounds[axis + 3];
        let extent = cmax - cmin;
        if extent <= SAH_MIN_EXTENT {
            continue;
        }
        let scale = (SAH_BINS as f32) / extent;
        let mut bin_bounds = [EMPTY_BOUNDS; SAH_BINS];
        let mut bin_counts = [0usize; SAH_BINS];

        for &ti in order {
            let Some(item) = tb.get(ti) else {
                continue;
            };
            let raw_b = ((item.cent[axis] - cmin) * scale) as isize;
            let b_idx = raw_b.clamp(0, (SAH_BINS as isize) - 1) as usize;
            bin_counts[b_idx] += 1;
            bin_bounds[b_idx] = grow_bounds(bin_bounds[b_idx], &item.bounds);
        }

        let mut right_areas = [0.0f32; SAH_BINS - 1];
        let mut right_counts = [0usize; SAH_BINS - 1];
        let mut cur_b = EMPTY_BOUNDS;
        let mut cur_c = 0usize;
        for i in (1..SAH_BINS).rev() {
            cur_b = grow_bounds(cur_b, &bin_bounds[i]);
            cur_c += bin_counts[i];
            right_areas[i - 1] = half_area(&cur_b);
            right_counts[i - 1] = cur_c;
        }

        cur_b = EMPTY_BOUNDS;
        cur_c = 0;
        for i in 0..(SAH_BINS - 1) {
            cur_b = grow_bounds(cur_b, &bin_bounds[i]);
            cur_c += bin_counts[i];
            if cur_c == 0 || right_counts[i] == 0 {
                continue;
            }
            let cost =
                half_area(&cur_b) * (cur_c as f32) + right_areas[i] * (right_counts[i] as f32);
            if cost < best_cost {
                best_cost = cost;
                best_axis = axis;
                best_pos = cmin + ((i + 1) as f32) * (extent / (SAH_BINS as f32));
                found = true;
            }
        }
    }

    if found {
        Some((best_axis, best_pos))
    } else {
        None
    }
}

fn partition_range(order: &mut [usize], tb: &[TriBounds], axis: usize, split_pos: f32) -> usize {
    let mut i = 0usize;
    let mut j = order.len();
    while i < j {
        let ti = order[i];
        let c = tb.get(ti).map_or(0.0, |b| b.cent[axis]);
        if c < split_pos {
            i += 1;
        } else {
            j -= 1;
            order.swap(i, j);
        }
    }
    i
}

fn build_node(
    order: &mut [usize],
    base_start: usize,
    tb: &[TriBounds],
    nodes: &mut Vec<BvhNode>,
) -> u32 {
    let idx = nodes.len() as u32;
    let (bounds, cbounds) = compute_range_bounds(order, tb);
    let n = order.len();
    if n <= MAX_LEAF_TRIS {
        nodes.push(BvhNode {
            bounds,
            right_or_start: base_start as u32,
            tri_count: n as u32,
        });
        return idx;
    }

    nodes.push(BvhNode {
        bounds,
        right_or_start: 0,
        tri_count: 0,
    });

    let mut mid = if let Some((axis, split_pos)) = find_best_sah_split(order, tb, &cbounds) {
        partition_range(order, tb, axis, split_pos)
    } else {
        n >> 1
    };
    if mid == 0 || mid >= n {
        mid = n >> 1;
    }

    let (left_order, right_order) = order.split_at_mut(mid);
    let _left_idx = build_node(left_order, base_start, tb, nodes);
    let right_idx = build_node(right_order, base_start + mid, tb, nodes);
    if let Some(node) = nodes.get_mut(idx as usize) {
        node.right_or_start = right_idx;
    }
    idx
}

impl TriangleBvh {
    /// Builds an SAH-partitioned BVH from an array of triangle vertex triples `[v0, v1, v2]`.
    ///
    /// Returns an empty BVH (`node_count() == 0`) when `raw_tris` is empty.
    pub fn build(raw_tris: &[[[f32; 3]; 3]]) -> Self {
        let count = raw_tris.len();
        if count == 0 {
            return Self {
                tris: Vec::new(),
                nodes: Vec::new(),
            };
        }

        let mut tb = Vec::with_capacity(count);
        for tri in raw_tris {
            let [a, b, c] = *tri;
            tb.push(TriBounds {
                bounds: [
                    fmin(fmin(a[0], b[0]), c[0]),
                    fmin(fmin(a[1], b[1]), c[1]),
                    fmin(fmin(a[2], b[2]), c[2]),
                    fmax(fmax(a[0], b[0]), c[0]),
                    fmax(fmax(a[1], b[1]), c[1]),
                    fmax(fmax(a[2], b[2]), c[2]),
                ],
                cent: [
                    (a[0] + b[0] + c[0]) * (1.0 / 3.0),
                    (a[1] + b[1] + c[1]) * (1.0 / 3.0),
                    (a[2] + b[2] + c[2]) * (1.0 / 3.0),
                ],
            });
        }

        let mut order: Vec<usize> = (0..count).collect();
        let mut nodes = Vec::with_capacity(count * 2);
        build_node(&mut order, 0, &tb, &mut nodes);

        let mut tris = Vec::with_capacity(count);
        for ti in order {
            if let Some([a, b, c]) = raw_tris.get(ti) {
                tris.push(PackedTri {
                    v0: *a,
                    e1: [b[0] - a[0], b[1] - a[1], b[2] - a[2]],
                    e2: [c[0] - a[0], c[1] - a[1], c[2] - a[2]],
                });
            }
        }

        Self { tris, nodes }
    }

    /// Returns the total number of internal and leaf BVH nodes.
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// Traces a ray against the BVH and returns the closest hit distance in `(1e-4, max_t)`.
    ///
    /// `origin` and `dir` are world/object-space vectors; `dir` need not be unit length
    /// (returned `t` is measured in multiples of `dir`). Caller-provided `stack` is cleared
    /// and reused across queries to avoid per-ray allocations. Returns `None` if the BVH is
    /// empty or no triangle is hit within `(MIN_HIT_T, max_t)`.
    pub fn raycast_t(
        &self,
        origin: [f32; 3],
        dir: [f32; 3],
        max_t: f32,
        stack: &mut Vec<(u32, f32)>,
    ) -> Option<f32> {
        let root = self.nodes.first()?;
        let inv = [inv_dir(dir[0]), inv_dir(dir[1]), inv_dir(dir[2])];
        let root_t = ray_aabb_near(&root.bounds, origin, inv, max_t);
        if root_t.is_infinite() {
            return None;
        }

        let mut best_t = max_t;
        let mut hit = false;
        stack.clear();
        stack.push((0, root_t));

        while let Some((node_idx, node_t)) = stack.pop() {
            if node_t > best_t {
                continue;
            }
            let Some(node) = self.nodes.get(node_idx as usize) else {
                continue;
            };
            if node.tri_count > 0 {
                let start = node.right_or_start as usize;
                let end = start.saturating_add(node.tri_count as usize);
                if let Some(slice) = self.tris.get(start..end) {
                    for tri in slice {
                        if let Some(t) = ray_triangle_t(tri, origin, dir, best_t) {
                            best_t = t;
                            hit = true;
                        }
                    }
                }
                continue;
            }

            let l = node_idx + 1;
            let r = node.right_or_start;
            let dl = self.nodes.get(l as usize).map_or(f32::INFINITY, |n| {
                ray_aabb_near(&n.bounds, origin, inv, best_t)
            });
            let dr = self.nodes.get(r as usize).map_or(f32::INFINITY, |n| {
                ray_aabb_near(&n.bounds, origin, inv, best_t)
            });
            if dl < dr {
                if dr < f32::INFINITY {
                    stack.push((r, dr));
                }
                if dl < f32::INFINITY {
                    stack.push((l, dl));
                }
            } else {
                if dl < f32::INFINITY {
                    stack.push((l, dl));
                }
                if dr < f32::INFINITY {
                    stack.push((r, dr));
                }
            }
        }

        if hit { Some(best_t) } else { None }
    }
}
