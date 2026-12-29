"""Pure-Python Float64 Bishop (Parallel Transport) corridor rail math mirroring `src/core/corridorSpline.js`.

Zero `bpy` imports so it can run anywhere (Blender, `tests/corridor_spline_parity.test.mjs`, `tests/blender/test_addon_suite.py`).
"""

import math

BISHOP_FRAME_MODE = "bishop_parallel_transport"
MIN_BRANCH_TELEGRAPH_LEAD_S = 315.0
DEFAULT_CORRIDOR_LUT_STEPS = 64
DANGEROUS_BRANCH_KEYS = frozenset({"__proto__", "constructor", "prototype"})
DEFAULT_CORRIDOR_BOUNDS = {"boundX": 26.0, "minY": 2.2, "maxY": 20.5}

_DEG2RAD = math.pi / 180.0
_EPS = 1e-12


def _clamp(value, lo, hi):
    if value < lo:
        return lo
    if value > hi:
        return hi
    return value


def _smootherstep01(x):
    t = _clamp(x, 0.0, 1.0)
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def _normalize3(vx, vy, vz, fb_x=0.0, fb_y=1.0, fb_z=0.0):
    length = math.sqrt(vx * vx + vy * vy + vz * vz)
    if length > _EPS:
        return (vx / length, vy / length, vz / length)
    return (fb_x, fb_y, fb_z)


def compute_monotone_slopes(xs, ys, clamp_boundary_zero=False):
    """Compute Fritsch-Carlson monotone cubic Hermite slopes over `(xs, ys)`."""
    n = len(xs)
    m = [0.0] * n
    if n < 2:
        return m
    d = [0.0] * (n - 1)
    for i in range(n - 1):
        dx = xs[i + 1] - xs[i]
        d[i] = (ys[i + 1] - ys[i]) / dx if dx > _EPS else 0.0
    if not clamp_boundary_zero:
        m[0] = d[0]
        m[n - 1] = d[n - 2]
    for i in range(1, n - 1):
        m[i] = 0.5 * (d[i - 1] + d[i]) if d[i - 1] * d[i] > 0.0 else 0.0
    for i in range(n - 1):
        if abs(d[i]) <= _EPS:
            m[i] = 0.0
            m[i + 1] = 0.0
            continue
        a = m[i] / d[i]
        b = m[i + 1] / d[i]
        sq = a * a + b * b
        if sq > 9.0:
            scale = 3.0 / math.sqrt(sq)
            m[i] = scale * a * d[i]
            m[i + 1] = scale * b * d[i]
    return m


def eval_hermite(xs, ys, ms, x):
    """Evaluate a cubic Hermite spline at `x` with binary-search interval lookup."""
    n = len(xs)
    if n == 0:
        return 0.0
    if n == 1 or x <= xs[0]:
        return float(ys[0])
    if x >= xs[n - 1]:
        return float(ys[n - 1])
    lo = 0
    hi = n - 1
    while lo + 1 < hi:
        mid = (lo + hi) >> 1
        if xs[mid] <= x:
            lo = mid
        else:
            hi = mid
    h = xs[hi] - xs[lo]
    if h <= _EPS:
        return float(ys[lo])
    t = (x - xs[lo]) / h
    t2 = t * t
    t3 = t2 * t
    return (
        (2.0 * t3 - 3.0 * t2 + 1.0) * ys[lo]
        + (t3 - 2.0 * t2 + t) * h * ms[lo]
        + (-2.0 * t3 + 3.0 * t2) * ys[hi]
        + (t3 - t2) * h * ms[hi]
    )


def eval_hermite_deriv(xs, ys, ms, x):
    """Evaluate exact analytical derivative of a cubic Hermite spline at `x`."""
    n = len(xs)
    if n < 2 or not math.isfinite(x) or x <= xs[0] or x >= xs[n - 1]:
        return 0.0
    lo = 0
    hi = n - 1
    while lo + 1 < hi:
        mid = (lo + hi) >> 1
        if xs[mid] <= x:
            lo = mid
        else:
            hi = mid
    h = xs[hi] - xs[lo]
    if h <= _EPS:
        return 0.0
    t = (x - xs[lo]) / h
    t2 = t * t
    return (
        (6.0 * t2 - 6.0 * t) * ys[lo]
        + (3.0 * t2 - 4.0 * t + 1.0) * h * ms[lo]
        + (-6.0 * t2 + 6.0 * t) * ys[hi]
        + (3.0 * t2 - 2.0 * t) * h * ms[hi]
    ) / h


def eval_cubic_pos_tan(ctrl, seg_idx, t):
    """Evaluate position and unnormalized forward tangent on cubic Bézier segment `seg_idx`."""
    o = seg_idx * 12
    mt = 1.0 - t
    mt2 = mt * mt
    t2 = t * t
    b0 = mt2 * mt
    b1 = 3.0 * mt2 * t
    b2 = 3.0 * mt * t2
    b3 = t2 * t

    p0x, p0y, p0z = ctrl[o], ctrl[o + 1], ctrl[o + 2]
    p1x, p1y, p1z = ctrl[o + 3], ctrl[o + 4], ctrl[o + 5]
    p2x, p2y, p2z = ctrl[o + 6], ctrl[o + 7], ctrl[o + 8]
    p3x, p3y, p3z = ctrl[o + 9], ctrl[o + 10], ctrl[o + 11]

    px = b0 * p0x + b1 * p1x + b2 * p2x + b3 * p3x
    py = b0 * p0y + b1 * p1y + b2 * p2y + b3 * p3y
    pz = b0 * p0z + b1 * p1z + b2 * p2z + b3 * p3z

    d0 = 3.0 * mt2
    d1 = 6.0 * mt * t
    d2 = 3.0 * t2
    tx = d0 * (p1x - p0x) + d1 * (p2x - p1x) + d2 * (p3x - p2x)
    ty = d0 * (p1y - p0y) + d1 * (p2y - p1y) + d2 * (p3y - p2y)
    tz = d0 * (p1z - p0z) + d1 * (p2z - p1z) + d2 * (p3z - p2z)
    return (px, py, pz), (tx, ty, tz)


def init_first_up(t0):
    """Initialize twist-free Bishop up vector orthogonal to starting unit tangent `t0`."""
    ref_x = 0.0
    ref_y = 0.0 if abs(t0[1]) > 0.999 else 1.0
    ref_z = 1.0 if abs(t0[1]) > 0.999 else 0.0
    rx = t0[1] * ref_z - t0[2] * ref_y
    ry = t0[2] * ref_x - t0[0] * ref_z
    rz = t0[0] * ref_y - t0[1] * ref_x
    r_len = math.sqrt(rx * rx + ry * ry + rz * rz) or 1.0
    nrx, nry, nrz = rx / r_len, ry / r_len, rz / r_len
    ux = nry * t0[2] - nrz * t0[1]
    uy = nrz * t0[0] - nrx * t0[2]
    uz = nrx * t0[1] - nry * t0[0]
    return _normalize3(ux, uy, uz, 0.0, 1.0, 0.0)


def transport_bishop_up(prev_t, prev_u, next_t):
    """Parallel-transport `prev_u` from `prev_t` to `next_t` via Rodrigues rotation + Gram-Schmidt."""
    vx = prev_t[1] * next_t[2] - prev_t[2] * next_t[1]
    vy = prev_t[2] * next_t[0] - prev_t[0] * next_t[2]
    vz = prev_t[0] * next_t[1] - prev_t[1] * next_t[0]
    sin_a = math.sqrt(vx * vx + vy * vy + vz * vz)
    cos_a = _clamp(prev_t[0] * next_t[0] + prev_t[1] * next_t[1] + prev_t[2] * next_t[2], -1.0, 1.0)
    ux, uy, uz = prev_u[0], prev_u[1], prev_u[2]
    if sin_a > _EPS:
        ax, ay, az = vx / sin_a, vy / sin_a, vz / sin_a
        cx = ay * uz - az * uy
        cy = az * ux - ax * uz
        cz = ax * uy - ay * ux
        dot_au = ax * ux + ay * uy + az * uz
        omc = 1.0 - cos_a
        ux = ux * cos_a + cx * sin_a + ax * dot_au * omc
        uy = uy * cos_a + cy * sin_a + ay * dot_au * omc
        uz = uz * cos_a + cz * sin_a + az * dot_au * omc
    dot_ut = ux * next_t[0] + uy * next_t[1] + uz * next_t[2]
    ux -= next_t[0] * dot_ut
    uy -= next_t[1] * dot_ut
    uz -= next_t[2] * dot_ut
    return _normalize3(ux, uy, uz, 0.0, 1.0, 0.0)


def finite_or(value, fallback):
    if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
        return float(value)
    return float(fallback)


_finite_or = finite_or


def _require_finite_vec3(raw):
    if not isinstance(raw, (list, tuple)) or len(raw) != 3:
        raise ValueError("Non-finite corridorSpline coordinate")
    out = []
    for v in raw:
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v):
            raise ValueError("Non-finite corridorSpline coordinate")
        out.append(float(v))
    return out


def _build_attribute_splines(pts):
    n = len(pts)
    xs = [float(i) for i in range(n)]
    rolls = [_finite_or(p.get("rollDeg"), 0.0) * _DEG2RAD for p in pts]
    widths = [_finite_or(p.get("halfWidth"), DEFAULT_CORRIDOR_BOUNDS["boundX"]) for p in pts]
    min_ys = [_finite_or(p.get("minY"), DEFAULT_CORRIDOR_BOUNDS["minY"]) for p in pts]
    max_ys = [_finite_or(p.get("maxY"), DEFAULT_CORRIDOR_BOUNDS["maxY"]) for p in pts]
    speeds = [_finite_or(p.get("speedMul"), 1.0) for p in pts]
    return {
        "xs": xs,
        "rolls": rolls,
        "rollM": compute_monotone_slopes(xs, rolls),
        "widths": widths,
        "widthM": compute_monotone_slopes(xs, widths),
        "minYs": min_ys,
        "minYM": compute_monotone_slopes(xs, min_ys),
        "maxYs": max_ys,
        "maxYM": compute_monotone_slopes(xs, max_ys),
        "speeds": speeds,
        "speedM": compute_monotone_slopes(xs, speeds),
    }


def _write_sample_attrs(attrs, idx, sp, u_knot):
    o = idx * 5
    xs = sp["xs"]
    attrs[o] = eval_hermite(xs, sp["rolls"], sp["rollM"], u_knot)
    attrs[o + 1] = eval_hermite(xs, sp["widths"], sp["widthM"], u_knot)
    attrs[o + 2] = eval_hermite(xs, sp["minYs"], sp["minYM"], u_knot)
    attrs[o + 3] = eval_hermite(xs, sp["maxYs"], sp["maxYM"], u_knot)
    attrs[o + 4] = eval_hermite(xs, sp["speeds"], sp["speedM"], u_knot)


def compile_corridor_spline(corridor_def):
    """Compile a `schemaVersion: 2` `corridorSpline` dict into a Float64 Bishop arc-length LUT."""
    pts = corridor_def["points"]
    seg_count = len(pts) - 1
    if seg_count < 1:
        raise ValueError("corridorSpline.points requires at least 2 control points")
    raw_steps = finite_or(corridor_def.get("lutStepsPerSeg"), DEFAULT_CORRIDOR_LUT_STEPS)
    if raw_steps <= 0.0:
        raw_steps = float(DEFAULT_CORRIDOR_LUT_STEPS)
    steps_per_seg = int(_clamp(math.floor(raw_steps), 8, 256))
    sample_count = seg_count * steps_per_seg + 1

    ctrl = [0.0] * (seg_count * 12)
    for s in range(seg_count):
        a = pts[s]
        b = pts[s + 1]
        o = s * 12
        ctrl[o : o + 3] = _require_finite_vec3(a["co"])
        ctrl[o + 3 : o + 6] = _require_finite_vec3(a["handleRight"])
        ctrl[o + 6 : o + 9] = _require_finite_vec3(b["handleLeft"])
        ctrl[o + 9 : o + 12] = _require_finite_vec3(b["co"])

    s_lut = [0.0] * sample_count
    pos = [0.0] * (sample_count * 3)
    tan = [0.0] * (sample_count * 3)
    up = [0.0] * (sample_count * 3)
    attrs = [0.0] * (sample_count * 5)
    sp = _build_attribute_splines(pts)

    p_cur, t_raw = eval_cubic_pos_tan(ctrl, 0, 0.0)
    t_cur = _normalize3(t_raw[0], t_raw[1], t_raw[2], 0.0, 0.0, -1.0)
    u_cur = init_first_up(t_cur)
    pos[0:3] = p_cur
    tan[0:3] = t_cur
    up[0:3] = u_cur
    _write_sample_attrs(attrs, 0, sp, 0.0)

    acc = 0.0
    min_floor_y = p_cur[1]
    max_floor_y = p_cur[1]
    prev_p = p_cur
    prev_t = t_cur
    prev_u = u_cur

    for seg in range(seg_count):
        for k in range(1, steps_per_seg + 1):
            idx = seg * steps_per_seg + k
            t = k / float(steps_per_seg)
            p_cur, t_raw = eval_cubic_pos_tan(ctrl, seg, t)
            t_cur = _normalize3(t_raw[0], t_raw[1], t_raw[2], prev_t[0], prev_t[1], prev_t[2])
            u_cur = transport_bishop_up(prev_t, prev_u, t_cur)
            acc += math.sqrt(
                (p_cur[0] - prev_p[0]) ** 2 + (p_cur[1] - prev_p[1]) ** 2 + (p_cur[2] - prev_p[2]) ** 2
            )
            s_lut[idx] = acc
            o3 = idx * 3
            pos[o3 : o3 + 3] = p_cur
            tan[o3 : o3 + 3] = t_cur
            up[o3 : o3 + 3] = u_cur
            _write_sample_attrs(attrs, idx, sp, seg + t)
            if p_cur[1] < min_floor_y:
                min_floor_y = p_cur[1]
            if p_cur[1] > max_floor_y:
                max_floor_y = p_cur[1]
            prev_p = p_cur
            prev_t = t_cur
            prev_u = u_cur

    return {
        "frameMode": corridor_def.get("frameMode") or BISHOP_FRAME_MODE,
        "segCount": seg_count,
        "stepsPerSeg": steps_per_seg,
        "sampleCount": sample_count,
        "totalLength": acc,
        "minFloorY": min_floor_y,
        "maxFloorY": max_floor_y,
        "ctrl": ctrl,
        "sLut": s_lut,
        "pos": pos,
        "tan": tan,
        "up": up,
        "attrs": attrs,
    }


def compile_branch_delta(branch_id, branch_def, start_s, reconverge_s):
    """Compile a C1-reconvergent branch `splineDelta` with zero-clamped endpoints at `f = 0, 1`."""
    raw = branch_def.get("splineDelta") if isinstance(branch_def, dict) else None
    raw_list = raw if isinstance(raw, list) else []
    speed_mul = _finite_or(branch_def.get("speedMul") if isinstance(branch_def, dict) else None, 1.0)
    reward_bonus = _finite_or(branch_def.get("rewardBonus") if isinstance(branch_def, dict) else None, 0.0)
    if not raw_list:
        return {
            "branchId": branch_id,
            "startS": float(start_s),
            "reconvergeS": float(reconverge_s),
            "speedMul": speed_mul,
            "rewardBonus": reward_bonus,
            "hasDelta": False,
            "fKeys": None,
            "duVals": None,
            "dvVals": None,
            "dRollVals": None,
            "dWidthVals": None,
            "duM": None,
            "dvM": None,
            "dRollM": None,
            "dWidthM": None,
        }

    interior = []
    for i, pt in enumerate(raw_list):
        if not isinstance(pt, dict):
            continue
        if (
            isinstance(pt.get("f"), (int, float))
            and not isinstance(pt.get("f"), bool)
            and math.isfinite(pt["f"])
        ):
            f_raw = float(pt["f"])
        elif (
            isinstance(pt.get("sFrac"), (int, float))
            and not isinstance(pt.get("sFrac"), bool)
            and math.isfinite(pt["sFrac"])
        ):
            f_raw = float(pt["sFrac"])
        else:
            f_raw = (i + 1) / float(len(raw_list) + 1)
        interior.append(
            {
                "f": _clamp(f_raw, 0.01, 0.99),
                "du": _finite_or(pt.get("du"), 0.0),
                "dv": _finite_or(pt.get("dv"), 0.0),
                "dRoll": _finite_or(pt.get("dRollDeg"), 0.0) * _DEG2RAD,
                "dWidth": _finite_or(pt.get("dHalfWidth"), 0.0),
            }
        )
    raw_sorted = sorted(interior, key=lambda item: item["f"])
    deduped = []
    for item in raw_sorted:
        if deduped and abs(item["f"] - deduped[-1]["f"]) <= 1e-5:
            deduped[-1] = item
        else:
            deduped.append(item)
    interior = deduped

    n = len(interior) + 2
    f_keys = [0.0] * n
    du_vals = [0.0] * n
    dv_vals = [0.0] * n
    d_roll_vals = [0.0] * n
    d_width_vals = [0.0] * n
    f_keys[0] = 0.0
    f_keys[n - 1] = 1.0
    for i, item in enumerate(interior):
        f_keys[i + 1] = item["f"]
        du_vals[i + 1] = item["du"]
        dv_vals[i + 1] = item["dv"]
        d_roll_vals[i + 1] = item["dRoll"]
        d_width_vals[i + 1] = item["dWidth"]

    return {
        "branchId": branch_id,
        "startS": float(start_s),
        "reconvergeS": float(reconverge_s),
        "speedMul": speed_mul,
        "rewardBonus": reward_bonus,
        "hasDelta": True,
        "fKeys": f_keys,
        "duVals": du_vals,
        "dvVals": dv_vals,
        "dRollVals": d_roll_vals,
        "dWidthVals": d_width_vals,
        "duM": compute_monotone_slopes(f_keys, du_vals, True),
        "dvM": compute_monotone_slopes(f_keys, dv_vals, True),
        "dRollM": compute_monotone_slopes(f_keys, d_roll_vals, True),
        "dWidthM": compute_monotone_slopes(f_keys, d_width_vals, True),
    }


def _find_lut_interval(s_lut, s):
    last = len(s_lut) - 1
    if s <= s_lut[0]:
        return 0
    if s >= s_lut[last]:
        return last - 1
    lo = 0
    hi = last
    while lo + 1 < hi:
        mid = (lo + hi) >> 1
        if s_lut[mid] <= s:
            lo = mid
        else:
            hi = mid
    return lo


def _apply_roll(rbx, rby, rbz, ubx, uby, ubz, roll_rad):
    if roll_rad == 0.0:
        return (rbx, rby, rbz), (ubx, uby, ubz)
    c = math.cos(roll_rad)
    sn = math.sin(roll_rad)
    rx = rbx * c + ubx * sn
    ry = rby * c + uby * sn
    rz = rbz * c + ubz * sn
    ux = ubx * c - rbx * sn
    uy = uby * c - rby * sn
    uz = ubz * c - rbz * sn
    return (rx, ry, rz), (ux, uy, uz)


def _apply_branch_tangent(ddu_ds, ddv_ds, rbx, rby, rbz, ubx, uby, ubz, frame):
    prev_t = (frame["tx"], frame["ty"], frame["tz"])
    next_t = _normalize3(
        prev_t[0] + ddu_ds * rbx + ddv_ds * ubx,
        prev_t[1] + ddu_ds * rby + ddv_ds * uby,
        prev_t[2] + ddu_ds * rbz + ddv_ds * ubz,
        prev_t[0],
        prev_t[1],
        prev_t[2],
    )
    next_u_b = transport_bishop_up(prev_t, (ubx, uby, ubz), next_t)
    frame["tx"], frame["ty"], frame["tz"] = next_t
    nrx, nry, nrz = _normalize3(
        next_t[1] * next_u_b[2] - next_t[2] * next_u_b[1],
        next_t[2] * next_u_b[0] - next_t[0] * next_u_b[2],
        next_t[0] * next_u_b[1] - next_t[1] * next_u_b[0],
        1.0,
        0.0,
        0.0,
    )
    nux = nry * next_t[2] - nrz * next_t[1]
    nuy = nrz * next_t[0] - nrx * next_t[2]
    nuz = nrx * next_t[1] - nry * next_t[0]
    (rx, ry, rz), (ux, uy, uz) = _apply_roll(nrx, nry, nrz, nux, nuy, nuz, frame["rollRad"])
    frame["rx"], frame["ry"], frame["rz"] = rx, ry, rz
    frame["ux"], frame["uy"], frame["uz"] = ux, uy, uz


def _apply_branch_override(branch, s, rbx, rby, rbz, ubx, uby, ubz, frame):
    span = branch["reconvergeS"] - branch["startS"]
    if not (math.isfinite(span) and span > _EPS and math.isfinite(s)) or s < branch["startS"] or s > branch["reconvergeS"]:
        return
    f = _clamp((s - branch["startS"]) / span, 0.0, 1.0)
    if branch["speedMul"] != 1.0:
        env = _smootherstep01(f / 0.15) * (1.0 - _smootherstep01((f - 0.85) / 0.15))
        frame["speedMul"] *= 1.0 + (branch["speedMul"] - 1.0) * env
    if not branch["hasDelta"] or not branch["fKeys"]:
        return
    f_keys = branch["fKeys"]
    du = eval_hermite(f_keys, branch["duVals"], branch["duM"], f)
    dv = eval_hermite(f_keys, branch["dvVals"], branch["dvM"], f)
    ddu_ds = eval_hermite_deriv(f_keys, branch["duVals"], branch["duM"], f) / span
    ddv_ds = eval_hermite_deriv(f_keys, branch["dvVals"], branch["dvM"], f) / span
    d_roll = eval_hermite(f_keys, branch["dRollVals"], branch["dRollM"], f)
    d_width = eval_hermite(f_keys, branch["dWidthVals"], branch["dWidthM"], f)
    frame["px"] += rbx * du + ubx * dv
    frame["py"] += rby * du + uby * dv
    frame["pz"] += rbz * du + ubz * dv
    if d_roll != 0.0:
        frame["rollRad"] += d_roll
    if abs(ddu_ds) > _EPS or abs(ddv_ds) > _EPS:
        _apply_branch_tangent(ddu_ds, ddv_ds, rbx, rby, rbz, ubx, uby, ubz, frame)
    elif d_roll != 0.0:
        (rx, ry, rz), (ux, uy, uz) = _apply_roll(rbx, rby, rbz, ubx, uby, ubz, frame["rollRad"])
        frame["rx"], frame["ry"], frame["rz"] = rx, ry, rz
        frame["ux"], frame["uy"], frame["uz"] = ux, uy, uz
    frame["halfWidth"] = max(8.0, frame["halfWidth"] + d_width)
    frame["floorY"] = frame["py"]


def evaluate_corridor_spline(compiled, s, active_branch=None):
    """Evaluate a compiled Bishop corridor spline at arc-length `s` (Three.js Y-up space)."""
    clamped_s = _clamp(_finite_or(s, 0.0), 0.0, compiled["totalLength"])
    s_lut = compiled["sLut"]
    pos = compiled["pos"]
    tan = compiled["tan"]
    up = compiled["up"]
    attrs = compiled["attrs"]

    lo = _find_lut_interval(s_lut, clamped_s)
    hi = lo + 1
    s0 = s_lut[lo]
    s1 = s_lut[hi]
    frac = (clamped_s - s0) / (s1 - s0) if (s1 - s0) > _EPS else 0.0
    o0 = lo * 3
    o1 = hi * 3

    px = pos[o0] + (pos[o1] - pos[o0]) * frac
    py = pos[o0 + 1] + (pos[o1 + 1] - pos[o0 + 1]) * frac
    pz = pos[o0 + 2] + (pos[o1 + 2] - pos[o0 + 2]) * frac

    tx, ty, tz = _normalize3(
        tan[o0] + (tan[o1] - tan[o0]) * frac,
        tan[o0 + 1] + (tan[o1 + 1] - tan[o0 + 1]) * frac,
        tan[o0 + 2] + (tan[o1 + 2] - tan[o0 + 2]) * frac,
        0.0,
        0.0,
        -1.0,
    )

    ubx = up[o0] + (up[o1] - up[o0]) * frac
    uby = up[o0 + 1] + (up[o1 + 1] - up[o0 + 1]) * frac
    ubz = up[o0 + 2] + (up[o1 + 2] - up[o0 + 2]) * frac
    dot_ut = ubx * tx + uby * ty + ubz * tz
    ubx, uby, ubz = _normalize3(ubx - tx * dot_ut, uby - ty * dot_ut, ubz - tz * dot_ut, 0.0, 1.0, 0.0)

    rbx, rby, rbz = _normalize3(
        ty * ubz - tz * uby,
        tz * ubx - tx * ubz,
        tx * uby - ty * ubx,
        1.0,
        0.0,
        0.0,
    )

    a0 = lo * 5
    a1 = hi * 5
    roll_rad = attrs[a0] + (attrs[a1] - attrs[a0]) * frac
    (rx, ry, rz), (ux, uy, uz) = _apply_roll(rbx, rby, rbz, ubx, uby, ubz, roll_rad)

    frame = {
        "s": clamped_s,
        "px": px,
        "py": py,
        "pz": pz,
        "tx": tx,
        "ty": ty,
        "tz": tz,
        "rx": rx,
        "ry": ry,
        "rz": rz,
        "ux": ux,
        "uy": uy,
        "uz": uz,
        "rollRad": roll_rad,
        "halfWidth": attrs[a0 + 1] + (attrs[a1 + 1] - attrs[a0 + 1]) * frac,
        "minY": attrs[a0 + 2] + (attrs[a1 + 2] - attrs[a0 + 2]) * frac,
        "maxY": attrs[a0 + 3] + (attrs[a1 + 3] - attrs[a0 + 3]) * frac,
        "speedMul": attrs[a0 + 4] + (attrs[a1 + 4] - attrs[a0 + 4]) * frac,
        "floorY": py,
    }
    if active_branch:
        _apply_branch_override(active_branch, clamped_s, rbx, rby, rbz, ubx, uby, ubz, frame)
    return frame


def rolled_section_point_three(frame, u, v):
    """Transform a rolled section `(u, v)` coordinate into Three.js Y-up world space."""
    return (
        frame["px"] + frame["rx"] * u + frame["ux"] * v,
        frame["py"] + frame["ry"] * u + frame["uy"] * v,
        frame["pz"] + frame["rz"] * u + frame["uz"] * v,
    )


def _horizontal_heading(frame):
    h1_len = math.hypot(frame["tx"], frame["tz"])
    if h1_len > 1e-8:
        return frame["tx"] / h1_len, frame["tz"] / h1_len
    r_len = math.hypot(frame["rx"], frame["rz"])
    if r_len > 1e-8:
        return frame["rz"] / r_len, -frame["rx"] / r_len
    return 0.0, -1.0


def rail_local_to_world_three(compiled, s, u, v, active_branch=None, ground_to_water=False):
    """Convert rail-local `(s, u, v)` to Three.js world `((wx, wy, wz), yaw_rad)` matching `projectRailLocalToCameraFrame`."""
    frame = evaluate_corridor_spline(compiled, s, active_branch)
    h1_tx, h1_tz = _horizontal_heading(frame)
    wx = frame["px"] - h1_tz * u
    wy = (0.0 if ground_to_water else frame["floorY"]) + v
    wz = frame["pz"] + h1_tx * u
    yaw_rad = math.atan2(-h1_tx, -h1_tz)
    return (wx, wy, wz), yaw_rad


def _find_closest_lut_index(compiled, wx, wz, active_branch):
    s_lut = compiled["sLut"]
    pos = compiled["pos"]
    best_idx = 0
    best_d2 = math.inf
    for i in range(compiled["sampleCount"]):
        if active_branch is not None:
            fr = evaluate_corridor_spline(compiled, s_lut[i], active_branch)
            dx, dz = wx - fr["px"], wz - fr["pz"]
        else:
            o = i * 3
            dx, dz = wx - pos[o], wz - pos[o + 2]
        d2 = dx * dx + dz * dz
        if d2 < best_d2:
            best_d2 = d2
            best_idx = i
    return best_idx


def _refine_s_golden(compiled, wx, wz, lo_s, hi_s, active_branch):
    inv_phi = (math.sqrt(5.0) - 1.0) * 0.5
    c = hi_s - inv_phi * (hi_s - lo_s)
    d = lo_s + inv_phi * (hi_s - lo_s)

    def _dist2(s_val):
        fr = evaluate_corridor_spline(compiled, s_val, active_branch)
        return (wx - fr["px"]) ** 2 + (wz - fr["pz"]) ** 2

    fc = _dist2(c)
    fd = _dist2(d)
    for _ in range(36):
        if hi_s - lo_s < 1e-6:
            break
        if fc < fd:
            hi_s, d, fd = d, c, fc
            c = hi_s - inv_phi * (hi_s - lo_s)
            fc = _dist2(c)
        else:
            lo_s, c, fc = c, d, fd
            d = lo_s + inv_phi * (hi_s - lo_s)
            fd = _dist2(d)
    return 0.5 * (lo_s + hi_s)


def world_three_to_rail_local(compiled, wx, wy, wz, active_branch=None, ground_to_water=False):
    """Invert Three.js world `(wx, wy, wz)` to rail-local `(s, u, v)` via LUT scan + tangent-orthogonal refinement."""
    s_lut = compiled["sLut"]
    sample_count = compiled["sampleCount"]
    total_len = compiled["totalLength"]
    best_idx = _find_closest_lut_index(compiled, wx, wz, active_branch)

    def _signed_along(s_val):
        fr = evaluate_corridor_spline(compiled, s_val, active_branch)
        h_tx, h_tz = _horizontal_heading(fr)
        return (wx - fr["px"]) * h_tx + (wz - fr["pz"]) * h_tz

    bracket = None
    for idx in range(max(0, best_idx - 2), min(sample_count - 2, best_idx + 1) + 1):
        a_s, b_s = s_lut[idx], s_lut[idx + 1]
        if b_s > a_s and _signed_along(a_s) >= 0.0 >= _signed_along(b_s):
            bracket = (a_s, b_s)
            break

    if bracket is not None:
        a_s, b_s = bracket
        for _ in range(44):
            if b_s - a_s < 1e-9:
                break
            mid_s = 0.5 * (a_s + b_s)
            if _signed_along(mid_s) >= 0.0:
                a_s = mid_s
            else:
                b_s = mid_s
        best_s = 0.5 * (a_s + b_s)
    else:
        lo_s = s_lut[max(0, best_idx - 2)]
        hi_s = s_lut[min(sample_count - 1, best_idx + 2)]
        if hi_s <= lo_s:
            lo_s, hi_s = 0.0, total_len
        best_s = _refine_s_golden(compiled, wx, wz, lo_s, hi_s, active_branch)

    best_fr = evaluate_corridor_spline(compiled, best_s, active_branch)
    h1_tx, h1_tz = _horizontal_heading(best_fr)
    u = -h1_tz * (wx - best_fr["px"]) + h1_tx * (wz - best_fr["pz"])
    v = wy - (0.0 if ground_to_water else best_fr["floorY"])
    return (best_s, u, v)
