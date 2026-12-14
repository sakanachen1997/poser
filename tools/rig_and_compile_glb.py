"""Shared 59-bone biomechanical rig compiler + pure-NumPy Delta-Mush 18-target GLB baker."""
import json
import math
import struct
from pathlib import Path
import numpy as np

TARGET_NAMES = [
    "elbow_flex_l",
    "elbow_flex_r",
    "shoulder_abd_l",
    "shoulder_abd_r",
    "shoulder_flex_l",
    "shoulder_flex_r",
    "hip_flex_l",
    "hip_flex_r",
    "hip_abd_l",
    "hip_abd_r",
    "knee_flex_l",
    "knee_flex_r",
    "spine_flex",
    "spine_ext",
    "tricep_l",
    "tricep_r",
    "calf_l",
    "calf_r",
]

CANONICAL_PARENTS = {
    "Root": "",
    "pelvis": "Root",
    "spine_01": "pelvis",
    "spine_02": "spine_01",
    "spine_03": "spine_02",
    "neck_01": "spine_03",
    "head": "neck_01",
    "clavicle_l": "spine_03",
    "clavicle_r": "spine_03",
    "upperarm_l": "clavicle_l",
    "upperarm_r": "clavicle_r",
    "lowerarm_l": "upperarm_l",
    "lowerarm_r": "upperarm_r",
    "hand_l": "lowerarm_l",
    "hand_r": "lowerarm_r",
    "thigh_l": "pelvis",
    "thigh_r": "pelvis",
    "calf_l": "thigh_l",
    "calf_r": "thigh_r",
    "foot_l": "calf_l",
    "foot_r": "calf_r",
    "ball_l": "foot_l",
    "ball_r": "foot_r",
}
for _s in ("l", "r"):
    for _f in ("thumb", "index", "middle", "ring", "pinky"):
        CANONICAL_PARENTS[f"{_f}_01_{_s}"] = f"hand_{_s}"
        CANONICAL_PARENTS[f"{_f}_02_{_s}"] = f"{_f}_01_{_s}"
        CANONICAL_PARENTS[f"{_f}_03_{_s}"] = f"{_f}_02_{_s}"

ORDERED_BASE_53 = [
    "Root",
    "pelvis",
    "spine_01",
    "spine_02",
    "spine_03",
    "neck_01",
    "head",
    "clavicle_l",
    "upperarm_l",
    "lowerarm_l",
    "hand_l",
    "index_01_l",
    "index_02_l",
    "index_03_l",
    "middle_01_l",
    "middle_02_l",
    "middle_03_l",
    "pinky_01_l",
    "pinky_02_l",
    "pinky_03_l",
    "ring_01_l",
    "ring_02_l",
    "ring_03_l",
    "thumb_01_l",
    "thumb_02_l",
    "thumb_03_l",
    "clavicle_r",
    "upperarm_r",
    "lowerarm_r",
    "hand_r",
    "index_01_r",
    "index_02_r",
    "index_03_r",
    "middle_01_r",
    "middle_02_r",
    "middle_03_r",
    "pinky_01_r",
    "pinky_02_r",
    "pinky_03_r",
    "ring_01_r",
    "ring_02_r",
    "ring_03_r",
    "thumb_01_r",
    "thumb_02_r",
    "thumb_03_r",
    "thigh_l",
    "calf_l",
    "foot_l",
    "ball_l",
    "thigh_r",
    "calf_r",
    "foot_r",
    "ball_r",
]


def v_add(a, b):
    return (a[0] + b[0], a[1] + b[1], a[2] + b[2])


def v_sub(a, b):
    return (a[0] - b[0], a[1] - b[1], a[2] - b[2])


def v_scale(a, s):
    return (a[0] * s, a[1] * s, a[2] * s)


def v_dot(a, b):
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]


def v_cross(a, b):
    return (
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    )


def v_len(a):
    return math.sqrt(a[0] * a[0] + a[1] * a[1] + a[2] * a[2])


def v_norm(a):
    l = v_len(a)
    if l < 1e-9:
        return (0.0, 1.0, 0.0)
    return (a[0] / l, a[1] / l, a[2] / l)


def smoothstep(edge0, edge1, x):
    t = max(0.0, min(1.0, (x - edge0) / max(1e-9, edge1 - edge0)))
    return t * t * (3.0 - 2.0 * t)


def mat4_mul(a, b):
    out = [[0.0] * 4 for _ in range(4)]
    for i in range(4):
        for j in range(4):
            out[i][j] = sum(a[i][k] * b[k][j] for k in range(4))
    return out


def mat4_rigid_inv(m):
    rt = [[m[j][i] for j in range(3)] for i in range(3)]
    t = [m[0][3], m[1][3], m[2][3]]
    inv_t = [-(rt[i][0] * t[0] + rt[i][1] * t[1] + rt[i][2] * t[2]) for i in range(3)]
    return [
        [rt[0][0], rt[0][1], rt[0][2], inv_t[0]],
        [rt[1][0], rt[1][1], rt[1][2], inv_t[1]],
        [rt[2][0], rt[2][1], rt[2][2], inv_t[2]],
        [0.0, 0.0, 0.0, 1.0],
    ]


def mat4_to_col_major(m):
    return [
        m[0][0], m[1][0], m[2][0], m[3][0],
        m[0][1], m[1][1], m[2][1], m[3][1],
        m[0][2], m[1][2], m[2][2], m[3][2],
        m[0][3], m[1][3], m[2][3], m[3][3],
    ]


def mat3_to_quat(m):
    m00, m01, m02 = m[0][0], m[0][1], m[0][2]
    m10, m11, m12 = m[1][0], m[1][1], m[1][2]
    m20, m21, m22 = m[2][0], m[2][1], m[2][2]
    tr = m00 + m11 + m22
    if tr > 0.0:
        s = math.sqrt(tr + 1.0) * 2.0
        w = 0.25 * s
        x = (m21 - m12) / s
        y = (m02 - m20) / s
        z = (m10 - m01) / s
    elif m00 > m11 and m00 > m22:
        s = math.sqrt(1.0 + m00 - m11 - m22) * 2.0
        w = (m21 - m12) / s
        x = 0.25 * s
        y = (m01 + m10) / s
        z = (m02 + m20) / s
    elif m11 > m22:
        s = math.sqrt(1.0 + m11 - m00 - m22) * 2.0
        w = (m02 - m20) / s
        x = (m01 + m10) / s
        y = 0.25 * s
        z = (m12 + m21) / s
    else:
        s = math.sqrt(1.0 + m22 - m00 - m11) * 2.0
        w = (m10 - m01) / s
        x = (m02 + m20) / s
        y = (m12 + m21) / s
        z = 0.25 * s
    n = math.sqrt(x * x + y * y + z * z + w * w)
    return [x / n, y / n, z / n, w / n]


def build_biomechanical_axes(bone_heads, bone_tails):
    """Singularity-free anatomical world rest frames for all 53 base bones."""
    world_mats = {}
    sagittal = {
        "pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head",
        "thigh_l", "thigh_r", "calf_l", "calf_r", "foot_l", "foot_r", "ball_l", "ball_r",
    }
    arm_root = {"clavicle_l", "clavicle_r", "upperarm_l", "upperarm_r"}

    palm_normals = {}
    for s in ("l", "r"):
        h_hand = bone_heads[f"hand_{s}"]
        t_hand = bone_tails[f"hand_{s}"]
        d_hand = v_norm(v_sub(t_hand, h_hand))
        k_vec = v_norm(v_sub(bone_heads[f"index_01_{s}"], bone_heads[f"pinky_01_{s}"]))
        n = v_norm(v_cross(k_vec, d_hand) if s == "l" else v_cross(d_hand, k_vec))
        expected_x = -1.0 if s == "l" else 1.0
        if n[0] * expected_x + n[1] * (-0.5) < 0.0:
            n = v_scale(n, -1.0)
        palm_normals[s] = n

    anterior_flex_ref = v_norm((0.0, 0.25, 0.97))

    for b in ORDERED_BASE_53:
        h = bone_heads[b]
        t = bone_tails[b]
        if b == "Root":
            x_ax, y_ax, z_ax = (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)
            h = (0.0, 0.0, 0.0)
        elif b in sagittal:
            y_ax = v_norm(v_sub(t, h))
            z_ax = v_norm(v_cross((1.0, 0.0, 0.0), y_ax))
            x_ax = v_norm(v_cross(y_ax, z_ax))
        elif b in arm_root:
            y_ax = v_norm(v_sub(t, h))
            x_ax = v_norm(v_cross(y_ax, (0.0, 0.0, 1.0)))
            z_ax = v_norm(v_cross(x_ax, y_ax))
        elif b in ("lowerarm_l", "lowerarm_r"):
            s = b[-1]
            u = v_norm(v_sub(bone_tails[f"upperarm_{s}"], bone_heads[f"upperarm_{s}"]))
            y_ax = v_norm(v_sub(t, h))
            ang_deg = math.degrees(math.acos(max(-1.0, min(1.0, v_dot(u, y_ax)))))
            d_flex = v_norm(v_add(v_scale((0.0, 0.28, 0.96), 0.7), v_scale(palm_normals[s], 0.3)))
            if ang_deg < 15.0:
                x_ax = v_norm(v_cross(u, d_flex))
            else:
                x_ax = v_norm(v_cross(u, y_ax))
            z_ax = v_norm(v_cross(x_ax, y_ax))
            if v_dot(z_ax, anterior_flex_ref) < 0.0:
                x_ax = v_scale(x_ax, -1.0)
                z_ax = v_norm(v_cross(x_ax, y_ax))
        else:
            s = b[-1]
            y_ax = v_norm(v_sub(t, h))
            n_palm = palm_normals[s]
            if b.startswith("thumb_"):
                k_in = v_norm(v_sub(bone_heads[f"pinky_01_{s}"], bone_heads[f"index_01_{s}"]))
                n_palm = v_norm(v_add(v_scale(n_palm, 0.72), v_scale(k_in, 0.69)))
            z_proj = v_sub(n_palm, v_scale(y_ax, v_dot(n_palm, y_ax)))
            if v_len(z_proj) < 1e-4:
                z_proj = (0.0, -1.0, 0.0)
            z_ax = v_norm(z_proj)
            x_ax = v_norm(v_cross(y_ax, z_ax))

        world_mats[b] = [
            [x_ax[0], y_ax[0], z_ax[0], h[0]],
            [x_ax[1], y_ax[1], z_ax[1], h[1]],
            [x_ax[2], y_ax[2], z_ax[2], h[2]],
            [0.0, 0.0, 0.0, 1.0],
        ]

    rest_elbow_deg = {}
    rest_arm_down_deg = {}
    for s in ("l", "r"):
        u = v_norm(v_sub(bone_tails[f"upperarm_{s}"], bone_heads[f"upperarm_{s}"]))
        v = v_norm(v_sub(bone_tails[f"lowerarm_{s}"], bone_heads[f"lowerarm_{s}"]))
        ang = math.degrees(math.acos(max(-1.0, min(1.0, v_dot(u, v)))))
        bend_perp = v_sub(v, v_scale(u, v_dot(u, v)))
        sign_flex = 1.0 if v_dot(bend_perp, anterior_flex_ref) >= -1e-4 else -1.0
        rest_elbow_deg[s] = round(max(0.0, sign_flex * ang), 2)
        rest_arm_down_deg[s] = round(math.degrees(math.asin(max(-1.0, min(1.0, -u[1])))), 2)

    return world_mats, rest_elbow_deg, rest_arm_down_deg


def add_twist_roll_bones_and_weights(
    parents_map, world_mats, bone_heads, bone_tails, verts_np, vert_wdicts
):
    """Expand 53 base bones -> 59 bones with upperarm_roll, lowerarm_twist, thigh_roll."""
    ordered_bones = []
    new_parents = dict(parents_map)
    new_world_mats = dict(world_mats)

    for b in ORDERED_BASE_53:
        ordered_bones.append(b)
        if b in ("upperarm_l", "upperarm_r"):
            s = b[-1]
            rb = f"upperarm_roll_{s}"
            ordered_bones.append(rb)
            new_parents[rb] = b
            new_world_mats[rb] = [list(row) for row in world_mats[b]]
        elif b in ("lowerarm_l", "lowerarm_r"):
            s = b[-1]
            tb = f"lowerarm_twist_{s}"
            ordered_bones.append(tb)
            new_parents[tb] = b
            h = bone_heads[b]
            t = bone_tails[b]
            mid = [(h[c] + t[c]) * 0.5 for c in range(3)]
            m = [list(row) for row in world_mats[b]]
            m[0][3], m[1][3], m[2][3] = mid[0], mid[1], mid[2]
            new_world_mats[tb] = m
            new_parents[f"hand_{s}"] = tb
        elif b in ("thigh_l", "thigh_r"):
            s = b[-1]
            rb = f"thigh_roll_{s}"
            ordered_bones.append(rb)
            new_parents[rb] = b
            new_world_mats[rb] = [list(row) for row in world_mats[b]]

    seg_specs = []
    for s in ("l", "r"):
        seg_specs.append((f"upperarm_{s}", f"upperarm_roll_{s}", bone_heads[f"upperarm_{s}"], bone_tails[f"upperarm_{s}"], 0.05, 0.75, True))
        seg_specs.append((f"lowerarm_{s}", f"lowerarm_twist_{s}", bone_heads[f"lowerarm_{s}"], bone_tails[f"lowerarm_{s}"], 0.15, 0.90, False))
        seg_specs.append((f"thigh_{s}", f"thigh_roll_{s}", bone_heads[f"thigh_{s}"], bone_tails[f"thigh_{s}"], 0.05, 0.65, True))

    for vid, wdict in enumerate(vert_wdicts):
        p = verts_np[vid]
        for base_b, aux_b, h, t, e0, e1, prox_to_aux in seg_specs:
            w = wdict.get(base_b, 0.0)
            if w <= 1e-6:
                continue
            seg = (t[0] - h[0], t[1] - h[1], t[2] - h[2])
            seg_len2 = max(1e-8, seg[0] * seg[0] + seg[1] * seg[1] + seg[2] * seg[2])
            proj = max(0.0, min(1.0, ((p[0] - h[0]) * seg[0] + (p[1] - h[1]) * seg[1] + (p[2] - h[2]) * seg[2]) / seg_len2))
            s_val = smoothstep(e0, e1, proj)
            if prox_to_aux:
                wdict[base_b] = w * s_val
                wdict[aux_b] = w * (1.0 - s_val)
            else:
                wdict[base_b] = w * (1.0 - s_val)
                wdict[aux_b] = w * s_val

    return ordered_bones, new_parents, new_world_mats


# ---------------------------------------------------------------------------
# Pure-NumPy Geometry, Cavity AO & Vectorized Delta-Mush Baker
# ---------------------------------------------------------------------------

def build_neighbor_edges(n_verts: int, tris: np.ndarray):
    """Build unique undirected edge pairs (e_u, e_v), vertex degrees, and 1st neighbor lookup."""
    edges = np.vstack([tris[:, [0, 1]], tris[:, [1, 2]], tris[:, [2, 0]]])
    a = np.minimum(edges[:, 0], edges[:, 1])
    b = np.maximum(edges[:, 0], edges[:, 1])
    valid = a != b
    a, b = a[valid], b[valid]
    packed = a.astype(np.int64) * n_verts + b.astype(np.int64)
    _, uniq_idx = np.unique(packed, return_index=True)
    ua, ub = a[uniq_idx], b[uniq_idx]
    src = np.concatenate([ua, ub])
    dst = np.concatenate([ub, ua])

    deg = np.zeros(n_verts, dtype=np.float64)
    np.add.at(deg, src, 1.0)
    deg = np.maximum(deg, 1.0)

    first_nb = np.arange(n_verts, dtype=np.int64)
    first_nb[src] = dst
    return src, dst, deg, first_nb


def smooth_laplacian(X: np.ndarray, src: np.ndarray, dst: np.ndarray, inv_deg: np.ndarray, iters: int = 32, lam: float = 0.5) -> np.ndarray:
    cur = X.astype(np.float64, copy=True)
    acc = np.empty_like(cur)
    for _ in range(iters):
        acc.fill(0.0)
        np.add.at(acc, src, cur[dst])
        avg = acc * inv_deg[:, None]
        cur = (1.0 - lam) * cur + lam * avg
    return cur


def compute_vertex_normals(V: np.ndarray, tris: np.ndarray) -> np.ndarray:
    v0 = V[tris[:, 0]]
    v1 = V[tris[:, 1]]
    v2 = V[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    N = np.zeros_like(V, dtype=np.float64)
    for k in range(3):
        np.add.at(N, tris[:, k], fn)
    ln = np.linalg.norm(N, axis=1, keepdims=True)
    ln[ln < 1e-12] = 1.0
    return N / ln


def compute_cavity_ao(V: np.ndarray, N: np.ndarray, is_eye: np.ndarray, src: np.ndarray, dst: np.ndarray, inv_deg: np.ndarray, strength: float = 26.0) -> np.ndarray:
    acc = np.zeros_like(V, dtype=np.float64)
    np.add.at(acc, src, V[dst])
    nbr_mean = acc * inv_deg[:, None]
    concavity = np.maximum(0.0, np.sum((nbr_mean - V) * N, axis=1))
    ao = np.clip(1.0 - concavity * strength, 0.64, 1.0)
    ao[is_eye] = 1.0
    return ao


def quat_mul(a, b):
    ax, ay, az, aw = a
    bx, by, bz, bw = b
    return (
        aw * bx + ax * bw + ay * bz - az * by,
        aw * by - ax * bz + ay * bw + az * bx,
        aw * bz + ax * by - ay * bx + az * bw,
        aw * bw - ax * bx - ay * by - az * bz,
    )


def compose_swing_twist(tx, ty, tz):
    rx, rz, ry = math.radians(tx), math.radians(tz), math.radians(ty)
    ang = math.hypot(rx, rz)
    if ang > 1e-9:
        s = math.sin(ang * 0.5) / ang
        swing = (rx * s, 0.0, rz * s, math.cos(ang * 0.5))
    else:
        swing = (0.0, 0.0, 0.0, 1.0)
    twist = (0.0, math.sin(ry * 0.5), 0.0, math.cos(ry * 0.5))
    return quat_mul(swing, twist)


def quat_to_mat3(q):
    x, y, z, w = q
    return np.array([
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - z * w), 2.0 * (x * z + y * w)],
        [2.0 * (x * y + z * w), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - x * w)],
        [2.0 * (x * z - y * w), 2.0 * (y * z + x * w), 1.0 - 2.0 * (x * x + y * y)],
    ], dtype=np.float64)


def clavicle_rhythm(s, st):
    tx, _, tz = st
    elev = max(0.0, tz - 10.0) if s == "l" else max(0.0, -tz - 10.0)
    fwd = max(0.0, tx - 20.0)
    clav_z = (1.0 if s == "l" else -1.0) * min(26.0, elev * 0.24)
    clav_y = (-1.0 if s == "l" else 1.0) * min(12.0, fwd * 0.12)
    return (0.0, clav_y, clav_z)


def skin_dqs_np(V: np.ndarray, joints: np.ndarray, weights: np.ndarray, ordered_bones, parents_map, world_mats, deltas):
    rest = {b: np.array(world_mats[b], dtype=np.float64) for b in ordered_bones}
    posed = {}
    for b in ordered_bones:
        p = parents_map[b]
        local = rest[b] if not p else np.linalg.inv(rest[p]) @ rest[b]
        local = local.copy()
        if b in deltas:
            local[:3, :3] = local[:3, :3] @ quat_to_mat3(compose_swing_twist(*deltas[b]))
        posed[b] = local if not p else posed[p] @ local

    nb = len(ordered_bones)
    Q = np.zeros((nb, 4), dtype=np.float64)
    D = np.zeros((nb, 4), dtype=np.float64)
    for i, b in enumerate(ordered_bones):
        M = posed[b] @ np.linalg.inv(rest[b])
        q = np.array(mat3_to_quat(M[:3, :3].tolist()), dtype=np.float64)
        t = M[:3, 3]
        Q[i] = q
        qv = q[:3]
        D[i, :3] = 0.5 * (t * q[3] + np.cross(t, qv))
        D[i, 3] = -0.5 * np.dot(t, qv)

    q0 = Q[joints[:, 0]]
    br = np.zeros((len(V), 4), dtype=np.float64)
    bd = np.zeros((len(V), 4), dtype=np.float64)
    for k in range(4):
        qk = Q[joints[:, k]]
        sign = np.where(np.sum(qk * q0, axis=1) < 0.0, -1.0, 1.0)
        w = (weights[:, k] * sign)[:, None]
        br += w * qk
        bd += w * D[joints[:, k]]
    ln = np.maximum(np.linalg.norm(br, axis=1, keepdims=True), 1e-9)
    br /= ln
    bd /= ln
    r, rw = br[:, :3], br[:, 3:4]
    dv, dw = bd[:, :3], bd[:, 3:4]
    rp = V + 2.0 * np.cross(r, np.cross(r, V) + rw * V)
    tr = 2.0 * (rw * dv - dw * r + np.cross(r, dv))
    return rp + tr, br


def rotate_by_quat_inv(vecs: np.ndarray, quats: np.ndarray) -> np.ndarray:
    r = -quats[:, :3]
    rw = quats[:, 3:4]
    return vecs + 2.0 * np.cross(r, np.cross(r, vecs) + rw * vecs)


def tangent_frames(X: np.ndarray, tris: np.ndarray, first_nb: np.ndarray):
    n = compute_vertex_normals(X, tris)
    t = X[first_nb] - X
    t -= n * np.sum(t * n, axis=1, keepdims=True)
    ln = np.linalg.norm(t, axis=1, keepdims=True)
    ln[ln < 1e-12] = 1.0
    t /= ln
    b = np.cross(n, t)
    return t, b, n


def _project_seg_np(V: np.ndarray, a, b):
    a_np = np.asarray(a, dtype=np.float64)
    b_np = np.asarray(b, dtype=np.float64)
    ab = b_np - a_np
    l2 = max(1e-8, float(np.dot(ab, ab)))
    t = np.clip(np.dot(V - a_np, ab) / l2, 0.0, 1.0)
    closest = a_np + t[:, None] * ab[None, :]
    r = np.linalg.norm(V - closest, axis=1)
    return t, r


def _smoothstep_np(e0: float, e1: float, x: np.ndarray) -> np.ndarray:
    t = np.clip((x - e0) / max(1e-9, e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def build_subtle_muscle_arrays(V: np.ndarray, N: np.ndarray, is_eye: np.ndarray, height: float, gender: str, bone_heads, bone_tails):
    """Subtle anatomical contraction shapes in rest space (respects sculpted anatomy without over-inflating)."""
    amp = 0.72 if gender == "male" else 0.42
    n_verts = len(V)
    out = {}
    ry = V[:, 1] / max(height, 0.5)
    ax = np.abs(V[:, 0])

    for s, sign in (("l", 1.0), ("r", -1.0)):
        uh, ut = bone_heads[f"upperarm_{s}"], bone_tails[f"upperarm_{s}"]
        lh, lt = bone_heads[f"lowerarm_{s}"], bone_tails[f"lowerarm_{s}"]
        th, tt = bone_heads[f"thigh_{s}"], bone_tails[f"thigh_{s}"]
        ch, ct = bone_heads[f"calf_{s}"], bone_tails[f"calf_{s}"]

        tu, ru = _project_seg_np(V, uh, ut)
        _, _ = _project_seg_np(V, lh, lt)
        tt_p, rt = _project_seg_np(V, th, tt)
        tc, rc = _project_seg_np(V, ch, ct)

        # Bicep anterior peak
        bicep_dir = np.array([-sign * 0.2, 0.35, 0.91], dtype=np.float64)
        bicep_dir /= np.linalg.norm(bicep_dir)
        fdot = np.maximum(0.0, np.dot(N, bicep_dir))
        env_bi = _smoothstep_np(0.18, 0.38, tu) * (1.0 - _smoothstep_np(0.68, 0.86, tu)) * (ru < 0.095) * fdot
        out[f"bicep_{s}"] = N * (0.0085 * amp * env_bi)[:, None]

        # Tricep posterior peak
        env_tri = _smoothstep_np(0.22, 0.38, tu) * (1.0 - _smoothstep_np(0.60, 0.78, tu)) * (ru < 0.095) * np.maximum(0.0, -N[:, 2])
        out[f"tricep_{s}"] = N * (0.006 * amp * env_tri)[:, None]

        # Deltoid cap
        dist_sh = np.linalg.norm(V - np.asarray(uh), axis=1)
        lat_up = np.maximum(0.0, N[:, 0] * sign * 0.65 + N[:, 1] * 0.75)
        env_del = np.exp(-((dist_sh / 0.06) ** 2)) * (dist_sh < 0.11) * (V[:, 1] > uh[1] - 0.05) * lat_up
        out[f"deltoid_{s}"] = N * (0.0065 * amp * env_del)[:, None]

        # Pectoral
        in_pec = (V[:, 0] * sign > 0.012) & (V[:, 0] * sign < 0.16) & (ry >= 0.71) & (ry <= 0.82) & (V[:, 2] > 0.03)
        k_pec = np.exp(-(((ry - 0.755) / 0.025) ** 2)) * np.maximum(0.0, N[:, 2]) * in_pec
        out[f"pec_{s}"] = np.column_stack([-sign * 0.002 * amp * k_pec, 0.0015 * amp * k_pec, 0.0055 * amp * k_pec])

        # Quad
        env_q = _smoothstep_np(0.20, 0.36, tt_p) * (1.0 - _smoothstep_np(0.74, 0.88, tt_p)) * (rt < 0.13) * np.maximum(0.0, N[:, 2])
        out[f"quad_knee_{s}"] = N * (0.0062 * amp * env_q)[:, None]

        # Glute
        dist_hip = np.linalg.norm(V - np.asarray(th), axis=1)
        env_gl = np.exp(-((dist_hip / 0.08) ** 2)) * (dist_hip < 0.14) * (V[:, 0] * sign > -0.01) * (V[:, 2] < th[2] - 0.02) * np.maximum(0.0, -N[:, 2])
        out[f"glute_hip_{s}"] = N * (0.006 * amp * env_gl)[:, None]

        # Calf
        env_c = _smoothstep_np(0.12, 0.24, tc) * (1.0 - _smoothstep_np(0.44, 0.56, tc)) * (rc < 0.095) * np.maximum(0.0, -N[:, 2])
        out[f"calf_{s}"] = N * (0.0065 * amp * env_c)[:, None]

    # Abs & erectors
    in_abs = (ry >= 0.54) & (ry <= 0.73) & (ax < 0.09) & (V[:, 2] > 0.04)
    k_abs = _smoothstep_np(0.54, 0.58, ry) * (1.0 - _smoothstep_np(0.69, 0.73, ry)) * (1.0 - _smoothstep_np(0.04, 0.09, ax)) * np.maximum(0.0, N[:, 2]) * in_abs
    out["abs_crunch"] = N * (0.0045 * amp * k_abs)[:, None]

    in_er = (ry >= 0.54) & (ry <= 0.77) & (ax >= 0.015) & (ax <= 0.08) & (V[:, 2] < -0.03)
    k_er = _smoothstep_np(0.54, 0.58, ry) * (1.0 - _smoothstep_np(0.72, 0.77, ry)) * np.maximum(0.0, -N[:, 2]) * in_er
    out["back_arch"] = N * (0.005 * amp * k_er)[:, None]

    for arr in out.values():
        arr[is_eye] = 0.0
    return out


def bake_18_anatomy_targets(
    V0: np.ndarray,
    tris: np.ndarray,
    is_eye: np.ndarray,
    joints: np.ndarray,
    weights: np.ndarray,
    ordered_bones,
    parents_map,
    world_mats,
    bone_heads,
    bone_tails,
    height: float,
    gender: str,
    rest_elbow_deg: dict,
    extra_correctives: dict | None = None,
):
    """Bake 18 sparse pose-space correctives (Delta-Mush + muscle contraction) using pure NumPy."""
    n = len(V0)
    src, dst, deg, first_nb = build_neighbor_edges(n, tris)
    inv_deg = 1.0 / deg

    S0 = smooth_laplacian(V0, src, dst, inv_deg, iters=32, lam=0.5)
    t0, b0, n0 = tangent_frames(S0, tris, first_nb)
    dl = V0 - S0
    delta_local = np.stack([np.sum(dl * t0, 1), np.sum(dl * b0, 1), np.sum(dl * n0, 1)], axis=1)
    N_rest = compute_vertex_normals(V0, tris)

    muscles = build_subtle_muscle_arrays(V0, N_rest, is_eye, height, gender, bone_heads, bone_tails)

    e_l_key = max(45.0, 135.0 - rest_elbow_deg.get("l", 35.0))
    e_r_key = max(45.0, 135.0 - rest_elbow_deg.get("r", 35.0))

    corrective_specs = {
        "elbow_flex_l": {"lowerarm_l": (e_l_key, 0.0, 0.0)},
        "elbow_flex_r": {"lowerarm_r": (e_r_key, 0.0, 0.0)},
        "shoulder_abd_l": {"upperarm_l": (0.0, 0.0, 110.0), "clavicle_l": clavicle_rhythm("l", (0.0, 0.0, 110.0))},
        "shoulder_abd_r": {"upperarm_r": (0.0, 0.0, -110.0), "clavicle_r": clavicle_rhythm("r", (0.0, 0.0, -110.0))},
        "shoulder_flex_l": {"upperarm_l": (110.0, 0.0, 0.0), "clavicle_l": clavicle_rhythm("l", (110.0, 0.0, 0.0))},
        "shoulder_flex_r": {"upperarm_r": (110.0, 0.0, 0.0), "clavicle_r": clavicle_rhythm("r", (110.0, 0.0, 0.0))},
        "hip_flex_l": {"thigh_l": (-100.0, 0.0, 0.0)},
        "hip_flex_r": {"thigh_r": (-100.0, 0.0, 0.0)},
        "hip_abd_l": {"thigh_l": (0.0, 0.0, 45.0)},
        "hip_abd_r": {"thigh_r": (0.0, 0.0, -45.0)},
        "knee_flex_l": {"calf_l": (130.0, 0.0, 0.0)},
        "knee_flex_r": {"calf_r": (130.0, 0.0, 0.0)},
        "spine_flex": {"spine_01": (20.0, 0.0, 0.0), "spine_02": (20.0, 0.0, 0.0), "spine_03": (20.0, 0.0, 0.0)},
        "spine_ext": {"spine_01": (-18.0, 0.0, 0.0), "spine_02": (-18.0, 0.0, 0.0), "spine_03": (-18.0, 0.0, 0.0)},
    }

    merge_map = {
        "elbow_flex_l": "bicep_l",
        "elbow_flex_r": "bicep_r",
        "shoulder_abd_l": "deltoid_l",
        "shoulder_abd_r": "deltoid_r",
        "shoulder_flex_l": "pec_l",
        "shoulder_flex_r": "pec_r",
        "knee_flex_l": "quad_knee_l",
        "knee_flex_r": "quad_knee_r",
        "hip_flex_l": "glute_hip_l",
        "hip_flex_r": "glute_hip_r",
        "spine_flex": "abs_crunch",
        "spine_ext": "back_arch",
    }

    results = {}
    for name in TARGET_NAMES:
        if name in corrective_specs:
            P, rot = skin_dqs_np(V0, joints, weights, ordered_bones, parents_map, world_mats, corrective_specs[name])
            SP = smooth_laplacian(P, src, dst, inv_deg, iters=32, lam=0.5)
            tp, bp_, np_ = tangent_frames(SP, tris, first_nb)
            mushed = SP + tp * delta_local[:, :1] + bp_ * delta_local[:, 1:2] + np_ * delta_local[:, 2:3]
            corr_posed = mushed - P
            corr_posed[is_eye] = 0.0
            corr = rotate_by_quat_inv(corr_posed, rot)
            corr = smooth_laplacian(corr, src, dst, inv_deg, iters=20, lam=0.5)
            corr[is_eye] = 0.0
            mag = np.linalg.norm(corr, axis=1, keepdims=True)
            corr *= np.minimum(1.0, 0.028 / np.maximum(mag, 1e-9))
            if extra_correctives and name in extra_correctives:
                corr = corr + extra_correctives[name]
            if name in merge_map:
                corr = corr + muscles[merge_map[name]]
        else:
            corr = muscles[name].copy()

        corr[is_eye] = 0.0
        Nn = compute_vertex_normals(V0 + corr, tris)
        dN = Nn - N_rest
        results[name] = (corr.astype(np.float32), dN.astype(np.float32))
    return results, N_rest


def compile_mannequin_glb(
    *,
    out_path: Path,
    model_key: str,
    gender: str,
    verts: np.ndarray,
    tris: np.ndarray,
    uvs: np.ndarray,
    uv_tris: np.ndarray | None,
    vert_wdicts: list[dict],
    is_eye: np.ndarray,
    bone_heads: dict,
    bone_tails: dict,
    copyright_str: str,
    generator_str: str = "PoseStudio-v5-Compiler",
    cavity_ao_strength: float = 24.0,
    extra_correctives: dict | None = None,
    clothed: bool = False,
    vert_rgb: np.ndarray | None = None,
    vert_cloth_kind: np.ndarray | None = None,
    bake_morphs: bool = True,
):
    """Compile a canonical 59-bone GLB mannequin and return manifest info."""
    V0 = np.asarray(verts, dtype=np.float64).copy()
    tris = np.asarray(tris, dtype=np.int32)
    is_eye = np.asarray(is_eye, dtype=bool)
    n_topo = len(V0)

    body_mask = ~is_eye
    min_y = float(np.min(V0[body_mask, 1])) if np.any(body_mask) else float(np.min(V0[:, 1]))
    max_y = float(np.max(V0[body_mask, 1])) if np.any(body_mask) else float(np.max(V0[:, 1]))
    height = max_y - min_y

    # Ground soles flush at y = 0.0 and shift bone points identically
    V0[:, 1] -= min_y
    adj_heads = {}
    adj_tails = {}
    for b in ORDERED_BASE_53:
        if b == "Root":
            adj_heads[b] = (0.0, 0.0, 0.0)
            adj_tails[b] = (0.0, 0.1, 0.0)
        else:
            h = bone_heads[b]
            t = bone_tails[b]
            adj_heads[b] = (float(h[0]), float(h[1]) - min_y, float(h[2]))
            adj_tails[b] = (float(t[0]), float(t[1]) - min_y, float(t[2]))

    base_world_mats, rest_elbow_deg, rest_arm_down_deg = build_biomechanical_axes(adj_heads, adj_tails)

    ordered_bones, parents_map, world_mats = add_twist_roll_bones_and_weights(
        CANONICAL_PARENTS, base_world_mats, adj_heads, adj_tails, V0, vert_wdicts
    )
    bone_to_idx = {b: i for i, b in enumerate(ordered_bones)}
    children_map = {b: [] for b in ordered_bones}
    for b in ordered_bones:
        p = parents_map[b]
        if p:
            children_map[p].append(b)
    inv_bind_matrices = [mat4_to_col_major(mat4_rigid_inv(world_mats[b])) for b in ordered_bones]

    # Top-4 bone influences per topological vertex
    arm_bones = {
        "upperarm_l", "upperarm_r", "upperarm_roll_l", "upperarm_roll_r",
        "lowerarm_l", "lowerarm_r", "lowerarm_twist_l", "lowerarm_twist_r",
        "hand_l", "hand_r",
    }
    for s in ("l", "r"):
        for f in ("thumb", "index", "middle", "ring", "pinky"):
            for k in ("01", "02", "03"):
                arm_bones.add(f"{f}_{k}_{s}")

    J = np.zeros((n_topo, 4), dtype=np.int32)
    W = np.zeros((n_topo, 4), dtype=np.float64)
    vert_torso_mask = np.ones(n_topo, dtype=np.float32)
    pidx_fallback = bone_to_idx.get("pelvis", 0)

    for vid, wd in enumerate(vert_wdicts):
        if is_eye[vid]:
            J[vid, 0] = bone_to_idx["head"]
            W[vid, 0] = 1.0
            vert_torso_mask[vid] = 0.0
            continue
        inf = sorted(
            ((bone_to_idx[b], w) for b, w in wd.items() if b in bone_to_idx and w > 1e-6),
            key=lambda x: x[1],
            reverse=True,
        )[:4]
        if not inf:
            J[vid, 0] = pidx_fallback
            W[vid, 0] = 1.0
            vert_torso_mask[vid] = 1.0
        else:
            tot = sum(w for _, w in inf)
            for k, (bi, wi) in enumerate(inf):
                J[vid, k] = bi
                W[vid, k] = wi / tot if tot > 1e-9 else (1.0 if k == 0 else 0.0)
            arm_w = sum(W[vid, k] for k in range(4) if ordered_bones[J[vid, k]] in arm_bones)
            vert_torso_mask[vid] = float(np.clip(1.0 - arm_w, 0.0, 1.0))

    src, dst, deg, _ = build_neighbor_edges(n_topo, tris)
    inv_deg = 1.0 / deg

    if bake_morphs:
        morph_results, N_rest = bake_18_anatomy_targets(
            V0, tris, is_eye, J, W, ordered_bones, parents_map, world_mats,
            adj_heads, adj_tails, height, gender, rest_elbow_deg, extra_correctives
        )
    else:
        morph_results = {}
        N_rest = compute_vertex_normals(V0, tris)
    ao_vals = compute_cavity_ao(V0, N_rest, is_eye, src, dst, inv_deg, strength=cavity_ao_strength)

    if clothed:
        rgb_arr = np.asarray(vert_rgb, dtype=np.float32) if vert_rgb is not None else np.ones((n_topo, 3), dtype=np.float32)
        ck_arr = np.asarray(vert_cloth_kind, dtype=np.float32) if vert_cloth_kind is not None else np.zeros(n_topo, dtype=np.float32)
        topo_uv = np.column_stack([ck_arr, ao_vals.astype(np.float32)]).astype(np.float32)
        topo_col = np.clip(rgb_arr, 0.0, 1.0).astype(np.float32)
    else:
        topo_uv = None
        topo_col = np.column_stack([vert_torso_mask, ao_vals.astype(np.float32), np.ones(n_topo, dtype=np.float32)])

    # Expand UV seams cleanly while preserving topological index mapping
    uvs = np.asarray(uvs, dtype=np.float32)
    if uv_tris is None:
        out_pos = V0.astype(np.float32)
        out_norm = N_rest.astype(np.float32)
        out_uv = topo_uv if clothed else (uvs if len(uvs) == n_topo else np.zeros((n_topo, 2), dtype=np.float32))
        out_col = topo_col
        out_joints = J.astype(np.uint16)
        out_weights = W.astype(np.float32)
        out_indices = tris.reshape(-1).astype(np.uint32)
        out_orig_vi = np.arange(n_topo, dtype=np.int32)
    else:
        uv_tris = np.asarray(uv_tris, dtype=np.int32)
        flat_vi = tris.reshape(-1)
        flat_ti = uv_tris.reshape(-1)
        keys = flat_vi.astype(np.int64) * max(1, len(uvs)) + flat_ti.astype(np.int64)
        uniq_keys, first_occ, inv_map = np.unique(keys, return_index=True, return_inverse=True)
        # Keep deterministic order of first occurrence
        order = np.argsort(first_occ)
        inv_remap = np.empty_like(order)
        inv_remap[order] = np.arange(len(order))
        out_indices = inv_remap[inv_map].astype(np.uint32)
        sel = first_occ[order]
        out_orig_vi = flat_vi[sel].astype(np.int32)
        out_ti = flat_ti[sel].astype(np.int32)
        assert len(out_orig_vi) == len(uniq_keys) and len(out_indices) == len(flat_vi)

        out_pos = V0[out_orig_vi].astype(np.float32)
        out_norm = N_rest[out_orig_vi].astype(np.float32)
        if clothed:
            out_uv = topo_uv[out_orig_vi]
        else:
            out_uv = uvs[np.clip(out_ti, 0, max(0, len(uvs) - 1))].astype(np.float32) if len(uvs) > 0 else np.zeros((len(out_orig_vi), 2), dtype=np.float32)
        out_col = topo_col[out_orig_vi]
        out_joints = J[out_orig_vi].astype(np.uint16)
        out_weights = W[out_orig_vi].astype(np.float32)

    buf = bytearray()

    def append_bytes(raw: bytes, align=4):
        pad = (-len(buf)) % align
        if pad:
            buf.extend(b"\x00" * pad)
        offset = len(buf)
        buf.extend(raw)
        return offset, len(raw)

    bv_pos = append_bytes(out_pos.astype("<f4").tobytes())
    bv_norm = append_bytes(out_norm.astype("<f4").tobytes())
    bv_uv = append_bytes(out_uv.astype("<f4").tobytes())
    bv_col = append_bytes(out_col.astype("<f4").tobytes())
    bv_joint = append_bytes(out_joints.astype("<u2").tobytes())
    bv_weight = append_bytes(out_weights.astype("<f4").tobytes())
    bv_idx = append_bytes(out_indices.astype("<u4").tobytes())
    ibm_np = np.asarray(inv_bind_matrices, dtype="<f4")
    bv_ibm = append_bytes(ibm_np.tobytes())

    pos_min = out_pos.min(axis=0).astype(float).tolist()
    pos_max = out_pos.max(axis=0).astype(float).tolist()

    buffer_views = [
        {"buffer": 0, "byteOffset": bv_pos[0], "byteLength": bv_pos[1], "target": 34962},
        {"buffer": 0, "byteOffset": bv_norm[0], "byteLength": bv_norm[1], "target": 34962},
        {"buffer": 0, "byteOffset": bv_uv[0], "byteLength": bv_uv[1], "target": 34962},
        {"buffer": 0, "byteOffset": bv_col[0], "byteLength": bv_col[1], "target": 34962},
        {"buffer": 0, "byteOffset": bv_joint[0], "byteLength": bv_joint[1], "target": 34962},
        {"buffer": 0, "byteOffset": bv_weight[0], "byteLength": bv_weight[1], "target": 34962},
        {"buffer": 0, "byteOffset": bv_idx[0], "byteLength": bv_idx[1], "target": 34963},
        {"buffer": 0, "byteOffset": bv_ibm[0], "byteLength": bv_ibm[1]},
    ]
    n_out = len(out_pos)
    accessors = [
        {"bufferView": 0, "componentType": 5126, "count": n_out, "type": "VEC3", "min": pos_min, "max": pos_max},
        {"bufferView": 1, "componentType": 5126, "count": n_out, "type": "VEC3"},
        {"bufferView": 2, "componentType": 5126, "count": n_out, "type": "VEC2"},
        {"bufferView": 3, "componentType": 5126, "count": n_out, "type": "VEC3"},
        {"bufferView": 4, "componentType": 5123, "count": n_out, "type": "VEC4"},
        {"bufferView": 5, "componentType": 5126, "count": n_out, "type": "VEC4"},
        {"bufferView": 6, "componentType": 5125, "count": len(out_indices), "type": "SCALAR"},
        {"bufferView": 7, "componentType": 5126, "count": len(inv_bind_matrices), "type": "MAT4"},
    ]

    primitive_targets = []
    active_targets = TARGET_NAMES if bake_morphs else []
    for tname in active_targets:
        dp_topo, dn_topo = morph_results[tname]
        dp_out = dp_topo[out_orig_vi]
        dn_out = dn_topo[out_orig_vi]
        p_mask = np.max(np.abs(dp_out), axis=1) > 1.5e-4
        n_mask = np.max(np.abs(dn_out), axis=1) > 0.003

        p_idx = np.nonzero(p_mask)[0].astype("<u4")
        p_vals = dp_out[p_mask].astype("<f4")
        if len(p_idx) == 0:
            p_idx = np.array([0], dtype="<u4")
            p_vals = np.zeros((1, 3), dtype="<f4")

        n_idx = np.nonzero(n_mask)[0].astype("<u4")
        n_vals = dn_out[n_mask].astype("<f4")
        if len(n_idx) == 0:
            n_idx = np.array([0], dtype="<u4")
            n_vals = np.zeros((1, 3), dtype="<f4")

        bv_pi = append_bytes(p_idx.tobytes())
        bv_pv = append_bytes(p_vals.tobytes())
        pi_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_pi[0], "byteLength": bv_pi[1]})
        pv_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_pv[0], "byteLength": bv_pv[1]})

        p_min = np.minimum(0.0, p_vals.min(axis=0)).astype(float).tolist()
        p_max = np.maximum(0.0, p_vals.max(axis=0)).astype(float).tolist()
        pos_acc_idx = len(accessors)
        accessors.append({
            "componentType": 5126,
            "count": n_out,
            "type": "VEC3",
            "min": p_min,
            "max": p_max,
            "sparse": {
                "count": int(len(p_idx)),
                "indices": {"bufferView": pi_bv_idx, "componentType": 5125},
                "values": {"bufferView": pv_bv_idx},
            },
        })

        bv_ni = append_bytes(n_idx.tobytes())
        bv_nv = append_bytes(n_vals.tobytes())
        ni_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_ni[0], "byteLength": bv_ni[1]})
        nv_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_nv[0], "byteLength": bv_nv[1]})

        norm_acc_idx = len(accessors)
        accessors.append({
            "componentType": 5126,
            "count": n_out,
            "type": "VEC3",
            "sparse": {
                "count": int(len(n_idx)),
                "indices": {"bufferView": ni_bv_idx, "componentType": 5125},
                "values": {"bufferView": nv_bv_idx},
            },
        })
        primitive_targets.append({"POSITION": pos_acc_idx, "NORMAL": norm_acc_idx})

    nodes = []
    for b in ordered_bones:
        p = parents_map[b]
        local_m = mat4_mul(mat4_rigid_inv(world_mats[p]), world_mats[b]) if p else world_mats[b]
        node = {
            "name": b,
            "translation": [local_m[0][3], local_m[1][3], local_m[2][3]],
            "rotation": mat3_to_quat(local_m),
        }
        if children_map[b]:
            node["children"] = [bone_to_idx[ch] for ch in children_map[b]]
        nodes.append(node)

    mesh_node_idx = len(nodes)
    nodes.append({"name": f"Mannequin_{model_key}", "mesh": 0, "skin": 0})
    root_armature_idx = bone_to_idx["Root"]
    scene_root_idx = len(nodes)
    nodes.append({"name": f"PoseCharacter_{model_key}", "children": [root_armature_idx, mesh_node_idx]})

    mesh_extras = {
        "restElbowDeg": rest_elbow_deg,
        "restArmDownDeg": rest_arm_down_deg,
    }
    if active_targets:
        mesh_extras["targetNames"] = active_targets
    if clothed:
        mesh_extras["clothed"] = True
        if vert_cloth_kind is not None and np.any((vert_cloth_kind > 0.75) & (vert_cloth_kind < 0.92)):
            mesh_extras["hasSkirt"] = True

    prim_dict = {
        "attributes": {
            "POSITION": 0,
            "NORMAL": 1,
            "TEXCOORD_0": 2,
            "COLOR_0": 3,
            "JOINTS_0": 4,
            "WEIGHTS_0": 5,
        },
        "indices": 6,
        "material": 0,
    }
    if primitive_targets:
        prim_dict["targets"] = primitive_targets

    mesh_obj = {
        "name": f"BodyMesh_{model_key}",
        "extras": mesh_extras,
        "primitives": [prim_dict],
    }
    if active_targets:
        mesh_obj["weights"] = [0.0] * len(active_targets)

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": generator_str,
            "copyright": copyright_str,
        },
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [scene_root_idx]}],
        "nodes": nodes,
        "skins": [
            {
                "name": "HumanRig_Biomechanical_59",
                "inverseBindMatrices": 7,
                "skeleton": root_armature_idx,
                "joints": list(range(len(ordered_bones))),
            }
        ],
        "materials": [
            {
                "name": "StudioPlasterMat",
                "pbrMetallicRoughness": {
                    "baseColorFactor": [0.87, 0.90, 0.96, 1.0],
                    "metallicFactor": 0.04,
                    "roughnessFactor": 0.72,
                },
            }
        ],
        "meshes": [mesh_obj],
        "buffers": [{"byteLength": len(buf)}],
        "bufferViews": buffer_views,
        "accessors": accessors,
    }

    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(json_bytes) % 4 != 0:
        json_bytes += b" "
    while len(buf) % 4 != 0:
        buf.extend(b"\x00")

    total_len = 12 + 8 + len(json_bytes) + 8 + len(buf)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with out_path.open("wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, total_len))
        f.write(struct.pack("<II", len(json_bytes), 0x4E4F534A))
        f.write(json_bytes)
        f.write(struct.pack("<II", len(buf), 0x004E4942))
        f.write(buf)

    shoulder_width = abs(adj_heads["upperarm_l"][0] - adj_heads["upperarm_r"][0])
    hip_width = abs(adj_heads["thigh_l"][0] - adj_heads["thigh_r"][0])
    print(
        f"Built {out_path.name}: verts={n_out}, tris={len(out_indices)//3}, "
        f"bones={len(ordered_bones)}, morphs={len(active_targets)}, height={height:.3f}m, "
        f"elbow_rest={rest_elbow_deg}, arm_down={rest_arm_down_deg}, size={total_len//1024}KB"
    )
    return {
        "file": out_path.name,
        "vertices": int(n_out),
        "triangles": int(len(out_indices) // 3),
        "bones": int(len(ordered_bones)),
        "morphTargets": active_targets,
        "heightMeters": round(height, 4),
        "shoulderWidth": round(shoulder_width, 4),
        "hipWidth": round(hip_width, 4),
        "restElbowDeg": rest_elbow_deg,
        "restArmDownDeg": rest_arm_down_deg,
        "skinning": "dqs-clothed" if clothed else "dqs+deltamush-correctives",
    }
