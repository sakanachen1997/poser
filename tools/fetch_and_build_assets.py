"""Compile high-detail 1-level subdivided MakeHuman/MPFB2 CC0 Male and Female 59-bone GLB mannequins."""
import gzip
import json
import math
import struct
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUT_DIR = ROOT_DIR / "assets" / "models"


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


def load_base_obj(obj_path: Path):
    verts = []
    uvs = []
    groups_faces = {}
    groups_verts = {}
    cur_g = "default"
    with obj_path.open("r", encoding="utf-8") as f:
        for line in f:
            if line.startswith("v "):
                parts = line.split()
                verts.append([float(parts[1]), float(parts[2]), float(parts[3])])
            elif line.startswith("vt "):
                parts = line.split()
                uvs.append([float(parts[1]), 1.0 - float(parts[2])])
            elif line.startswith("g "):
                cur_g = line[2:].strip()
            elif line.startswith("f "):
                tokens = line.split()[1:]
                face = []
                gv = groups_verts.setdefault(cur_g, set())
                for tok in tokens:
                    seg = tok.split("/")
                    vi = int(seg[0]) - 1
                    ti = int(seg[1]) - 1 if len(seg) > 1 and seg[1] else 0
                    face.append((vi, ti))
                    gv.add(vi)
                groups_faces.setdefault(cur_g, []).append(face)
    return verts, uvs, groups_faces, groups_verts


def load_target_gz(path: Path):
    deltas = {}
    if not path.exists():
        return deltas
    with gzip.open(path, "rt", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split()
            if len(parts) >= 4:
                idx = int(parts[0])
                deltas[idx] = (float(parts[1]), float(parts[2]), float(parts[3]))
    return deltas


def resolve_bone_point(spec, verts, groups_verts):
    strat = spec.get("strategy", "CUBE")
    if strat == "CUBE":
        cname = spec["cube_name"]
        vset = groups_verts.get(cname)
        if vset:
            pts = [verts[i] for i in vset]
            n = len(pts)
            return (
                sum(p[0] for p in pts) / n,
                sum(p[1] for p in pts) / n,
                sum(p[2] for p in pts) / n,
            )
    elif strat == "MEAN":
        vids = spec.get("vertex_indices", [])
        if vids:
            pts = [verts[i] for i in vids]
            n = len(pts)
            return (
                sum(p[0] for p in pts) / n,
                sum(p[1] for p in pts) / n,
                sum(p[2] for p in pts) / n,
            )
    elif strat == "VERTEX":
        vid = spec["vertex_index"]
        return tuple(verts[vid])
    dp = spec.get("default_position", [0.0, 0.0, 0.0])
    return (dp[0], dp[2], -dp[1])


def merge_weight_dicts(dicts_and_weights):
    merged = {}
    for wdict, factor in dicts_and_weights:
        for bname, w in wdict.items():
            merged[bname] = merged.get(bname, 0.0) + w * factor
    total = sum(merged.values())
    if total > 1e-9:
        for bname in list(merged.keys()):
            merged[bname] /= total
    return merged


def subdivide_catmull_clark(verts, uvs, quad_faces, vert_weight_dicts, is_eye_flags):
    """1-level Catmull-Clark subdivision on quad mesh preserving UV seams and bone weights."""
    used_verts = set()
    for q in quad_faces:
        for vi, _ in q:
            used_verts.add(vi)

    # Map original vertex -> new dense index
    old_to_new = {}
    new_verts = []
    new_wdicts = []
    new_is_eye = []
    for vi in sorted(used_verts):
        old_to_new[vi] = len(new_verts)
        new_verts.append(list(verts[vi]))
        new_wdicts.append(dict(vert_weight_dicts[vi]))
        new_is_eye.append(is_eye_flags[vi])

    # Re-index quads onto dense vertex indices
    dense_quads = []
    for q in quad_faces:
        dense_quads.append([(old_to_new[vi], ti) for vi, ti in q])

    num_orig = len(new_verts)
    edge_faces = {}
    vert_edges = [set() for _ in range(num_orig)]
    vert_faces = [[] for _ in range(num_orig)]

    for fi, q in enumerate(dense_quads):
        v_ids = [q[k][0] for k in range(4)]
        for k in range(4):
            a = v_ids[k]
            b = v_ids[(k + 1) % 4]
            ek = (a, b) if a < b else (b, a)
            edge_faces.setdefault(ek, []).append(fi)
            vert_edges[a].add(ek)
            vert_edges[b].add(ek)
            vert_faces[a].append(fi)

    # 1. Face points
    face_pt_idx = []
    face_pts = []
    for q in dense_quads:
        pts = [new_verts[q[k][0]] for k in range(4)]
        fp = [sum(p[c] for p in pts) * 0.25 for c in range(3)]
        fw = merge_weight_dicts([(new_wdicts[q[k][0]], 0.25) for k in range(4)])
        fe = any(new_is_eye[q[k][0]] for k in range(4))
        idx = len(new_verts)
        new_verts.append(fp)
        new_wdicts.append(fw)
        new_is_eye.append(fe)
        face_pt_idx.append(idx)
        face_pts.append(fp)

    # 2. Edge points
    edge_pt_idx = {}
    edge_midpoints = {}
    for ek, adj_faces in edge_faces.items():
        a, b = ek
        va, vb = new_verts[a], new_verts[b]
        mid = [(va[c] + vb[c]) * 0.5 for c in range(3)]
        edge_midpoints[ek] = mid
        if len(adj_faces) == 2:
            f0, f1 = face_pts[adj_faces[0]], face_pts[adj_faces[1]]
            ep = [(va[c] + vb[c] + f0[c] + f1[c]) * 0.25 for c in range(3)]
        else:
            ep = mid
        ew = merge_weight_dicts([(new_wdicts[a], 0.5), (new_wdicts[b], 0.5)])
        ee = new_is_eye[a] or new_is_eye[b]
        idx = len(new_verts)
        new_verts.append(ep)
        new_wdicts.append(ew)
        new_is_eye.append(ee)
        edge_pt_idx[ek] = idx

    # 3. Smoothed original vertex positions
    orig_smoothed = [None] * num_orig
    for vi in range(num_orig):
        v = new_verts[vi]
        boundary_edges = [ek for ek in vert_edges[vi] if len(edge_faces[ek]) == 1]
        if boundary_edges:
            if len(boundary_edges) == 2:
                other_pts = [
                    new_verts[ek[1] if ek[0] == vi else ek[0]]
                    for ek in boundary_edges
                ]
                orig_smoothed[vi] = [
                    0.75 * v[c] + 0.125 * (other_pts[0][c] + other_pts[1][c])
                    for c in range(3)
                ]
            else:
                orig_smoothed[vi] = list(v)
        else:
            adj_f = vert_faces[vi]
            adj_e = vert_edges[vi]
            n = len(adj_f)
            if n < 3 or len(adj_e) != n:
                orig_smoothed[vi] = list(v)
            else:
                F = [sum(face_pts[fi][c] for fi in adj_f) / n for c in range(3)]
                R = [sum(edge_midpoints[ek][c] for ek in adj_e) / n for c in range(3)]
                orig_smoothed[vi] = [
                    (F[c] + 2.0 * R[c] + (n - 3.0) * v[c]) / n for c in range(3)
                ]

    for vi in range(num_orig):
        new_verts[vi] = orig_smoothed[vi]

    # 4. Build UV cache & 4 subdivided quads per original quad
    new_uvs = list(uvs)
    uv_cache = {}

    def get_uv_mid(t1, t2):
        key = (t1, t2) if t1 <= t2 else (t2, t1)
        idx = uv_cache.get(key)
        if idx is not None:
            return idx
        u1 = new_uvs[t1] if t1 < len(new_uvs) else [0.0, 0.0]
        u2 = new_uvs[t2] if t2 < len(new_uvs) else [0.0, 0.0]
        idx = len(new_uvs)
        new_uvs.append([(u1[0] + u2[0]) * 0.5, (u1[1] + u2[1]) * 0.5])
        uv_cache[key] = idx
        return idx

    sub_quads = []
    for fi, q in enumerate(dense_quads):
        v0, t0 = q[0]
        v1, t1 = q[1]
        v2, t2 = q[2]
        v3, t3 = q[3]
        f_v = face_pt_idx[fi]

        u0 = new_uvs[t0] if t0 < len(new_uvs) else [0.0, 0.0]
        u1 = new_uvs[t1] if t1 < len(new_uvs) else [0.0, 0.0]
        u2 = new_uvs[t2] if t2 < len(new_uvs) else [0.0, 0.0]
        u3 = new_uvs[t3] if t3 < len(new_uvs) else [0.0, 0.0]
        f_t = len(new_uvs)
        new_uvs.append([(u0[0] + u1[0] + u2[0] + u3[0]) * 0.25, (u0[1] + u1[1] + u2[1] + u3[1]) * 0.25])

        e01_v = edge_pt_idx[(v0, v1) if v0 < v1 else (v1, v0)]
        e12_v = edge_pt_idx[(v1, v2) if v1 < v2 else (v2, v1)]
        e23_v = edge_pt_idx[(v2, v3) if v2 < v3 else (v3, v2)]
        e30_v = edge_pt_idx[(v3, v0) if v3 < v0 else (v0, v3)]

        e01_t = get_uv_mid(t0, t1)
        e12_t = get_uv_mid(t1, t2)
        e23_t = get_uv_mid(t2, t3)
        e30_t = get_uv_mid(t3, t0)

        sub_quads.append([(v0, t0), (e01_v, e01_t), (f_v, f_t), (e30_v, e30_t)])
        sub_quads.append([(e01_v, e01_t), (v1, t1), (e12_v, e12_t), (f_v, f_t)])
        sub_quads.append([(f_v, f_t), (e12_v, e12_t), (v2, t2), (e23_v, e23_t)])
        sub_quads.append([(e30_v, e30_t), (f_v, f_t), (e23_v, e23_t), (v3, t3)])

    return new_verts, new_uvs, sub_quads, new_wdicts, new_is_eye


def compute_smooth_normals(verts, quads):
    accum = [[0.0, 0.0, 0.0] for _ in range(len(verts))]
    for q in quads:
        for tri in ((0, 1, 2), (0, 2, 3)):
            ia, ib, ic = q[tri[0]][0], q[tri[1]][0], q[tri[2]][0]
            a, b, c = verts[ia], verts[ib], verts[ic]
            fn = v_cross(v_sub(b, a), v_sub(c, a))
            for idx in (ia, ib, ic):
                accum[idx][0] += fn[0]
                accum[idx][1] += fn[1]
                accum[idx][2] += fn[2]
    return [v_norm(n) for n in accum]


def apply_anatomical_sculpt_and_ao(verts, quads, normals, is_eye, height, gender):
    """Apply subtle Gaussian anatomical muscle landmarks (male 1.0x, female 0.22x) + Laplacian cavity AO."""
    tone_amp = 1.0 if gender == "male" else 0.22
    abs_amp = 1.0 if gender == "male" else 0.12

    def gauss(x, mu, sig):
        d = (x - mu) / sig
        return math.exp(-0.5 * d * d)

    for i, p in enumerate(verts):
        if is_eye[i]:
            continue
        x, y, z = p
        ax = abs(x)
        ry = y / height
        nx, ny, nz = normals[i]
        disp = 0.0

        # Front torso mask (excludes arms/back)
        if z > 0.02 and ax < 0.165:
            # 1. Clavicle ridge
            clav_x = smoothstep(0.015, 0.04, ax) * (1.0 - smoothstep(0.11, 0.15, ax))
            clav_y_target = 0.818 - 0.012 * (ax / 0.13)
            disp += 0.0016 * (0.6 + 0.4 * tone_amp) * clav_x * gauss(ry, clav_y_target, 0.009) * smoothstep(0.02, 0.06, z)

            # 2. Linea alba midline groove
            front_z = smoothstep(0.055, 0.095, z)
            if ry > 0.54 and ry < 0.75:
                disp -= 0.0020 * abs_amp * gauss(ax, 0.0, 0.010) * smoothstep(0.54, 0.57, ry) * (1.0 - smoothstep(0.71, 0.75, ry)) * front_z

            # 3. Male 6-pack rectus abdominis + 3 tendinous intersections + linea semilunaris
            if gender == "male" and 0.55 <= ry <= 0.73:
                rect_x = smoothstep(0.008, 0.020, ax) * (1.0 - smoothstep(0.048, 0.064, ax))
                rect_y = smoothstep(0.555, 0.580, ry) * (1.0 - smoothstep(0.705, 0.728, ry))
                intersections = (
                    gauss(ry, 0.602, 0.0065)
                    + gauss(ry, 0.646, 0.0065)
                    + gauss(ry, 0.688, 0.0065)
                )
                disp += 0.0024 * rect_x * rect_y * (1.0 - 0.92 * intersections) * front_z
                # Linea semilunaris
                disp -= 0.0014 * gauss(ax, 0.065, 0.010) * rect_y * front_z

                # 4. Male lower pectoral crease & sternal cleft
                pec_x = smoothstep(0.012, 0.032, ax) * (1.0 - smoothstep(0.115, 0.150, ax))
                disp += 0.0022 * pec_x * gauss(ry, 0.756, 0.018) * front_z
                disp -= 0.0016 * pec_x * gauss(ry, 0.728, 0.007) * front_z
                disp -= 0.0015 * gauss(ax, 0.0, 0.011) * gauss(ry, 0.758, 0.025) * front_z

                # 5. Iliac furrow (Adonis V-line)
                iliac_y = 0.568 - 0.35 * max(0.0, 0.115 - ax)
                disp -= 0.0013 * smoothstep(0.045, 0.075, ax) * (1.0 - smoothstep(0.115, 0.145, ax)) * gauss(ry, iliac_y, 0.008) * smoothstep(0.02, 0.06, z)

        # 6. Quadriceps vastus medialis & patella definition
        if z > 0.01 and 0.25 <= ry <= 0.41 and ax < 0.20:
            disp += 0.0012 * tone_amp * gauss(ry, 0.335, 0.026) * smoothstep(0.02, 0.06, z)
            disp += 0.0011 * (0.5 + 0.5 * tone_amp) * gauss(ry, 0.285, 0.011) * smoothstep(0.04, 0.08, z)

        if abs(disp) > 1e-6:
            p[0] += nx * disp
            p[1] += ny * disp
            p[2] += nz * disp

    # Recompute final smooth normals after sculpt
    final_normals = compute_smooth_normals(verts, quads)

    # Compute 1-ring Laplacian cavity AO for cool-blue recessed muscle/facial crevices
    neighbors = [set() for _ in range(len(verts))]
    for q in quads:
        for k in range(4):
            a = q[k][0]
            b = q[(k + 1) % 4][0]
            neighbors[a].add(b)
            neighbors[b].add(a)

    ao_vals = [1.0] * len(verts)
    for i, nbrs in enumerate(neighbors):
        if is_eye[i] or not nbrs:
            continue
        p = verts[i]
        n = final_normals[i]
        mx = sum(verts[j][0] for j in nbrs) / len(nbrs) - p[0]
        my = sum(verts[j][1] for j in nbrs) / len(nbrs) - p[1]
        mz = sum(verts[j][2] for j in nbrs) / len(nbrs) - p[2]
        concavity = max(0.0, mx * n[0] + my * n[1] + mz * n[2])
        ao_vals[i] = max(0.64, min(1.0, 1.0 - concavity * 26.0))

    return final_normals, ao_vals


def build_biomechanical_axes(ordered_base_bones, bone_heads, bone_tails):
    """Construct clean anatomical world rest frames for all 53 base bones."""
    world_mats = {}
    sagittal = {
        "pelvis", "spine_01", "spine_02", "spine_03", "neck_01", "head",
        "thigh_l", "thigh_r", "calf_l", "calf_r", "foot_l", "foot_r", "ball_l", "ball_r",
    }
    arm_root = {"clavicle_l", "clavicle_r", "upperarm_l", "upperarm_r"}

    # Precompute palm inward normals for left & right hands
    palm_normals = {}
    for s in ("l", "r"):
        h_hand = bone_heads[f"hand_{s}"]
        t_hand = bone_tails[f"hand_{s}"]
        d_hand = v_norm(v_sub(t_hand, h_hand))
        k_vec = v_norm(v_sub(bone_heads[f"index_01_{s}"], bone_heads[f"pinky_01_{s}"]))
        # Cross k_vec x d_hand for left, d_hand x k_vec for right, then ensure it faces inward toward torso/down
        n = v_norm(v_cross(k_vec, d_hand) if s == "l" else v_cross(d_hand, k_vec))
        # In A-pose, palm faces inward (-X for left, +X for right) and slightly down (-Y)
        expected_x = -1.0 if s == "l" else 1.0
        if n[0] * expected_x + n[1] * (-0.5) < 0.0:
            n = v_scale(n, -1.0)
        palm_normals[s] = n

    for b in ordered_base_bones:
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
            # Exact anatomical elbow hinge: +X folds forearm onto bicep on both L and R
            x_ax = v_norm(v_cross(u, y_ax))
            z_ax = v_norm(v_cross(x_ax, y_ax))
        else:
            # Hand & fingers: +X curls directly into the palm on both L and R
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

    # Measure rest elbow bend angle (deg)
    rest_elbow_deg = {}
    for s in ("l", "r"):
        u = v_norm(v_sub(bone_tails[f"upperarm_{s}"], bone_heads[f"upperarm_{s}"]))
        v = v_norm(v_sub(bone_tails[f"lowerarm_{s}"], bone_heads[f"lowerarm_{s}"]))
        rest_elbow_deg[s] = round(math.degrees(math.acos(max(-1.0, min(1.0, v_dot(u, v))))), 2)

    return world_mats, rest_elbow_deg


def add_twist_roll_bones_and_weights(
    ordered_base_bones, parents_map, world_mats, bone_heads, bone_tails, verts, vert_wdicts
):
    """Expand 53 base bones to 59 bones by inserting upperarm_roll, lowerarm_twist, thigh_roll."""
    ordered_bones = []
    new_parents = dict(parents_map)
    new_world_mats = dict(world_mats)

    for b in ordered_base_bones:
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

    # Distribute skin weights smoothly along upperarm, lowerarm, and thigh
    seg_specs = []
    for s in ("l", "r"):
        seg_specs.append((f"upperarm_{s}", f"upperarm_roll_{s}", bone_heads[f"upperarm_{s}"], bone_tails[f"upperarm_{s}"], 0.05, 0.75, True))
        seg_specs.append((f"lowerarm_{s}", f"lowerarm_twist_{s}", bone_heads[f"lowerarm_{s}"], bone_tails[f"lowerarm_{s}"], 0.15, 0.90, False))
        seg_specs.append((f"thigh_{s}", f"thigh_roll_{s}", bone_heads[f"thigh_{s}"], bone_tails[f"thigh_{s}"], 0.05, 0.65, True))

    for vid, wdict in enumerate(vert_wdicts):
        p = verts[vid]
        for base_b, aux_b, h, t, e0, e1, prox_to_aux in seg_specs:
            w = wdict.get(base_b, 0.0)
            if w <= 1e-6:
                continue
            seg = v_sub(t, h)
            seg_len2 = max(1e-8, v_dot(seg, seg))
            proj = max(0.0, min(1.0, v_dot(v_sub(p, h), seg) / seg_len2))
            s_val = smoothstep(e0, e1, proj)
            if prox_to_aux:
                w_base = w * s_val
                w_aux = w * (1.0 - s_val)
            else:
                w_base = w * (1.0 - s_val)
                w_aux = w * s_val
            wdict[base_b] = w_base
            wdict[aux_b] = w_aux

    return ordered_bones, new_parents, new_world_mats


def build_character_glb(gender: str, morph_blend: list[tuple[str, float]], out_path: Path, post_scale: float = 1.0):
    base_verts, base_uvs, groups_faces, groups_verts = load_base_obj(CACHE_DIR / "base.obj")
    rig_data = json.loads((CACHE_DIR / "rig.game_engine.json").read_text(encoding="utf-8"))
    weights_json = json.loads((CACHE_DIR / "weights.game_engine.json").read_text(encoding="utf-8"))
    weight_map = weights_json["weights"]

    # Apply morph targets to all vertices (body + joint cubes + eyes)
    verts = [list(v) for v in base_verts]
    for fname, weight in morph_blend:
        if abs(weight) < 1e-6:
            continue
        deltas = load_target_gz(CACHE_DIR / fname)
        for idx, (dx, dy, dz) in deltas.items():
            if idx < len(verts):
                verts[idx][0] += dx * weight
                verts[idx][1] += dy * weight
                verts[idx][2] += dz * weight

    # Scale decimeters -> meters
    scale = 0.1 * post_scale
    for v in verts:
        v[0] *= scale
        v[1] *= scale
        v[2] *= scale

    body_v_indices = sorted(groups_verts["body"])
    min_y = min(verts[i][1] for i in body_v_indices)
    max_y = max(verts[i][1] for i in body_v_indices)
    height = max_y - min_y

    # Ground alignment: soles flush at y = 0.0
    for v in verts:
        v[1] -= min_y

    # Topological order of 53 base bones
    ordered_base = []
    visited = set()

    def visit_bone(bname):
        if bname in visited:
            return
        parent = rig_data[bname]["parent"]
        if parent:
            visit_bone(parent)
        visited.add(bname)
        ordered_base.append(bname)

    for b in sorted(rig_data.keys()):
        visit_bone(b)

    bone_heads = {}
    bone_tails = {}
    parents_map = {}
    for b in ordered_base:
        info = rig_data[b]
        bone_heads[b] = resolve_bone_point(info["head"], verts, groups_verts)
        bone_tails[b] = resolve_bone_point(info["tail"], verts, groups_verts)
        parents_map[b] = info["parent"]
    bone_heads["Root"] = (0.0, 0.0, 0.0)

    base_world_mats, rest_elbow_deg = build_biomechanical_axes(ordered_base, bone_heads, bone_tails)

    # Collect per-base-vertex weight dicts
    base_wdicts = [{} for _ in range(len(verts))]
    for bname, pairs in weight_map.items():
        if bname not in base_world_mats:
            continue
        for vid, wval in pairs:
            if vid < len(base_wdicts) and wval > 1e-6:
                base_wdicts[vid][bname] = base_wdicts[vid].get(bname, 0.0) + float(wval)

    # Mark and weight MakeHuman's real morphed eyeballs 100% to 'head'
    is_eye_orig = [False] * len(verts)
    for eye_group in ("helper-l-eye", "helper-r-eye"):
        for vid in groups_verts.get(eye_group, ()):
            is_eye_orig[vid] = True
            base_wdicts[vid] = {"head": 1.0}

    # Combine body + real eyeballs before 1-level Catmull-Clark subdivision
    combined_quads = (
        list(groups_faces["body"])
        + list(groups_faces.get("helper-l-eye", []))
        + list(groups_faces.get("helper-r-eye", []))
    )

    sub_verts, sub_uvs, sub_quads, sub_wdicts, sub_is_eye = subdivide_catmull_clark(
        verts, base_uvs, combined_quads, base_wdicts, is_eye_orig
    )

    # Sculpt subtle anatomical landmarks + compute cavity AO
    prelim_normals = compute_smooth_normals(sub_verts, sub_quads)
    sub_normals, ao_vals = apply_anatomical_sculpt_and_ao(
        sub_verts, sub_quads, prelim_normals, sub_is_eye, height, gender
    )

    # Expand 53 -> 59 bones (add upperarm_roll, lowerarm_twist, thigh_roll) & split weights
    ordered_bones, parents_map, world_mats = add_twist_roll_bones_and_weights(
        ordered_base, parents_map, base_world_mats, bone_heads, bone_tails, sub_verts, sub_wdicts
    )
    bone_to_idx = {b: i for i, b in enumerate(ordered_bones)}

    children_map = {b: [] for b in ordered_bones}
    for b in ordered_bones:
        p = parents_map[b]
        if p:
            children_map[p].append(b)

    inv_bind_matrices = [mat4_to_col_major(mat4_rigid_inv(world_mats[b])) for b in ordered_bones]

    # Top-4 bone influences per subdivided vertex
    arm_bones = {
        "clavicle_l", "clavicle_r",
        "upperarm_l", "upperarm_r", "upperarm_roll_l", "upperarm_roll_r",
        "lowerarm_l", "lowerarm_r", "lowerarm_twist_l", "lowerarm_twist_r",
        "hand_l", "hand_r",
    }
    vert_joints = []
    vert_weights = []
    vert_is_arm = []
    pidx_fallback = bone_to_idx.get("pelvis", 0)

    for vid, wdict in enumerate(sub_wdicts):
        inf = sorted(
            ((bone_to_idx[b], w) for b, w in wdict.items() if b in bone_to_idx and w > 1e-6),
            key=lambda item: item[1],
            reverse=True,
        )[:4]
        if not inf:
            vert_joints.append([pidx_fallback, 0, 0, 0])
            vert_weights.append([1.0, 0.0, 0.0, 0.0])
            vert_is_arm.append(0.0)
        else:
            total = sum(w for _, w in inf)
            j = [0, 0, 0, 0]
            w = [0.0, 0.0, 0.0, 0.0]
            for k, (bi, wi) in enumerate(inf):
                j[k] = bi
                w[k] = wi / total if total > 1e-9 else (1.0 if k == 0 else 0.0)
            vert_joints.append(j)
            vert_weights.append(w)
            top_name = ordered_bones[j[0]]
            vert_is_arm.append(1.0 if top_name in arm_bones else 0.0)

    # Deduplicate (vi, ti) vertices for glTF attributes; COLOR_0 = [torsoMask, cavityAO, 1.0]
    out_pos = []
    out_norm = []
    out_uv = []
    out_col = []
    out_joints = []
    out_weights = []
    out_indices = []
    vert_cache = {}

    def get_vertex(vi, ti):
        key = (vi, ti)
        existing = vert_cache.get(key)
        if existing is not None:
            return existing
        idx = len(out_pos)
        vert_cache[key] = idx
        out_pos.append(list(sub_verts[vi]))
        out_norm.append(list(sub_normals[vi]))
        out_uv.append(list(sub_uvs[ti]) if ti < len(sub_uvs) else [0.0, 0.0])
        out_col.append([1.0 - vert_is_arm[vi], ao_vals[vi], 1.0])
        out_joints.append(list(vert_joints[vi]))
        out_weights.append(list(vert_weights[vi]))
        return idx

    for q in sub_quads:
        q_idx = [get_vertex(q[k][0], q[k][1]) for k in range(4)]
        out_indices.extend([q_idx[0], q_idx[1], q_idx[2], q_idx[0], q_idx[2], q_idx[3]])

    # Pack binary glTF 2.0 buffer
    buf = bytearray()

    def append_bytes(raw: bytes, align=4):
        pad = (-len(buf)) % align
        if pad:
            buf.extend(b"\x00" * pad)
        offset = len(buf)
        buf.extend(raw)
        return offset, len(raw)

    pos_bytes = struct.pack(f"<{len(out_pos)*3}f", *(c for p in out_pos for c in p))
    norm_bytes = struct.pack(f"<{len(out_norm)*3}f", *(c for n in out_norm for c in n))
    uv_bytes = struct.pack(f"<{len(out_uv)*2}f", *(c for u in out_uv for c in u))
    col_bytes = struct.pack(f"<{len(out_col)*3}f", *(c for cl in out_col for c in cl))
    joint_bytes = struct.pack(f"<{len(out_joints)*4}H", *(c for j in out_joints for c in j))
    weight_bytes = struct.pack(f"<{len(out_weights)*4}f", *(c for w in out_weights for c in w))
    idx_bytes = struct.pack(f"<{len(out_indices)}I", *out_indices)
    ibm_bytes = struct.pack(f"<{len(inv_bind_matrices)*16}f", *(val for m in inv_bind_matrices for val in m))

    bv_pos = append_bytes(pos_bytes)
    bv_norm = append_bytes(norm_bytes)
    bv_uv = append_bytes(uv_bytes)
    bv_col = append_bytes(col_bytes)
    bv_joint = append_bytes(joint_bytes)
    bv_weight = append_bytes(weight_bytes)
    bv_idx = append_bytes(idx_bytes)
    bv_ibm = append_bytes(ibm_bytes)

    pos_min = [min(p[k] for p in out_pos) for k in range(3)]
    pos_max = [max(p[k] for p in out_pos) for k in range(3)]

    nodes = []
    for b in ordered_bones:
        p = parents_map[b]
        if p:
            local_m = mat4_mul(mat4_rigid_inv(world_mats[p]), world_mats[b])
        else:
            local_m = world_mats[b]
        node = {
            "name": b,
            "translation": [local_m[0][3], local_m[1][3], local_m[2][3]],
            "rotation": mat3_to_quat(local_m),
        }
        if children_map[b]:
            node["children"] = [bone_to_idx[ch] for ch in children_map[b]]
        nodes.append(node)

    mesh_node_idx = len(nodes)
    nodes.append({"name": f"Mannequin_{gender}", "mesh": 0, "skin": 0})
    root_armature_idx = bone_to_idx["Root"]
    scene_root_idx = len(nodes)
    nodes.append({"name": f"PoseCharacter_{gender}", "children": [root_armature_idx, mesh_node_idx]})

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "PoseStudio-MPFB2-Subdiv-Compiler-v2",
            "copyright": "Derived from MakeHuman / MPFB2 CC0 Assets",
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
        "meshes": [
            {
                "name": f"BodyMesh_{gender}",
                "primitives": [
                    {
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
                ],
            }
        ],
        "buffers": [{"byteLength": len(buf)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": bv_pos[0], "byteLength": bv_pos[1], "target": 34962},
            {"buffer": 0, "byteOffset": bv_norm[0], "byteLength": bv_norm[1], "target": 34962},
            {"buffer": 0, "byteOffset": bv_uv[0], "byteLength": bv_uv[1], "target": 34962},
            {"buffer": 0, "byteOffset": bv_col[0], "byteLength": bv_col[1], "target": 34962},
            {"buffer": 0, "byteOffset": bv_joint[0], "byteLength": bv_joint[1], "target": 34962},
            {"buffer": 0, "byteOffset": bv_weight[0], "byteLength": bv_weight[1], "target": 34962},
            {"buffer": 0, "byteOffset": bv_idx[0], "byteLength": bv_idx[1], "target": 34963},
            {"buffer": 0, "byteOffset": bv_ibm[0], "byteLength": bv_ibm[1]},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": len(out_pos), "type": "VEC3", "min": pos_min, "max": pos_max},
            {"bufferView": 1, "componentType": 5126, "count": len(out_norm), "type": "VEC3"},
            {"bufferView": 2, "componentType": 5126, "count": len(out_uv), "type": "VEC2"},
            {"bufferView": 3, "componentType": 5126, "count": len(out_col), "type": "VEC3"},
            {"bufferView": 4, "componentType": 5123, "count": len(out_joints), "type": "VEC4"},
            {"bufferView": 5, "componentType": 5126, "count": len(out_weights), "type": "VEC4"},
            {"bufferView": 6, "componentType": 5125, "count": len(out_indices), "type": "SCALAR"},
            {"bufferView": 7, "componentType": 5126, "count": len(inv_bind_matrices), "type": "MAT4"},
        ],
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

    shoulder_width = abs(bone_heads["upperarm_l"][0] - bone_heads["upperarm_r"][0])
    hip_width = abs(bone_heads["thigh_l"][0] - bone_heads["thigh_r"][0])
    print(
        f"Built {out_path.name}: verts={len(out_pos)}, tris={len(out_indices)//3}, "
        f"bones={len(ordered_bones)}, height={height:.3f}m, "
        f"shoulder_w={shoulder_width:.3f}m, hip_w={hip_width:.3f}m, elbow_rest={rest_elbow_deg}, size={total_len//1024}KB"
    )
    return {
        "file": out_path.name,
        "vertices": len(out_pos),
        "triangles": len(out_indices) // 3,
        "bones": len(ordered_bones),
        "heightMeters": round(height, 4),
        "shoulderWidth": round(shoulder_width, 4),
        "hipWidth": round(hip_width, 4),
        "restElbowDeg": rest_elbow_deg,
    }


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    male_morphs = [
        ("caucasian-male-young.target.gz", 0.82),
        ("asian-male-young.target.gz", 0.18),
        ("universal-male-young-maxmuscle-minweight.target.gz", 0.58),
        ("universal-male-young-maxmuscle-averageweight.target.gz", 0.28),
        ("torso-muscle-pectoral-incr.target.gz", 0.38),
        ("torso-muscle-dorsi-incr.target.gz", 0.32),
        ("torso-vshape-incr.target.gz", 0.25),
        ("stomach-tone-incr.target.gz", 0.65),
        ("pelvis-tone-incr.target.gz", 0.45),
        ("l-upperarm-shoulder-muscle-incr.target.gz", 0.36),
        ("r-upperarm-shoulder-muscle-incr.target.gz", 0.36),
        ("l-upperarm-muscle-incr.target.gz", 0.32),
        ("r-upperarm-muscle-incr.target.gz", 0.32),
        ("l-lowerarm-muscle-incr.target.gz", 0.36),
        ("r-lowerarm-muscle-incr.target.gz", 0.36),
        ("l-upperleg-muscle-incr.target.gz", 0.38),
        ("r-upperleg-muscle-incr.target.gz", 0.38),
        ("l-lowerleg-muscle-incr.target.gz", 0.36),
        ("r-lowerleg-muscle-incr.target.gz", 0.36),
        ("head-fat-decr.target.gz", 0.32),
        ("chin-bones-incr.target.gz", 0.28),
        ("chin-prominent-incr.target.gz", 0.18),
    ]

    female_morphs = [
        ("caucasian-female-young.target.gz", 0.80),
        ("asian-female-young.target.gz", 0.20),
        ("universal-female-young-averagemuscle-minweight.target.gz", 0.36),
        ("universal-female-young-maxmuscle-minweight.target.gz", 0.22),
        ("female-young-averagemuscle-averageweight-maxheight.target.gz", 0.14),
        ("female-young-averagemuscle-averageweight-averagecup-maxfirmness.target.gz", 0.48),
        ("female-young-averagemuscle-averageweight-maxcup-averagefirmness.target.gz", 0.18),
        ("stomach-tone-incr.target.gz", 0.42),
        ("buttocks-volume-incr.target.gz", 0.26),
        ("hip-waist-down.target.gz", 0.18),
        ("l-upperleg-muscle-incr.target.gz", 0.18),
        ("r-upperleg-muscle-incr.target.gz", 0.18),
        ("l-lowerleg-muscle-incr.target.gz", 0.20),
        ("r-lowerleg-muscle-incr.target.gz", 0.20),
        ("head-fat-decr.target.gz", 0.22),
    ]

    male_info = build_character_glb("male", male_morphs, OUT_DIR / "male.glb", post_scale=1.03)
    female_info = build_character_glb("female", female_morphs, OUT_DIR / "female.glb", post_scale=0.985)

    manifest = {
        "license": "CC0 1.0 Universal (derived from MakeHuman / MPFB2 HM08 base mesh and game_engine rig)",
        "models": {
            "male": male_info,
            "female": female_info,
        },
        "cameraDefault": {
            "fov": 38,
            "position": [0.0, 1.04, 3.35],
            "target": [0.0, 0.92, 0.0],
        },
    }
    (OUT_DIR / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print("Manifest written:", OUT_DIR / "manifest.json")


if __name__ == "__main__":
    main()
