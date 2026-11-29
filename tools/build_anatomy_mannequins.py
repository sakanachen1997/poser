"""Build v4 "Anatomy" mannequins (male_anat.glb / female_anat.glb).

Keeps every existing model untouched (male.glb, female.glb, male_pro.glb, female_pro.glb) and adds
two new files that fix the main sources of the "rubber doll" look:

1. Smooth MakeHuman skin weights (no Pro-style weight sharpening). Sharpened weights make each limb a
   rigid segment that folds at a single crease line, which reads as a ball-jointed doll.
2. Pose-space corrective shapes baked with Delta Mush. For each key pose we
     a) skin the mesh with dual quaternion skinning exactly like the runtime shader does,
     b) run Delta Mush (smooth the posed mesh, then re-apply the rest-pose surface detail in local
        tangent frames), which removes pinching, ridges and balloon bulges while keeping anatomy,
     c) store the difference, rotated back into rest space, as a sparse glTF morph target.
   At runtime js/mannequin.js drives each corrective by its joint angle.
3. Muscle contraction is merged into the matching corrective (biceps with elbow flexion, deltoid
   with arm raise, pecs with forward flexion, quads with knee bend, glutes with hip flexion, abs with
   crunch, erectors with back arch) at ~1.6x the Pro amplitudes; triceps/calves stay separate.

Requires numpy + scipy (build time only; the web app itself stays dependency free):
    python -m pip install numpy scipy
    python tools/build_anatomy_mannequins.py
"""
import json
import math
import sys
from pathlib import Path

import numpy as np
import scipy.sparse as sp

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_and_build_assets as base  # noqa: E402
import build_pro_mannequins as bp  # noqa: E402

OUT_DIR = bp.OUT_DIR

# name -> (bone deltas in swing-twist degrees [tx, ty, tz]) ; side-specific entries use {s}/{sign}
CORRECTIVES = {
    "elbow_flex_{s}": {"lowerarm_{s}": (100, 0, 0)},
    "shoulder_abd_{s}": {"upperarm_{s}": (0, 0, "110*sign")},
    "shoulder_flex_{s}": {"upperarm_{s}": (110, 0, 0)},
    "hip_flex_{s}": {"thigh_{s}": (-100, 0, 0)},
    "hip_abd_{s}": {"thigh_{s}": (0, 0, "45*sign")},
    "knee_flex_{s}": {"calf_{s}": (130, 0, 0)},
    "spine_flex": {"spine_01": (20, 0, 0), "spine_02": (20, 0, 0), "spine_03": (20, 0, 0)},
    "spine_ext": {"spine_01": (-18, 0, 0), "spine_02": (-18, 0, 0), "spine_03": (-18, 0, 0)},
}
# Pro muscle targets merged into a corrective (amplified) ; others are emitted on their own
MUSCLE_MERGE = {
    "bicep_{s}": "elbow_flex_{s}",
    "deltoid_{s}": "shoulder_abd_{s}",
    "pec_{s}": "shoulder_flex_{s}",
    "quad_knee_{s}": "knee_flex_{s}",
    "glute_hip_{s}": "hip_flex_{s}",
    "abs_crunch": "spine_flex",
    "back_arch": "spine_ext",
}
MUSCLE_ONLY = ["tricep_{s}", "calf_{s}"]
import os

MUSCLE_GAIN = float(os.environ.get("ANAT_MUSCLE_GAIN", "1.6"))
MUSH_ITERS = int(os.environ.get("ANAT_MUSH_ITERS", "36"))
MUSH_LAMBDA = 0.5
# Low-pass the corrective field itself (rest space) so it only carries smooth flesh motion
CORRECTIVE_SMOOTH_ITERS = int(os.environ.get("ANAT_CSMOOTH", "25"))
CORRECTIVE_MAX = float(os.environ.get("ANAT_CMAX", "0.03"))

_CTX = {}
PRO_TARGET_NAMES = list(bp.TARGET_NAMES)
_PRO_MUSCLE_BUILDER = bp.build_muscle_morph_targets


def expand(name_tpl):
    if "{s}" in name_tpl:
        return [name_tpl.format(s="l"), name_tpl.format(s="r")]
    return [name_tpl]


def target_names():
    names = []
    for tpl in CORRECTIVES:
        names += expand(tpl)
    for tpl in MUSCLE_ONLY:
        names += expand(tpl)
    return names


# ---------------------------------------------------------------------------------------------
# Hooks into the shared Pro build pipeline (so mesh, sculpt, rig and GLB writer stay identical)
# ---------------------------------------------------------------------------------------------

_orig_subdiv = base.subdivide_catmull_clark
_orig_twist = base.add_twist_roll_bones_and_weights


def _subdiv_hook(*args, **kwargs):
    res = _orig_subdiv(*args, **kwargs)
    _CTX["quads"] = res[2]
    return res


def _twist_hook(ordered_base, parents_map, world_mats, bone_heads, bone_tails, verts, wdicts):
    res = _orig_twist(ordered_base, parents_map, world_mats, bone_heads, bone_tails, verts, wdicts)
    _CTX["ordered_bones"], _CTX["parents"], _CTX["world_mats"] = res
    _CTX["wdicts"] = wdicts
    return res


def smooth_weights(verts, wdicts, bone_heads, bone_tails):
    """Anatomy variant: keep MakeHuman's smooth falloff (no rigid-segment sharpening)."""
    _CTX["wdicts_pre"] = wdicts


# ---------------------------------------------------------------------------------------------
# Rig math (mirrors js/joints.js composeSwingTwistY and the runtime DQS shader)
# ---------------------------------------------------------------------------------------------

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
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ])


def mat3_to_quat(m):
    tr = m[0, 0] + m[1, 1] + m[2, 2]
    if tr > 0:
        s = math.sqrt(tr + 1.0) * 2
        q = ((m[2, 1] - m[1, 2]) / s, (m[0, 2] - m[2, 0]) / s, (m[1, 0] - m[0, 1]) / s, 0.25 * s)
    elif m[0, 0] > m[1, 1] and m[0, 0] > m[2, 2]:
        s = math.sqrt(1.0 + m[0, 0] - m[1, 1] - m[2, 2]) * 2
        q = (0.25 * s, (m[0, 1] + m[1, 0]) / s, (m[0, 2] + m[2, 0]) / s, (m[2, 1] - m[1, 2]) / s)
    elif m[1, 1] > m[2, 2]:
        s = math.sqrt(1.0 + m[1, 1] - m[0, 0] - m[2, 2]) * 2
        q = ((m[0, 1] + m[1, 0]) / s, 0.25 * s, (m[1, 2] + m[2, 1]) / s, (m[0, 2] - m[2, 0]) / s)
    else:
        s = math.sqrt(1.0 + m[2, 2] - m[0, 0] - m[1, 1]) * 2
        q = ((m[0, 2] + m[2, 0]) / s, (m[1, 2] + m[2, 1]) / s, 0.25 * s, (m[1, 0] - m[0, 1]) / s)
    q = np.array(q)
    return q / np.linalg.norm(q)


def clavicle_rhythm(s, st):
    """Same scapulohumeral rhythm as JointController._rhythmQuat."""
    tx, _, tz = st
    elev = max(0.0, tz - 10) if s == "l" else max(0.0, -tz - 10)
    fwd = max(0.0, tx - 20)
    clav_z = (1 if s == "l" else -1) * min(26.0, elev * 0.24)
    clav_y = (-1 if s == "l" else 1) * min(12.0, fwd * 0.12)
    return (0.0, clav_y, clav_z)


def posed_world(deltas):
    ordered, parents, wm = _CTX["ordered_bones"], _CTX["parents"], _CTX["world_mats"]
    rest = {b: np.array(wm[b], dtype=np.float64) for b in ordered}
    out = {}
    for b in ordered:
        p = parents[b]
        local = rest[b] if not p else np.linalg.inv(rest[p]) @ rest[b]
        local = local.copy()
        if b in deltas:
            local[:3, :3] = local[:3, :3] @ quat_to_mat3(compose_swing_twist(*deltas[b]))
        out[b] = local if not p else out[p] @ local
    return rest, out


def skin_dqs(V, joints, weights, deltas):
    """Dual quaternion skinning of rest vertices V (n,3). Returns posed positions and per-vertex rotations."""
    ordered = _CTX["ordered_bones"]
    rest, posed = posed_world(deltas)
    nb = len(ordered)
    Q = np.zeros((nb, 4))
    D = np.zeros((nb, 4))
    for i, b in enumerate(ordered):
        M = posed[b] @ np.linalg.inv(rest[b])
        q = mat3_to_quat(M[:3, :3])
        t = M[:3, 3]
        Q[i] = q
        qv = q[:3]
        D[i, :3] = 0.5 * (t * q[3] + np.cross(t, qv))
        D[i, 3] = -0.5 * np.dot(t, qv)
    q0 = Q[joints[:, 0]]
    br = np.zeros((len(V), 4))
    bd = np.zeros((len(V), 4))
    for k in range(4):
        qk = Q[joints[:, k]]
        sign = np.where(np.sum(qk * q0, axis=1) < 0, -1.0, 1.0)
        w = (weights[:, k] * sign)[:, None]
        br += w * qk
        bd += w * D[joints[:, k]]
    ln = np.linalg.norm(br, axis=1, keepdims=True)
    br /= ln
    bd /= ln
    r, rw = br[:, :3], br[:, 3:4]
    dv, dw = bd[:, :3], bd[:, 3:4]
    rp = V + 2 * np.cross(r, np.cross(r, V) + rw * V)
    tr = 2 * (rw * dv - dw * r + np.cross(r, dv))
    return rp + tr, br


def rotate_by_quat_inv(vecs, quats):
    r = -quats[:, :3]
    rw = quats[:, 3:4]
    return vecs + 2 * np.cross(r, np.cross(r, vecs) + rw * vecs)


# ---------------------------------------------------------------------------------------------
# Delta Mush
# ---------------------------------------------------------------------------------------------

def build_smoother(n, quads):
    rows, cols = [], []
    for q in quads:
        for k in range(4):
            a, b = q[k][0], q[(k + 1) % 4][0]
            rows += [a, b]
            cols += [b, a]
    A = sp.coo_matrix((np.ones(len(rows)), (rows, cols)), shape=(n, n)).tocsr()
    A.data[:] = 1.0
    deg = np.asarray(A.sum(axis=1)).ravel()
    deg[deg == 0] = 1
    S = sp.diags(1.0 / deg) @ A
    # a fixed neighbour per vertex for tangent frames
    nb = np.zeros(n, dtype=np.int64)
    A = A.tocsr()
    for i in range(n):
        s, e = A.indptr[i], A.indptr[i + 1]
        nb[i] = A.indices[s] if e > s else i
    return S.tocsr(), nb


def smooth(S, X, iters=MUSH_ITERS, lam=MUSH_LAMBDA):
    for _ in range(iters):
        X = (1 - lam) * X + lam * (S @ X)
    return X


def vertex_normals(V, tris):
    fn = np.cross(V[tris[:, 1]] - V[tris[:, 0]], V[tris[:, 2]] - V[tris[:, 0]])
    N = np.zeros_like(V)
    for k in range(3):
        np.add.at(N, tris[:, k], fn)
    ln = np.linalg.norm(N, axis=1, keepdims=True)
    ln[ln < 1e-12] = 1
    return N / ln


def frames(X, tris, nb):
    n = vertex_normals(X, tris)
    t = X[nb] - X
    t -= n * np.sum(t * n, axis=1, keepdims=True)
    ln = np.linalg.norm(t, axis=1, keepdims=True)
    ln[ln < 1e-12] = 1
    t /= ln
    b = np.cross(n, t)
    return t, b, n


def build_anatomy_targets(verts, normals, quads, is_eye, height, gender, bone_heads, bone_tails, vert_faces):
    V0 = np.array(verts, dtype=np.float64)
    n = len(V0)
    tris = np.array([[q[0][0], q[1][0], q[2][0]] for q in quads] + [[q[0][0], q[2][0], q[3][0]] for q in quads])
    eye = np.array(is_eye, dtype=bool)

    # Top-4 normalised influences, exactly like the GLB writer
    ordered = _CTX["ordered_bones"]
    b2i = {b: i for i, b in enumerate(ordered)}
    J = np.zeros((n, 4), dtype=np.int64)
    W = np.zeros((n, 4))
    pel = b2i.get("pelvis", 0)
    for vid, wd in enumerate(_CTX["wdicts"]):
        inf = sorted(((b2i[b], w) for b, w in wd.items() if b in b2i and w > 1e-6), key=lambda x: x[1], reverse=True)[:4]
        if not inf:
            J[vid, 0] = pel
            W[vid, 0] = 1.0
            continue
        tot = sum(w for _, w in inf)
        for k, (bi, wi) in enumerate(inf):
            J[vid, k] = bi
            W[vid, k] = wi / tot

    S, nb = build_smoother(n, quads)
    S0 = smooth(S, V0)
    t0, b0, n0 = frames(S0, tris, nb)
    dl = V0 - S0
    delta_local = np.stack([np.sum(dl * t0, 1), np.sum(dl * b0, 1), np.sum(dl * n0, 1)], axis=1)
    N_rest = vertex_normals(V0, tris)

    # Pro muscle shapes (rest space), amplified
    saved_names = list(bp.TARGET_NAMES)
    bp.TARGET_NAMES[:] = PRO_TARGET_NAMES
    try:
        muscle = _PRO_MUSCLE_BUILDER(verts, normals, quads, is_eye, height, gender, bone_heads, bone_tails, vert_faces)
    finally:
        bp.TARGET_NAMES[:] = saved_names

    def muscle_array(name):
        arr = np.zeros((n, 3))
        dmap = muscle[name][0]
        for vid, dv in dmap.items():
            arr[vid] = dv
        return arr * MUSCLE_GAIN

    results = {}
    report = {}
    for tpl, spec in CORRECTIVES.items():
        for name in expand(tpl):
            s = name[-1] if "{s}" in tpl else None
            sign = 1.0 if s == "l" else -1.0
            deltas = {}
            for btpl, vals in spec.items():
                bname = btpl.format(s=s) if s else btpl
                vv = []
                for v in vals:
                    vv.append(eval(v, {"sign": sign}) if isinstance(v, str) else float(v))
                deltas[bname] = tuple(vv)
            if s and f"upperarm_{s}" in deltas:
                deltas[f"clavicle_{s}"] = clavicle_rhythm(s, deltas[f"upperarm_{s}"])

            P, rot = skin_dqs(V0, J, W, deltas)
            SP = smooth(S, P)
            tp, bp_, np_ = frames(SP, tris, nb)
            mushed = SP + tp * delta_local[:, :1] + bp_ * delta_local[:, 1:2] + np_ * delta_local[:, 2:3]
            corr_posed = mushed - P
            corr_posed[eye] = 0.0
            corr = rotate_by_quat_inv(corr_posed, rot)
            if CORRECTIVE_SMOOTH_ITERS:
                corr = smooth(S, corr, CORRECTIVE_SMOOTH_ITERS)
                corr[eye] = 0.0
            mag = np.linalg.norm(corr, axis=1, keepdims=True)
            corr *= np.minimum(1.0, CORRECTIVE_MAX / np.maximum(mag, 1e-9))
            report[name] = float(np.percentile(np.linalg.norm(corr, axis=1), 99.9))
            results[name] = corr

    for tpl, dst_tpl in MUSCLE_MERGE.items():
        for src, dst in zip(expand(tpl), expand(dst_tpl)):
            results[dst] = results[dst] + muscle_array(src)
    for tpl in MUSCLE_ONLY:
        for name in expand(tpl):
            results[name] = muscle_array(name)

    out = {}
    for name in target_names():
        D = results[name]
        D[eye] = 0.0
        mag = np.linalg.norm(D, axis=1)
        idx = np.nonzero(mag > 1.5e-4)[0]
        dmap = {int(i): [float(D[i, 0]), float(D[i, 1]), float(D[i, 2])] for i in idx}
        # normal deltas from recomputed normals (consistent with how the rest normals were computed)
        Nn = vertex_normals(V0 + D, tris)
        dN = Nn - N_rest
        nidx = np.nonzero(np.linalg.norm(dN, axis=1) > 0.003)[0]
        dn_map = {int(i): [float(dN[i, 0]), float(dN[i, 1]), float(dN[i, 2])] for i in nidx}
        out[name] = (dmap, dn_map)
        print(f"  target {name:18s} verts={len(dmap):6d} normals={len(dn_map):6d} p99.9={report.get(name, 0) * 1000:.1f}mm")
    return out


def main():
    names = target_names()
    bp.TARGET_NAMES[:] = names  # writer + mesh extras read this list
    bp.sharpen_pro_weights = smooth_weights
    base.subdivide_catmull_clark = _subdiv_hook
    base.add_twist_roll_bones_and_weights = _twist_hook
    bp.build_muscle_morph_targets = build_anatomy_targets

    male_morphs, female_morphs = bp_morph_recipes()
    infos = {}
    only = sys.argv[1] if len(sys.argv) > 1 else None
    for key, gender, recipe, scale in (
        ("male_anat", "male", male_morphs, 1.03),
        ("female_anat", "female", female_morphs, 0.985),
    ):
        if only and only != gender:
            continue
        print(f"Building {key} ...")
        info = bp.build_pro_glb(gender, recipe, OUT_DIR / f"{key}.glb", post_scale=scale)
        info["morphTargets"] = names
        info["skinning"] = "dqs+deltamush-correctives"
        infos[key] = info

    manifest_path = OUT_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    manifest.setdefault("models", {}).update(infos)
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print("Manifest updated:", manifest_path)


def bp_morph_recipes():
    """Same body recipes as the Pro build (identical proportions and sculpt)."""
    import inspect
    import textwrap

    src = inspect.getsource(bp.main)
    start = src.rindex(chr(10), 0, src.index("male_morphs = [")) + 1
    end = src.index("male_pro_info")
    ns = {}
    exec(textwrap.dedent(src[start:end]), {}, ns)
    return ns["male_morphs"], ns["female_morphs"]


if __name__ == "__main__":
    main()
