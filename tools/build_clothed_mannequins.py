"""Build 7 dedicated offline-modeled clothed mannequin GLBs in Blender 4.2.

Models produced in assets/models/:
  Male:
    - studio_male_tee_shorts.glb
    - studio_male_longsleeve_pants.glb
    - studio_male_suit.glb
  Female:
    - studio_female_tee_shorts.glb
    - studio_female_longsleeve_pants.glb
    - studio_female_suit.glb
    - studio_female_uniform.glb  (blouse + navy vest + ribbon bow + 18-pleat skirt + safety shorts + socks + loafers)

Each character keeps only the exposed skin (head/neck, hands/forearms/legs as needed) + eyeballs,
models garments cleanly via tailored cages + Blender Cloth Physics Simulation + 3D shoes, transfers
smooth 59-bone skin weights from the studio naked rig, and compiles via rig_and_compile_glb.py.

Usage:
  blender.exe --background --python tools/build_clothed_mannequins.py [-- [--only k1,k2]]
"""
import json
import math
import sys
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rig_and_compile_glb as rc  # noqa: E402
import build_blender_studio_mannequins as bbsm  # noqa: E402

ROOT_DIR = Path(__file__).resolve().parent.parent
SCRATCH_DIR = ROOT_DIR / "tools" / ".cache"
OUT_DIR = ROOT_DIR / "assets" / "models"


def hex_to_linear_rgb(hex_val: int) -> tuple[float, float, float]:
    r = ((hex_val >> 16) & 0xFF) / 255.0
    g = ((hex_val >> 8) & 0xFF) / 255.0
    b = (hex_val & 0xFF) / 255.0
    conv = lambda c: c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (conv(r), conv(g), conv(b))


def gltf_to_bl(V: np.ndarray) -> np.ndarray:
    """Convert glTF (+X right, +Y up, +Z front) -> Blender (+X right, +Y back, +Z up)."""
    out = np.empty_like(V)
    out[:, 0] = V[:, 0]
    out[:, 1] = -V[:, 2]
    out[:, 2] = V[:, 1]
    return out


def bl_to_gltf(V: np.ndarray) -> np.ndarray:
    """Convert Blender (+X right, +Y back, +Z up) -> glTF (+X right, +Y up, +Z front)."""
    out = np.empty_like(V)
    out[:, 0] = V[:, 0]
    out[:, 1] = V[:, 2]
    out[:, 2] = -V[:, 1]
    return out


def smoothstep(a: float, b: float, x: np.ndarray | float):
    t = np.clip((x - a) / (b - a), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def refine_anatomical_pivots(V: np.ndarray, bone_heads: dict, bone_tails: dict, height: float):
    """Pre-apply anatomical shoulder/clavicle/ankle pivot refinements on the 53-bone skeleton."""
    heads = {k: tuple(v) for k, v in bone_heads.items()}
    tails = {k: tuple(v) for k, v in bone_tails.items()}
    for s in ("l", "r"):
        sign = 1.0 if s == "l" else -1.0
        sh = np.array(heads[f"upperarm_{s}"], dtype=np.float64)
        el = np.array(heads[f"lowerarm_{s}"], dtype=np.float64)
        cl = np.array(heads[f"clavicle_{s}"], dtype=np.float64)
        arm_len = float(np.linalg.norm(el - sh))
        # Match mannequin.js _fixShoulderPivot
        new_sh = sh + np.array([sign * 0.065 * arm_len, 0.15 * arm_len, 0.0])
        new_cl = np.array([
            sign * max(0.015, 0.62 * abs(cl[0])),
            new_sh[1] - 0.015 * arm_len,
            cl[2] + 0.03 * arm_len,
        ])
        heads[f"clavicle_{s}"] = tuple(new_cl)
        tails[f"clavicle_{s}"] = tuple(new_sh)
        heads[f"upperarm_{s}"] = tuple(new_sh)

        # Match mannequin.js _fixAnklePivot: drop ankle to 0.046 H between malleoli
        kn = np.array(heads[f"calf_{s}"], dtype=np.float64)
        an = np.array(heads[f"foot_{s}"], dtype=np.float64)
        bl = np.array(heads[f"ball_{s}"], dtype=np.float64)
        shin = an - kn
        if abs(shin[1]) > 1e-4:
            t_ank = (0.046 * height - kn[1]) / shin[1]
            new_an = kn + shin * np.clip(t_ank, 0.75, 1.18)
            heads[f"foot_{s}"] = tuple(new_an)
            tails[f"calf_{s}"] = tuple(new_an)
            tails[f"foot_{s}"] = tuple(bl)
    return heads, tails


def extract_base_studio(blend_path: Path, gender: str):
    import bpy

    bpy.ops.wm.open_mainfile(filepath=str(blend_path))
    is_m = gender == "male"
    body_name = "GEO-body_male_realistic" if is_m else "GEO-body_female_realistic"
    el_name = f"{body_name}.eye.L"
    er_name = f"{body_name}.eye.R"
    target_h = 1.78 if is_m else 1.66

    Vb_body, tris_body, _, _ = bbsm.extract_eval_mesh_gltf(body_name, 1, 0)
    Vb_el, tris_el, _, _ = bbsm.extract_eval_mesh_gltf(el_name, None, 0)
    Vb_er, tris_er, _, _ = bbsm.extract_eval_mesh_gltf(er_name, None, 0)

    el_c = Vb_el.mean(axis=0)
    er_c = Vb_er.mean(axis=0)
    cx_bl = 0.5 * (el_c[0] + er_c[0])
    min_bz = float(Vb_body[:, 2].min())
    scale = target_h / max(1e-6, float(Vb_body[:, 2].max() - min_bz))

    def to_gltf(Vb):
        return np.column_stack([
            (Vb[:, 0] - cx_bl) * scale,
            (Vb[:, 2] - min_bz) * scale,
            -Vb[:, 1] * scale,
        ])

    V_body = to_gltf(Vb_body)
    V_el = to_gltf(Vb_el)
    V_er = to_gltf(Vb_er)
    if is_m:
        V_body = bbsm.smooth_explicit_groin(V_body, tris_body)

    bone_heads, bone_tails = bbsm.fit_53_bones(V_body, tris_body, V_el.mean(axis=0), V_er.mean(axis=0))
    wdicts = bbsm.compute_blender_heat_weights(V_body, tris_body, bone_heads, bone_tails)
    bone_heads, bone_tails = refine_anatomical_pivots(V_body, bone_heads, bone_tails, target_h)

    arm_bones = {"upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r", "hand_l", "hand_r"}
    for s in ("l", "r"):
        for fn in ("thumb", "index", "middle", "ring", "pinky"):
            for k in ("01", "02", "03"):
                arm_bones.add(f"{fn}_{k}_{s}")
    leg_bones = {"thigh_l", "thigh_r", "calf_l", "calf_r", "foot_l", "foot_r", "ball_l", "ball_r"}

    w_arm = np.zeros(len(V_body), dtype=np.float64)
    w_arm_l = np.zeros(len(V_body), dtype=np.float64)
    w_arm_r = np.zeros(len(V_body), dtype=np.float64)
    w_leg_l = np.zeros(len(V_body), dtype=np.float64)
    w_leg_r = np.zeros(len(V_body), dtype=np.float64)
    w_head = np.zeros(len(V_body), dtype=np.float64)
    for vid, wd in enumerate(wdicts):
        for bn, wv in wd.items():
            if bn in arm_bones:
                w_arm[vid] += wv
                if bn.endswith("_l"):
                    w_arm_l[vid] += wv
                else:
                    w_arm_r[vid] += wv
            if bn in leg_bones:
                if bn.endswith("_l"):
                    w_leg_l[vid] += wv
                else:
                    w_leg_r[vid] += wv
            if bn == "head":
                w_head[vid] += wv

    return {
        "gender": gender,
        "height": target_h,
        "V_body": V_body,
        "tris_body": tris_body,
        "V_el": V_el,
        "tris_el": tris_el,
        "V_er": V_er,
        "tris_er": tris_er,
        "bone_heads": bone_heads,
        "bone_tails": bone_tails,
        "wdicts": wdicts,
        "w_arm": w_arm,
        "w_arm_l": w_arm_l,
        "w_arm_r": w_arm_r,
        "w_leg_l": w_leg_l,
        "w_leg_r": w_leg_r,
        "w_head": w_head,
    }


def setup_sim_scene(base):
    """Reset Blender scene with a Z-up collision body mesh and gravity."""
    import bpy

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.gravity = (0.0, 0.0, -9.81)

    V_bl = gltf_to_bl(base["V_body"])
    me = bpy.data.meshes.new("BodyColMesh")
    me.from_pydata(V_bl.tolist(), [], base["tris_body"].tolist())
    me.update()
    col_obj = bpy.data.objects.new("BodyCol", me)
    bpy.context.collection.objects.link(col_obj)
    dec = col_obj.modifiers.new("Decimate", "DECIMATE")
    dec.ratio = 0.28
    bpy.context.view_layer.objects.active = col_obj
    bpy.ops.object.modifier_apply(modifier=dec.name)
    col_obj.modifiers.new("Collision", "COLLISION")
    col_obj.collision.thickness_outer = 0.0035
    col_obj.collision.thickness_inner = 0.020
    col_obj.collision.cloth_friction = 10.0
    return col_obj


def polar_torso_grid(base, y_min: float, y_max: float, n_y: int = 34, n_a: int = 48, smooth_rings: int = 5, convex_bridge: bool = True):
    """Sample slim torso cross-sections excluding arm vertices, with optional convex chord bridging."""
    V = base["V_body"]
    B = base["bone_heads"]
    cx, cz = B["pelvis"][0], B["pelvis"][2]
    mask = (base["w_arm"] < 0.22) & (V[:, 1] >= y_min - 0.03) & (V[:, 1] <= y_max + 0.03)
    ys_grid = np.linspace(y_min, y_max, n_y)
    dy = (y_max - y_min) / max(1, n_y - 1)
    slab = max(dy * 0.8, 0.015)

    R = np.full((n_y, n_a), -1.0, dtype=np.float64)
    pts = V[mask]
    px = pts[:, 0] - cx
    pz = pts[:, 2] - cz
    py = pts[:, 1]
    pr = np.hypot(px, pz)
    pa = (np.floor(((np.arctan2(pz, px) / (2.0 * math.pi)) % 1.0) * n_a)).astype(np.int32) % n_a

    for iy, yy in enumerate(ys_grid):
        sl = np.abs(py - yy) <= slab
        if not np.any(sl):
            continue
        for a, r in zip(pa[sl], pr[sl]):
            if r > R[iy, a]:
                R[iy, a] = r

    # Fill missing bins angularly then vertically
    for iy in range(n_y):
        for _ in range(n_a):
            miss = np.where(R[iy] < 0)[0]
            if len(miss) == 0:
                break
            for m in miss:
                a_prev = R[iy, (m - 1) % n_a]
                a_next = R[iy, (m + 1) % n_a]
                if max(a_prev, a_next) >= 0:
                    R[iy, m] = 0.5 * (a_prev + a_next) if min(a_prev, a_next) >= 0 else max(a_prev, a_next)
    for iy in range(n_y):
        if R[iy, 0] < 0 and iy > 0:
            R[iy] = R[iy - 1]
    for iy in range(n_y - 1, -1, -1):
        if R[iy, 0] < 0 and iy + 1 < n_y:
            R[iy] = R[iy + 1]

    # Per-ring convex chord bridging (optional; skip when tight anatomical waist/hip hugging is needed)
    if convex_bridge:
        H = max(2, n_a // 6)
        for iy in range(n_y):
            src = R[iy].copy()
            for m in range(n_a):
                best = src[m]
                for i in range(1, H + 1):
                    ra = src[(m - i) % n_a]
                    for j in range(1, H + 1):
                        rb = src[(m + j) % n_a]
                        ta = (-i / n_a) * 2.0 * math.pi
                        tb = (j / n_a) * 2.0 * math.pi
                        r = (ra * rb * math.sin(tb - ta)) / max(1e-6, ra * math.sin(-ta) + rb * math.sin(tb))
                        if r > best:
                            best = r
                R[iy, m] = best

    # Smooth angularly and gently vertically
    for _ in range(smooth_rings):
        R = 0.25 * np.roll(R, 1, axis=1) + 0.5 * R + 0.25 * np.roll(R, -1, axis=1)
        if n_y >= 3:
            Rn = R.copy()
            Rn[1:-1] = 0.2 * R[:-2] + 0.6 * R[1:-1] + 0.2 * R[2:]
            R = Rn
    return ys_grid, R, cx, cz


def build_tube_mesh_from_rings(rings_gltf: list[np.ndarray], close_top=False, close_bottom=False, flip=False):
    """Build quad mesh from ordered (M, 3) rings in glTF space; returns (V_bl, faces)."""
    n_y = len(rings_gltf)
    n_a = len(rings_gltf[0])
    V_gltf = np.vstack(rings_gltf)
    faces = []
    for iy in range(n_y - 1):
        for m in range(n_a):
            a = iy * n_a + m
            b = iy * n_a + ((m + 1) % n_a)
            c = (iy + 1) * n_a + m
            d = (iy + 1) * n_a + ((m + 1) % n_a)
            if flip:
                faces.append((a, c, d, b))
            else:
                faces.append((a, b, d, c))
    if close_bottom:
        c0 = V_gltf[:n_a].mean(axis=0)
        ci = len(V_gltf)
        V_gltf = np.vstack([V_gltf, c0[None, :]])
        for m in range(n_a):
            faces.append((ci, (m + 1) % n_a, m) if not flip else (ci, m, (m + 1) % n_a))
    if close_top:
        c1 = V_gltf[(n_y - 1) * n_a:n_y * n_a].mean(axis=0)
        ci = len(V_gltf)
        V_gltf = np.vstack([V_gltf, c1[None, :]])
        base_i = (n_y - 1) * n_a
        for m in range(n_a):
            faces.append((ci, base_i + m, base_i + ((m + 1) % n_a)) if not flip else (ci, base_i + ((m + 1) % n_a), base_i + m))
    return gltf_to_bl(V_gltf), faces


def make_torso_tube(base, y_min: float, y_max: float, off_fn, n_y: int = 30, n_a: int = 44, front_bridge: float = 0.0, hang_below: float | None = None, cap_top=True, cap_bottom=True):
    """Create a closed or open torso tube in Blender coords with optional front concave bridging & hem hang."""
    ys, R, cx, cz = polar_torso_grid(base, y_min, y_max, n_y=n_y, n_a=n_a)
    th = np.linspace(0.0, 2.0 * math.pi, n_a, endpoint=False)
    fwd = np.sin(th)
    if front_bridge > 0:
        span_i = max(1, int(round(front_bridge / max(1e-4, (y_max - y_min) / (n_y - 1)))))
        fw_w = smoothstep(0.15, 0.75, fwd)
        R_orig = R.copy()
        for iy in range(n_y):
            for m in range(n_a):
                if fw_w[m] <= 0.02:
                    continue
                best = R_orig[iy, m]
                for i in range(1, span_i + 1):
                    if iy - i < 0:
                        break
                    for j in range(1, span_i + 1):
                        if iy + j >= n_y:
                            break
                        r = R_orig[iy - i, m] + ((R_orig[iy + j, m] - R_orig[iy - i, m]) * i) / (i + j)
                        if r > best:
                            best = r
                R[iy, m] = R_orig[iy, m] + (best - R_orig[iy, m]) * fw_w[m]
    if hang_below is not None:
        hang_iy = int(np.argmin(np.abs(ys - hang_below)))
        fw_h = smoothstep(0.0, 0.65, fwd) * 0.65 + 0.35 * smoothstep(0.0, 0.65, -fwd)
        for m in range(n_a):
            rm = R[hang_iy, m]
            for iy in range(hang_iy - 1, -1, -1):
                if rm > R[iy, m]:
                    R[iy, m] = R[iy, m] + (rm - R[iy, m]) * fw_h[m]
                else:
                    rm = R[iy, m]

    rings = []
    for iy, yy in enumerate(ys):
        off = off_fn(yy, th)
        r = R[iy] + off
        ring = np.column_stack([cx + np.cos(th) * r, np.full(n_a, yy), cz + np.sin(th) * r])
        rings.append(ring)
    return build_tube_mesh_from_rings(rings, close_top=cap_top, close_bottom=cap_bottom)


def make_limb_tube(base, side: str, is_arm: bool, s_start: float, s_end: float, off_fn, n_s: int = 24, n_a: int = 28, cuff_min_ratio: float = 0.0, min_cuff_r: float = 0.0, hang: float = 0.0, cap_ends=True):
    """Build a smooth tubular sleeve or trouser leg along the 2-bone limb centerline."""
    V = base["V_body"]
    B = base["bone_heads"]
    if is_arm:
        A = np.array(B[f"upperarm_{side}"])
        J = np.array(B[f"lowerarm_{side}"])
        C = np.array(B[f"hand_{side}"])
        mask = (base["w_arm_l"] > 0.45) if side == "l" else (base["w_arm_r"] > 0.45)
    else:
        A = np.array(B[f"thigh_{side}"])
        J = np.array(B[f"calf_{side}"])
        C = np.array(B[f"foot_{side}"])
        mask = (base["w_leg_l"] > 0.45) if side == "l" else (base["w_leg_r"] > 0.45)

    ab = J - A
    bc = C - J
    L1 = float(np.linalg.norm(ab))
    L2 = float(np.linalg.norm(bc))
    t1 = ab / max(1e-6, L1)
    t2 = bc / max(1e-6, L2)

    e1_a = np.array([0.0, 0.0, 1.0]) if abs(t1[2]) < 0.85 else np.array([1.0, 0.0, 0.0])
    e1_a = e1_a - t1 * np.dot(e1_a, t1)
    e1_a /= np.linalg.norm(e1_a)
    e2_a = np.cross(t1, e1_a)

    # Parallel transport frame across elbow/knee
    v_cross = np.cross(t1, t2)
    c_dot = float(np.clip(np.dot(t1, t2), -1.0, 1.0))
    if np.linalg.norm(v_cross) < 1e-6:
        e1_b = e1_a.copy()
    else:
        ang = math.acos(c_dot)
        k_ax = v_cross / np.linalg.norm(v_cross)
        e1_b = e1_a * math.cos(ang) + np.cross(k_ax, e1_a) * math.sin(ang) + k_ax * np.dot(k_ax, e1_a) * (1.0 - math.cos(ang))
        e1_b /= np.linalg.norm(e1_b)
    e2_b = np.cross(t2, e1_b)

    s0 = s_start * L1
    s1 = L1 + max(0.0, s_end - 1.0) * L2 if s_end > 1.0 else s_end * L1
    ss_grid = np.linspace(s0, s1, n_s)
    slab = max(0.015, (s1 - s0) / max(1, n_s - 1) * 0.85)

    def radius_grid(pts):
        s1_all = np.dot(pts - A, t1)
        s_all = np.where(s1_all <= L1, s1_all, L1 + np.maximum(0.0, np.dot(pts - J, t2)))
        d_all = np.where(
            (s1_all <= L1)[:, None],
            pts - A - s1_all[:, None] * t1,
            pts - J - np.maximum(0.0, np.dot(pts - J, t2))[:, None] * t2,
        )
        x_all = np.where(s1_all <= L1, np.dot(d_all, e1_a), np.dot(d_all, e1_b))
        z_all = np.where(s1_all <= L1, np.dot(d_all, e2_a), np.dot(d_all, e2_b))
        r_all = np.hypot(x_all, z_all)
        a_all = (np.floor(((np.arctan2(z_all, x_all) / (2.0 * math.pi)) % 1.0) * n_a)).astype(np.int32) % n_a
        Rg = np.full((n_s, n_a), -1.0, dtype=np.float64)
        for iseg, ss in enumerate(ss_grid):
            sl = np.abs(s_all - ss) <= slab
            if not np.any(sl):
                continue
            np.maximum.at(Rg[iseg], a_all[sl], r_all[sl])
        return Rg

    # The per-bin maximum radius is very sensitive to a single stray skin vertex in the limb's weight set
    # (the right sleeve came out 2 cm taller at the shoulder than the left -> lump on one shoulder). The body is
    # mirror-symmetric to < 0.5 mm, so measure both limbs in this limb's frame and keep the smaller radius.
    other = "r" if side == "l" else "l"
    if is_arm:
        mask_o = base[f"w_arm_{other}"] > 0.45
    else:
        mask_o = base[f"w_leg_{other}"] > 0.45
    cx_body = float(B["pelvis"][0])
    pts_o = V[mask_o].copy()
    pts_o[:, 0] = 2.0 * cx_body - pts_o[:, 0]
    R = radius_grid(V[mask])
    R_o = radius_grid(pts_o)
    both = (R >= 0) & (R_o >= 0)
    R = np.where(both, np.minimum(R, R_o), np.maximum(R, R_o))
    for iseg in range(n_s):
        for _ in range(n_a):
            miss = np.where(R[iseg] < 0)[0]
            if len(miss) == 0:
                break
            for m in miss:
                ap, an = R[iseg, (m - 1) % n_a], R[iseg, (m + 1) % n_a]
                if max(ap, an) >= 0:
                    R[iseg, m] = 0.5 * (ap + an) if min(ap, an) >= 0 else max(ap, an)
    for iseg in range(n_s):
        if R[iseg, 0] < 0 and iseg > 0:
            R[iseg] = R[iseg - 1]
    for iseg in range(n_s - 1, -1, -1):
        if R[iseg, 0] < 0 and iseg + 1 < n_s:
            R[iseg] = R[iseg + 1]

    # Convex hull & rounding per slice
    for _ in range(4):
        R = 0.25 * np.roll(R, 1, axis=1) + 0.5 * R + 0.25 * np.roll(R, -1, axis=1)
    if hang > 0:
        # Cloth hangs straight down on the outer / front / back sides only. On the medial side the top ring is
        # the crotch (or armpit), so carrying its radius down filled the gap between the thighs and fused both
        # shorts legs into a mini skirt; the inner side follows the limb instead.
        sx_side = 1.0 if side == "l" else -1.0
        med = np.array([-sx_side, 0.0, 0.0]) - t1 * (-sx_side * t1[0])
        med /= max(1e-6, float(np.linalg.norm(med)))
        ang_med = math.atan2(float(np.dot(med, e2_a)), float(np.dot(med, e1_a)))
        th_bins = (np.arange(n_a) + 0.5) / n_a * 2.0 * math.pi
        hang_w = hang * smoothstep(-0.7, 0.3, -np.cos(th_bins - ang_med))
        for m in range(n_a):
            rm = R[0, m]
            for iseg in range(1, n_s):
                if rm > R[iseg, m]:
                    R[iseg, m] = R[iseg, m] + (rm - R[iseg, m]) * hang_w[m]
                else:
                    rm = R[iseg, m]
    if cuff_min_ratio > 0 and s_end > 1.25:
        pk_candidates = [i for i, ss in enumerate(ss_grid) if L1 + 0.10 * L2 <= ss <= L1 + 0.50 * L2]
        if pk_candidates:
            pk_i = max(pk_candidates, key=lambda i: R[i].mean())
            for m in range(n_a):
                rp = R[pk_i, m]
                r_end = max(min_cuff_r, rp * cuff_min_ratio)
                for iseg in range(pk_i + 1, n_s):
                    u = (iseg - pk_i) / max(1, n_s - 1 - pk_i)
                    R[iseg, m] = max(R[iseg, m], rp + (r_end - rp) * u)
    # Smooth centerline transitions around elbow/knee
    if n_s >= 3:
        for _ in range(3):
            Rn = R.copy()
            Rn[1:-1] = 0.25 * R[:-2] + 0.5 * R[1:-1] + 0.25 * R[2:]
            R = Rn

    th = np.linspace(0.0, 2.0 * math.pi, n_a, endpoint=False)
    rings = []
    for iseg, ss in enumerate(ss_grid):
        u = iseg / max(1, n_s - 1)
        r = R[iseg] + off_fn(u, th)
        if ss <= L1:
            ctr = A + t1 * ss
            e1, e2 = e1_a, e2_a
        else:
            ctr = J + t2 * (ss - L1)
            e1, e2 = e1_b, e2_b
        ring = ctr[None, :] + (np.cos(th) * r)[:, None] * e1[None, :] + (np.sin(th) * r)[:, None] * e2[None, :]
        rings.append(ring)
    return build_tube_mesh_from_rings(rings, close_top=cap_ends, close_bottom=cap_ends)


def create_blender_obj(name: str, V_bl: np.ndarray, faces: list):
    import bpy

    me = bpy.data.meshes.new(name + "_Mesh")
    me.from_pydata(V_bl.tolist(), [], faces)
    me.update()
    obj = bpy.data.objects.new(name, me)
    bpy.context.collection.objects.link(obj)
    return obj


def voxel_union_and_smooth(objs: list, voxel_size: float = 0.011, smooth_iters: int = 10):
    """Join closed cage objects, voxel remesh to fuse shoulder/groin junctions cleanly, and smooth."""
    import bpy

    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objs[0]
    if len(objs) > 1:
        bpy.ops.object.join()
    obj = bpy.context.view_layer.objects.active

    rem = obj.modifiers.new("Remesh", "REMESH")
    rem.mode = "VOXEL"
    rem.voxel_size = voxel_size
    rem.use_smooth_shade = True
    bpy.ops.object.modifier_apply(modifier=rem.name)

    sm = obj.modifiers.new("Smooth", "SMOOTH")
    sm.factor = 0.5
    sm.iterations = smooth_iters
    bpy.ops.object.modifier_apply(modifier=sm.name)
    return obj


def bisect_object(obj, plane_co_gltf, plane_no_gltf, clear_outer=False, clear_inner=False):
    """Exact planar bisect cut in Blender (bmesh) converted from glTF coords."""
    import bpy
    import bmesh

    co_bl = gltf_to_bl(np.array([plane_co_gltf], dtype=np.float64))[0]
    no_bl = gltf_to_bl(np.array([plane_no_gltf], dtype=np.float64))[0]
    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.bisect_plane(
        bm,
        geom=bm.verts[:] + bm.edges[:] + bm.faces[:],
        plane_co=tuple(co_bl),
        plane_no=tuple(no_bl),
        clear_outer=clear_outer,
        clear_inner=clear_inner,
    )
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def cut_by_field(obj, field_fn_gltf):
    """Bisect/delete faces of obj outside field_fn_gltf(V_gltf) >= 0 cleanly at edge zero-crossings."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    V_bl = np.array([list(v.co) for v in bm.verts], dtype=np.float64)
    V_gltf = bl_to_gltf(V_bl)
    f = field_fn_gltf(V_gltf)

    # Split crossing edges and keep interior faces via edge interpolation
    cut_verts = {}
    edge_map = {}
    new_bm = bmesh.new()
    # float point attributes (seam distance, ...) are carried over and interpolated on cut edges
    fl_names = [ly.name for ly in bm.verts.layers.float.values()]
    src_l = [bm.verts.layers.float.get(n) for n in fl_names]
    dst_l = [new_bm.verts.layers.float.new(n) for n in fl_names]

    def get_v(idx):
        if idx not in cut_verts:
            nv = new_bm.verts.new(bm.verts[idx].co)
            for sl_, dl_ in zip(src_l, dst_l):
                nv[dl_] = bm.verts[idx][sl_]
            cut_verts[idx] = nv
        return cut_verts[idx]

    def get_edge_v(i0, i1):
        key = (min(i0, i1), max(i0, i1))
        if key not in edge_map:
            denom = float(f[i0] - f[i1])
            t = float(np.clip(f[i0] / denom, 0.0, 1.0)) if abs(denom) > 1e-12 else 0.5
            co = bm.verts[i0].co.lerp(bm.verts[i1].co, t)
            nv = new_bm.verts.new(co)
            for sl_, dl_ in zip(src_l, dst_l):
                nv[dl_] = (1.0 - t) * bm.verts[i0][sl_] + t * bm.verts[i1][sl_]
            edge_map[key] = nv
        return edge_map[key]

    for face in bm.faces:
        vids = [v.index for v in face.verts]
        ins = [f[i] >= 0.0 for i in vids]
        n_in = sum(ins)
        if n_in == 0:
            continue
        if n_in == len(vids):
            try:
                new_bm.faces.new([get_v(i) for i in vids])
            except ValueError:
                pass
            continue
        poly = []
        m = len(vids)
        for k in range(m):
            a, b = vids[k], vids[(k + 1) % m]
            if ins[k]:
                poly.append(get_v(a))
            if ins[k] != ins[(k + 1) % m]:
                poly.append(get_edge_v(a, b))
        uniq_poly = []
        for pv in poly:
            if not uniq_poly or pv != uniq_poly[-1]:
                uniq_poly.append(pv)
        if len(uniq_poly) > 1 and uniq_poly[0] == uniq_poly[-1]:
            uniq_poly.pop()
        if len(uniq_poly) >= 3:
            try:
                new_bm.faces.new(uniq_poly)
            except ValueError:
                pass

    bm.free()
    new_bm.to_mesh(obj.data)
    new_bm.free()
    obj.data.update()


def prune_small_islands(obj, min_frac: float = 0.08):
    """Remove tiny disconnected mesh fragments."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bm.verts.ensure_lookup_table()
    visited = set()
    comps = []
    for v in bm.verts:
        if v.index in visited:
            continue
        stack = [v]
        visited.add(v.index)
        comp = []
        while stack:
            u = stack.pop()
            comp.append(u)
            for e in u.link_edges:
                nb = e.other_vert(u)
                if nb.index not in visited:
                    visited.add(nb.index)
                    stack.append(nb)
        comps.append(comp)
    if len(comps) > 1:
        max_sz = max(len(c) for c in comps)
        del_v = [v for c in comps if len(c) < max_sz * min_frac for v in c]
        if del_v:
            bmesh.ops.delete(bm, geom=del_v, context="VERTS")
    bm.to_mesh(obj.data)
    bm.free()
    obj.data.update()


def apply_subsurf(obj, levels: int = 1):
    """Catmull-Clark smooth a coarse hard-surface part (shoes, collars) so it no longer reads as faceted."""
    import bpy

    sub = obj.modifiers.new("Subsurf", "SUBSURF")
    sub.levels = levels
    sub.render_levels = levels
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=sub.name)


def round_hard_edges(obj, width: float, angle_deg: float = 55.0, segments: int = 2):
    """Round every hard fold (solidify rims, folded lapel edges) into a small rolled edge.

    Real cloth edges are a fold of fabric, never a 90-degree cut: a 2-segment bevel catches a highlight along the
    edge and a soft shadow under it, which is what makes hems, lapels and flaps read as thick fabric (v10.3).
    """
    import bpy

    if width <= 0.0:
        return
    bev = obj.modifiers.new("RoundEdge", "BEVEL")
    bev.width = width
    bev.segments = segments
    bev.limit_method = "ANGLE"
    bev.angle_limit = math.radians(angle_deg)
    bev.use_clamp_overlap = True
    bev.profile = 0.5
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=bev.name)


def apply_solidify(obj, thickness: float, offset: float = -0.35, thickness_clamp: float = 0.0, round_rim: float | None = None):
    import bpy

    sol = obj.modifiers.new("Solidify", "SOLIDIFY")
    sol.thickness = thickness
    sol.offset = offset
    sol.use_rim = True
    if thickness_clamp > 0.0:
        sol.thickness_clamp = thickness_clamp
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=sol.name)
    # rolled edge on the rim: 45 % of the thickness on each side of the rim leaves a near-semicircular edge
    round_hard_edges(obj, 0.45 * thickness if round_rim is None else round_rim)


_BODY_KDTREE_CACHE: dict[int, tuple] = {}


def _get_body_kdtree(V_body_gl: np.ndarray):
    """Build or reuse a fast Blender C++ mathutils KDTree over V_body_gl."""
    from mathutils.kdtree import KDTree

    key = id(V_body_gl)
    cached = _BODY_KDTREE_CACHE.get(key)
    if cached is not None and cached[0] is V_body_gl:
        return cached[1]
    kd = KDTree(len(V_body_gl))
    for i, p in enumerate(V_body_gl):
        kd.insert((float(p[0]), float(p[1]), float(p[2])), i)
    kd.balance()
    _BODY_KDTREE_CACHE[key] = (V_body_gl, kd)
    return kd


def enforce_body_clearance(obj, V_body_gl: np.ndarray, min_clear: float):
    """Push any cloth vertex closer than min_clear from V_body_gl radially outward along body normal/offset."""
    if min_clear <= 0.0 or V_body_gl is None or len(V_body_gl) == 0:
        return
    V_bl = np.array([list(v.co) for v in obj.data.vertices], dtype=np.float64)
    V_gl = bl_to_gltf(V_bl)
    n_v = len(V_gl)
    if n_v == 0:
        return
    kd = _get_body_kdtree(V_body_gl)
    cx = float(V_body_gl[:, 0].mean())
    cz = float(V_body_gl[:, 2].mean())
    pushed = 0
    for s in range(n_v):
        qx, qy, qz = float(V_gl[s, 0]), float(V_gl[s, 1]), float(V_gl[s, 2])
        co, idx, dist = kd.find((qx, qy, qz))
        if dist < min_clear:
            nx, ny, nz = float(co[0]), float(co[1]), float(co[2])
            dx, dy, dz = qx - nx, qy - ny, qz - nz
            norm = math.sqrt(dx * dx + dy * dy + dz * dz)
            if norm > 1e-4:
                ux, uy, uz = dx / norm, dy / norm, dz / norm
            else:
                rx, rz = qx - cx, qz - cz
                rn = max(1e-6, math.hypot(rx, rz))
                ux, uy, uz = rx / rn, 0.0, rz / rn
            V_gl[s, 0] = nx + ux * min_clear
            V_gl[s, 1] = ny + uy * min_clear
            V_gl[s, 2] = nz + uz * min_clear
            pushed += 1
    if pushed:
        V_new_bl = gltf_to_bl(V_gl)
        for vid in range(n_v):
            obj.data.vertices[vid].co = V_new_bl[vid]
        obj.data.update()


def _mesh_adjacency(obj):
    """Vertex neighbour lists of a Blender mesh object."""
    n_v = len(obj.data.vertices)
    adj = [[] for _ in range(n_v)]
    for e in obj.data.edges:
        a, b = e.vertices
        adj[a].append(b)
        adj[b].append(a)
    return adj


def _laplacian_smooth_field(F: np.ndarray, adj: list, iters: int, keep: float = 0.5) -> np.ndarray:
    """Uniform-weight Laplacian smoothing of a per-vertex field (N, k)."""
    n = len(adj)
    deg = np.array([len(a) for a in adj], dtype=np.float64)
    rows = np.repeat(np.arange(n), deg.astype(np.int64))
    cols = np.fromiter((j for a in adj for j in a), dtype=np.int64, count=int(deg.sum()))
    has = deg > 0
    for _ in range(iters):
        acc = np.zeros_like(F)
        np.add.at(acc, rows, F[cols])
        avg = np.where(has[:, None], acc / np.maximum(deg, 1.0)[:, None], F)
        F = keep * F + (1.0 - keep) * avg
    return F


def _clean_sim_displacement(obj, V0_bl: np.ndarray, V1_bl: np.ndarray, smooth_iters: int = 24) -> np.ndarray:
    """Remove one-sided cloth-sim glitches (crumpled lumps) while keeping the overall drape.

    The short 12-frame sim occasionally snags a patch on the decimated collision body and shoves it several
    centimetres out (seen as a crumpled lump on one shoulder / belly only). Garments are left-right
    symmetric, so per vertex we keep whichever of {own displacement, mirrored partner's displacement} is
    smaller, then low-pass the displacement field over the mesh so only the smooth drape survives.
    """
    from mathutils.kdtree import KDTree

    D = V1_bl - V0_bl
    n = len(V0_bl)
    if n == 0:
        return V1_bl
    cx = 0.5 * (float(V0_bl[:, 0].min()) + float(V0_bl[:, 0].max()))
    kd = KDTree(n)
    for i, p in enumerate(V0_bl):
        kd.insert((float(p[0]), float(p[1]), float(p[2])), i)
    kd.balance()
    mir = np.empty(n, dtype=np.int64)
    mdist = np.empty(n, dtype=np.float64)
    for i, p in enumerate(V0_bl):
        _, j, d = kd.find((2.0 * cx - float(p[0]), float(p[1]), float(p[2])))
        mir[i], mdist[i] = j, d
    # Only symmetrise objects that actually are mirror images of themselves (not a single sleeve)
    if np.median(mdist) < 0.012:
        Dm = D[mir].copy()
        Dm[:, 0] *= -1.0
        ok = mdist < 0.02
        pick = ok & (np.linalg.norm(Dm, axis=1) < np.linalg.norm(D, axis=1))
        D = np.where(pick[:, None], Dm, D)
    adj = _mesh_adjacency(obj)
    D = _laplacian_smooth_field(D, adj, smooth_iters)
    return V0_bl + D


def run_cloth_sim(obj, pin_fn_gltf, frames: int = 12, bending: float = 0.8, compression: float = 0.8, air_damp: float = 1.5, shrink: float = 0.0, solidify_t: float = 0.0025, body_clearance_gl=None, min_clear: float = 0.0, extra_clearance_gl=None, extra_min_clear: float = 0.0, post_smooth_iters: int = 2, pre_solidify_cb=None):
    """Run Blender 4.2 Cloth Physics Simulation on obj over BodyCol, then apply & solidify."""
    import bpy
    import time

    t0 = time.time()
    print(f"    [ClothSim] {obj.name}: verts={len(obj.data.vertices)}, frames={frames}", flush=True)
    scene = bpy.context.scene
    scene.frame_start = 1
    scene.frame_end = frames

    V_bl = np.array([list(v.co) for v in obj.data.vertices], dtype=np.float64)
    V_gl = bl_to_gltf(V_bl)
    pins = pin_fn_gltf(V_gl)
    vg = obj.vertex_groups.new(name="Pin")
    for vid, w in enumerate(pins):
        if w > 0.01:
            vg.add([vid], float(np.clip(w, 0.0, 1.0)), "REPLACE")

    cl = obj.modifiers.new("Cloth", "CLOTH")
    s = cl.settings
    s.quality = 3
    s.mass = 0.32
    s.tension_stiffness = 18.0
    s.compression_stiffness = compression
    s.shear_stiffness = 12.0
    s.bending_stiffness = bending
    s.air_damping = air_damp
    s.shrink_min = shrink
    s.vertex_group_mass = "Pin"
    s.pin_stiffness = 1.0

    cs = cl.collision_settings
    cs.collision_quality = 2
    cs.use_collision = True
    cs.distance_min = 0.0025
    cs.use_self_collision = False

    bpy.context.view_layer.objects.active = obj
    for f in range(1, frames + 1):
        scene.frame_set(f)
    bpy.context.view_layer.update()

    # Bake evaluated cloth vertex positions cleanly
    deps = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(deps)
    me_ev = ev.to_mesh()
    new_co = [list(v.co) for v in me_ev.vertices]
    ev.to_mesh_clear()
    obj.modifiers.remove(cl)
    V1_bl = np.array(new_co, dtype=np.float64)
    V1_bl = _clean_sim_displacement(obj, V_bl, V1_bl)
    for vid, co in enumerate(V1_bl):
        obj.data.vertices[vid].co = co
    obj.data.update()
    print(f"    [ClothSim] {obj.name} done in {time.time() - t0:.1f}s", flush=True)

    if body_clearance_gl is not None and min_clear > 0.0:
        enforce_body_clearance(obj, body_clearance_gl, min_clear)
    if extra_clearance_gl is not None and extra_min_clear > 0.0:
        enforce_body_clearance(obj, extra_clearance_gl, extra_min_clear)

    if post_smooth_iters > 0:
        import bpy as _bpy
        sm = obj.modifiers.new("PostSmooth", "SMOOTH")
        sm.factor = 0.45
        sm.iterations = post_smooth_iters
        _bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        _bpy.context.view_layer.objects.active = obj
        _bpy.ops.object.modifier_apply(modifier=sm.name)

    if pre_solidify_cb is not None:
        pre_solidify_cb(obj)

    if solidify_t > 0.0:
        apply_solidify(obj, solidify_t, offset=-0.35)


def _compute_smooth_normals(V: np.ndarray, tris: np.ndarray) -> np.ndarray:
    """Fast area-weighted outward smooth vertex normals in glTF coordinates."""
    v0 = V[tris[:, 0]]
    v1 = V[tris[:, 1]]
    v2 = V[tris[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    N = np.zeros_like(V, dtype=np.float64)
    np.add.at(N, tris[:, 0], fn)
    np.add.at(N, tris[:, 1], fn)
    np.add.at(N, tris[:, 2], fn)
    ln = np.linalg.norm(N, axis=1, keepdims=True)
    return N / np.maximum(1e-9, ln)


def _get_body_topo(base: dict):
    """Cache fast vectorized adjacency edges + smooth outward normals on base body mesh."""
    if "_topo_cache" in base:
        return base["_topo_cache"]
    V = base["V_body"]
    tris = base["tris_body"]
    n_v = len(V)
    N_body = _compute_smooth_normals(V, tris)
    e01 = tris[:, [0, 1]]
    e12 = tris[:, [1, 2]]
    e20 = tris[:, [2, 0]]
    all_e = np.vstack([e01, e12, e20])
    all_e = np.vstack([all_e, all_e[:, ::-1]])
    # Deduplicate directed edges for uniform Laplacian averaging
    keys = all_e[:, 0].astype(np.int64) * n_v + all_e[:, 1].astype(np.int64)
    _, uniq_idx = np.unique(keys, return_index=True)
    ue = all_e[uniq_idx]
    src = ue[:, 0].astype(np.int64)
    dst = ue[:, 1].astype(np.int64)
    deg = np.bincount(src, minlength=n_v).astype(np.float64)
    inv_deg = 1.0 / np.maximum(1.0, deg)
    base["_topo_cache"] = (N_body, src, dst, inv_deg)
    return base["_topo_cache"]


def _limb_param(V: np.ndarray, j0: np.ndarray, j1: np.ndarray, j2: np.ndarray):
    """Position along a two-segment limb (0..1 first segment, 1..2 second) plus radial vectors to its axis."""
    ab, bc = j1 - j0, j2 - j1
    L1, L2 = float(np.linalg.norm(ab)), float(np.linalg.norm(bc))
    d1, d2 = ab / L1, bc / L2
    s1 = np.dot(V - j0, d1) / L1
    s2 = np.maximum(0.0, np.dot(V - j1, d2)) / L2
    on2 = s1 > 1.0
    t = np.where(on2, 1.0 + s2, s1)
    axis_pt = np.where(on2[:, None], j1[None, :] + (s2 * L2)[:, None] * d2[None, :], j0[None, :] + (s1 * L1)[:, None] * d1[None, :])
    dirs = np.where(on2[:, None], d2[None, :], d1[None, :])
    rad = V - axis_pt
    rad = rad - np.sum(rad * dirs, axis=1, keepdims=True) * dirs
    return t, rad, L1, L2


def drape_envelope(base: dict, V_out: np.ndarray, drape: dict) -> np.ndarray:
    """Let fabric hang over the body instead of being painted on it (v10.2). Only ever moves vertices outward.

    torso: {"k", "y_top", "y_bot"} -- polar grid around the torso's vertical axis. Going down from y_top, each
        column's envelope is the running maximum of the body radius (fabric drops straight from the chest,
        shoulder blades and lats); the target is r + k * (envelope - r), so k = 1 hangs dead straight and smaller
        k keeps some waist shaping. Angular smoothing then bridges the spine groove and gluteal cleft.
    arms / legs: {"round", "taper", "t0", "t1"} -- rings along each limb (t as in the sleeve / leg fields).
        A ring's envelope may shrink by at most `taper` metres per metre going down the limb (sleeves and trouser
        legs fall as tubes instead of wrapping biceps, forearms, quads and calves), and each cross-section is
        rounded toward that envelope by `round`.
    """
    B = base["bone_heads"]
    V_body = base["V_body"]
    V = V_out.copy()

    def smooth1d(a: np.ndarray, n: int, circular: bool = False, axis: int = 0) -> np.ndarray:
        for _ in range(n):
            if circular:
                a = 0.25 * np.roll(a, 1, axis=axis) + 0.5 * a + 0.25 * np.roll(a, -1, axis=axis)
            else:
                b = a.copy()
                sl = [slice(None)] * a.ndim
                sl_m = list(sl); sl_m[axis] = slice(1, -1)
                sl_l = list(sl); sl_l[axis] = slice(None, -2)
                sl_r = list(sl); sl_r[axis] = slice(2, None)
                b[tuple(sl_m)] = 0.25 * a[tuple(sl_l)] + 0.5 * a[tuple(sl_m)] + 0.25 * a[tuple(sl_r)]
                a = b
        return a

    tor = drape.get("torso")
    if tor:
        k = float(tor["k"])
        y_top, y_bot = float(tor["y_top"]), float(tor["y_bot"])
        dy, n_a = 0.008, 120
        n_y = int(math.ceil((y_top - y_bot) / dy)) + 2
        m = (base["w_arm"] < 0.30) & (V_body[:, 1] < y_top + 0.05) & (V_body[:, 1] > y_bot - 0.03)
        idx = np.nonzero(m)[0]
        # ONE fixed vertical axis: with a per-row centre, "same radius" would no longer mean "falls straight down"
        # and the front would bow out wherever the body's centre shifts backward (seat), like a paunch.
        xc = float(B["pelvis"][0])
        zz = V_body[idx, 2]
        zc_fixed = 0.5 * (float(zz.min()) + float(zz.max()))
        zc = np.full(n_y, zc_fixed)
        P = V[idx]
        fy = np.clip((y_top - P[:, 1]) / dy, 0.0, n_y - 1.001)
        iy = fy.astype(int)
        cz_v = np.interp(fy, np.arange(n_y), zc)
        dx, dz = P[:, 0] - xc, P[:, 2] - cz_v
        r = np.hypot(dx, dz)
        a = np.arctan2(dz, dx)
        ia = ((a + math.pi) / (2.0 * math.pi) * n_a).astype(int) % n_a
        R = np.full((n_y, n_a), -1.0)
        # only pure torso points define the envelope (shoulder caps / armpit points would hang a slab off the back)
        pure = base["w_arm"][idx] < 0.05
        np.maximum.at(R, (iy[pure], ia[pure]), r[pure])
        for row in range(n_y):  # fill empty cells around each ring
            good = R[row] > 0
            if good.sum() >= 3:
                gi = np.nonzero(good)[0]
                R[row] = np.interp(np.arange(n_a), gi, R[row, gi], period=n_a)
            elif row > 0:
                R[row] = R[row - 1]
        R = np.maximum(R, 0.0)
        # Running max going DOWN from y_top, but the fabric may still fall inward at `slope` (m per m of height),
        # so it curves softly under the chest / shoulder blades instead of forming a shelf.
        # Front and back hang differently: the back of a jacket is shaped in at the waist (back seam), so it
        # should not drop as a slab from the shoulder blades over the lumbar hollow.
        ang_c = (np.arange(n_a) + 0.5) / n_a * 2.0 * math.pi - math.pi
        w_front = smoothstep(-0.35, 0.35, np.sin(ang_c))
        slope_a = float(tor.get("slope_back", tor.get("slope", 0.30))) * (1.0 - w_front) + float(tor.get("slope", 0.30)) * w_front
        k_a = float(tor.get("k_back", k)) * (1.0 - w_front) + k * w_front
        C = R.copy()
        for row in range(1, n_y):
            C[row] = np.maximum(R[row], C[row - 1] - slope_a * dy)
        k_row = smoothstep(y_top, y_top - 0.10, y_top - (np.arange(n_y) + 0.5) * dy)
        T = R + k_row[:, None] * k_a[None, :] * (C - R)
        T = smooth1d(T, 6, circular=True, axis=1)
        T = smooth1d(T, 3, axis=0)
        fa = (a + math.pi) / (2.0 * math.pi) * n_a - 0.5
        ia0 = np.floor(fa).astype(int)
        wa = fa - ia0
        iy0 = np.clip(np.floor(fy).astype(int), 0, n_y - 2)
        wy = np.clip(fy - iy0, 0.0, 1.0)
        a0, a1 = ia0 % n_a, (ia0 + 1) % n_a
        T_v = ((1 - wy) * ((1 - wa) * T[iy0, a0] + wa * T[iy0, a1]) + wy * ((1 - wa) * T[iy0 + 1, a0] + wa * T[iy0 + 1, a1]))
        dirn = np.column_stack([dx, np.zeros_like(dx), dz]) / np.maximum(1e-6, r)[:, None]
        # only skin that faces outward hangs (never the crotch floor or the inner thigh)
        N_body = _get_body_topo(base)[0][idx]
        facing = smoothstep(0.15, 0.45, np.sum(N_body * dirn, axis=1))
        fade = smoothstep(y_top + 0.01, y_top - 0.03, P[:, 1]) * (1.0 - smoothstep(0.18, 0.30, base["w_arm"][idx])) * facing
        add = np.maximum(0.0, T_v - r) * fade
        V[idx] = P + dirn * add[:, None]

    for key, sides in (("arms", (("l", "upperarm", "lowerarm", "hand", "w_arm_l"), ("r", "upperarm", "lowerarm", "hand", "w_arm_r"))),
                       ("legs", (("l", "thigh", "calf", "foot", "w_leg_l"), ("r", "thigh", "calf", "foot", "w_leg_r")))):
        spec = drape.get(key)
        if not spec:
            continue
        rnd, taper = float(spec["round"]), float(spec["taper"])
        t0, t1 = float(spec.get("t0", 0.0)), float(spec.get("t1", 2.0))
        for s, b0, b1, b2, wkey in sides:
            j0, j1, j2 = (np.array(B[f"{b}_{s}"], dtype=np.float64) for b in (b0, b1, b2))
            # One straight axis root -> end (limbs are nearly straight in the rest pose); t keeps the sleeve /
            # leg-field meaning (0..1 upper segment, 1..2 lower) by splitting at the middle joint's projection.
            ax = j2 - j0
            L = float(np.linalg.norm(ax))
            d = ax / L
            s_mid = float(np.dot(j1 - j0, d))
            idx = np.nonzero(base[wkey] > 0.40)[0]
            sv = np.dot(V[idx] - j0, d)
            t = np.where(sv < s_mid, sv / s_mid, 1.0 + (sv - s_mid) / max(1e-4, L - s_mid))
            sel = (t > t0 - 0.05) & (t < t1 + 0.05)
            idx, t, sv = idx[sel], t[sel], sv[sel]
            if len(idx) < 50:
                continue
            dt = 0.03
            n_t = int(math.ceil((t1 - t0) / dt)) + 3
            it = np.clip(((t - t0) / dt).astype(int) + 1, 0, n_t - 1)
            # ring centres = centroid of each cross-section (the bone runs off-centre through the muscle)
            cnt = np.bincount(it, minlength=n_t).astype(np.float64)
            cen = np.zeros((n_t, 3))
            for c3 in range(3):
                cen[:, c3] = np.bincount(it, weights=V[idx, c3], minlength=n_t)
            good = cnt > 5
            if good.sum() < 3:
                continue
            gi = np.nonzero(good)[0]
            cen = np.column_stack([np.interp(np.arange(n_t), gi, cen[gi, c3] / cnt[gi]) for c3 in range(3)])
            cen = smooth1d(cen, 12)
            tc = t0 + (np.arange(n_t) - 1 + 0.5) * dt
            c_v = np.column_stack([np.interp(t, tc, cen[:, c3]) for c3 in range(3)])
            rad = V[idx] - c_v
            rad = rad - np.sum(rad * d, axis=1, keepdims=True) * d
            r = np.linalg.norm(rad, axis=1)
            ring = np.zeros(n_t)
            np.maximum.at(ring, it, r)
            ring = np.interp(np.arange(n_t), gi, ring[gi])
            seg_len = np.where(tc < 1.0, s_mid, L - s_mid) * dt
            E = ring.copy()
            for i in range(1, n_t):
                E[i] = max(ring[i], E[i - 1] - taper * seg_len[i])
            E = smooth1d(E, 6)
            E_v = np.interp(t, tc, E)
            fade = smoothstep(t0, t0 + 0.20, t)
            target = r + rnd * (E_v - r)
            add = np.maximum(0.0, target - r) * fade
            dirn = rad / np.maximum(1e-6, r)[:, None]
            newp = V[idx] + dirn * add[:, None]
            if key == "legs":
                # never push the inner thigh across the body midline toward the other leg
                sx = 1.0 if s == "l" else -1.0
                lim = float(B["pelvis"][0]) + sx * 0.006
                inside_new = sx * (newp[:, 0] - lim) < 0.0
                inside_old = sx * (V[idx, 0] - lim) < 0.0
                newp[:, 0] = np.where(inside_new, np.where(inside_old, V[idx, 0], lim), newp[:, 0])
            V[idx] = newp

    # Smooth the displacement over the body topology: neighbouring vertices that ended up in different grid cells
    # (or on the two walls of the spine groove) must not get abruptly different pushes, which shows as shards.
    _, src, dst, inv_deg = _get_body_topo(base)
    D = V - V_out
    for _ in range(int(drape.get("smooth_iters", 6))):
        acc = np.zeros_like(D)
        np.add.at(acc, src, D[dst])
        D = 0.5 * D + 0.5 * acc * inv_deg[:, None]
    P = V_out + D
    P = _fabric_tension(base, P, drape.get("tension"))
    # Relax positions where the fabric moved: the crevice bridging upstream leaves folded triangles inside grooves
    # (spine, scapula edge) that were hidden under the surface; once that surface is lifted they show as shards.
    w = smoothstep(0.0005, 0.004, np.linalg.norm(D, axis=1))[:, None]
    for _ in range(int(drape.get("relax_iters", 8))):
        acc = np.zeros_like(P)
        np.add.at(acc, src, P[dst])
        P = P + 0.5 * w * (acc * inv_deg[:, None] - P)
    return _seam_grooves(base, P, drape.get("seams"), store=drape)


def _fabric_tension(base, P: np.ndarray, cfg):
    """Woven cloth spans the grooves of the body instead of sinking into them (v10.3).

    Local, normal-only Laplacian relaxation: each step moves a vertex along the body normal toward its neighbours'
    mean. Outward moves are free (the fabric bridges the pec underline, sternum, abs, spine and knee grooves);
    inward moves are capped at `max_in` below where the garment started, so convex shapes keep their ease and the
    silhouette does not grow (unlike the drape envelope, this never adds volume over a whole region).
    """
    if not cfg:
        return P
    V_body = base["V_body"]
    N, src, dst, inv_deg = _get_body_topo(base)
    s0 = np.sum((P - V_body) * N, axis=1)
    s_min = np.maximum(float(cfg.get("min_clear", 0.0025)), s0 - float(cfg.get("max_in", 0.0015)))
    w = np.ones(len(P))
    if "mask_fn" in cfg:
        w = np.clip(cfg["mask_fn"](V_body), 0.0, 1.0)
    rate = float(cfg.get("rate", 0.5))
    for _ in range(int(cfg.get("iters", 30))):
        acc = np.zeros_like(P)
        np.add.at(acc, src, P[dst])
        L = acc * inv_deg[:, None] - P
        dn = np.sum(L * N, axis=1) * rate * w
        P = P + dn[:, None] * N
        s = np.sum((P - V_body) * N, axis=1)
        P = P + np.maximum(0.0, s_min - s)[:, None] * N
    return P


def _shoulder_landmarks(base, side: str):
    """Shoulder point (where the top of the shoulder starts to drop into the arm) and armpit point, measured on the body."""
    key = f"_shoulder_lm_{side}"
    if key in base:
        return base[key]
    V = base["V_body"]
    B = base["bone_heads"]
    ua = np.array(B[f"upperarm_{side}"], dtype=np.float64)
    nk = np.array(B["neck_01"], dtype=np.float64)
    xc = float(B["pelvis"][0])
    sx = 1.0 if side == "l" else -1.0
    xs = np.arange(0.08, abs(ua[0] - xc) + 0.08, 0.005)
    tops = []
    for x in xs:
        m = (np.abs(V[:, 0] - (xc + sx * x)) < 0.004) & (np.abs(V[:, 2] - ua[2]) < 0.03) & (V[:, 1] > ua[1] - 0.15) & (V[:, 1] < nk[1] + 0.05)
        if not m.any():
            tops.append(None)
            continue
        i = int(np.argmax(V[m, 1]))
        tops.append(V[m][i])
    ap = None
    for k in range(len(xs) - 2):
        if tops[k] is None or tops[k + 2] is None:
            continue
        if (tops[k][1] - tops[k + 2][1]) / 0.010 > 1.0:  # the profile turns steeply down into the arm
            ap = tops[k].copy()
            break
    if ap is None:
        ap = np.array([ua[0] + sx * 0.01, ua[1] + 0.06, ua[2]])
    w = base[f"w_arm_{side}"]
    m = (w > 0.3) & (w < 0.7) & (np.abs(V[:, 2] - ua[2]) < 0.02)
    ax_pt = V[m][int(np.argmin(V[m, 1]))].copy() if m.any() else np.array([ua[0] - sx * 0.045, ua[1] - 0.12, ua[2]])
    base[key] = (ap, ax_pt)
    return base[key]


def _seam_grooves(base, P: np.ndarray, seams, store: dict | None = None):
    """Sink soft seam lines into the shell (centre back, shoulder, armhole, side / leg seams) (v10.3).

    Each seam is a signed distance field on the BODY surface; vertices near its zero line are pushed in along the
    body normal by a Gaussian. The baked cavity AO then draws the seam as a soft dark line, like a pressed seam.
    """
    if not seams:
        return P
    V = base["V_body"]
    B = base["bone_heads"]
    N = _get_body_topo(base)[0]
    sd = np.ones(len(P))
    sdepth = np.zeros(len(P))
    xc = float(B["pelvis"][0])
    for sm in seams:
        kind = sm["kind"]
        depth = float(sm.get("depth", 0.0014))
        # never narrower than ~0.6 body edge lengths, or the line breaks into dashes between vertices
        sig = max(0.0060, float(sm.get("sigma", 0.0060)))
        y0, y1 = float(sm.get("y0", -9.0)), float(sm.get("y1", 9.0))
        band = smoothstep(y0 - 0.01, y0 + 0.02, V[:, 1]) * (1.0 - smoothstep(y1 - 0.02, y1 + 0.01, V[:, 1]))
        if kind == "center_back":
            d = V[:, 0] - xc
            m = (V[:, 2] < float(B["spine_02"][2]) - 0.01) & (base["w_arm"] < 0.2)
            m &= (base["w_leg_l"] < 0.5) & (base["w_leg_r"] < 0.5) if sm.get("torso_only", True) else m
        elif kind == "center_front":
            d = V[:, 0] - xc
            m = (V[:, 2] > float(B["spine_02"][2]) + 0.02) & (base["w_arm"] < 0.2)
        elif kind == "side":
            # torso side seam: a vertical line under the armpit, slightly behind the body's mid-depth
            zc = float(sm.get("z", float(B["spine_02"][2]) - 0.012))
            d = V[:, 2] - zc
            m = (np.abs(V[:, 0] - xc) > 0.06) & (base["w_arm"] < 0.15) & (base["w_leg_l"] < 0.5) & (base["w_leg_r"] < 0.5)
            # only below the armpit: above it the plane z = zc also crosses the shoulder top and the neck
            y_ax = min(_shoulder_landmarks(base, "l")[1][1], _shoulder_landmarks(base, "r")[1][1])
            m &= V[:, 1] < y_ax - 0.005
        elif kind == "armhole":
            # set-in sleeve seam: a ring around the arm root through the shoulder point and the armpit (a plane
            # containing both, tilted inward at the bottom), NOT a skin-weight contour (that sits on mid-deltoid)
            d = np.zeros(len(V)); m = np.zeros(len(V), dtype=bool)
            for s in ("l", "r"):
                ap, ax_pt = _shoulder_landmarks(base, s)
                sx = 1.0 if s == "l" else -1.0
                tvec = ax_pt - ap
                n = np.array([sx * abs(tvec[1]), -abs(tvec[0]), 0.0])
                n /= np.linalg.norm(n)
                ctr = 0.5 * (ap + ax_pt)
                rad = 0.55 * float(np.linalg.norm(tvec)) + 0.025
                # the bottom 2.5 cm of the ring is hidden under the arm; there it would only cut into the bust side
                ms = (np.sign(V[:, 0] - xc) == sx) & (np.linalg.norm(V - ctr, axis=1) < rad) & (V[:, 1] > ax_pt[1] + 0.025)
                ms &= N[:, 1] > -0.5  # never on the underside of the chest / bust
                d = np.where(ms, (V - ap) @ n, d); m |= ms
        elif kind == "shoulder":
            # from the side of the neck base to the shoulder point, along (just behind) the top ridge of the shoulder;
            # only on upward-facing skin so the line cannot run up the neck or double back
            Nb = _get_body_topo(base)[0]
            d = np.zeros(len(V)); m = np.zeros(len(V), dtype=bool)
            for s in ("l", "r"):
                ap, _ = _shoulder_landmarks(base, s)
                sx = 1.0 if s == "l" else -1.0
                nk = np.array(B["neck_01"])
                x_nk = xc + sx * float(sm.get("neck_x", 0.066 if base["gender"] == "male" else 0.060))
                ax_ = np.abs(V[:, 0] - xc)
                t = np.clip((ax_ - abs(x_nk - xc)) / max(1e-4, abs(ap[0] - xc) - abs(x_nk - xc)), 0.0, 1.0)
                z_line = (nk[2] - 0.004) * (1.0 - t) + (ap[2] - 0.006) * t
                ms = (np.sign(V[:, 0] - xc) == sx) & (ax_ > abs(x_nk - xc) - 0.004) & (ax_ < abs(ap[0] - xc) + 0.002)
                ms &= (Nb[:, 1] > 0.25) & (V[:, 1] > ap[1] - 0.05) & (V[:, 1] < nk[1] + 0.08)
                d = np.where(ms, V[:, 2] - z_line, d); m |= ms
        elif kind in ("leg_out", "leg_in"):
            d = np.zeros(len(V)); m = np.zeros(len(V), dtype=bool)
            for s in ("l", "r"):
                th = np.array(B[f"thigh_{s}"]); ca = np.array(B[f"calf_{s}"])
                wl = base[f"w_leg_{s}"]
                ms = wl > 0.6
                # lateral (out) or medial (in) line of each leg = the leg's x-extreme at the axis' depth
                ax_t = np.clip((th[1] - V[:, 1]) / max(1e-4, th[1] - ca[1]), 0.0, 2.2)
                zc = th[2] + (ca[2] - th[2]) * np.minimum(ax_t, 1.0)
                outward = np.sign(V[:, 0] - xc) * (V[:, 0] - (th[0] + (ca[0] - th[0]) * np.minimum(ax_t, 1.0)))
                ms &= (outward > 0.0) if kind == "leg_out" else (outward < 0.0)
                d = np.where(ms, V[:, 2] - zc, d); m |= ms
        else:
            continue
        take = m & (band > 0.5) & (np.abs(d) < np.abs(sd))
        sd = np.where(take, d, sd)
        sdepth = np.where(take, depth, sdepth)
    if store is not None:
        # signed distance (m) to the nearest seam line per BODY vertex, 1.0 = no seam nearby. The groove and the
        # dark line are cut later on a locally subdivided mesh (_cut_seam_lines): a per-vertex Gaussian on the
        # ~1 cm body mesh only ever reads as a blurry shadow, never as a line (v10.3 user feedback)
        store["_seam_d"] = sd
        store["_seam_depth"] = sdepth
    return P


def _cut_seam_lines(obj, half_w: float = 0.0017):
    """Cut seam lines into a garment shell from its `seam_d` (signed distance to the seam) point attribute (v10.3).

    A per-vertex Gaussian on the ~1 cm body mesh only reads as a blurry shadow, and plain subdivision gives a
    beaded line whose width depends on where vertices happen to fall. Instead the mesh is split exactly along the
    iso-lines d = -w, 0, +w: every seam gets a vertex chain on its centre line and on both edges of a 2w strip, so
    the dark line (`seam_ao`, 0 at the centre, 1 at |d| >= w) and the V groove have the same width everywhere.
    """
    import bmesh

    me = obj.data
    if me.attributes.get("seam_d") is None:
        return
    bm = bmesh.new()
    bm.from_mesh(me)
    ld = bm.verts.layers.float.get("seam_d")
    lk = bm.verts.layers.float.get("seam_depth")
    for level in (-half_w, 0.0, half_w):
        for v in bm.verts:  # nothing exactly on the level: every crossing is then strictly inside an edge
            if abs(v[ld] - level) < 1e-7:
                v[ld] = level + 2e-7
        cross = [e for e in bm.edges
                 if (e.verts[0][ld] - level) * (e.verts[1][ld] - level) < 0.0
                 and e.verts[0][lk] > 0.0 and e.verts[1][lk] > 0.0
                 and abs(e.verts[0][ld]) < 0.03 and abs(e.verts[1][ld]) < 0.03]
        new_vs = set()
        for e in cross:
            v0, v1 = e.verts
            d0, d1 = v0[ld], v1[ld]
            t = (level - d0) / (d1 - d0)
            k0, k1 = v0[lk], v1[lk]
            co = v0.co.lerp(v1.co, t)
            _, nv = bmesh.utils.edge_split(e, v0, t)
            nv.co = co
            nv[ld] = level
            nv[lk] = (1.0 - t) * k0 + t * k1
            new_vs.add(nv)
        faces = {f for nv in new_vs for f in nv.link_faces}
        for f in faces:
            on = [v for v in f.verts if v in new_vs]
            if len(on) == 2 and not any(e.other_vert(on[0]) is on[1] for e in on[0].link_edges):
                bmesh.ops.connect_verts(bm, verts=on)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.normal_update()
    la = bm.verts.layers.float.new("seam_ao")
    for v in bm.verts:
        d = abs(float(v[ld]))
        k = float(v[lk])
        if k <= 0.0 or d >= half_w * 0.999:
            v[la] = 1.0
            continue
        u = d / half_w
        v.co -= v.normal * (k * (1.0 - u))
        v[la] = u
    bm.to_mesh(me)
    bm.free()
    me.update()


def extract_body_shell_garment(
    base: dict,
    name: str,
    field_fn_gltf,
    ease_fn_gltf,
    bridge_iters: int = 24,
    bridge_strength: float = 0.72,
    bridge_crotch: bool = False,
    straight_leg_cuff_r: float = 0.0,
    solidify_t: float = 0.0020,
    solidify_offset: float = 0.85,
    post_smooth_iters: int = 2,
    pre_solidify_cb=None,
    drape: dict | None = None,
):
    """Extract a sleek, body-conforming garment directly from the high-res anatomical body mesh.

    Unlike inflated polar/voxel cages + cloth simulation (which float off the body and snag into lumps),
    this selectively bridges ONLY inward anatomical crevices (sternum/cleavage/spine/groin/gluteal cleft)
    via outward-only Laplacian projection, offsets cleanly along smooth body normals by tailored ease,
    cuts exact boundaries directly on the 42k-vertex manifold, and solidifies OUTWARD so skin never pokes through.
    """
    import bpy

    V_body = base["V_body"]
    tris_body = base["tris_body"]
    B = base["bone_heads"]
    N_body, src, dst, inv_deg = _get_body_topo(base)
    n_v = len(V_body)

    V = V_body.copy()
    cx = float(B["pelvis"][0])
    pel_y = float(B["pelvis"][1])
    hip_y = 0.5 * (float(B["thigh_l"][1]) + float(B["thigh_r"][1]))

    # 1. Selective outward-only crevice bridging: convex anatomy stays 100% flush; concave valleys bridge tautly!
    if bridge_iters > 0:
        crotch_mask = None
        if bridge_crotch:
            crotch_mask = (np.abs(V_body[:, 0] - cx) < 0.068) & (V_body[:, 1] > hip_y - 0.14) & (V_body[:, 1] < pel_y + 0.06)
        for it in range(bridge_iters):
            acc = np.zeros_like(V)
            np.add.at(acc, src, V[dst])
            V_avg = acc * inv_deg[:, None]
            diff = V_avg - V
            out_proj = np.sum(diff * N_body, axis=1)
            step = np.maximum(0.0, out_proj) * bridge_strength
            if crotch_mask is not None:
                step = np.where(crotch_mask, np.maximum(0.0, out_proj) * 0.94, step)
            V = V + N_body * step[:, None]

        # Extra smooth bridging strictly across the midline gluteal cleft / groin for trousers & shorts
        if bridge_crotch and crotch_mask is not None:
            for _ in range(28):
                acc = np.zeros_like(V)
                np.add.at(acc, src, V[dst])
                V_avg = acc * inv_deg[:, None]
                diff = V_avg - V
                out_proj = np.sum(diff * N_body, axis=1)
                step = np.where(crotch_mask, np.maximum(0.0, out_proj) * 0.96, 0.0)
                V = V + N_body * step[:, None]

    # 2. Compute stable tailored outward normal (blend bridged normal with base anatomical normal)
    N_tail = _compute_smooth_normals(V, tris_body)
    N_eff = 0.55 * N_tail + 0.45 * N_body
    N_eff /= np.maximum(1e-9, np.linalg.norm(N_eff, axis=1, keepdims=True))

    # 3. Apply tailored ease strictly outward along N_eff (mathematically guaranteed outside V_body!)
    ease = np.asarray(ease_fn_gltf(V_body, N_eff), dtype=np.float64)
    V_out = V + N_eff * ease[:, None]

    # 4. Optional sleek straight-leg trouser drape from knee down to ankle cuff (avoids painted-on leggings look)
    if straight_leg_cuff_r > 0.0:
        for s in ("l", "r"):
            ca = np.array(B[f"calf_{s}"], dtype=np.float64)
            fo = np.array(B[f"foot_{s}"], dtype=np.float64)
            ax = fo - ca
            L2 = max(1e-5, float(np.linalg.norm(ax)))
            t_ax = ax / L2
            s_leg = np.dot(V_body - ca, t_ax) / L2
            on_shin = (base[f"w_leg_{s}"] > 0.45) & (s_leg > 0.05) & (s_leg < 1.15)
            if np.any(on_shin):
                proj = ca + np.clip(s_leg, 0.0, 1.15)[:, None] * ax
                rad_v = V_out - proj
                # Remove axial component
                rad_v = rad_v - np.sum(rad_v * t_ax, axis=1, keepdims=True) * t_ax
                r_cur = np.linalg.norm(rad_v, axis=1)
                u_shin = smoothstep(0.08, 0.95, s_leg)
                r_min = straight_leg_cuff_r * u_shin
                need = on_shin & (r_min > r_cur) & (r_cur > 1e-4)
                add_r = np.where(need, r_min - r_cur, 0.0)
                V_out = V_out + (rad_v / np.maximum(1e-5, r_cur)[:, None]) * add_r[:, None]

    # 4b. Fabric hangs from the high points instead of following every muscle groove (see drape_envelope)
    if drape:
        V_out = drape_envelope(base, V_out, drape)

    # 5. Cut exact garment silhouette on the high-resolution tailored surface
    obj = create_blender_obj(name, gltf_to_bl(V_out), tris_body.tolist())
    if drape and "_seam_d" in drape:
        for a_name, a_val in (("seam_d", drape["_seam_d"]), ("seam_depth", drape["_seam_depth"])):
            a_at = obj.data.attributes.new(name=a_name, type="FLOAT", domain="POINT")
            a_at.data.foreach_set("value", np.asarray(a_val, dtype=np.float32))
    # Evaluate cut field on original V_body coordinates (so anatomical bounds/bone masks align 100%!)
    cut_by_field(obj, field_fn_gltf)
    prune_small_islands(obj, 0.10)

    # Smooth jagged triangle-staircase boundary loops (armholes, V-necks, hems) into crisp tailored curves!
    import bmesh
    bm_b = bmesh.new()
    bm_b.from_mesh(obj.data)
    bm_b.verts.ensure_lookup_table()
    bm_b.edges.ensure_lookup_table()
    bnd_nbrs = {}
    for e in bm_b.edges:
        if len(e.link_faces) == 1:
            v0, v1 = e.verts[0].index, e.verts[1].index
            bnd_nbrs.setdefault(v0, []).append(v1)
            bnd_nbrs.setdefault(v1, []).append(v0)
    if bnd_nbrs:
        for _ in range(6):
            new_cos = {}
            for vi, nbrs in bnd_nbrs.items():
                if len(nbrs) == 2:
                    p = bm_b.verts[vi].co
                    q0 = bm_b.verts[nbrs[0]].co
                    q1 = bm_b.verts[nbrs[1]].co
                    new_cos[vi] = 0.50 * p + 0.25 * (q0 + q1)
            for vi, co in new_cos.items():
                bm_b.verts[vi].co = co
        bm_b.to_mesh(obj.data)
    bm_b.free()
    obj.data.update()

    if post_smooth_iters > 0:
        sm = obj.modifiers.new("PostSmooth", "SMOOTH")
        sm.factor = 0.35
        sm.iterations = post_smooth_iters
        bpy.ops.object.select_all(action="DESELECT")
        obj.select_set(True)
        bpy.context.view_layer.objects.active = obj
        bpy.ops.object.modifier_apply(modifier=sm.name)

    _cut_seam_lines(obj)

    if pre_solidify_cb is not None:
        pre_solidify_cb(obj)

    if solidify_t > 0.0:
        # Solidify OUTWARD (+0.85) so the inner wall stays strictly outside V_body and skin NEVER pokes through!
        apply_solidify(obj, solidify_t, offset=solidify_offset, thickness_clamp=0.5)
    return obj


def extract_obj_arrays(obj, split_angle_deg: float = 0.0):
    """Triangulate obj in bmesh with consistent outward normals and optional crease edge-splitting."""
    V_gl, tris, _ = extract_obj_arrays_with_attr(obj, split_angle_deg=split_angle_deg, attr_name=None)
    return V_gl, tris


def extract_obj_arrays_with_attr(obj, split_angle_deg: float = 0.0, attr_name: str | None = None):
    """Triangulate obj with optional sharp-edge splitting and optional per-vertex float attribute readout."""
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(obj.data)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    if split_angle_deg > 0.0:
        thresh = math.radians(split_angle_deg)
        bm.edges.ensure_lookup_table()
        sharp_edges = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > thresh]
        if sharp_edges:
            bmesh.ops.split_edges(bm, edges=sharp_edges)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    V_bl = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float64)
    tris = np.array([[f.verts[0].index, f.verts[1].index, f.verts[2].index] for f in bm.faces], dtype=np.int32)
    attr_vals = None
    if attr_name is not None:
        layer = bm.verts.layers.float.get(attr_name)
        if layer is not None:
            attr_vals = np.array([float(v[layer]) for v in bm.verts], dtype=np.float32)
        else:
            attr_vals = np.ones(len(bm.verts), dtype=np.float32)
    bm.free()
    return bl_to_gltf(V_bl), tris, attr_vals


def build_collar_band_from_top(top_obj, base, band_w: float = 0.015, thick: float = 0.0042):
    """Sweep a smooth 3D ribbed crew-neck trim directly along the actual neckline boundary loop of `top_obj`.

    Sweeping along the simulated cloth neckline loop guarantees 0 gap and 0 misalignment on both male and female
    figures (unlike an analytical cylinder ring, which floated inside or buried under the cloth).
    """
    import bmesh

    B = base["bone_heads"]
    neck_y = B["neck_01"][1]
    cx, cz = B["neck_01"][0], B["neck_01"][2] + 0.008

    bm = bmesh.new()
    bm.from_mesh(top_obj.data)
    bm.verts.ensure_lookup_table()
    bm.edges.ensure_lookup_table()

    # Collect boundary edges around the neckline (upper torso, near neck axis)
    bnd_adj = {}
    V_gl_all = bl_to_gltf(np.array([list(v.co) for v in bm.verts], dtype=np.float64))
    for e in bm.edges:
        if len(e.link_faces) != 1:
            continue
        i0, i1 = e.verts[0].index, e.verts[1].index
        p0, p1 = V_gl_all[i0], V_gl_all[i1]
        ym = 0.5 * (p0[1] + p1[1])
        rm = math.hypot(0.5 * (p0[0] + p1[0]) - cx, 0.5 * (p0[2] + p1[2]) - cz)
        if ym > neck_y - 0.14 and rm < 0.19:
            bnd_adj.setdefault(i0, []).append(i1)
            bnd_adj.setdefault(i1, []).append(i0)
    bm.free()

    # Trace closed boundary loops and pick the main neckline loop (largest circumference)
    visited = set()
    best_loop = []
    for start in list(bnd_adj.keys()):
        if start in visited:
            continue
        loop = [start]
        visited.add(start)
        cur = start
        while True:
            nbs = [nb for nb in bnd_adj.get(cur, []) if nb not in visited]
            if not nbs:
                break
            nxt = nbs[0]
            visited.add(nxt)
            loop.append(nxt)
            cur = nxt
        if len(loop) > len(best_loop):
            best_loop = loop

    if len(best_loop) < 12:
        # Safe fallback if mesh was already solidified before calling
        return build_collar_band(base, radius_x=0.068, radius_z=0.068, drop_front=0.036, center_y=neck_y - 0.002)

    pts = V_gl_all[best_loop].copy()
    # Order consistently CCW around (cx, cz) when viewed from +Y
    ang = np.arctan2(pts[:, 2] - cz, pts[:, 0] - cx)
    # Resample smoothly to 48 uniform angular stations to remove any voxel edge jitter
    n_a = 48
    # Unwrap / sort by angle
    order = np.argsort(ang)
    ang_s = ang[order]
    pts_s = pts[order]
    # Periodic linear interpolation over [-pi, pi]
    ang_ext = np.concatenate([ang_s - 2.0 * math.pi, ang_s, ang_s + 2.0 * math.pi])
    pts_ext = np.vstack([pts_s, pts_s, pts_s])
    th_grid = np.linspace(-math.pi, math.pi, n_a, endpoint=False)
    loop_pts = np.column_stack([
        np.interp(th_grid, ang_ext, pts_ext[:, 0]),
        np.interp(th_grid, ang_ext, pts_ext[:, 1]),
        np.interp(th_grid, ang_ext, pts_ext[:, 2]),
    ])
    # Smooth the loop slightly for a clean tailored rib line
    for _ in range(4):
        loop_pts = 0.25 * np.roll(loop_pts, 1, axis=0) + 0.5 * loop_pts + 0.25 * np.roll(loop_pts, -1, axis=0)

    # Local outward radial unit vector + upward/along-slope vector along the neck
    rad = np.column_stack([loop_pts[:, 0] - cx, np.zeros(n_a), loop_pts[:, 2] - cz])
    rad /= np.maximum(1e-6, np.linalg.norm(rad, axis=1, keepdims=True))
    # Ribbed band climbs slightly upward & inward toward the neck from the shirt neckline edge
    up_in = np.column_stack([-0.30 * rad[:, 0], np.full(n_a, 0.95), -0.30 * rad[:, 2]])
    up_in /= np.linalg.norm(up_in, axis=1, keepdims=True)

    # 8-station slim rounded ribbed cross-section hugging the true collarbone neckline closely
    profiles = [
        (-0.004, -thick * 0.20),
        (-0.004, thick * 0.80),
        (0.000, thick * 1.00),
        (band_w * 0.45, thick * 0.95),
        (band_w * 0.90, thick * 0.55),
        (band_w, thick * 0.05),
        (band_w * 0.85, -thick * 0.30),
        (0.000, -thick * 0.25),
    ]
    rings = [loop_pts + ds * up_in + dr * rad for ds, dr in profiles]
    rings.append(rings[0])
    V_bl, faces = build_tube_mesh_from_rings(rings)
    obj = create_blender_obj("CollarBand", V_bl, faces)
    apply_subsurf(obj, 1)
    return obj


def build_collar_band(base, radius_x: float, radius_z: float, drop_front: float, center_y: float, band_h: float = 0.015, thick: float = 0.0045, n_a: int = 44):
    """Fallback analytical ribbed crew-neck band around the base of the neck."""
    B = base["bone_heads"]
    cx, cz = B["neck_01"][0], B["neck_01"][2] + 0.006
    th = np.linspace(0.0, 2.0 * math.pi, n_a, endpoint=False)
    fwd = np.sin(th)
    dip = drop_front * smoothstep(-0.2, 0.85, fwd)

    pts = []
    profiles = [
        (-0.008, -thick * 0.25),
        (-0.008, thick * 1.15),
        (0.0, thick * 1.25),
        (band_h * 0.55, thick * 1.30),
        (band_h, thick * 0.70),
        (band_h * 0.85, -thick * 0.35),
    ]
    for dy, dr in profiles:
        rx = radius_x + dr
        rz = radius_z + dr
        ring = np.column_stack([
            cx + np.cos(th) * rx,
            center_y - dip + dy,
            cz + np.sin(th) * rz,
        ])
        pts.append(ring)
    pts.append(pts[0])
    V_bl, faces = build_tube_mesh_from_rings(pts)
    return create_blender_obj("CollarBand", V_bl, faces)


def body_polar_radius(base, y: float, ths: np.ndarray, cx: float, cz: float, r_max: float, band: float = 0.008, win: float = 0.22) -> np.ndarray:
    """Outer radius of the body cross-section at height y, around (cx, cz), sampled at angles ths (atan2(z, x))."""
    V = base["V_body"]
    sl = (np.abs(V[:, 1] - y) < band) & (base["w_arm"] < 0.2)
    P = V[sl]
    dx, dz = P[:, 0] - cx, P[:, 2] - cz
    r = np.hypot(dx, dz)
    keep = r < r_max
    r, a = r[keep], np.arctan2(dz[keep], dx[keep])
    out = np.full(len(ths), np.nan)
    for i, th in enumerate(ths):
        d = np.abs((a - th + math.pi) % (2.0 * math.pi) - math.pi)
        m = d < win
        if np.any(m):
            out[i] = float(r[m].max())
    if np.all(np.isnan(out)):
        return np.full(len(ths), 0.06)
    out = np.where(np.isnan(out), np.nanmean(out), out)
    for _ in range(3):
        out[1:-1] = 0.25 * out[:-2] + 0.5 * out[1:-1] + 0.25 * out[2:]
    return out


def _build_suit_shirt_collar(base, neck_r: float, height: float, y_lift: float, support_objs=None):
    """Dress-shirt collar worn under the suit jacket: band (stand) + turn-down leaf with real collar points.

    One grid whose rows run around the neck. Each leaf row starts at its own angle from centre front, and that
    angle grows linearly from the crest (just beside the tie knot) to the collar point, so the front edge of each
    leaf is a straight diagonal running down and out to a sharp point that rests on the shirt front. Leaf length
    and the front dip of the band are smooth cosine functions of the angle from centre front, so the lower edge
    of the leaf has no step or kink anywhere (the old version grew the leaf with a steep smoothstep near the
    front and left a right-angled notch beside the tie).
    """
    from mathutils.kdtree import KDTree

    B = base["bone_heads"]
    V_body = base["V_body"]
    is_f = base["gender"] == "female"
    cx, cz = B["neck_01"][0], B["neck_01"][2] + 0.006
    y0 = B["neck_01"][1] + y_lift
    n_a = 72
    s = np.linspace(0.0, 1.0, n_a)
    g_stand = 0.05                      # band closes under the knot
    g_crest = 0.17 if is_f else 0.18    # leaf front edge starts here at the fold (beside the knot)
    g_tip = 0.50 if is_f else 0.54      # ... and ends here at the collar point

    def thetas(a0: float) -> np.ndarray:
        # centre front is theta = pi/2; rows run front(-X side) -> back -> front(+X side)
        return math.pi * 0.5 + a0 + s * (2.0 * math.pi - 2.0 * a0)

    def front_phi(th: np.ndarray) -> np.ndarray:
        return np.minimum(th - math.pi * 0.5, math.pi * 2.5 - th)

    def fw(phi: np.ndarray, p: float) -> np.ndarray:
        return ((1.0 + np.cos(phi)) * 0.5) ** p

    th_st = thetas(g_stand)
    rn_st = body_polar_radius(base, y0 + 0.65 * height, th_st, cx, cz, r_max=0.092) + 0.0038
    rn_st = np.minimum(rn_st, neck_r + 0.013)
    for _ in range(3):
        rn_st[1:-1] = 0.25 * rn_st[:-2] + 0.5 * rn_st[1:-1] + 0.25 * rn_st[2:]

    def rn_at(th: np.ndarray) -> np.ndarray:
        return np.interp(th, th_st, rn_st)

    dip = 0.007 if is_f else 0.008

    def y_top_at(th: np.ndarray) -> np.ndarray:
        return y0 + height - dip * fw(front_phi(th), 3.0)

    L_back = 0.022 if is_f else 0.024
    L_tip = 0.045 if is_f else 0.052

    def leaf_len(th: np.ndarray) -> np.ndarray:
        return L_back + (L_tip - L_back) * fw(front_phi(th), 2.5)

    def ring(th: np.ndarray, r: np.ndarray, y: np.ndarray) -> np.ndarray:
        return np.column_stack([cx + np.cos(th) * r, np.broadcast_to(y, th.shape), cz + np.sin(th) * r])

    # Support surface (neck base, chest, shirt front) the collar points rest on
    sup_list = [V_body[(base["w_arm"] < 0.35) & (V_body[:, 1] > y0 - 0.14) & (V_body[:, 1] < y0 + 0.035)]]
    for so in (support_objs or []):
        if so is None:
            continue
        Vs_o, _ = extract_obj_arrays(so)
        sl_o = (Vs_o[:, 1] > y0 - 0.14) & (Vs_o[:, 1] < y0 + 0.04) & (np.hypot(Vs_o[:, 0] - cx, Vs_o[:, 2] - cz) < 0.20)
        if np.any(sl_o):
            sup_list.append(Vs_o[sl_o])
    V_sup = np.vstack([a for a in sup_list if len(a) > 0])
    kd_sup = KDTree(len(V_sup))
    for i, p in enumerate(V_sup):
        kd_sup.insert((float(p[0]), float(p[1]), float(p[2])), i)
    kd_sup.balance()

    def snap(pt: np.ndarray, th_i: float, clearance: float, inward_w: float) -> np.ndarray:
        """Push a leaf point out of the support surface; pull it onto the surface only where inward_w > 0 (front)."""
        n_dir = np.array([math.cos(th_i) * 0.85, 0.50, math.sin(th_i) * 0.85])
        n_dir /= np.linalg.norm(n_dir)
        nbrs = kd_sup.find_n((float(pt[0]), float(pt[1]), float(pt[2])), 8)
        if not nbrs:
            return pt
        pts = np.array([V_sup[idx] for _, idx, _ in nbrs], dtype=np.float64)
        d = float(np.max((pts - pt) @ n_dir)) + clearance
        if d < 0.0:
            d *= inward_w
        return pt + n_dir * d

    th_cr = thetas(g_crest)
    rows = [
        ring(th_st, rn_st + 0.0008, np.full(n_a, y0 - 0.016)),   # band bottom (hidden inside the jacket)
        ring(th_st, rn_st + 0.0006, y_top_at(th_st)),             # band top
        ring(th_cr, rn_at(th_cr) + 0.0030, y_top_at(th_cr) + 0.0016),  # fold crest
    ]
    for v in (0.25, 0.50, 0.75, 1.00):
        th_v = thetas(g_crest + (g_tip - g_crest) * v)
        phi_v = front_phi(th_v)
        r_v = rn_at(th_v) + 0.0030 + (v ** 0.8) * (0.0024 + 0.0040 * fw(phi_v, 2.0))
        y_v = y_top_at(th_v) + 0.0016 - v * (leaf_len(th_v) + 0.0016)
        raw = ring(th_v, r_v, y_v)
        inward = smoothstep(1.25, 0.55, phi_v) * v  # only the front points are laid down onto the shirt front
        snapped = np.array([snap(raw[m], float(th_v[m]), 0.0022 + 0.0008 * (1.0 - v), float(inward[m])) for m in range(n_a)])
        for _ in range(2):
            snapped[1:-1] = 0.25 * snapped[:-2] + 0.5 * snapped[1:-1] + 0.25 * snapped[2:]
        rows.append(snapped)

    V_gl = np.vstack(rows)
    faces = []
    for ir in range(len(rows) - 1):
        for m in range(n_a - 1):
            a = ir * n_a + m
            faces.append((a, a + 1, a + 1 + n_a, a + n_a))
    obj = create_blender_obj("ShirtCollar", gltf_to_bl(V_gl), faces)
    apply_solidify(obj, 0.0020, offset=-0.25, thickness_clamp=0.5)
    rn_front = float(body_polar_radius(base, y0 + 0.35 * height, np.array([math.pi * 0.5]), cx, cz, r_max=0.095)[0])
    obj["knot_top_y"] = float(y0 + height * 0.44)
    obj["knot_z"] = float(cz + rn_front + 0.0045)
    obj["stand_top_y"] = float(y0 + height)
    obj["neck_cx"] = float(cx)
    obj["neck_cz"] = float(cz)
    obj["neck_r_front"] = float(rn_front)
    return obj


def build_folded_shirt_collar(base, neck_r: float = 0.060, height: float = 0.032, flare: float = 0.012, open_front_rad: float = 0.27, y_lift: float = -0.002, in_suit: bool = True, support_objs=None):
    """Crisp turn-down dress-shirt collar whose outer leaf conforms FLUSH onto the chest/clavicle/vest surface.

    Projects the folded outer leaf rings onto the actual torso/vest/plastron surface along outward normals so
    the collar NEVER hovers or flies off the chest in side or supine (lying down) poses.
    """
    if in_suit:
        return _build_suit_shirt_collar(base, neck_r=neck_r, height=height, y_lift=y_lift, support_objs=support_objs)

    from mathutils.kdtree import KDTree

    B = base["bone_heads"]
    V_body = base["V_body"]
    cx, cz = B["neck_01"][0], B["neck_01"][2] + 0.006
    y0 = B["neck_01"][1] + y_lift
    n_a = 64
    a_start = math.pi * 0.5 + open_front_rad
    a_end = math.pi * 2.5 - open_front_rad
    ths = np.linspace(a_start, a_end, n_a)
    f = smoothstep(0.15, 0.96, np.sin(ths))  # 1 at front collar points, 0 at sides/back
    h = height * (1.0 - 0.22 * f)
    # Measure neck radius at mid-stand (well above shoulders, r_max <= 0.095 so trapezius never inflates it)
    rn = body_polar_radius(base, y0 + 0.65 * height, ths, cx, cz, r_max=0.092) + (0.0038 if in_suit else 0.0024)
    rn = np.minimum(rn, neck_r + (0.013 if in_suit else 0.014))
    for _ in range(3):
        rn[1:-1] = 0.25 * rn[:-2] + 0.5 * rn[1:-1] + 0.25 * rn[2:]

    # Crisp flat folded leaf: in suit, tall snug spread dress-shirt collar hugging neck so suit collar wraps flush over it (Picture 3!)
    back_leaf = 0.020 if in_suit else 0.025
    front_extra = 0.030 if in_suit else 0.020
    leaf_len = back_leaf + front_extra * (f ** 1.45 if in_suit else f ** 1.25)
    back_spread = 0.0018 if in_suit else 0.0065
    spread = back_spread + (min(flare, 0.0034) if in_suit else min(flare, 0.008)) * (f ** 1.35 if in_suit else f ** 1.15)

    y_top = y0 + h
    y_up = y_top - 0.30 * leaf_len
    y_mid = y_top - 0.65 * leaf_len
    y_hem = y_top - leaf_len

    # Build a support surface point cloud (chest/shoulders + vest/blouse/plastron) so outer leaf hugs FLUSH!
    sup_list = [V_body[(base["w_arm"] < 0.35) & (V_body[:, 1] > y0 - 0.14) & (V_body[:, 1] < y0 + 0.035)]]
    if support_objs:
        for so in support_objs:
            if so is None:
                continue
            Vs_o, _ = extract_obj_arrays(so)
            sl_o = (Vs_o[:, 1] > y0 - 0.14) & (Vs_o[:, 1] < y0 + 0.04) & (np.hypot(Vs_o[:, 0] - cx, Vs_o[:, 2] - cz) < 0.20)
            if np.any(sl_o):
                sup_list.append(Vs_o[sl_o])
    V_sup = np.vstack([a for a in sup_list if len(a) > 0])
    kd_sup = KDTree(len(V_sup))
    for i, p in enumerate(V_sup):
        kd_sup.insert((float(p[0]), float(p[1]), float(p[2])), i)
    kd_sup.balance()

    def project_collar_pt(pt_raw, th_i, clearance=0.0032, blend=0.85):
        """Snap an outer collar point cleanly onto the chest/clavicle/vest surface + clearance along radial/upward normal."""
        rx, rz = math.cos(th_i), math.sin(th_i)
        nbrs = kd_sup.find_n((float(pt_raw[0]), float(pt_raw[1]), float(pt_raw[2])), 8)
        if not nbrs:
            return pt_raw
        pts = np.array([V_sup[idx] for _, idx, _ in nbrs], dtype=np.float64)
        n_dir = np.array([rx * 0.78, 0.62, rz * 0.78], dtype=np.float64)
        n_dir /= np.linalg.norm(n_dir)
        proj = pts @ n_dir
        p_out = pts[int(np.argmax(proj))]
        d_out = float(np.dot(p_out - pt_raw, n_dir))
        pt_snap = pt_raw + n_dir * (d_out + clearance)
        return (1.0 - blend) * pt_raw + blend * pt_snap

    r_mid = rn + 0.0052 + 0.55 * spread
    r_hem = rn + 0.0068 + spread
    r_up = 0.58 * (rn + 0.0040) + 0.42 * r_mid

    # Front collar tips angle cleanly outward away from the Windsor tie knot (sharp spread-collar points in suit!)
    d_front = np.where(ths < math.pi * 1.5, ths - math.pi * 0.5, ths - math.pi * 2.5)
    th_up = ths + (0.045 if in_suit else 0.05) * (f ** 1.35) * np.sign(d_front)
    th_mid = ths + (0.105 if in_suit else 0.09) * (f ** 1.35) * np.sign(d_front)
    th_hem = ths + (0.175 if in_suit else 0.13) * (f ** 1.35) * np.sign(d_front)

    def ring(r, y, th=ths):
        return np.column_stack([cx + np.cos(th) * r, np.broadcast_to(y, th.shape), cz + np.sin(th) * r])

    ring_up_raw = ring(r_up, y_up, th_up)
    ring_mid_raw = ring(r_mid, y_mid, th_mid)
    ring_hem_raw = ring(r_hem, y_hem, th_hem)

    clr = 0.0024 if in_suit else 0.0032
    # Project outer collar leaf rings flush onto chest/vest/shoulders so collar NEVER flies off in side or lying poses!
    ring_up = np.array([project_collar_pt(ring_up_raw[m], float(th_up[m]), clr + 0.0012, 0.30 if in_suit else 0.45) for m in range(n_a)])
    ring_mid = np.array([project_collar_pt(ring_mid_raw[m], float(th_mid[m]), clr + 0.0006, 0.65 if in_suit else 0.82) for m in range(n_a)])
    ring_hem = np.array([project_collar_pt(ring_hem_raw[m], float(th_hem[m]), clr, 0.78 if in_suit else 0.94) for m in range(n_a)])
    for _ in range(2):
        ring_up[1:-1] = 0.25 * ring_up[:-2] + 0.5 * ring_up[1:-1] + 0.25 * ring_up[2:]
        ring_mid[1:-1] = 0.25 * ring_mid[:-2] + 0.5 * ring_mid[1:-1] + 0.25 * ring_mid[2:]
        ring_hem[1:-1] = 0.25 * ring_hem[:-2] + 0.5 * ring_hem[1:-1] + 0.25 * ring_hem[2:]

    rings = [
        ring(rn + (0.0008 if in_suit else -0.001), y0 - 0.016),  # stand bottom cleanly outside neck skin (zero bend poke-through!)
        ring(rn + 0.0006, y_top),  # crisp stand top
        ring(rn + (0.0030 if in_suit else 0.0038), y_top + 0.0016),  # sharp fold crest
        ring_up,
        ring_mid,
        ring_hem,  # flush-draped lower collar edge
    ]
    V_gl = np.vstack(rings)
    faces = []
    for ir in range(len(rings) - 1):
        for m in range(n_a - 1):
            a = ir * n_a + m
            b = a + 1
            c = a + n_a
            d = c + 1
            faces.append((a, b, d, c))
    obj = create_blender_obj("ShirtCollar", gltf_to_bl(V_gl), faces)
    apply_solidify(obj, 0.0020, offset=-0.25, thickness_clamp=0.5)
    rn_front = float(body_polar_radius(base, y0 + 0.35 * height, np.array([math.pi * 0.5]), cx, cz, r_max=0.095)[0])
    obj["knot_top_y"] = float(y0 + height * 0.44)
    obj["knot_z"] = float(cz + rn_front + 0.0045)
    obj["stand_top_y"] = float(y0 + height)
    obj["neck_cx"] = float(cx)
    obj["neck_cz"] = float(cz)
    obj["neck_r_front"] = float(rn_front)
    return obj


def compute_collar_weights(V_gl: np.ndarray, base: dict, collar_obj) -> list[dict]:
    """Anchor the folded outer collar leaf to spine_03 so it NEVER lifts off the chest when the neck tilts back!"""
    B = base["bone_heads"]
    cx = float(collar_obj.get("neck_cx", B["neck_01"][0]))
    cz = float(collar_obj.get("neck_cz", B["neck_01"][2] + 0.006))
    y_top = float(collar_obj.get("stand_top_y", B["neck_01"][1] + 0.030))
    rn_f = float(collar_obj.get("neck_r_front", 0.058))
    wdicts = []
    for p in V_gl:
        r = math.hypot(float(p[0]) - cx, float(p[2]) - cz)
        # Only the high inner neck stand follows neck_01 (up to 42%); the entire outer leaf stays 100% glued to spine_03!
        h_w = float(smoothstep(y_top - 0.014, y_top + 0.002, float(p[1])))
        r_w = 1.0 - float(smoothstep(rn_f + 0.003, rn_f + 0.013, r))
        w_neck = 0.42 * h_w * r_w
        if w_neck > 0.01:
            wdicts.append({"spine_03": 1.0 - w_neck, "neck_01": w_neck})
        else:
            wdicts.append({"spine_03": 1.0})
    return wdicts


def build_shirt_plastron(base, color_hex: int, y_bot_frac: float = 0.44, max_half_w: float = 0.088, z_off: float = 0.0028):
    """Build the visible front chest triangle of the dress shirt inside the suit/vest V-neck."""
    B = base["bone_heads"]
    V = base["V_body"]
    cx = B["pelvis"][0]
    y_top = B["neck_01"][1] - 0.006
    y_bot = B["pelvis"][1] + y_bot_frac * (B["neck_01"][1] - B["pelvis"][1])
    rows, cols = 16, 15
    ys = np.linspace(y_bot, y_top, rows)
    us = np.linspace(-1.0, 1.0, cols)
    grid = np.zeros((rows, cols, 3), dtype=np.float64)
    for ir, yy in enumerate(ys):
        v_frac = (yy - y_bot) / max(1e-4, y_top - y_bot)
        half_w = min(max_half_w, 0.016 + (max_half_w - 0.016) * (v_frac ** 0.88))
        sl = (base["w_arm"] < 0.25) & (np.abs(V[:, 1] - yy) < 0.025) & (V[:, 2] > B["pelvis"][2])
        for ic, uu in enumerate(us):
            xx = cx + uu * half_w
            if np.any(sl):
                pts = V[sl]
                d = np.abs(pts[:, 0] - xx)
                near = pts[d < 0.022]
                z = float(near[:, 2].max()) if len(near) else float(pts[:, 2].max())
            else:
                z = B["neck_01"][2] + 0.06
            # Recess outer lateral edges smoothly behind the jacket chest so plastron NEVER pokes through lapels or jacket!
            edge_recess = 0.0095 * (uu * uu)
            grid[ir, ic] = [xx, yy, z + z_off - edge_recess]
    # Smooth Z ONLY across the central sternum hollow (|uu| < 0.52) so outer edges stay strictly recessed behind chest/lapels!
    center_cols = np.abs(us) < 0.52
    for _ in range(3):
        z_mid_max = grid[:, center_cols, 2].max(axis=1, keepdims=True)
        grid[:, center_cols, 2] = 0.72 * grid[:, center_cols, 2] + 0.28 * z_mid_max
    V_gl = grid.reshape(-1, 3)
    faces = []
    for ir in range(rows - 1):
        for ic in range(cols - 1):
            a = ir * cols + ic
            faces.append((a, a + 1, a + 1 + cols, a + cols))
    obj = create_blender_obj("ShirtPlastron", gltf_to_bl(V_gl), faces)
    apply_solidify(obj, 0.0016)
    return obj


def build_necktie(base, plastron_obj, collar_obj=None, v_bottom_y: float | None = None):
    """Crisp Magic-Poser-style four-in-hand tie with left/right collar neck-band straps, shield knot, and blade."""
    import bpy

    Vp, _ = extract_obj_arrays(plastron_obj)
    B = base["bone_heads"]
    cx = B["pelvis"][0]
    if collar_obj is not None and "knot_top_y" in collar_obj:
        y_k = float(collar_obj["knot_top_y"])
        z_k = float(collar_obj["knot_z"])
        cz_n = float(collar_obj.get("neck_cz", B["neck_01"][2] + 0.006))
        rn_f = float(collar_obj.get("neck_r_front", 0.056))
    else:
        y_k = B["neck_01"][1] + 0.012
        z_k = B["neck_01"][2] + 0.072
        cz_n = B["neck_01"][2] + 0.006
        rn_f = 0.056
    knot_h = 0.030
    y_bot_default = B["pelvis"][1] + 0.48 * (B["neck_01"][1] - B["pelvis"][1])
    y_bot = max(y_bot_default, v_bottom_y + 0.004) if v_bottom_y is not None else y_bot_default

    def front_z_at(yy, xx=cx):
        sl = (np.abs(Vp[:, 1] - yy) < 0.022) & (np.abs(Vp[:, 0] - xx) < 0.025)
        return float(Vp[sl, 2].max()) if np.any(sl) else z_k

    # 1. Crisp beveled shield-shaped Windsor knot + tailored flat blade (zero exposed neckband straps on bare neck!)
    rows = []
    knot_h = 0.032
    knot_prof = [
        (0.00, 0.0155, 0.0088),
        (0.16, 0.0182, 0.0108),
        (0.42, 0.0160, 0.0108),
        (0.72, 0.0118, 0.0095),
        (0.92, 0.0090, 0.0078),
        (1.00, 0.0082, 0.0062),
    ]
    for t, hw, thick in knot_prof:
        yy = y_k - t * knot_h
        fz = max(front_z_at(yy) + 0.0020, z_k + 0.0016 * t)
        rows.append((yy, hw, thick, fz))
    z_knot_bot = rows[-1][3]
    blade_ys = np.linspace(y_k - knot_h - 0.003, y_bot, 18)
    blade_fzs = np.array([front_z_at(yy) + 0.0022 for yy in blade_ys], dtype=np.float64)
    # Smooth plastron depth along the tie blade so it drapes smoothly with zero discrete stair-steps
    for _ in range(5):
        blade_fzs[1:-1] = 0.25 * blade_fzs[:-2] + 0.5 * blade_fzs[1:-1] + 0.25 * blade_fzs[2:]
    for i, yy in enumerate(blade_ys):
        u = i / (len(blade_ys) - 1)
        if u < 0.86:
            hw = 0.0088 + 0.0205 * ((u / 0.86) ** 0.80)
        else:
            hw = 0.0293 * (1.0 - 0.85 * ((u - 0.86) / 0.14))
        fz = float(blade_fzs[i])
        blend = smoothstep(0.0, 0.20, u)
        tuck = 0.0045 * smoothstep(0.78, 1.0, u) if v_bottom_y is not None else 0.0
        rows.append((yy, hw, 0.0044, (1.0 - blend) * max(fz, z_knot_bot) + blend * fz - tuck))

    verts_gl = []
    for yy, hw, thick, fz in rows:
        verts_gl.extend([
            [cx - hw, yy, fz],
            [cx, yy, fz + thick * 0.10],
            [cx + hw, yy, fz],
            [cx + hw * 0.96, yy, fz + thick * 0.55],
            [cx + hw * 0.82, yy, fz + thick * 0.96],
            [cx, yy, fz + thick * 1.08],
            [cx - hw * 0.82, yy, fz + thick * 0.96],
            [cx - hw * 0.96, yy, fz + thick * 0.55],
        ])
    faces = []
    n_r = len(rows)
    for ir in range(n_r - 1):
        for m in range(8):
            a = ir * 8 + m
            b = ir * 8 + ((m + 1) % 8)
            faces.append((a, b, b + 8, a + 8))
    faces.append((0, 7, 6, 5, 4, 3, 2, 1))
    b0 = (n_r - 1) * 8
    faces.append((b0, b0 + 1, b0 + 2, b0 + 3, b0 + 4, b0 + 5, b0 + 6, b0 + 7))
    return create_blender_obj("NecktieBody", gltf_to_bl(np.array(verts_gl)), faces)


def build_ribbon_bow(base, plastron_obj=None, collar_obj=None):
    """Smooth subdivided 3D crimson academy uniform bow resting cleanly below collar fold & proud of plastron."""
    B = base["bone_heads"]
    V = base["V_body"]
    Vp = extract_obj_arrays(plastron_obj)[0] if plastron_obj is not None else V
    cx = B["pelvis"][0]
    y0 = (float(collar_obj["knot_top_y"]) - 0.020) if (collar_obj is not None and "knot_top_y" in collar_obj) else (B["neck_01"][1] - 0.018)

    def chest_z(xx, yy):
        sl = (np.abs(Vp[:, 1] - yy) < 0.024) & (np.abs(Vp[:, 0] - xx) < 0.024)
        if np.any(sl):
            return float(Vp[sl, 2].max())
        sl2 = (base["w_arm"] < 0.25) & (np.abs(V[:, 1] - yy) < 0.028) & (np.abs(V[:, 0] - xx) < 0.03)
        return float(V[sl2, 2].max()) if np.any(sl2) else B["neck_01"][2] + 0.085

    parts = []

    # 1. Soft rounded central knot (6-segment pillow tube)
    z_k = chest_z(cx, y0) + 0.011
    n_c = 12
    th_c = np.linspace(0.0, 2.0 * math.pi, n_c, endpoint=False)
    k_rings = []
    for u in (-1.0, -0.45, 0.45, 1.0):
        sc = 0.85 if abs(u) > 0.8 else 1.0
        k_rings.append(np.column_stack([
            cx + np.cos(th_c) * 0.0095 * sc,
            np.full(n_c, y0 + u * 0.0085),
            z_k + np.sin(th_c) * 0.0055 * sc,
        ]))
    Vk, fk = build_tube_mesh_from_rings(k_rings, close_top=True, close_bottom=True)
    ok = create_blender_obj("BowKnot", Vk, fk)
    apply_subsurf(ok, 1)
    parts.append(ok)

    # 2. Left/right curved ribbon wings + softly draped tails resting cleanly in front of plastron
    for sx in (-1.0, 1.0):
        w_rings = []
        for iu, u in enumerate(np.linspace(0.0, 1.0, 6)):
            xx = cx + sx * (0.005 + 0.040 * u)
            # Pinch near knot, flare gracefully toward wing end, round off slightly at tip
            hh = 0.005 + 0.012 * math.sin(min(1.0, u * 1.12) * math.pi * 0.68)
            yy_c = y0 - 0.005 * u
            zz_base = max(chest_z(xx, yy_c) + 0.0085, z_k - 0.002 - 0.008 * (u ** 1.3))
            thick = 0.0045 * (1.0 - 0.35 * u)
            w_rings.append(np.array([
                [xx, yy_c - hh, zz_base],
                [xx, yy_c + hh, zz_base],
                [xx, yy_c + hh * 0.92, zz_base + thick],
                [xx, yy_c - hh * 0.92, zz_base + thick],
            ]))
        Vw, fw = build_tube_mesh_from_rings(w_rings, close_top=True, close_bottom=True, flip=(sx < 0))
        ow = create_blender_obj(f"BowWing_{'L' if sx > 0 else 'R'}", Vw, fw)
        apply_subsurf(ow, 1)
        parts.append(ow)

        t_rings = []
        for iu, u in enumerate(np.linspace(0.0, 1.0, 7)):
            yy = y0 - 0.006 - 0.062 * u
            xc = cx + sx * (0.006 + 0.014 * u)
            hw = 0.0055 + 0.0065 * u
            zz = chest_z(xc, yy) + 0.0075
            thick = 0.0032
            t_rings.append(np.array([
                [xc - hw, yy, zz],
                [xc + hw, yy, zz],
                [xc + hw * 0.95, yy, zz + thick],
                [xc - hw * 0.95, yy, zz + thick],
            ]))
        Vt, ft = build_tube_mesh_from_rings(t_rings, close_top=True, close_bottom=True)
        ot = create_blender_obj(f"BowTail_{'L' if sx > 0 else 'R'}", Vt, ft)
        apply_subsurf(ot, 1)
        parts.append(ot)

    # Join all bow parts cleanly
    import bpy
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    bpy.context.view_layer.objects.active = parts[0]
    bpy.ops.object.join()
    return bpy.context.view_layer.objects.active


def build_suit_lapels_and_buttons(base, jacket_obj, v_bottom_y: float, v_width: float, j_hem: float, collar_obj=None):
    """Build true 3D tailored suit collar + bold pointed notched lapels projected strictly along outer jacket normals.

    Projects every collar, lapel, placket, pocket, and button vertex onto OUTER-facing jacket surface vertices
    along their true 3D surface normals (never pure +Z), so lapels wrap boldly over muscular chests and busts
    with a crisp open triangular V-notch, seamless gorge join, and zero chest burial or collar-tip clipping.
    """
    from mathutils.kdtree import KDTree

    Vj_all, tj_all = extract_obj_arrays(jacket_obj)
    Nj_all = _compute_smooth_normals(Vj_all, tj_all)
    B = base["bone_heads"]
    cx, cz_p = B["pelvis"][0], B["pelvis"][2]
    is_f = base["gender"] == "female"
    cxn, czn = B["neck_01"][0], B["neck_01"][2] + 0.006
    ny = B["neck_01"][1]
    shirt_top_y = float(collar_obj["stand_top_y"]) if (collar_obj is not None and "stand_top_y" in collar_obj) else (ny + 0.028)

    # Filter strictly to OUTER-facing jacket surface vertices AND add +8mm upper-body/trapezius envelope so collar NEVER dives under trapezius skin!
    rad_out = np.column_stack([Vj_all[:, 0] - cx, np.zeros(len(Vj_all)), Vj_all[:, 2] - cz_p])
    rad_out /= np.maximum(1e-5, np.linalg.norm(rad_out, axis=1, keepdims=True))
    is_outer = (np.sum(Nj_all * rad_out, axis=1) > 0.05) | (Nj_all[:, 1] > 0.35)
    Vj = Vj_all[is_outer] if np.sum(is_outer) > 500 else Vj_all
    Nj = Nj_all[is_outer] if np.sum(is_outer) > 500 else Nj_all

    # Build shoulder/trapezius support cloud (outer jacket + body trapezius offset +7mm) for collar leaf projection
    Vb_all = base["V_body"]
    Nb_all = _get_body_topo(base)[0]
    trap_m = (base["w_arm"] < 0.35) & (Vb_all[:, 1] > ny - 0.12) & (Vb_all[:, 1] < ny + 0.03)
    Vj_col = np.vstack([Vj, Vb_all[trap_m] + Nb_all[trap_m] * 0.0075])
    Nj_col = np.vstack([Nj, Nb_all[trap_m]])

    kd_j = KDTree(len(Vj))
    for i, p in enumerate(Vj):
        kd_j.insert((float(p[0]), float(p[1]), float(p[2])), i)
    kd_j.balance()

    kd_col = KDTree(len(Vj_col))
    for i, p in enumerate(Vj_col):
        kd_col.insert((float(p[0]), float(p[1]), float(p[2])), i)
    kd_col.balance()

    def project_outer_jacket(x, y, z_guess, push_n=0.0045):
        """Project (x, y) onto the OUTERMOST convex front jacket surface and offset strictly outward along its 3D normal."""
        sl = (np.abs(Vj[:, 1] - y) < 0.014) & (np.abs(Vj[:, 0] - x) < 0.014) & (Vj[:, 2] > cz_p - 0.02)
        if not np.any(sl):
            sl = (np.abs(Vj[:, 1] - y) < 0.026) & (np.abs(Vj[:, 0] - x) < 0.026) & (Vj[:, 2] > cz_p - 0.02)
        if np.any(sl):
            pts = Vj[sl]
            nrms = Nj[sl]
            # Use the top-2 highest-Z outer surface vertices (95th+ percentile) so lapels NEVER sink inside convex pecs/bust!
            order = np.argsort(pts[:, 2])[-min(2, len(pts)):]
            p_s = pts[order].mean(axis=0)
            n_s = nrms[order].mean(axis=0)
            n_len = float(np.linalg.norm(n_s))
            n_s = n_s / n_len if n_len > 1e-5 else np.array([0.0, 0.0, 1.0])
            return np.array([x, y, p_s[2]]) + n_s * push_n
        nbrs = kd_j.find_n((float(x), float(y), float(z_guess)), 5)
        best_i = max((idx for _, idx, _ in nbrs), key=lambda k: Vj[k, 2])
        n_s = Nj[best_i]
        n_len = float(np.linalg.norm(n_s))
        n_s = n_s / n_len if n_len > 1e-5 else np.array([0.0, 0.0, 1.0])
        return Vj[best_i] + n_s * push_n

    def project_surface_3d(pt_guess, push_n=0.0045):
        """Project a collar/shoulder point strictly OUTSIDE both the outer jacket AND trapezius surface along its 3D normal."""
        nbrs = kd_col.find_n((float(pt_guess[0]), float(pt_guess[1]), float(pt_guess[2])), 8)
        pts = np.array([Vj_col[idx] for _, idx, _ in nbrs], dtype=np.float64)
        nrms = np.array([Nj_col[idx] for _, idx, _ in nbrs], dtype=np.float64)
        n_s = nrms.mean(axis=0)
        n_len = float(np.linalg.norm(n_s))
        n_s = n_s / n_len if n_len > 1e-5 else np.array([0.0, 1.0, 0.0])
        proj = pts @ n_s
        p_out = pts[int(np.argmax(proj))]
        d_out = float(np.dot(p_out - pt_guess, n_s))
        return pt_guess + n_s * (d_out + push_n)

    lapel_objs = []

    # 1. JACKET COLLAR + NOTCHED LAPELS as ONE welded closed shell (v10.1).
    # The roll line is one continuous curve: centre back -> around the neck on the collar-stand crest -> across the
    # side of the neck and down onto the chest (the front "strap" of the collar) -> gorge point G_in -> down the
    # jacket's own V edge to the top button (lapel roll). Collar leaf and lapel face lie on the jacket OUTSIDE it.
    # Collar rows follow the roll line; the last collar row is the sewn gorge seam G_in -> G_mid -> G_notch, shared
    # vertex-for-vertex with the first lapel row, which then opens into collar end C_tip and lapel peak L_peak.
    # (Before v10.1 the gorge sat on the neck cylinder ~1 cm ABOVE the neck base and the lapel roll ran from there
    # through the empty jacket opening, so the surface projection grabbed stray jacket vertices: jagged shards and a
    # sharp kink where the collar turned into the lapel.)
    ks = 0.92 if is_f else 1.0
    v_w_cut = v_width + 0.004  # V half-width actually cut into the jacket (see build_top_garment call)

    def x_roll_at(y):
        u = min(1.0, max(0.0, (y - v_bottom_y) / max(0.05, ny - v_bottom_y)))
        return (u ** 0.88) * v_w_cut - 0.003

    # Lapel support: outer jacket + chest skin lifted by the jacket thickness, so points ON the roll line (where the
    # jacket was cut away) still land on a continuous surface.
    chest_m = (base["w_arm"] < 0.35) & (Vb_all[:, 1] > v_bottom_y - 0.04) & (Vb_all[:, 1] < ny + 0.01) & (Vb_all[:, 2] > cz_p)
    lap_sources = ((Vj, Nj), (Vb_all[chest_m] + Nb_all[chest_m] * 0.0088, Nb_all[chest_m]))

    def project_lapel(x, y, push_n):
        """Gaussian-weighted local surface height (no max-z bias on the sloping chest) + push along its normal."""
        best_z, best_n = None, None
        for Vs, Ns in lap_sources:
            for win in (0.012, 0.024):
                sl = (np.abs(Vs[:, 1] - y) < win) & (np.abs(Vs[:, 0] - x) < win) & (Vs[:, 2] > cz_p - 0.02)
                if np.count_nonzero(sl) >= 3:
                    break
            if np.count_nonzero(sl) < 3:
                continue
            P, Nn = Vs[sl], Ns[sl]
            # keep the outermost sheet only (ignore anything > 6 mm behind the front-most point)
            front = P[:, 2] > float(P[:, 2].max()) - 0.006
            P, Nn = P[front], Nn[front]
            d2 = (P[:, 0] - x) ** 2 + (P[:, 1] - y) ** 2
            w = np.exp(-d2 / (2.0 * 0.0045 ** 2)) + 1e-9
            z_s = float(np.sum(w * P[:, 2]) / np.sum(w))
            n_s = (w[:, None] * Nn).sum(axis=0)
            if best_z is None or z_s > best_z:
                best_z, best_n = z_s, n_s
        if best_z is None:
            return project_outer_jacket(x, y, cz_p + 0.11, push_n=push_n)
        n_len = float(np.linalg.norm(best_n))
        best_n = best_n / n_len if n_len > 1e-6 else np.array([0.0, 0.0, 1.0])
        return np.array([x, y, best_z]) + best_n * push_n

    n_c1 = 12   # centre back -> side of neck, around the stand
    n_c2 = 9    # side of neck -> gorge, the collar strap running down onto the chest
    n_col = n_c1 + n_c2
    n_lap_rows = 18
    col_back_w = 0.033 if is_f else 0.037
    col_side_w = 0.038 if is_f else 0.042
    phi_side = 1.40  # angle from centre front where the collar leaves the neck (~80 deg)
    neck_r_lim = 0.054 if is_f else 0.060

    phi1 = np.linspace(math.pi, phi_side, n_c1)
    rn1 = body_polar_radius(base, shirt_top_y - 0.012, math.pi * 0.5 - phi1, cxn, czn, r_max=0.088) + 0.0038
    rn1 = np.minimum(rn1, neck_r_lim + 0.013)
    for _ in range(3):
        rn1[1:-1] = 0.25 * rn1[:-2] + 0.5 * rn1[1:-1] + 0.25 * rn1[2:]
    u1 = (math.pi - phi1) / (math.pi - phi_side)  # 0 at centre back -> 1 at side of neck
    # Collar stand crest ~1.1 cm below the white shirt collar top at the back, dropping a little toward the side
    y_back_crest = shirt_top_y - (0.0105 if is_f else 0.0115)
    y_crest1 = y_back_crest - 0.005 * ks * (u1 ** 1.5)
    r_in1 = rn1 + 0.0074 + 0.0014 * u1      # snug outside the shirt collar leaf
    r_roll1 = r_in1 + 0.0044 + 0.0012 * u1
    lw1 = col_back_w + (col_side_w - col_back_w) * u1

    # Gorge / notch landmarks (distances from the roll line, measured across the chest)
    y_gi = ny - (0.048 if is_f else 0.052)
    gx_in = x_roll_at(y_gi)
    notch_dx, notch_dy = (0.033, 0.009) if is_f else (0.036, 0.010)
    tip_dx, tip_dy = (0.014, 0.022) if is_f else (0.016, 0.024)
    peak_dx, peak_dy = (0.064, 0.007) if is_f else (0.074, 0.008)
    y_btn = v_bottom_y - 0.004

    all_verts = []
    all_ao = []
    all_faces = []
    back_row_ids = None

    def add_pt(pt, ao_val=1.0):
        idx = len(all_verts)
        all_verts.append(pt)
        all_ao.append(float(ao_val))
        return idx

    def hermite(p0, m0, p1, m1, t):
        t2, t3 = t * t, t * t * t
        return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * m1

    for sx in (1.0, -1.0):
        # --- gorge row (exact landmarks shared with the lapel) ---
        G_in = project_lapel(cx + sx * (gx_in + 0.003), y_gi, 0.0074)  # roll crest
        tuck0 = project_lapel(cx + sx * (gx_in - 0.004), y_gi, -0.0018)
        roll1 = project_lapel(cx + sx * (gx_in - 0.001), y_gi, 0.0042)
        xn, yn = cx + sx * (gx_in + notch_dx), y_gi - notch_dy
        G_notch = project_lapel(xn, yn, 0.0060)
        G_notch_bot = project_lapel(xn, yn, -0.0015)
        G_mid = project_lapel(0.5 * (float(G_in[0]) + xn), 0.5 * (y_gi + yn), 0.0068)
        xt, yt = xn + sx * tip_dx, yn + tip_dy
        C_tip = project_lapel(xt, yt, 0.0056)
        C_tip_bot = project_lapel(xt, yt, -0.0015)
        xp, yp = cx + sx * (gx_in + peak_dx), yn + peak_dy
        L_peak = project_lapel(xp, yp, 0.0054)
        L_peak_bot = project_lapel(xp, yp, -0.0015)

        # --- PART A: COLLAR (7 columns: stand_bot, stand_mid, roll_crest, leaf_30, leaf_58/G_notch, edge/C_tip, return) ---
        col_pts = np.zeros((n_col, 7, 3), dtype=np.float64)
        th1 = math.pi * 0.5 - sx * phi1
        for m in range(n_c1):
            ca_m, sa_m = math.cos(th1[m]), math.sin(th1[m])
            yc, ri, rr, lw, uu = float(y_crest1[m]), float(r_in1[m]), float(r_roll1[m]), float(lw1[m]), float(u1[m])
            drop_tot = lw * (0.58 - 0.20 * uu)
            p0 = np.array([cxn + ca_m * (ri - 0.0020), yc - 0.038, czn + sa_m * (ri - 0.0020)])
            p1 = np.array([cxn + ca_m * (ri - 0.0005), yc - 0.014, czn + sa_m * (ri - 0.0005)])
            p2 = np.array([cxn + ca_m * rr, yc + 0.0012, czn + sa_m * rr])
            raw3 = np.array([cxn + ca_m * (rr + lw * 0.30), yc - drop_tot * 0.30, czn + sa_m * (rr + lw * 0.30)])
            raw4 = np.array([cxn + ca_m * (rr + lw * 0.58), yc - drop_tot * 0.58, czn + sa_m * (rr + lw * 0.58)])
            raw5 = np.array([cxn + ca_m * (rr + lw), yc - drop_tot, czn + sa_m * (rr + lw)])
            p3 = project_surface_3d(raw3, push_n=0.0084)
            p4 = project_surface_3d(raw4, push_n=0.0070)
            p5 = project_surface_3d(raw5, push_n=0.0056)
            p3[1] = max(p3[1], 0.68 * yc + 0.32 * p5[1])  # leaf arches down from the crest, never dips behind it
            p6 = project_surface_3d(raw5, push_n=-0.0015)  # return lip tucked into the jacket
            col_pts[m] = [p0, p1, p2, p3, p4, p5, p6]

        # Strap: crest follows a Hermite curve from the side of the neck to G_in, leaving the stand tangentially and
        # arriving along the lapel roll line, so collar and lapel read as one unbroken roll.
        P_s = col_pts[n_c1 - 1, 2].copy()
        T_s = col_pts[n_c1 - 1, 2] - col_pts[n_c1 - 2, 2]
        T_s /= max(1e-6, float(np.linalg.norm(T_s)))
        Q = project_lapel(cx + sx * (x_roll_at(y_gi - 0.02) + 0.003), y_gi - 0.02, 0.0074)
        T_e = Q - G_in
        T_e /= max(1e-6, float(np.linalg.norm(T_e)))
        L_h = float(np.linalg.norm(G_in - P_s))
        off_s = col_pts[n_c1 - 1] - P_s
        off_e = np.array([tuck0, roll1, G_in, G_mid, G_notch, C_tip, C_tip_bot]) - G_in
        push_leaf = (0.0084, 0.0070, 0.0056, -0.0015)
        push_lap = (0.0068, 0.0060, 0.0056, -0.0015)
        for k in range(1, n_c2 + 1):
            t = k / float(n_c2)
            m = n_c1 - 1 + k
            if k == n_c2:
                col_pts[m] = [tuck0, roll1, G_in, G_mid, G_notch, C_tip, C_tip_bot]
                break
            c = hermite(P_s, T_s * L_h, G_in, T_e * L_h, t)
            w = float(smoothstep(0.0, 1.0, t))
            off = (1.0 - w) * off_s + w * off_e
            row = c[None, :] + off
            row[2] = c
            for j, ci in enumerate((3, 4, 5, 6)):
                a = project_surface_3d(row[ci], push_n=push_leaf[j])
                b = project_lapel(float(row[ci][0]), float(row[ci][1]), push_lap[j])
                row[ci] = (1.0 - w) * a + w * b
            col_pts[m] = row

        # Smooth interior collar rows (leaf columns only) so the outer edge runs clean; gorge row stays exact
        for _ in range(2):
            for ci in (3, 4, 5, 6):
                col_pts[1:-1, ci, :] = 0.25 * col_pts[:-2, ci, :] + 0.50 * col_pts[1:-1, ci, :] + 0.25 * col_pts[2:, ci, :]

        # Collar vertices + AO (centre-back row m=0 shared between left & right)
        col_idx = np.zeros((n_col, 7), dtype=np.int32)
        for m in range(n_col):
            if m == 0 and back_row_ids is not None:
                col_idx[0] = back_row_ids
                continue
            is_g = (m == n_col - 1)
            for ci in range(7):
                if ci == 6:
                    ao = 0.0
                elif ci == 0:
                    ao = 0.45
                elif is_g and ci in (2, 3, 4):
                    ao = 0.22
                else:
                    ao = 1.0
                col_idx[m, ci] = add_pt(col_pts[m, ci], ao)
        if back_row_ids is None:
            back_row_ids = col_idx[0].copy()

        for m in range(n_col - 1):
            for ci in range(6):
                a = int(col_idx[m, ci])
                b = int(col_idx[m + 1, ci])
                c = int(col_idx[m, ci + 1])
                d = int(col_idx[m + 1, ci + 1])
                if sx > 0:
                    all_faces.append((a, b, d, c))
                else:
                    all_faces.append((a, c, d, b))

        # Capped lower lip of the collar end (G_notch -> C_tip) facing down into the notch
        gn_bot_id = add_pt(G_notch_bot, 0.0)
        gn_top_id = int(col_idx[-1, 4])
        ct_top_id = int(col_idx[-1, 5])
        ct_bot_id = int(col_idx[-1, 6])
        if sx > 0:
            all_faces.append((gn_top_id, gn_bot_id, ct_bot_id, ct_top_id))
        else:
            all_faces.append((gn_top_id, ct_top_id, ct_bot_id, gn_bot_id))

        # --- PART B: LAPEL (row 0 = gorge seam, welded to the collar; inner edge follows the jacket V edge) ---
        lap_pts = np.zeros((n_lap_rows, 7, 3), dtype=np.float64)
        lap_pts[0] = [tuck0, roll1, G_in, G_mid, G_notch, L_peak, L_peak_bot]
        x_btn_out = cx + sx * 0.010
        for ir in range(1, n_lap_rows):
            u = ir / float(n_lap_rows - 1)  # 0 at gorge -> 1 at top button
            t = 1.0 - u
            yy_in = y_gi * (1.0 - u) + y_btn * u
            xx_in = cx + sx * x_roll_at(yy_in)
            yy_out = float(yp) * (1.0 - u) + y_btn * u
            xx_out = float(xp) * (1.0 - u) + x_btn_out * u + sx * 0.0022 * math.sin(u * math.pi)
            loft = 0.45 + 0.55 * (t ** 0.65)
            p_in_tuck = project_lapel(xx_in - sx * 0.004, yy_in, -0.0018)
            p_in_roll = project_lapel(xx_in - sx * 0.001, yy_in, 0.0042 * loft)
            p_crest = project_lapel(xx_in + sx * 0.003 * t, yy_in, 0.0074 * loft)
            p_mid1 = project_lapel(0.68 * xx_in + 0.32 * xx_out, 0.68 * yy_in + 0.32 * yy_out, 0.0066 * loft)
            p_mid2 = project_lapel(0.32 * xx_in + 0.68 * xx_out, 0.32 * yy_in + 0.68 * yy_out, 0.0058 * loft)
            p_edge = project_lapel(xx_out, yy_out, 0.0050 * loft)
            p_ret = project_lapel(xx_out, yy_out, -0.0015)
            lap_pts[ir] = [p_in_tuck, p_in_roll, p_crest, p_mid1, p_mid2, p_edge, p_ret]

        for _ in range(2):
            lap_pts[1:-1, :, 2] = 0.22 * lap_pts[:-2, :, 2] + 0.56 * lap_pts[1:-1, :, 2] + 0.22 * lap_pts[2:, :, 2]

        lap_idx = np.zeros((n_lap_rows, 7), dtype=np.int32)
        for ci in range(5):
            lap_idx[0, ci] = col_idx[-1, ci]  # tuck, roll, G_in, G_mid, G_notch welded to the collar
        lap_idx[0, 5] = add_pt(lap_pts[0, 5], 1.0)
        lap_idx[0, 6] = add_pt(lap_pts[0, 6], 0.0)
        for ir in range(1, n_lap_rows):
            for ci in range(7):
                ao = 0.0 if ci == 6 else (0.45 if ci == 0 else 1.0)
                lap_idx[ir, ci] = add_pt(lap_pts[ir, ci], ao)

        for ir in range(n_lap_rows - 1):
            for ci in range(6):
                a = int(lap_idx[ir, ci])
                b = int(lap_idx[ir + 1, ci])
                c = int(lap_idx[ir, ci + 1])
                d = int(lap_idx[ir + 1, ci + 1])
                if sx > 0:
                    all_faces.append((a, b, d, c))
                else:
                    all_faces.append((a, c, d, b))

        # Capped upper lip of the lapel (G_notch -> L_peak) facing up-outward into the notch
        lp_top_id = int(lap_idx[0, 5])
        lp_bot_id = int(lap_idx[0, 6])
        if sx > 0:
            all_faces.append((gn_top_id, lp_top_id, lp_bot_id, gn_bot_id))
        else:
            all_faces.append((gn_top_id, gn_bot_id, lp_bot_id, lp_top_id))

    unified_obj = create_blender_obj("SuitCollarAndLapels", gltf_to_bl(np.array(all_verts)), all_faces)
    ao_attr = unified_obj.data.attributes.new(name="edge_ao", type="FLOAT", domain="POINT")
    ao_attr.data.foreach_set("value", np.array(all_ao, dtype=np.float32))
    # rolled lapel / collar edges like a pressed wool edge instead of a 90-degree cut (v10.3)
    round_hard_edges(unified_obj, 0.0013, angle_deg=50.0)
    lapel_objs.append(unified_obj)

    # 3. Front overlap edge (v10.3): the buttonhole front laps over the button front, so a jacket closes with one
    #    raised, rolled front edge running from the lapel break down to the hem and swinging out into the cutaway
    #    (men: wearer's left over right; women: right over left). Cross-section from the edge inward: the edge
    #    sits on the under-front, rises over ~2.5 mm to the full thickness and fades back into the jacket.
    so = -1.0 if is_f else 1.0  # +1: the overlapping front is the +X (wearer's left) half
    fr_rows = 26
    fr_ys = np.linspace(v_bottom_y - 0.004, j_hem + 0.003, fr_rows)
    front_v = Vj[Vj[:, 2] > cz_p]
    edge_x = np.zeros(fr_rows)
    for ir, yy in enumerate(fr_ys):
        row = front_v[np.abs(front_v[:, 1] - yy) < 0.006]
        side = row[(row[:, 0] - cx) * so > -0.02] if len(row) else row
        # the jacket's own opening on the overlapping side (V above the break, cutaway near the hem)
        open_hw = float(np.min((side[:, 0] - cx) * so)) if len(side) else 0.0
        edge_x[ir] = cx + so * (open_hw - 0.0015 if open_hw > 0.004 else -0.010)
    for _ in range(3):
        edge_x[1:-1] = 0.25 * edge_x[:-2] + 0.5 * edge_x[1:-1] + 0.25 * edge_x[2:]
    fr_d = np.array([0.0, 0.0022, 0.0060, 0.0140, 0.0260, 0.0400])
    fr_h = np.array([0.0006, 0.0024, 0.0030, 0.0027, 0.0015, 0.0003])
    fr_grid = np.zeros((fr_rows, len(fr_d), 3), dtype=np.float64)
    for ir, yy in enumerate(fr_ys):
        # blend in under the lapel at the top
        top_fade = smoothstep(0.0, 0.025, v_bottom_y - 0.004 - yy)
        for ic, dd in enumerate(fr_d):
            fr_grid[ir, ic] = project_outer_jacket(edge_x[ir] + so * dd, yy, cz_p + 0.11, push_n=fr_h[ic] * (0.35 + 0.65 * top_fade))
    for _ in range(2):
        fr_grid[1:-1, :, :] = 0.25 * fr_grid[:-2, :, :] + 0.5 * fr_grid[1:-1, :, :] + 0.25 * fr_grid[2:, :, :]
    nc = len(fr_d)
    f_fr = []
    for ir in range(fr_rows - 1):
        for ic in range(nc - 1):
            a = ir * nc + ic
            q = (a, a + 1, a + 1 + nc, a + nc)
            f_fr.append(q if so < 0 else q[::-1])
    fr_obj = create_blender_obj("FrontOverlapEdge", gltf_to_bl(fr_grid.reshape(-1, 3)), f_fr)
    apply_solidify(fr_obj, 0.0016, offset=-0.25, thickness_clamp=0.5)
    lapel_objs.append(fr_obj)

    # 4. Left chest welt pocket (wearer's left = +X)
    cw_x0, cw_x1 = (cx + 0.056, cx + 0.110) if is_f else (cx + 0.064, cx + 0.130)
    cw_y = v_bottom_y + (0.052 if is_f else 0.068)
    cw_h = 0.013
    cw_rows, cw_cols = 3, 7
    cw_grid = np.zeros((cw_rows, cw_cols, 3), dtype=np.float64)
    for ic, u in enumerate(np.linspace(0.0, 1.0, cw_cols)):
        xx = cw_x0 + (cw_x1 - cw_x0) * u
        y_tilt = cw_y + 0.010 * u
        for ir, v in enumerate(np.linspace(-0.5, 0.5, cw_rows)):
            cw_grid[ir, ic] = project_outer_jacket(xx, y_tilt + v * cw_h, cz_p + 0.11, push_n=0.0040)
    for _ in range(3):
        cw_grid[:, 1:-1, :] = 0.25 * cw_grid[:, :-2, :] + 0.5 * cw_grid[:, 1:-1, :] + 0.25 * cw_grid[:, 2:, :]
    f_cw = [(ir * cw_cols + ic, ir * cw_cols + ic + 1, (ir + 1) * cw_cols + ic + 1, (ir + 1) * cw_cols + ic)
            for ir in range(cw_rows - 1) for ic in range(cw_cols - 1)]
    cw_obj = create_blender_obj("ChestWeltPocket", gltf_to_bl(cw_grid.reshape(-1, 3)), f_cw)
    apply_solidify(cw_obj, 0.0024, offset=-0.25, thickness_clamp=0.5)
    lapel_objs.append(cw_obj)

    # 5. Left & right tailored hip flap pockets curving cleanly over the jacket front/side
    hp_y = B["pelvis"][1] + (0.006 if is_f else 0.008)
    hp_h = 0.020 if is_f else 0.022
    hp_x0 = 0.054 if is_f else 0.062
    hp_x1 = 0.132 if is_f else 0.152
    hp_rows, hp_cols = 4, 9
    for sx in (-1.0, 1.0):
        hp_grid = np.zeros((hp_rows, hp_cols, 3), dtype=np.float64)
        # flap section (v10.3): sewn flat along the top, full thickness over the body, rolled lower edge standing
        # ~3 mm off the jacket (casts the shadow line under the flap); lower corners rounded off
        hp_push = np.array([0.0030, 0.0040, 0.0036, 0.0012])
        for ic, u in enumerate(np.linspace(0.0, 1.0, hp_cols)):
            for ir, v in enumerate(np.linspace(-0.5, 0.5, hp_rows)):
                corner = (1.0 - (v + 0.5)) ** 2 * (np.exp(-((u - 0.0) / 0.10) ** 2) + np.exp(-((u - 1.0) / 0.10) ** 2))
                uu = u + 0.030 * corner * (1.0 if u < 0.5 else -1.0)
                xx = cx + sx * (hp_x0 + (hp_x1 - hp_x0) * uu)
                hp_grid[ir, ic] = project_outer_jacket(xx, hp_y + v * hp_h + 0.004 * corner, cz_p + 0.10, push_n=float(hp_push[ir]))
        f_hp = []
        for ir in range(hp_rows - 1):
            for ic in range(hp_cols - 1):
                a = ir * hp_cols + ic
                if sx > 0:
                    f_hp.append((a, a + 1, a + 1 + hp_cols, a + hp_cols))
                else:
                    f_hp.append((a, a + hp_cols, a + 1 + hp_cols, a + 1))
        hp_obj = create_blender_obj(f"HipPocket_{'L' if sx > 0 else 'R'}", gltf_to_bl(hp_grid.reshape(-1, 3)), f_hp)
        apply_solidify(hp_obj, 0.0024, offset=-0.25, thickness_clamp=0.5)
        lapel_objs.append(hp_obj)

    # 6. Centre back vent (v10.3): the right back panel laps over the left; a rolled edge runs up from the hem and
    #    turns diagonally into the centre back seam at the top of the vent (like the reference's inverted V).
    sv = -1.0
    bv_rows = 16
    bv_top = j_hem + (0.130 if is_f else 0.150)
    bv_ys = np.linspace(j_hem + 0.003, bv_top, bv_rows)
    bv_d = np.array([0.0, 0.0022, 0.0060, 0.0140, 0.0240])
    bv_h = np.array([0.0005, 0.0022, 0.0026, 0.0018, 0.0003])
    bv_grid = np.zeros((bv_rows, len(bv_d), 3), dtype=np.float64)
    for ir, yy in enumerate(bv_ys):
        tt = smoothstep(bv_top - 0.030, bv_top, yy)
        ex = cx + 0.004 * (-sv) + sv * (-0.020) * tt
        for ic, dd in enumerate(bv_d):
            xx = ex + sv * dd
            sl = (np.abs(Vj[:, 1] - yy) < 0.012) & (np.abs(Vj[:, 0] - xx) < 0.012) & (Vj[:, 2] < cz_p)
            zb = float(np.percentile(Vj[sl, 2], 6)) if np.any(sl) else (cz_p - 0.11)
            bv_grid[ir, ic] = [xx, yy, zb - bv_h[ic] * (1.0 - 0.8 * tt)]
    for _ in range(2):
        bv_grid[1:-1, :, 2] = 0.25 * bv_grid[:-2, :, 2] + 0.5 * bv_grid[1:-1, :, 2] + 0.25 * bv_grid[2:, :, 2]
    nb_c = len(bv_d)
    f_bv = []
    for ir in range(bv_rows - 1):
        for ic in range(nb_c - 1):
            a = ir * nb_c + ic
            q = (a, a + nb_c, a + nb_c + 1, a + 1)
            f_bv.append(q if sv < 0 else q[::-1])
    bv_obj = create_blender_obj("BackVentOverlap", gltf_to_bl(bv_grid.reshape(-1, 3)), f_bv)
    apply_solidify(bv_obj, 0.0016, offset=-0.25, thickness_clamp=0.5)
    lapel_objs.append(bv_obj)

    # 7. 3 rimmed front buttons + 2 small cuff buttons per sleeve wrist
    btn_objs = []
    b_top = v_bottom_y - 0.018
    b_bot = max(j_hem + 0.056, b_top - (0.128 if is_f else 0.148))
    btn_ys = [b_top, 0.5 * (b_top + b_bot), b_bot]
    br = 0.0078 if is_f else 0.0086
    n_b = 16
    th_b = np.linspace(0.0, 2.0 * math.pi, n_b, endpoint=False)
    for k, by in enumerate(btn_ys):
        sl = (np.abs(Vj[:, 1] - by) < 0.020) & (np.abs(Vj[:, 0] - cx) < 0.024) & (Vj[:, 2] > cz_p)
        bz = float(Vj[sl, 2].max()) + 0.0024 if np.any(sl) else cz_p + 0.11
        r0 = np.column_stack([cx + np.cos(th_b) * br, by + np.sin(th_b) * br, np.full(n_b, bz - 0.0010)])
        r1 = np.column_stack([cx + np.cos(th_b) * br, by + np.sin(th_b) * br, np.full(n_b, bz + 0.0022)])
        r2 = np.column_stack([cx + np.cos(th_b) * (br * 0.78), by + np.sin(th_b) * (br * 0.78), np.full(n_b, bz + 0.0028)])
        r3 = np.column_stack([cx + np.cos(th_b) * (br * 0.62), by + np.sin(th_b) * (br * 0.62), np.full(n_b, bz + 0.0018)])
        V_b, f_b = build_tube_mesh_from_rings([r0, r1, r2, r3], close_top=True, close_bottom=True)
        btn_objs.append(create_blender_obj(f"Button_{k}", V_b, f_b))

    # 2 small cuff buttons on the outer-back wrist of each sleeve
    cuff_btn_objs = []
    cbr = 0.0046
    for s in ("l", "r"):
        el = np.array(B[f"lowerarm_{s}"])
        ha = np.array(B[f"hand_{s}"])
        bc = ha - el
        L2 = max(1e-5, float(np.linalg.norm(bc)))
        t2 = bc / L2
        sx = 1.0 if s == "l" else -1.0
        # Outer-back normal direction on the sleeve wrist
        out_dir = np.array([sx * 0.45, 0.0, -0.89], dtype=np.float64)
        out_dir = out_dir - t2 * np.dot(out_dir, t2)
        out_dir /= max(1e-6, float(np.linalg.norm(out_dir)))
        u_ax = np.cross(out_dir, t2)
        u_ax /= max(1e-6, float(np.linalg.norm(u_ax)))
        v_ax = np.cross(out_dir, u_ax)
        for bi, frac in enumerate((0.68, 0.74)):
            ctr = el + bc * frac
            # Find outermost sleeve vertex along out_dir near ctr
            d_all = Vj - ctr
            near = (np.abs(np.dot(d_all, t2)) < 0.022) & (np.linalg.norm(d_all, axis=1) < 0.075)
            if np.any(near):
                proj = np.dot(d_all[near], out_dir)
                r_surf = float(np.percentile(proj, 95)) + 0.0010
            else:
                r_surf = 0.042
            b_ctr = ctr + out_dir * r_surf
            ring_0 = b_ctr[None, :] + (np.cos(th_b) * cbr)[:, None] * u_ax[None, :] + (np.sin(th_b) * cbr)[:, None] * v_ax[None, :] - 0.0008 * out_dir[None, :]
            ring_1 = ring_0 + 0.0024 * out_dir[None, :]
            V_cb_btn, f_cb_btn = build_tube_mesh_from_rings([ring_0, ring_1], close_top=True, close_bottom=True)
            cuff_btn_objs.append(create_blender_obj(f"CuffBtn_{s}_{bi}", V_cb_btn, f_cb_btn))

    return lapel_objs, btn_objs, cuff_btn_objs


def build_vest_v_trim(base, vest_obj, v_bottom_y: float, v_width: float):
    """Build a single continuous smooth knitted V-neck trim band hugging the actual uniform vest opening."""
    Vj, _ = extract_obj_arrays(vest_obj)
    B = base["bone_heads"]
    cx = B["pelvis"][0]
    neck_y = B["neck_01"][1] - 0.012
    neck_z = B["neck_01"][2]

    def sample_vest_edge(x_guess, y, sgn):
        sl = (np.abs(Vj[:, 1] - y) < 0.018) & (Vj[:, 2] > neck_z + 0.01) & ((Vj[:, 0] - cx) * sgn >= 0.0)
        if np.any(sl):
            pts = Vj[sl]
            # Find the actual inner V-edge X of the vest at height y so the trim never floats inside the V!
            xs = (pts[:, 0] - cx) * sgn
            near = pts[np.abs(xs - abs(x_guess - cx)) < 0.032]
            if len(near):
                xs_n = (near[:, 0] - cx) * sgn
                x_edge = cx + sgn * float(np.percentile(xs_n, 15))
                z_edge = float(np.percentile(near[:, 2], 88))
                return x_edge, z_edge
            return x_guess, float(np.percentile(pts[:, 2], 88))
        return x_guess, neck_z + 0.09

    n_u = 33
    us = np.linspace(-1.0, 1.0, n_u)
    cols = 4
    grid = np.zeros((n_u, cols, 3), dtype=np.float64)
    for i, s_param in enumerate(us):
        au = abs(s_param)
        sgn = -1.0 if s_param < 0 else (1.0 if s_param > 0 else 0.0)
        yy = v_bottom_y + (neck_y - v_bottom_y) * au
        hw = (au ** 0.88) * v_width
        band_w = 0.013
        if au < 0.08:
            x_in = cx + sgn * hw
            _, z_in = sample_vest_edge(x_in, yy, sgn if sgn != 0 else 1.0)
            x_out = x_in + sgn * band_w * (au / 0.08)
            y_in = yy
            y_out = yy - band_w * (1.0 - au / 0.08)
            z_out = z_in
        else:
            x_edge, z_in = sample_vest_edge(cx + sgn * hw, yy, sgn)
            x_in = x_edge - sgn * 0.002
            x_out = x_edge + sgn * band_w
            y_in = yy
            y_out = yy
            _, z_out = sample_vest_edge(x_out, yy, sgn)
        grid[i, 0] = [x_in, y_in, z_in - 0.0010]
        grid[i, 1] = [x_in, y_in, z_in + 0.0032]
        grid[i, 2] = [0.5 * (x_in + x_out), 0.5 * (y_in + y_out), 0.5 * (z_in + z_out) + 0.0036]
        grid[i, 3] = [x_out, y_out, z_out + 0.0012]

    for _ in range(3):
        grid[1:-1, :, :] = 0.25 * grid[:-2, :, :] + 0.5 * grid[1:-1, :, :] + 0.25 * grid[2:, :, :]

    V_gl = grid.reshape(-1, 3)
    faces = []
    for ir in range(n_u - 1):
        for ic in range(cols - 1):
            a = ir * cols + ic
            faces.append((a, a + 1, a + 1 + cols, a + cols))
    obj = create_blender_obj("VestVTrim", gltf_to_bl(V_gl), faces)
    apply_solidify(obj, 0.0024)
    apply_subsurf(obj, 1)
    return [obj]


def build_vest_hem_band(base, vest_obj, vest_hem: float, band_h: float = 0.024):
    """Build a subtle knitted ribbed hem band hugging the lower waist rim of the uniform sweater vest."""
    Vj, _ = extract_obj_arrays(vest_obj)
    B = base["bone_heads"]
    cx, cz = B["pelvis"][0], B["pelvis"][2]
    n_a = 56
    th = np.linspace(0.0, 2.0 * math.pi, n_a, endpoint=False)
    sl = np.abs(Vj[:, 1] - (vest_hem + 0.012)) < 0.022
    if not np.any(sl):
        return None
    dx, dz = Vj[sl, 0] - cx, Vj[sl, 2] - cz
    rr, aa = np.hypot(dx, dz), np.arctan2(dz, dx)
    r_ring = np.array([
        float(rr[np.abs((aa - t + math.pi) % (2.0 * math.pi) - math.pi) < 0.16].max(initial=0.14))
        for t in th
    ])
    for _ in range(3):
        r_ring = 0.25 * np.roll(r_ring, 1) + 0.5 * r_ring + 0.25 * np.roll(r_ring, -1)
    y0, y1 = vest_hem - 0.002, vest_hem + band_h
    rings = [
        np.column_stack([cx + np.cos(th) * (r_ring - 0.0010), np.full(n_a, y0), cz + np.sin(th) * (r_ring - 0.0010)]),
        np.column_stack([cx + np.cos(th) * (r_ring + 0.0018), np.full(n_a, y0 + 0.003), cz + np.sin(th) * (r_ring + 0.0018)]),
        np.column_stack([cx + np.cos(th) * (r_ring + 0.0020), np.full(n_a, y1 - 0.003), cz + np.sin(th) * (r_ring + 0.0020)]),
        np.column_stack([cx + np.cos(th) * (r_ring - 0.0005), np.full(n_a, y1), cz + np.sin(th) * (r_ring - 0.0005)]),
    ]
    V_b, f_b = build_tube_mesh_from_rings(rings, close_top=False, close_bottom=False)
    obj = create_blender_obj("VestHemBand", V_b, f_b)
    apply_solidify(obj, 0.0018, offset=-0.25, thickness_clamp=0.5)
    return obj


def build_pleated_skirt(base, y_top: float, y_hem: float, n_pleats: int = 16, flare: float = 0.030, extra_clearance_gl=None, extra_min_clear: float = 0.0030):
    """Build sleek, crisp Magic-Poser-style Z-folded knife-pleated skirt hugging the true waist & hips.

    Uses convex_bridge=False so the waistband conforms tightly to the true anatomical waist/hips with zero
    floating gap, then opens cleanly into 16 crisp Z-folded knife pleats (~1.25 cm fold depth, 3.0 cm flare).
    """
    n_y = 24
    n_grid_a = 64
    ys, R_body_grid, cx, cz = polar_torso_grid(base, y_hem, y_top, n_y=n_y, n_a=n_grid_a, smooth_rings=4, convex_bridge=False)
    hip_y = 0.5 * (base["bone_heads"]["thigh_l"][1] + base["bone_heads"]["thigh_r"][1])
    # Hang smoothly off the fullest hip/glute silhouette (never cave in below hip peak)
    for iy in range(n_y - 2, -1, -1):
        if ys[iy] < hip_y + 0.010:
            R_body_grid[iy] = np.maximum(R_body_grid[iy], R_body_grid[iy + 1])

    # Build smooth radial envelope of safety shorts so inner pleat valleys never clip them
    R_safe_grid = np.zeros_like(R_body_grid)
    if extra_clearance_gl is not None and len(extra_clearance_gl) > 0:
        dxs = extra_clearance_gl[:, 0] - cx
        dzs = extra_clearance_gl[:, 2] - cz
        rs = np.hypot(dxs, dzs)
        ays = extra_clearance_gl[:, 1]
        aa = (np.floor(((np.arctan2(dzs, dxs) / (2.0 * math.pi)) % 1.0) * n_grid_a)).astype(np.int32) % n_grid_a
        dy = (y_top - y_hem) / max(1, n_y - 1)
        slab = max(dy * 1.1, 0.018)
        for iy, yy in enumerate(ys):
            sl = np.abs(ays - yy) <= slab
            if np.any(sl):
                np.maximum.at(R_safe_grid[iy], aa[sl], rs[sl])
        for _ in range(3):
            R_safe_grid = 0.25 * np.roll(R_safe_grid, 1, axis=1) + 0.5 * R_safe_grid + 0.25 * np.roll(R_safe_grid, -1, axis=1)
        for iy in range(n_y - 2, -1, -1):
            if ys[iy] < hip_y + 0.010:
                R_safe_grid[iy] = np.maximum(R_safe_grid[iy], R_safe_grid[iy + 1])

    th_grid = np.linspace(0.0, 2.0 * math.pi, n_grid_a, endpoint=False)
    th_grid_ext = np.concatenate([th_grid - 2.0 * math.pi, th_grid, th_grid + 2.0 * math.pi])

    # 6 stations per Z-folded knife pleat (sleek ~1.25 cm fold depth sitting close & tailored!)
    u_unif = np.array([0.0 / 6.0, 1.0 / 6.0, 2.0 / 6.0, 3.0 / 6.0, 4.0 / 6.0, 5.0 / 6.0], dtype=np.float64)
    u_fold = np.array([0.02, 0.14, 0.56, 1.03, 0.88, 0.76], dtype=np.float64)
    dr_fold = np.array([-0.0018, 0.0085, 0.0104, 0.0094, 0.0020, -0.0024], dtype=np.float64)
    ridge_base = np.array([0.12, 0.96, 1.00, 1.00, 0.28, 0.00], dtype=np.float64)

    dth = 2.0 * math.pi / n_pleats
    th_offset = math.pi * 0.5 - 0.56 * dth
    n_a = n_pleats * 6
    pleat_idx = np.repeat(np.arange(n_pleats, dtype=np.float64), 6)
    st_idx = np.tile(np.arange(6, dtype=np.int32), n_pleats)

    rings = []
    ridge_rows = []
    for iy, yy in enumerate(ys):
        s = float(np.clip((y_top - yy) / max(1e-4, y_top - y_hem), 0.0, 1.0))
        # stitched down flat over the hip, opening below it (tiny Z-folds thinner than the cloth self-intersected
        # into shards at the waist, v10.3)
        depth_p = float(smoothstep(0.04, 0.46, s))
        u_local = u_unif[st_idx] + (u_fold[st_idx] - u_unif[st_idx]) * depth_p
        th = th_offset + (pleat_idx + u_local) * dth
        th_mod = np.mod(th, 2.0 * math.pi)

        r_body_ext = np.concatenate([R_body_grid[iy], R_body_grid[iy], R_body_grid[iy]])
        r_b = np.interp(th_mod, th_grid_ext, r_body_ext)
        base_off = 0.0055 + 0.0055 * float(smoothstep(0.0, 0.24, s))
        r_base = r_b + base_off
        if extra_clearance_gl is not None and len(extra_clearance_gl) > 0:
            r_safe_ext = np.concatenate([R_safe_grid[iy], R_safe_grid[iy], R_safe_grid[iy]])
            r_s = np.interp(th_mod, th_grid_ext, r_safe_ext)
            r_base = np.maximum(r_base, np.where(r_s > 0.02, r_s + extra_min_clear + 0.0038, 0.0))

        r_wave = 0.0018 * (s ** 1.35) * (0.62 * np.cos(2.0 * th - 0.35) + 0.38 * np.sin(3.0 * th + 0.7))
        y_wave = 0.0008 * (s ** 1.6) * np.sin(4.0 * th + 0.45)

        r = r_base + flare * (s ** 1.28) + dr_fold[st_idx] * depth_p + r_wave
        ring = np.column_stack([cx + np.cos(th) * r, np.full(n_a, yy) + y_wave, cz + np.sin(th) * r])
        rings.append(ring)
        ridge_rows.append(1.0 - (1.0 - ridge_base[st_idx]) * depth_p)

    V_bl, faces = build_tube_mesh_from_rings(rings, close_top=False, close_bottom=False)
    skirt_obj = create_blender_obj("PleatedSkirt", V_bl, faces)
    ridge_all = np.concatenate(ridge_rows).astype(np.float32)
    attr = skirt_obj.data.attributes.new(name="ridge_mask", type="FLOAT", domain="POINT")
    attr.data.foreach_set("value", ridge_all)
    apply_solidify(skirt_obj, 0.0022, offset=-0.20, thickness_clamp=0.5, round_rim=0.0)
    return skirt_obj


def build_shoes_for_side(base, side: str, style: str, sole_h: float):
    """Build sleek, bespoke-proportioned 3D dress Oxford / penny loafer / minimalist sneaker for both male & female.

    Features a refined 64-station asymmetric cobbler's last (sculpted arch waist, elongated almond toe, natural toe-spring),
    crisp two-level dress heel block with sharp vertical heel breast & hollowed arch waist, projecting leather welt lip,
    low-profile sleek vamp dome, contoured Achilles heel counter, and bespoke details (cap-toe seam, closed Balmoral
    facings + 5 fine bar laces on Oxford; penny saddle strap + moccasin apron seam on loafer; eyestay + flat laces on sneaker).
    """
    import bpy
    from mathutils.kdtree import KDTree

    V = base["V_body"]
    B = base["bone_heads"]
    is_f = base["gender"] == "female"
    an = np.array(B[f"foot_{side}"])
    leg_mask = (base["w_leg_l"] > 0.45) if side == "l" else (base["w_leg_r"] > 0.45)
    foot_pts = V[leg_mask & (V[:, 1] < an[1] + 0.018)]
    x_min, x_max = float(foot_pts[:, 0].min()), float(foot_pts[:, 0].max())
    z_min, z_max = float(foot_pts[:, 2].min()), float(foot_pts[:, 2].max())
    an_x, an_y, an_z = float(an[0]), float(an[1]), float(an[2])
    lat_sign = 1.0 if side == "l" else -1.0
    is_dress = style in ("oxford", "loafer")

    # Measure foot in its TRUE 2D longitudinal axis (removing ~10 deg toe-out diagonal bloat so overhead shoe is sleek & slim!)
    z_span = max(0.15, z_max - z_min)
    heel_pts = foot_pts[foot_pts[:, 2] < z_min + 0.28 * z_span]
    ball_pts = foot_pts[(foot_pts[:, 2] > z_min + 0.58 * z_span) & (foot_pts[:, 2] < z_min + 0.84 * z_span)]
    heel_xz = np.array([float(heel_pts[:, 0].mean()), float(heel_pts[:, 2].mean())]) if len(heel_pts) else np.array([an_x, z_min + 0.04])
    ball_xz = np.array([float(ball_pts[:, 0].mean()), float(ball_pts[:, 2].mean())]) if len(ball_pts) else np.array([0.5 * (x_min + x_max), z_max - 0.06])
    fwd_2d = ball_xz - heel_xz
    fwd_len = float(np.linalg.norm(fwd_2d))
    fwd_2d = fwd_2d / fwd_len if fwd_len > 1e-4 else np.array([0.0, 1.0])
    # lat_2d points strictly LATERAL (+pinky side) for both left and right feet!
    lat_2d = np.array([fwd_2d[1], -fwd_2d[0]], dtype=np.float64)
    if lat_2d[0] * lat_sign < 0.0:
        lat_2d = -lat_2d

    # Project foot points into true local (longitudinal, lateral) frame -> EXACT perpendicular foot width (35% slimmer overhead!)
    rel_xz = foot_pts[:, [0, 2]] - heel_xz[None, :]
    s_long_f = rel_xz @ fwd_2d
    s_lat_f = rel_xz @ lat_2d
    l_min = float(np.percentile(s_long_f, 1.0))
    l_max = float(np.percentile(s_long_f, 99.5))
    lat_lo = float(np.percentile(s_lat_f, 3.0))
    lat_hi = float(np.percentile(s_lat_f, 97.0))
    lat_mid = 0.5 * (lat_lo + lat_hi)
    hw_raw = 0.5 * (lat_hi - lat_lo)
    # Sleek, authentic cobbler's last width (male dress ~9.4 cm, female dress ~8.2 cm — never wide clown paddles!)
    if is_dress:
        hw_base = min(hw_raw + (0.0005 if is_f else 0.0012), 0.0415 if is_f else 0.0475)
    else:
        hw_base = min(hw_raw + (0.0020 if is_f else 0.0026), 0.0445 if is_f else 0.0505)

    # Measure ankle cross-section for a graceful, sculpted U-shaped collar opening
    ank_pts = V[leg_mask & (np.abs(V[:, 1] - an_y) < 0.020) & (np.abs(V[:, 2] - an_z) < 0.060)]
    if len(ank_pts) > 10:
        ank_rel = ank_pts[:, [0, 2]] - heel_xz[None, :]
        a_long = ank_rel @ fwd_2d
        a_lat = ank_rel @ lat_2d
        rl_ank = 0.5 * float(a_long.max() - a_long.min())
        rw_ank = 0.5 * float(a_lat.max() - a_lat.min())
        cl_ank = 0.5 * float(a_long.min() + a_long.max())
        cw_ank = 0.5 * float(a_lat.min() + a_lat.max())
    else:
        rl_ank, rw_ank, cl_ank, cw_ank = 0.042, 0.034, float((np.array([an_x, an_z]) - heel_xz) @ fwd_2d), lat_mid

    def local_to_xz(sl, sw):
        sl_a = np.asarray(sl, dtype=np.float64)
        sw_a = np.asarray(sw, dtype=np.float64)
        return (
            heel_xz[0] + sl_a * fwd_2d[0] + sw_a * lat_2d[0],
            heel_xz[1] + sl_a * fwd_2d[1] + sw_a * lat_2d[1],
        )

    # Refined length in foot-aligned longitudinal axis (graceful almond toe, NOT oversized!)
    l_back = l_min - 0.003
    if style == "oxford":
        l_front = l_max + (0.017 if is_f else 0.020)
    elif style == "loafer":
        l_front = l_max + (0.010 if is_f else 0.012)
    else:
        l_front = l_max + (0.009 if is_f else 0.011)
    flen = l_front - l_back
    l_mid = 0.5 * (l_back + l_front)
    hl = 0.5 * flen

    # 1. Smooth 64-station slim, graceful rounded-almond cobbler's last in foot-aligned (s_long, s_lat) frame!
    n_p = 64
    phi = np.linspace(0.0, 2.0 * math.pi, n_p, endpoint=False)
    sf = np.sin(phi)  # +1 = toe tip, -1 = heel back
    cf = np.cos(phi)  # +1 = lateral (+lat_2d), -1 = medial (-lat_2d)
    u_p = 0.5 * (sf + 1.0)

    # Graceful slim rounded-almond envelope (ZERO fat triangle / ZERO pointy flatiron beak!)
    cw_p = lat_mid - (0.050 * hw_base) * smoothstep(0.62, 1.0, u_p)
    w_heel = (0.70 if is_dress else 0.72) + (0.26 if is_dress else 0.24) * smoothstep(0.10, 0.56, u_p)
    arch_pinch = np.where(cf < 0.0, 0.16 if is_dress else 0.10, 0.06 if is_dress else 0.03) * np.exp(-((u_p - 0.35) / 0.12) ** 2)
    # Gentle rounded almond taper (NOT an aggressive sharp triangular pinch!)
    toe_slim = (0.11 if style == "oxford" else 0.07 if style == "loafer" else 0.04) * (smoothstep(0.66, 1.0, u_p) ** 1.15)
    w_env = np.maximum(0.50, w_heel - arch_pinch - toe_slim)
    # Slight super-elliptical fullness near the very front tip so overhead toe is a sleek rounded almond, not a sharp point!
    cf_round = np.sign(cf) * (np.abs(cf) ** (0.92 if is_dress else 0.88))
    # Blunt, round heel cup: a 5:1 ellipse ends in a ~6 mm radius point (an awl-shaped heel seen from above / behind).
    # Toward the heel tip both coordinates go super-elliptic, so the back reads as a ~3 cm radius U like a real last.
    back_t = np.maximum(0.0, -sf)
    p_back = 1.0 - (1.0 - 0.62) * back_t
    sf_last = np.where(sf < 0.0, -(np.abs(sf) ** p_back), sf)
    cf_round = np.where(back_t > 0.0, np.sign(cf) * (np.abs(cf) ** (p_back * (0.92 if is_dress else 0.88))), cf_round)
    l_asym = -0.018 * flen * np.maximum(0.0, cf) * smoothstep(0.54, 0.88, u_p) * (1.0 - smoothstep(0.88, 1.0, u_p))
    s_lat_last = cw_p + cf_round * (hw_base * w_env)
    s_long_last = l_mid + sf_last * hl + l_asym
    u_last = np.clip((s_long_last - l_back) / flen, 0.0, 1.0)

    x_last, z_last = local_to_xz(s_long_last, s_lat_last)
    cx_p, cz_p_last = local_to_xz(s_long_last, cw_p)

    # 2. Sculpted bespoke sole: slim contoured outsole + separate crisp 90° stacked dress heel block (matching Picture 3!)
    if is_dress:
        arch_lift = sole_h * 0.62 * smoothstep(0.26, 0.34, u_last) * (1.0 - smoothstep(0.45, 0.54, u_last))
        heel_seat = sole_h * 0.70 * (1.0 - smoothstep(0.25, 0.30, u_last))
        toe_spring = 0.0046 * (smoothstep(0.76, 1.0, u_last) ** 1.45)
        y_sole_bot = np.maximum(arch_lift, heel_seat) + toe_spring
        fore_thick = 0.0060 if is_f else 0.0066
        y_sole_top = y_sole_bot + fore_thick
        y_sole_top = np.where(u_last < 0.30, np.maximum(y_sole_top, sole_h), y_sole_top)
        welt_out = 0.0024 if style == "oxford" else 0.0020
        sole_profile = (
            (-0.0018, 0.00),
            (welt_out * 0.55, 0.08),
            (welt_out * 0.80, 0.55),
            (welt_out * 1.15, 0.85),
            (welt_out * 0.92, 1.00),
            (-0.0030, 1.00),
        )
    else:
        toe_spring = 0.0044 * (smoothstep(0.78, 1.0, u_last) ** 1.4)
        heel_bevel = sole_h * 0.14 * (1.0 - smoothstep(0.0, 0.09, u_last))
        y_sole_bot = toe_spring + heel_bevel
        y_sole_top = sole_h * (1.00 - 0.22 * smoothstep(0.32, 0.80, u_last)) + toe_spring * 0.65
        welt_out = 0.0020
        sole_profile = (
            (-0.0018, 0.00),
            (welt_out * 0.75, 0.08),
            (welt_out * 1.00, 0.55),
            (welt_out * 0.80, 1.00),
            (-0.0028, 1.00),
        )

    # Outward 2D perimeter normals in foot-aligned local frame, then mapped to glTF XZ!
    dl_n = s_long_last - l_mid
    dw_n = s_lat_last - cw_p
    r_n = np.maximum(1e-5, np.hypot(dl_n, dw_n))
    nl_l, nw_l = dl_n / r_n, dw_n / r_n
    nx_l = nl_l * fwd_2d[0] + nw_l * lat_2d[0]
    nz_l = nl_l * fwd_2d[1] + nw_l * lat_2d[1]

    sole_rings = []
    for dr, frac_y in sole_profile:
        yy_r = y_sole_bot + (y_sole_top - y_sole_bot) * frac_y
        sole_rings.append(np.column_stack([x_last + nx_l * dr, yy_r, z_last + nz_l * dr]))
    V_s, f_s = build_tube_mesh_from_rings(sole_rings, close_top=True, close_bottom=True)
    sole_obj = create_blender_obj(f"ShoeSole_{side}", V_s, f_s)

    # Add a crisp, flat-fronted stacked dress heel block directly underneath the heel seat (aligned perpendicular to foot!)
    if is_dress:
        l_breast = l_back + 0.29 * flen
        heel_idx = np.where(s_long_last <= l_breast + 0.002)[0]
        if len(heel_idx) >= 6:
            hl_pts = np.minimum(s_long_last[heel_idx] + nl_l[heel_idx] * (welt_out * 0.45), l_breast)
            hw_pts = s_lat_last[heel_idx] + nw_l[heel_idx] * (welt_out * 0.45)
            cl_h0, cw_h0 = float(hl_pts.mean()), float(hw_pts.mean())
            order_h = np.argsort(np.arctan2(hl_pts - cl_h0, hw_pts - cw_h0))
            hl_pts, hw_pts = hl_pts[order_h], hw_pts[order_h]
            hx0, hz0 = local_to_xz(hl_pts, hw_pts)
            hx1, hz1 = local_to_xz(hl_pts, cw_h0 + (hw_pts - cw_h0) * 1.02)
            y_h_top = sole_h * 0.90
            heel_rings = [
                np.column_stack([hx0, np.zeros(len(hx0)), hz0]),
                np.column_stack([hx1, np.full(len(hx1), y_h_top * 0.12), hz1]),
                np.column_stack([hx1, np.full(len(hx1), y_h_top), hz1]),
            ]
            Vh, fh = build_tube_mesh_from_rings(heel_rings, close_top=True, close_bottom=True)
            heel_obj = create_blender_obj(f"ShoeHeel_{side}", Vh, fh)
            bpy.ops.object.select_all(action="DESELECT")
            sole_obj.select_set(True)
            heel_obj.select_set(True)
            bpy.context.view_layer.objects.active = sole_obj
            bpy.ops.object.join()
            sole_obj = bpy.context.view_layer.objects.active

    # 3. Sculpted bespoke upper controlled by Y_roof(u) + organic cross-section in foot-aligned (s_long, s_lat) frame!
    rw_col = min(rw_ank + (0.0030 if is_dress else 0.0048), hw_base * 0.88)
    l_col_back = max(l_back + 0.008, cl_ank - rl_ank - (0.002 if is_dress else 0.005))
    l_col_front = cl_ank + rl_ank + (0.006 if style == "loafer" else 0.013 if style == "oxford" else 0.014)
    l_col_mid = 0.5 * (l_col_back + l_col_front)
    rl_col = 0.5 * (l_col_front - l_col_back)
    s_lat_col = cw_ank + cf * rw_col
    s_long_col = l_col_mid + sf * rl_col
    x_col, z_col = local_to_xz(s_long_col, s_lat_col)
    cx_ank, cz_col_mid = local_to_xz(l_col_mid, cw_ank)

    if style == "loafer":
        y_col_side = an_y + sole_h - 0.026
        y_col_back = an_y + sole_h - 0.014
        y_col_front = an_y + sole_h - 0.013
    elif style == "oxford":
        y_col_side = an_y + sole_h - 0.023
        y_col_back = an_y + sole_h - 0.011
        y_col_front = an_y + sole_h - 0.003
    else:
        y_col_side = an_y + sole_h - 0.012
        y_col_back = an_y + sole_h + 0.000
        y_col_front = an_y + sole_h + 0.004

    front_w = smoothstep(-0.12, 0.88, sf)
    back_w = smoothstep(-0.12, 0.88, -sf)
    side_w = 1.0 - np.maximum(front_w, back_w)
    y_col = y_col_side * side_w + y_col_front * front_w + y_col_back * back_w
    for _ in range(4):
        y_col = 0.25 * np.roll(y_col, 1) + 0.5 * y_col + 0.25 * np.roll(y_col, -1)

    u_col_front = float(np.clip((l_col_front - l_back) / flen, 0.30, 0.56))
    h_instep = float(y_col_front)
    u_mid1 = u_col_front + 0.32 * (0.78 - u_col_front)
    u_mid2 = u_col_front + 0.66 * (0.78 - u_col_front)
    if style == "oxford":
        u_kn = np.array([0.0, u_col_front, u_mid1, u_mid2, 0.78, 0.89, 0.96, 1.00])
        y_kn = np.array([
            float(y_col_back),
            h_instep,
            h_instep * 0.77,
            h_instep * 0.55,
            0.034 if is_f else 0.038,
            0.028 if is_f else 0.031,
            0.022 if is_f else 0.024,
            0.015 if is_f else 0.017,
        ])
    elif style == "loafer":
        u_kn = np.array([0.0, u_col_front, u_mid1, u_mid2, 0.78, 0.89, 0.96, 1.00])
        y_kn = np.array([
            float(y_col_back),
            h_instep,
            h_instep * 0.79,
            h_instep * 0.58,
            0.036 if is_f else 0.040,
            0.030 if is_f else 0.033,
            0.023 if is_f else 0.026,
            0.016 if is_f else 0.018,
        ])
    else:
        u_kn = np.array([0.0, u_col_front, u_mid1, u_mid2, 0.78, 0.89, 0.96, 1.00])
        y_kn = np.array([
            float(y_col_back),
            h_instep,
            h_instep * 0.80,
            h_instep * 0.62,
            0.042 if is_f else 0.046,
            0.035 if is_f else 0.038,
            0.028 if is_f else 0.031,
            0.021 if is_f else 0.023,
        ])

    x_welt = x_last - nx_l * 0.0005
    z_welt = z_last - nz_l * 0.0005
    heel_pinch = 0.0038 if is_dress else 0.0020

    # Precompute width & centerline vs longitudinal u in local frame for organic super-ellipse cross-section
    u_grid = np.linspace(0.0, 1.0, 41)
    cw_grid = lat_mid - (0.050 * hw_base) * smoothstep(0.62, 1.0, u_grid)
    w_grid_base = (0.70 if is_dress else 0.72) + (0.26 if is_dress else 0.24) * smoothstep(0.10, 0.56, u_grid)
    w_grid_arch = (0.11 if is_dress else 0.06) * np.exp(-((u_grid - 0.35) / 0.12) ** 2)
    w_grid_toe = (0.11 if style == "oxford" else 0.07 if style == "loafer" else 0.04) * (smoothstep(0.66, 1.0, u_grid) ** 1.15)
    hw_grid = hw_base * np.maximum(0.50, w_grid_base - w_grid_arch - w_grid_toe)

    upper_rings = []
    upper_rings.append(np.column_stack([x_welt - nx_l * 0.0018, y_sole_top - 0.0045, z_welt - nz_l * 0.0018]))
    vs = np.linspace(0.0, 1.0, 20)
    for v in vs:
        if is_dress:
            t_front = smoothstep(0.06, 1.00, v) ** 1.08
            t_side = smoothstep(0.04, 0.98, v) ** 1.04
            t_back = (v ** 1.15) * 0.80 + 0.20 * smoothstep(0.0, 0.45, v)
        else:
            t_front = smoothstep(0.08, 1.00, v) ** 1.05
            t_side = smoothstep(0.05, 0.98, v) ** 1.02
            t_back = (v ** 1.18) * 0.84 + 0.16 * smoothstep(0.0, 0.40, v)
        t_xy = t_side * side_w + t_front * front_w + t_back * back_w

        bulge = (0.0010 if is_dress else 0.0016) * math.sin(v * math.pi) * (0.30 + 0.70 * front_w)
        achilles_in = heel_pinch * math.sin(v * math.pi) * back_w
        sl_cur = s_long_last + (s_long_col - s_long_last) * t_xy + nl_l * (bulge - achilles_in)
        sw_cur = s_lat_last + (s_lat_col - s_lat_last) * t_xy + nw_l * (bulge - achilles_in * 0.25)
        xx, zz = local_to_xz(sl_cur, sw_cur)

        u_cur = np.clip((sl_cur - l_back) / flen, 0.0, 1.0)
        y_roof = np.interp(u_cur, u_kn, y_kn)
        cw_cur = np.interp(u_cur, u_grid, cw_grid)
        hw_cur = np.maximum(0.012, np.interp(u_cur, u_grid, hw_grid))
        lat_frac = np.clip(np.abs(sw_cur - cw_cur) / hw_cur, 0.0, 0.995)
        arch_x = (1.0 - (lat_frac ** 2.3)) ** 0.44
        rise_v = smoothstep(0.0, 0.20, v) ** 0.72
        y_vamp = y_sole_top + np.maximum(0.002, y_roof - y_sole_top) * (0.28 * rise_v + 0.72 * arch_x * rise_v)
        y_back_side = y_sole_top + (y_col - y_sole_top) * (v ** 0.88)
        vamp_mask = smoothstep(u_col_front - 0.10, u_col_front + 0.10, u_cur) * (1.0 - smoothstep(0.84, 1.0, v))
        yy = y_back_side * (1.0 - vamp_mask) + y_vamp * vamp_mask
        toe_round = (0.0030 if is_dress else 0.0044) * math.sin(min(1.0, v * 3.0) * math.pi) * smoothstep(0.76, 1.0, u_cur)
        yy = np.maximum(y_sole_top - 0.0008, yy + toe_round)
        if v == 0.0:
            yy = y_sole_top - 0.0005
        upper_rings.append(np.column_stack([xx, yy, zz]))

    dx_c = x_col - cx_ank
    dz_c = z_col - cz_col_mid
    r_c = np.maximum(1e-5, np.hypot(dx_c, dz_c))
    nx_c, nz_c = dx_c / r_c, dz_c / r_c
    upper_rings.append(np.column_stack([x_col - nx_c * 0.0024, y_col - 0.0016, z_col - nz_c * 0.0024]))
    upper_rings.append(np.column_stack([x_col - nx_c * 0.0036, y_col - 0.015, z_col - nz_c * 0.0036]))

    V_u, f_u = build_tube_mesh_from_rings(upper_rings, close_top=False, close_bottom=True)
    upper_obj = create_blender_obj(f"ShoeUpper_{side}", V_u, f_u)
    apply_subsurf(upper_obj, 1)

    # 4. Bespoke upper details projected strictly onto ShoeUpper in the foot's true local frame!
    Vu_gl, tu_gl = extract_obj_arrays(upper_obj)
    Nu_gl = _compute_smooth_normals(Vu_gl, tu_gl)
    kd_u = KDTree(len(Vu_gl))
    for i, p in enumerate(Vu_gl):
        kd_u.insert((float(p[0]), float(p[1]), float(p[2])), i)
    kd_u.balance()
    Vu_rel = Vu_gl[:, [0, 2]] - heel_xz[None, :]
    Vu_sl = Vu_rel @ fwd_2d
    Vu_sw = Vu_rel @ lat_2d

    detail_parts = []

    def upper_y_at(xx, zz):
        sl = (np.abs(Vu_gl[:, 0] - xx) < 0.010) & (np.abs(Vu_gl[:, 2] - zz) < 0.010)
        if np.any(sl):
            return float(Vu_gl[sl, 1].max())
        return float(an_y + sole_h - 0.006)

    def upper_pt_on_surface(xx, yy_guess, zz, push_n=0.0008):
        nbrs = kd_u.find_n((float(xx), float(yy_guess), float(zz)), 4)
        pts = np.array([Vu_gl[idx] for _, idx, _ in nbrs], dtype=np.float64)
        nrms = np.array([Nu_gl[idx] for _, idx, _ in nbrs], dtype=np.float64)
        n_s = nrms.mean(axis=0)
        n_len = float(np.linalg.norm(n_s))
        n_s = n_s / n_len if n_len > 1e-5 else np.array([0.0, 1.0, 0.0])
        p_out = pts[int(np.argmax(pts @ n_s))]
        return p_out + n_s * push_n

    def add_seam_piping(name_p, pts_path, rad=0.0011):
        n_seg = 6
        th_p = np.linspace(0.0, 2.0 * math.pi, n_seg, endpoint=False)
        rings_p = []
        for k, p in enumerate(pts_path):
            if k == 0:
                t_v = pts_path[1] - pts_path[0]
            elif k == len(pts_path) - 1:
                t_v = pts_path[-1] - pts_path[-2]
            else:
                t_v = pts_path[k + 1] - pts_path[k - 1]
            t_len = float(np.linalg.norm(t_v))
            t_v = t_v / t_len if t_len > 1e-6 else np.array([1.0, 0.0, 0.0])
            up = np.array([0.0, 1.0, 0.0]) if abs(t_v[1]) < 0.85 else np.array([0.0, 0.0, 1.0])
            b1 = np.cross(t_v, up)
            b1 /= max(1e-6, float(np.linalg.norm(b1)))
            b2 = np.cross(t_v, b1)
            rings_p.append(p[None, :] + (np.cos(th_p)[:, None] * b1[None, :] + np.sin(th_p)[:, None] * b2[None, :]) * rad)
        Vp, fp = build_tube_mesh_from_rings(rings_p, close_top=True, close_bottom=True)
        detail_parts.append(create_blender_obj(name_p, Vp, fp))

    if style == "oxford":
        # 4a. Straight Cap-Toe seam perpendicular to foot axis at u = 0.77
        l_cap = l_back + 0.77 * flen
        sl_cap = np.abs(Vu_sl - l_cap) < 0.007
        if np.any(sl_cap):
            pts_c = Vu_gl[sl_cap]
            sw_c = Vu_sw[sl_cap]
            sw_mid = float(0.5 * (sw_c.min() + sw_c.max()))
            y_base_c = float(pts_c[:, 1].min()) + 0.002
            ang_c = np.arctan2(pts_c[:, 1] - y_base_c, sw_c - sw_mid)
            cap_pts = []
            for a_t in np.linspace(0.05, math.pi - 0.05, 19):
                idx_b = int(np.argmin(np.abs(ang_c - a_t)))
                p0 = pts_c[idx_b]
                cap_pts.append(upper_pt_on_surface(p0[0], p0[1], p0[2], push_n=0.0007))
            cap_arr = np.array(cap_pts)
            for _ in range(2):
                cap_arr[1:-1] = 0.25 * cap_arr[:-2] + 0.5 * cap_arr[1:-1] + 0.25 * cap_arr[2:]
            add_seam_piping(f"OxfordCapToe_{side}", cap_arr, rad=0.00105)

        # 4b. Sweeping Balmoral quarter S-curve seams on medial & lateral sides
        l_throat = l_col_front + 0.038
        for sx_q in (-1.0, 1.0):
            q_pts = []
            for tq in np.linspace(0.0, 1.0, 13):
                ll_q = l_throat - tq * (0.29 * flen)
                u_zq = float(np.clip((ll_q - l_back) / flen, 0.0, 1.0))
                cw_zq = float(np.interp(u_zq, u_grid, cw_grid))
                xx_c, zz_c = local_to_xz(ll_q, cw_zq)
                y_top_q = upper_y_at(float(xx_c), float(zz_c))
                y_bot_q = float(np.interp(u_zq, [0.28, 0.45, 0.65], [sole_h, sole_h * 0.62, 0.008]))
                yy_q = y_top_q * (1.0 - 0.74 * (tq ** 1.30)) + y_bot_q * (0.74 * (tq ** 1.30))
                sw_q = cw_zq + sx_q * hw_base * (0.32 + 0.58 * float(smoothstep(0.0, 0.72, tq)))
                xx_q, zz_q = local_to_xz(ll_q, sw_q)
                q_pts.append(upper_pt_on_surface(float(xx_q), yy_q, float(zz_q), push_n=0.0007))
            q_arr = np.array(q_pts)
            for _ in range(2):
                q_arr[1:-1] = 0.25 * q_arr[:-2] + 0.5 * q_arr[1:-1] + 0.25 * q_arr[2:]
            add_seam_piping(f"OxfordQuarter_{side}_{'L' if sx_q > 0 else 'R'}", q_arr, rad=0.0010)

        # 4c. 5 fine parallel horizontal Oxford bar-laces aligned perpendicular to foot axis!
        n_laces = 5
        l_l0 = l_col_front + 0.006
        l_l1 = l_col_front + 0.040
        l_rad = 0.00125
        th_l = np.linspace(0.0, 2.0 * math.pi, 6, endpoint=False)
        for li, ll_l in enumerate(np.linspace(l_l0, l_l1, n_laces)):
            u_z = float(np.clip((ll_l - l_back) / flen, 0.0, 1.0))
            cw_z = float(np.interp(u_z, u_grid, cw_grid))
            hw_l = hw_base * (0.34 - 0.06 * (li / max(1, n_laces - 1)))
            l_rings = []
            for uu in np.linspace(-1.0, 1.0, 7):
                xx_l, zz_l = local_to_xz(ll_l, cw_z + uu * hw_l)
                yy_l = upper_y_at(float(xx_l), float(zz_l)) + l_rad * 0.28
                l_rings.append(np.column_stack([
                    float(xx_l) + np.cos(th_l) * l_rad * fwd_2d[0],
                    yy_l + np.sin(th_l) * l_rad,
                    float(zz_l) + np.cos(th_l) * l_rad * fwd_2d[1],
                ]))
            V_l, f_l = build_tube_mesh_from_rings(l_rings, close_top=True, close_bottom=True)
            detail_parts.append(create_blender_obj(f"ShoeLace_{side}_{li}", V_l, f_l))

    elif style == "loafer":
        l0_s = l_col_front + 0.005
        l1_s = l_col_front + 0.027
        n_s_u, n_s_v = 15, 4
        s_grid = np.zeros((n_s_v, n_s_u, 3), dtype=np.float64)
        for iv, vv in enumerate(np.linspace(0.0, 1.0, n_s_v)):
            ll_s = l0_s + (l1_s - l0_s) * vv
            u_z = float(np.clip((ll_s - l_back) / flen, 0.0, 1.0))
            w_span = hw_base * (0.80 if u_z < 0.55 else 0.86)
            cw_z = float(np.interp(u_z, u_grid, cw_grid))
            for iu, uu in enumerate(np.linspace(-1.0, 1.0, n_s_u)):
                xx_s, zz_s = local_to_xz(ll_s, cw_z + uu * w_span * 0.78)
                end_tuck = 0.0046 * (uu ** 4)
                yy_s = upper_y_at(float(xx_s), float(zz_s)) + 0.0015 - end_tuck
                s_grid[iv, iu] = [float(xx_s), yy_s, float(zz_s)]
        for _ in range(2):
            s_grid[:, 1:-1, 1] = 0.25 * s_grid[:, :-2, 1] + 0.5 * s_grid[:, 1:-1, 1] + 0.25 * s_grid[:, 2:, 1]
        f_st = [(iv * n_s_u + iu, iv * n_s_u + iu + 1, (iv + 1) * n_s_u + iu + 1, (iv + 1) * n_s_u + iu)
                for iv in range(n_s_v - 1) for iu in range(n_s_u - 1)]
        st_obj = create_blender_obj(f"LoaferStrap_{side}", gltf_to_bl(s_grid.reshape(-1, 3)), f_st)
        apply_solidify(st_obj, 0.0015, offset=-0.35, thickness_clamp=0.5)
        detail_parts.append(st_obj)

        ap_pts = []
        for ang_a in np.linspace(-math.pi * 0.45, math.pi * 0.45, 19):
            ll_a = l1_s + 0.004 + math.cos(ang_a) * (0.20 * flen)
            u_za = float(np.clip((ll_a - l_back) / flen, 0.0, 1.0))
            cw_za = float(np.interp(u_za, u_grid, cw_grid))
            xx_a, zz_a = local_to_xz(ll_a, cw_za + math.sin(ang_a) * hw_base * 0.60)
            yy_a = upper_y_at(float(xx_a), float(zz_a))
            ap_pts.append(upper_pt_on_surface(float(xx_a), yy_a, float(zz_a), push_n=0.0007))
        ap_arr = np.array(ap_pts)
        for _ in range(2):
            ap_arr[1:-1] = 0.25 * ap_arr[:-2] + 0.5 * ap_arr[1:-1] + 0.25 * ap_arr[2:]
        add_seam_piping(f"LoaferApron_{side}", ap_arr, rad=0.0010)

    else:
        n_laces = 5
        l_l0 = l_col_front + 0.008
        l_l1 = l_col_front + 0.046
        l_rad = 0.0017
        th_l = np.linspace(0.0, 2.0 * math.pi, 6, endpoint=False)
        for li, ll_l in enumerate(np.linspace(l_l0, l_l1, n_laces)):
            u_z = float(np.clip((ll_l - l_back) / flen, 0.0, 1.0))
            cw_z = float(np.interp(u_z, u_grid, cw_grid))
            hw_l = hw_base * (0.42 - 0.06 * (li / max(1, n_laces - 1)))
            l_rings = []
            for uu in np.linspace(-1.0, 1.0, 7):
                xx_l, zz_l = local_to_xz(ll_l, cw_z + uu * hw_l)
                yy_l = upper_y_at(float(xx_l), float(zz_l)) + l_rad * 0.25
                l_rings.append(np.column_stack([
                    float(xx_l) + np.cos(th_l) * l_rad * 1.15 * fwd_2d[0],
                    yy_l + np.sin(th_l) * l_rad * 0.70,
                    float(zz_l) + np.cos(th_l) * l_rad * 1.15 * fwd_2d[1],
                ]))
            V_l, f_l = build_tube_mesh_from_rings(l_rings, close_top=True, close_bottom=True)
            detail_parts.append(create_blender_obj(f"ShoeLace_{side}_{li}", V_l, f_l))

    strap_obj = None
    if detail_parts:
        bpy.ops.object.select_all(action="DESELECT")
        for dp in detail_parts:
            dp.select_set(True)
        bpy.context.view_layer.objects.active = detail_parts[0]
        if len(detail_parts) > 1:
            bpy.ops.object.join()
        strap_obj = bpy.context.view_layer.objects.active

    return sole_obj, upper_obj, strap_obj


def build_sock_cuff(base, side: str, y_bot: float, y_top: float, off: float = 0.0048):
    """Build true polar-sampled fitted ankle/shin sock tucked cleanly inside the shoe collar with zero shin clipping."""
    V = base["V_body"]
    B = base["bone_heads"]
    leg_mask = (base["w_leg_l"] > 0.45) if side == "l" else (base["w_leg_r"] > 0.45)
    pts = V[leg_mask]
    an = np.array(B[f"foot_{side}"])
    an_y, an_z = float(an[1]), float(an[2])
    y_bot = max(y_bot, an_y - 0.012)
    n_y, n_a = 16, 36
    ys = np.linspace(y_bot, y_top, n_y)
    th = np.linspace(0.0, 2.0 * math.pi, n_a, endpoint=False)
    rings = []
    for iy, yy in enumerate(ys):
        sl = (np.abs(pts[:, 1] - yy) < 0.015) & (np.abs(pts[:, 2] - an_z) < 0.062)
        if np.any(sl):
            sp = pts[sl]
            cx = float(0.5 * (sp[:, 0].min() + sp[:, 0].max()))
            cz = float(0.5 * (sp[:, 2].min() + sp[:, 2].max()))
            dx, dz = sp[:, 0] - cx, sp[:, 2] - cz
            rr, aa = np.hypot(dx, dz), np.arctan2(dz, dx)
            r_bins = np.full(n_a, -1.0, dtype=np.float64)
            for m, t in enumerate(th):
                d = np.abs((aa - t + math.pi) % (2.0 * math.pi) - math.pi)
                near = d < (2.5 * math.pi / n_a)
                if np.any(near):
                    r_bins[m] = float(rr[near].max())
            valid = r_bins >= 0
            if np.any(valid):
                r_bins = np.where(valid, r_bins, float(r_bins[valid].mean()))
            else:
                r_bins = np.full(n_a, 0.040)
            for _ in range(3):
                r_bins = 0.25 * np.roll(r_bins, 1) + 0.5 * r_bins + 0.25 * np.roll(r_bins, -1)
        else:
            cx, cz = B[f"calf_{side}"][0], B[f"calf_{side}"][2]
            r_bins = np.full(n_a, 0.040)

        # Tuck bottom 4 rings cleanly inside the shoe heel collar so sock never pokes out back of sneaker/loafer
        if iy <= 3:
            r_ring = r_bins * (0.86 + 0.045 * iy) + 0.0005
        else:
            extra_top = 0.0018 * smoothstep(n_y - 5, n_y - 1, iy)
            r_ring = r_bins + off + extra_top
        rings.append(np.column_stack([cx + np.cos(th) * r_ring, np.full(n_a, yy), cz + np.sin(th) * r_ring]))

    V_sk, f_sk = build_tube_mesh_from_rings(rings, close_top=False, close_bottom=True)
    obj = create_blender_obj(f"Sock_{side}", V_sk, f_sk)
    # Solidify slightly OUTWARD so inner sock wall never shrinks into the shin bone
    apply_solidify(obj, 0.0020, offset=0.35, thickness_clamp=0.5)
    return obj


def build_exposed_body_and_eyes(base, keep_face_fn_gltf, sole_lift: float):
    """Delete covered naked body faces, raise exposed body + eyes by sole_lift, return arrays & weights."""
    V = base["V_body"].copy()
    tris = base["tris_body"]
    wdicts = base["wdicts"]

    keep_v = keep_face_fn_gltf(V)
    tri_keep = np.all(keep_v[tris], axis=1)
    kept_tris = tris[tri_keep]
    used_v = np.unique(kept_tris)
    remap = np.full(len(V), -1, dtype=np.int32)
    remap[used_v] = np.arange(len(used_v), dtype=np.int32)

    V_skin = V[used_v].copy()
    V_skin[:, 1] += sole_lift
    tris_skin = remap[kept_tris]
    w_skin = [wdicts[int(i)] for i in used_v]

    V_el = base["V_el"].copy()
    V_el[:, 1] += sole_lift
    V_er = base["V_er"].copy()
    V_er[:, 1] += sole_lift

    n_s = len(V_skin)
    n_el = len(V_el)
    V_all = np.vstack([V_skin, V_el, V_er])
    tris_all = np.vstack([tris_skin, base["tris_el"] + n_s, base["tris_er"] + n_s + n_el])
    is_eye = np.zeros(len(V_all), dtype=bool)
    is_eye[n_s:] = True
    w_all = w_skin + [{"head": 1.0} for _ in range(n_el + len(V_er))]
    return V_all, tris_all, w_all, is_eye


def transfer_weights_knn(V_query: np.ndarray, V_ref: np.ndarray, ref_wdicts: list[dict], tris_query: np.ndarray, k: int = 10, smooth_iters: int = 10):
    """Transfer bone weights from naked reference body via fast C++ KDTree + welded-topology Laplacian smoothing.

    Welding coincident vertices at 0.05 mm ensures both sides of any split crease edge receive bit-identical
    skin weights and can never tear apart during posing.
    """
    n_q = len(V_query)
    if n_q == 0:
        return []
    # Weld coincident vertices (0.05 mm grid)
    q_keys = np.round(V_query * 20000.0).astype(np.int64)
    weld_map: dict[tuple[int, int, int], int] = {}
    v_to_g = np.empty(n_q, dtype=np.int32)
    g_coords = []
    for i in range(n_q):
        key = (int(q_keys[i, 0]), int(q_keys[i, 1]), int(q_keys[i, 2]))
        gid = weld_map.get(key)
        if gid is None:
            gid = len(g_coords)
            weld_map[key] = gid
            g_coords.append(V_query[i])
        v_to_g[i] = gid

    n_g = len(g_coords)
    g_out = [{} for _ in range(n_g)]
    kd = _get_body_kdtree(V_ref)
    for gid in range(n_g):
        p = g_coords[gid]
        nbrs = kd.find_n((float(p[0]), float(p[1]), float(p[2])), k)
        wsum = 0.0
        merged = {}
        for _, nb, dist in nbrs:
            wt = 1.0 / max(1e-5, dist)
            wsum += wt
            for bn, bw in ref_wdicts[int(nb)].items():
                merged[bn] = merged.get(bn, 0.0) + bw * wt
        inv = 1.0 / max(1e-8, wsum)
        for bn in merged:
            merged[bn] *= inv
        g_out[gid] = merged

    if smooth_iters > 0 and len(tris_query) > 0:
        adj = [set() for _ in range(n_g)]
        for a, b, c in tris_query:
            ga, gb, gc = int(v_to_g[int(a)]), int(v_to_g[int(b)]), int(v_to_g[int(c)])
            if ga != gb:
                adj[ga].add(gb)
                adj[gb].add(ga)
            if gb != gc:
                adj[gb].add(gc)
                adj[gc].add(gb)
            if gc != ga:
                adj[gc].add(ga)
                adj[ga].add(gc)
        for _ in range(smooth_iters):
            nxt = [{} for _ in range(n_g)]
            for i in range(n_g):
                if not adj[i]:
                    nxt[i] = g_out[i]
                    continue
                m = {}
                for bn, bw in g_out[i].items():
                    m[bn] = bw * 0.5
                fac = 0.5 / len(adj[i])
                for nb in adj[i]:
                    for bn, bw in g_out[nb].items():
                        m[bn] = m.get(bn, 0.0) + bw * fac
                nxt[i] = m
            g_out = nxt

    return [g_out[int(v_to_g[i])] for i in range(n_q)]


def compute_shoe_weights(V_gl: np.ndarray, base, side: str):
    """Anatomical foot_l/r <-> ball_l/r weights for shoes so tiptoe bending works cleanly."""
    B = base["bone_heads"]
    ball_z = B[f"ball_{side}"][2]
    out = []
    for p in V_gl:
        t = float(np.clip((p[2] - (ball_z - 0.025)) / 0.045, 0.0, 1.0))
        t = t * t * (3.0 - 2.0 * t)
        if t < 0.02:
            out.append({f"foot_{side}": 1.0})
        elif t > 0.98:
            out.append({f"ball_{side}": 1.0})
        else:
            out.append({f"foot_{side}": 1.0 - t, f"ball_{side}": t})
    return out


def compute_skirt_weights(V_gl: np.ndarray, base, y_top: float):
    """Assign pelvis + thigh_l/r weights to pleated skirt (runtime attachSkirtHelpers converts lower rings)."""
    B = base["bone_heads"]
    hip_y = 0.5 * (B["thigh_l"][1] + B["thigh_r"][1])
    cx, cz = B["pelvis"][0], B["pelvis"][2]
    out = []
    for p in V_gl:
        dy = p[1] - hip_y
        if dy > 0.04:
            u = float(np.clip((p[1] - (hip_y + 0.04)) / max(1e-4, y_top - (hip_y + 0.04)), 0.0, 1.0))
            out.append({"pelvis": 1.0 - 0.35 * u, "spine_01": 0.35 * u})
        else:
            # Below hip: blend pelvis -> left/right thigh so even static preview works before runtime skirt rig
            leg_share = float(smoothstep(hip_y + 0.02, hip_y - 0.08, p[1])) * 0.75
            side_w = 0.5 + 0.5 * float(np.clip((p[0] - cx) / 0.12, -1.0, 1.0))
            out.append({
                "pelvis": 1.0 - leg_share,
                "thigh_l": leg_share * side_w,
                "thigh_r": leg_share * (1.0 - side_w),
            })
    return out


def push_outside(obj_outer, V_inner_gl: np.ndarray, B: dict, gap: float = 0.004, n_a: int = 72, dy: float = 0.006):
    """Layering constraint: move vertices of an outer garment radially (about the pelvis axis) so it stays at least
    `gap` outside an inner garment wherever the two overlap in height (e.g. a T-shirt over the shorts waistband,
    which otherwise pokes through at the sacrum)."""
    cx, cz = float(B["pelvis"][0]), float(B["pelvis"][2])
    y0, y1 = float(V_inner_gl[:, 1].min()), float(V_inner_gl[:, 1].max())
    n_y = max(2, int(math.ceil((y1 + 0.10 - y0) / dy)) + 1)  # + room above the waistband for the taper
    dxi, dzi = V_inner_gl[:, 0] - cx, V_inner_gl[:, 2] - cz
    ai = (np.floor(((np.arctan2(dzi, dxi) / (2.0 * math.pi)) % 1.0) * n_a)).astype(np.int64) % n_a
    yi = np.clip(((V_inner_gl[:, 1] - y0) / dy).astype(np.int64), 0, n_y - 1)
    R = np.zeros((n_y, n_a))
    np.maximum.at(R, (yi, ai), np.hypot(dxi, dzi))
    # Inner garment legs are separate tubes: only constrain where the section wraps the trunk (radius bins near
    # the middle are filled); a 1-bin dilation + light blur keeps the target surface smooth
    R = np.maximum(R, np.maximum(np.roll(R, 1, axis=1), np.roll(R, -1, axis=1)))
    R[1:-1] = np.maximum(R[1:-1], 0.5 * (R[:-2] + R[2:]))
    # Fabric falling onto the waistband from above cannot follow the lumbar hollow and then jump out at the band
    # edge (that printed the band through the shirt): let the envelope shrink upward by at most 0.35 per unit height
    for i in range(1, n_y):
        R[i] = np.maximum(R[i], R[i - 1] - 0.35 * dy)

    def constrain(V):
        dx, dz = V[:, 0] - cx, V[:, 2] - cz
        r = np.hypot(dx, dz)
        a = (np.floor(((np.arctan2(dz, dx) / (2.0 * math.pi)) % 1.0) * n_a)).astype(np.int64) % n_a
        yy = np.floor((V[:, 1] - y0) / dy).astype(np.int64)
        inside = (yy >= 0) & (yy < n_y)
        target = np.where(inside, R[np.clip(yy, 0, n_y - 1), a] + gap, 0.0)
        move = inside & (target > r) & (r > 1e-4)
        scale = np.where(move, target / np.maximum(r, 1e-4), 1.0)
        out = V.copy()
        out[:, 0] = cx + dx * scale
        out[:, 2] = cz + dz * scale
        return out, move

    V0 = bl_to_gltf(np.array([list(v.co) for v in obj_outer.data.vertices], dtype=np.float64))
    adj = _mesh_adjacency(obj_outer)
    V = V0.copy()
    # A hard per-vertex push leaves a ridge along the edge of the pushed patch: alternate push / smooth the
    # accumulated displacement so the fabric lifts over the waistband as a soft swell, then enforce exactly
    for _ in range(4):
        V, _m = constrain(V)
        V = V0 + _laplacian_smooth_field(V - V0, adj, 10)
    V, _m = constrain(V)
    moved = np.linalg.norm(V - V0, axis=1) > 1e-5
    V_new = gltf_to_bl(V)
    for vid in np.nonzero(moved)[0]:
        obj_outer.data.vertices[int(vid)].co = V_new[vid]
    obj_outer.data.update()
    print(f"    [Layering] moved {int(moved.sum())} verts of {obj_outer.name} outside the inner garment", flush=True)


def build_top_garment(base, sleeve_end: float, hem_y: float, off_base: float, neck_r: float, neck_dip: float, sleeveless: bool = False, v_depth: float = 0.0, v_width: float = 0.08, front_bridge: float = 0.16, bending: float = 1.0, shrink: float = 0.0, solidify_t: float = 0.0020, hip_flare: float = 0.0, min_clear: float = 0.0040, extra_clearance_gl=None, extra_min_clear: float = 0.0, post_smooth_iters: int = 2, fitted_waist: bool = False, crew_scoop: bool = False, pre_solidify_cb=None, front_cutaway: float = 0.0, bridge_iters: int = 26, shoulder_pad: float = 0.0, drape: dict | None = None):
    """Build a sleek, body-conforming upper garment directly from the 42k-vertex studio anatomy mesh.

    Eliminates floating barrel cages, voxel puffing, and cloth-sim lumps: fabric hugs shoulders, clavicles,
    chest/bust, waist, and arms cleanly while selectively bridging inward crevices (sternum/cleavage/spine).
    """
    B = base["bone_heads"]
    cx, cz = B["pelvis"][0], B["pelvis"][2]
    neck_y = B["neck_01"][1]
    sh_y = 0.5 * (B["upperarm_l"][1] + B["upperarm_r"][1])

    arm_l, elb_l, hand_l = np.array(B["upperarm_l"]), np.array(B["lowerarm_l"]), np.array(B["hand_l"])
    arm_r, elb_r, hand_r = np.array(B["upperarm_r"]), np.array(B["lowerarm_r"]), np.array(B["hand_r"])
    neck_base = np.array(B["neck_01"])
    sh_x = 0.5 * (abs(arm_l[0] - cx) + abs(arm_r[0] - cx))
    w_arm = base["w_arm"]
    w_arm_l = base["w_arm_l"]
    w_arm_r = base["w_arm_r"]

    def ease_fn(Vb: np.ndarray, N_eff: np.ndarray) -> np.ndarray:
        ease = np.full(len(Vb), off_base, dtype=np.float64)
        # Subtle natural hem release only in the lowest 7 cm (clears waistbands cleanly without ballooning)
        on_torso = w_arm < 0.35
        if hip_flare > 0.0:
            ease = ease + np.where(on_torso, hip_flare * smoothstep(hem_y + 0.075, hem_y, Vb[:, 1]), 0.0)
        # Subtle tailored shoulder structure on blazers/jackets (never puffy!)
        if shoulder_pad > 0.0:
            sh_w = smoothstep(sh_y - 0.02, neck_y - 0.03, Vb[:, 1]) * smoothstep(sh_x * 0.55, sh_x * 0.98, np.abs(Vb[:, 0] - cx)) * np.maximum(0.0, N_eff[:, 1])
            ease = ease + shoulder_pad * sh_w
        # Gentle sleeve cuff ease so sleeves drape naturally without clinging like painted skin
        if not sleeveless:
            for (sh, el, ha, wa_s) in ((arm_l, elb_l, hand_l, w_arm_l), (arm_r, elb_r, hand_r, w_arm_r)):
                ab, bc = el - sh, ha - el
                L1, L2 = float(np.linalg.norm(ab)), float(np.linalg.norm(bc))
                s1 = np.dot(Vb - sh, ab / L1) / L1
                s2 = np.maximum(0.0, np.dot(Vb - el, bc / L2)) / L2
                t = np.where(s1 <= 1.0, s1, 1.0 + s2)
                cuff_add = (0.0038 if sleeve_end > 1.2 else 0.0026) * smoothstep(max(0.15, sleeve_end - 0.45), sleeve_end, t)
                ease = ease + np.where(wa_s > 0.30, cuff_add, 0.0)
        return ease

    def top_field(Vg: np.ndarray) -> np.ndarray:
        # Use exact heat-diffused arm mask on V_body so torso hem NEVER clips long sleeves & armholes sit flush!
        if sleeveless:
            val = Vg[:, 1] - hem_y
            # Clean anatomical sleeveless armhole cut slightly inside the moving armpit crease (zero armpit poke-through!)
            arm_cut = (0.19 - w_arm) * 0.14
            max_x = sh_x * 0.88 + 0.014 * smoothstep(sh_y + 0.03, sh_y - 0.10, Vg[:, 1])
            val = np.minimum(val, arm_cut)
            val = np.where(Vg[:, 1] > sh_y - 0.15 * (neck_y - B["pelvis"][1]), np.minimum(val, max_x - np.abs(Vg[:, 0] - cx)), val)
        else:
            on_arm = w_arm > 0.35
            val = np.where(on_arm, 1.0, Vg[:, 1] - hem_y)
            for (sh, el, ha, wa_s) in ((arm_l, elb_l, hand_l, w_arm_l), (arm_r, elb_r, hand_r, w_arm_r)):
                ab, bc = el - sh, ha - el
                L1, L2 = float(np.linalg.norm(ab)), float(np.linalg.norm(bc))
                s1 = np.dot(Vg - sh, ab / L1) / L1
                s2 = np.maximum(0.0, np.dot(Vg - el, bc / L2)) / L2
                t = np.where(s1 <= 1.0, s1, 1.0 + s2)
                val = np.where((wa_s > 0.30) & (t > 0.22), np.minimum(val, (sleeve_end - t) * L1), val)

        if front_cutaway > 0.0:
            dx_c = np.abs(Vg[:, 0] - cx)
            front_m = smoothstep(cz + 0.01, cz + 0.06, Vg[:, 2])
            cut_h = front_cutaway * (1.0 - smoothstep(0.0, 0.065, dx_c)) * front_m
            val = np.where(w_arm < 0.35, np.minimum(val, Vg[:, 1] - (hem_y + cut_h)), val)

        dx = Vg[:, 0] - neck_base[0]
        dz = Vg[:, 2] - (neck_base[2] + 0.006)
        d_neck = np.hypot(dx, dz)
        if crew_scoop:
            # Body-hugging crew-neck scoop curving cleanly around the actual clavicles & C7 neck base
            center_w = 1.0 - 0.80 * smoothstep(0.045, 0.105, np.abs(dx))
            y_cut = (neck_base[1] + 0.003) - (0.45 * center_w) * np.maximum(-0.048, dz) - neck_dip * 0.34 * smoothstep(0.018, 0.085, dz) * center_w
            val = np.minimum(val, y_cut - Vg[:, 1])
            val = np.minimum(val, d_neck - (neck_r - 0.004))
        else:
            fwd = smoothstep(-0.02, 0.05, dz)
            val = np.minimum(val, d_neck - (neck_r + neck_dip * fwd))
            val = np.minimum(val, (neck_base[1] + 0.018) - Vg[:, 1])

        if v_depth > 0:
            v_bot = neck_y - v_depth * (neck_y - B["pelvis"][1])
            u_v = np.clip((Vg[:, 1] - v_bot) / max(0.05, neck_y - v_bot), 0.0, 1.0)
            hw = (u_v ** 0.88) * v_width
            v_cut = np.maximum(np.abs(Vg[:, 0] - cx) - hw, (neck_base[2] + 0.015 - Vg[:, 2]) * 2.0)
            val = np.where(Vg[:, 1] > v_bot, np.minimum(val, v_cut), val)
        return val

    obj = extract_body_shell_garment(
        base,
        name="TopGarment",
        field_fn_gltf=top_field,
        ease_fn_gltf=ease_fn,
        bridge_iters=bridge_iters,
        bridge_strength=0.76,
        solidify_t=solidify_t,
        solidify_offset=0.85,
        post_smooth_iters=post_smooth_iters,
        pre_solidify_cb=pre_solidify_cb,
        drape=drape,
    )
    if extra_clearance_gl is not None and extra_min_clear > 0.0:
        enforce_body_clearance(obj, extra_clearance_gl, extra_min_clear)
    return obj


def build_bottom_garment(base, leg_end: float, waist_y: float, off_base: float, min_cuff_r: float = 0.050, cuff_ratio: float = 0.80, bending: float = 2.0, solidify_t: float = 0.0020, min_clear: float = 0.0025, short_hang: float = 0.75, bridge_iters: int = 34, drape: dict | None = None):
    """Build sleek, body-conforming tailored trousers/shorts directly from the studio anatomy mesh."""
    B = base["bone_heads"]
    cx = B["pelvis"][0]
    th_l, ca_l, fo_l = np.array(B["thigh_l"]), np.array(B["calf_l"]), np.array(B["foot_l"])
    th_r, ca_r, fo_r = np.array(B["thigh_r"]), np.array(B["calf_r"]), np.array(B["foot_r"])
    w_arm = base["w_arm"]
    w_leg_l = base["w_leg_l"]
    w_leg_r = base["w_leg_r"]

    def ease_fn(Vb: np.ndarray, N_eff: np.ndarray) -> np.ndarray:
        ease = np.full(len(Vb), off_base, dtype=np.float64)
        for (th, ca, fo, wl_s, sx) in ((th_l, ca_l, fo_l, w_leg_l, 1.0), (th_r, ca_r, fo_r, w_leg_r, -1.0)):
            ab, bc = ca - th, fo - ca
            L1, L2 = float(np.linalg.norm(ab)), float(np.linalg.norm(bc))
            s1 = np.dot(Vb - th, ab / L1) / L1
            s2 = np.maximum(0.0, np.dot(Vb - ca, bc / L2)) / L2
            t = np.where(s1 <= 1.0, s1, 1.0 + s2)
            if leg_end > 1.2:
                # Subtle tailored straight-leg ease down the lower calf/ankle cuff (sleek slacks, not tights!)
                add_leg = 0.0025 * smoothstep(0.4, 1.0, t) + 0.0055 * smoothstep(1.15, leg_end, t)
                ease = ease + np.where(wl_s > 0.30, add_leg, 0.0)
            elif leg_end > 0.25:
                # Subtle outer-hem release on shorts while keeping inner thigh clean and separated
                out_w = smoothstep(-0.3, 0.4, N_eff[:, 0] * sx) * 0.65 + 0.35
                add_sh = 0.0035 * smoothstep(0.10, leg_end, t) * out_w
                ease = ease + np.where(wl_s > 0.30, add_sh, 0.0)
        return ease

    def bot_field(Vg: np.ndarray) -> np.ndarray:
        val = np.minimum(waist_y - Vg[:, 1], (0.25 - w_arm) * 0.20)
        for (th, ca, fo, wl_s) in ((th_l, ca_l, fo_l, w_leg_l), (th_r, ca_r, fo_r, w_leg_r)):
            ab, bc = ca - th, fo - ca
            L1, L2 = float(np.linalg.norm(ab)), float(np.linalg.norm(bc))
            s1 = np.dot(Vg - th, ab / L1) / L1
            s2 = np.maximum(0.0, np.dot(Vg - ca, bc / L2)) / L2
            t = np.where(s1 <= 1.0, s1, 1.0 + s2)
            val = np.where(wl_s > 0.25, np.minimum(val, (leg_end - t) * L1), val)
        return val

    return extract_body_shell_garment(
        base,
        name="BottomGarment",
        field_fn_gltf=bot_field,
        ease_fn_gltf=ease_fn,
        bridge_iters=bridge_iters,
        bridge_strength=0.80,
        bridge_crotch=True,
        straight_leg_cuff_r=min_cuff_r if leg_end > 1.2 else 0.0,
        solidify_t=solidify_t,
        solidify_offset=0.85,
        post_smooth_iters=2,
        drape=drape,
    )


def build_outfit_character(base: dict, outfit_spec: dict):
    """Build one complete clothed mannequin GLB from base body + tailored cloth-simulated parts."""
    setup_sim_scene(base)
    B = base["bone_heads"]
    H = base["height"]
    torso_len = B["neck_01"][1] - B["pelvis"][1]
    neck_y = B["neck_01"][1]
    hip_y = 0.5 * (B["thigh_l"][1] + B["thigh_r"][1])
    sole_h = outfit_spec["sole_h"]
    parts_data = []  # list of (V_gltf, tris, wdicts, rgb, cloth_kind)

    def add_mesh_part(obj, hex_col: int, cloth_kind: float, w_override=None, smooth_w: int = 8, split_angle_deg: float = 0.0, shade_attr: str | None = None, valley_darken: float = 0.22, body_shade=None):
        V_gl, tris, attr_vals = extract_obj_arrays_with_attr(obj, split_angle_deg=split_angle_deg, attr_name=shade_attr)
        if body_shade is not None:
            # (per-body-vertex mask, darken): seam lines etc. computed on the body, looked up by nearest body vertex
            from mathutils.kdtree import KDTree
            mask_b, dark_b = body_shade
            kd_b = KDTree(len(base["V_body"]))
            for i_b, co_b in enumerate(base["V_body"]):
                kd_b.insert(co_b, i_b)
            kd_b.balance()
            nb_idx = np.array([kd_b.find(tuple(p_b))[1] for p_b in V_gl], dtype=np.int64)
            attr_vals = np.clip(1.0 - mask_b[nb_idx], 0.0, 1.0).astype(np.float32) * (attr_vals if attr_vals is not None else 1.0)
            valley_darken = dark_b
        V_gl[:, 1] += sole_h
        if w_override is not None:
            wd = w_override(V_gl)
        else:
            # Query against unlifted body coords
            Vq = V_gl.copy()
            Vq[:, 1] -= sole_h
            wd = transfer_weights_knn(Vq, base["V_body"], base["wdicts"], tris, k=10, smooth_iters=smooth_w)
        base_rgb = np.array(hex_to_linear_rgb(hex_col), dtype=np.float32)
        if attr_vals is not None and len(attr_vals) == len(V_gl):
            shade = np.clip((1.0 - valley_darken) + valley_darken * attr_vals, 0.0, 1.0)[:, None]
            rgb = (base_rgb[None, :] * shade).astype(np.float32)
            print(f"    [ShadeAttr] {obj.name}: verts={len(V_gl)}, attr=[{float(attr_vals.min()):.2f}, {float(attr_vals.max()):.2f}]", flush=True)
        else:
            rgb = np.tile(base_rgb, (len(V_gl), 1))
        ck = np.full(len(V_gl), cloth_kind, dtype=np.float32)
        parts_data.append((V_gl, tris, wd, rgb, ck))

    kind = outfit_spec["kind"]
    if kind in ("tee_shorts", "longsleeve_pants"):
        is_long = kind == "longsleeve_pants"
        is_f = base["gender"] == "female"
        top_hem = B["pelvis"][1] + 0.015
        waist_y = B["spine_01"][1] - 0.01
        top_col = (0x6d839b if is_f else 0x526582) if not is_long else (0x9b6c73 if is_f else 0x94826b)
        bot_col = 0x383f4c if not is_long else 0x374254

        collar_holder = []

        def _capture_crew_collar(sim_obj):
            collar_holder.append(build_collar_band_from_top(sim_obj, base, band_w=0.011, thick=0.0026))

        shorts_leg_end = 0.45
        # v10.3: woven cloth spans muscle grooves; outseam + back rise seams like the reference trousers
        bot_drape = {"tension": {"iters": 20, "max_in": 0.0010},
                     "seams": [{"kind": "leg_out", "y1": top_hem, "depth": 0.0016, "sigma": 0.0045},
                               {"kind": "center_back", "torso_only": False, "y0": B["pelvis"][1] - 0.10, "depth": 0.0016, "sigma": 0.0045}]}
        top_drape = {"tension": {"iters": 20, "max_in": 0.0010},
                     "seams": [{"kind": "shoulder", "depth": 0.0014, "sigma": 0.0045}, {"kind": "armhole", "depth": 0.0016, "sigma": 0.0045},
                               {"kind": "side", "y1": B["upperarm_l"][1] - 0.08, "depth": 0.0014, "sigma": 0.0045}]}
        # Trim buried waistband cleanly 1.6 cm under top_hem so inner shorts/pants NEVER poke through the shirt!
        bot_obj = build_bottom_garment(
            base,
            leg_end=1.86 if is_long else shorts_leg_end,
            waist_y=top_hem + 0.016,
            off_base=0.0036 if is_long else 0.0042,
            min_cuff_r=0.048 if is_f else 0.052,
            solidify_t=0.0018,
            bridge_iters=36,
            drape=bot_drape,
        )
        add_mesh_part(bot_obj, bot_col, 1.0, shade_attr="seam_ao", valley_darken=0.40)
        V_bot_gl, _ = extract_obj_arrays(bot_obj)

        top_obj = build_top_garment(
            base,
            sleeve_end=1.84 if is_long else 0.56,
            hem_y=top_hem,
            off_base=0.0046,
            neck_r=0.058 if is_f else 0.064,
            neck_dip=0.026 if is_f else 0.022,
            hip_flare=0.0058,
            solidify_t=0.0018,
            crew_scoop=True,
            bridge_iters=26,
            pre_solidify_cb=_capture_crew_collar,
            extra_clearance_gl=V_bot_gl,
            extra_min_clear=0.0030,
            drape=top_drape,
        )

        if collar_holder:
            add_mesh_part(collar_holder[0], top_col, 0.95)
        add_mesh_part(top_obj, top_col, 0.95, shade_attr="seam_ao", valley_darken=0.40)

        # Anatomical Sneakers + polar-fitted ankle socks
        for s in ("l", "r"):
            sock_top = B[f"foot_{s}"][1] + 0.055
            sk_obj = build_sock_cuff(base, s, 0.012, sock_top, off=0.0048)
            add_mesh_part(sk_obj, 0xd9dde5, 1.0)
            sole_o, up_o, lace_o = build_shoes_for_side(base, s, "sneaker", sole_h)
            for m_o, m_col, m_ck, m_ang in (
                (sole_o, 0xe3e6ec, 0.50, 45.0),
                (up_o, 0xd4d9e2 if is_f else 0x3a4252, 0.50, 0.0),
                (lace_o, 0xe8ebf0, 0.50, 42.0),
            ):
                if m_o is None:
                    continue
                V_m, t_m = extract_obj_arrays(m_o, split_angle_deg=m_ang)
                wd_m = compute_shoe_weights(V_m, base, s)
                parts_data.append((
                    V_m, t_m, wd_m,
                    np.tile(np.array(hex_to_linear_rgb(m_col), dtype=np.float32), (len(V_m), 1)),
                    np.full(len(V_m), m_ck, dtype=np.float32),
                ))

        def keep_body(Vb):
            k = np.ones(len(Vb), dtype=bool)
            # Delete covered torso/shoulder skin cleanly so body never pokes through when bending
            dx_n = Vb[:, 0] - B["neck_01"][0]
            dz_n = Vb[:, 2] - (B["neck_01"][2] + 0.006)
            d_neck_xy = np.hypot(dx_n, dz_n)
            center_w = 1.0 - 0.78 * smoothstep(0.048, 0.108, np.abs(dx_n))
            neck_dip_v = 0.026 if is_f else 0.022
            y_scoop = (neck_y + 0.005) - (0.42 * center_w) * np.maximum(-0.050, dz_n) - neck_dip_v * 0.32 * smoothstep(0.02, 0.09, dz_n) * center_w
            y_del_top = np.where(d_neck_xy < 0.112, y_scoop - 0.042, neck_y + 0.02)
            in_top = (Vb[:, 1] > top_hem + 0.012) & (Vb[:, 1] < y_del_top) & (base["w_arm"] < 0.50)
            k &= ~in_top
            arm_del = np.zeros(len(Vb), dtype=bool)
            for s in ("l", "r"):
                sh, el, ha = np.array(B[f"upperarm_{s}"]), np.array(B[f"lowerarm_{s}"]), np.array(B[f"hand_{s}"])
                L1, L2 = float(np.linalg.norm(el - sh)), float(np.linalg.norm(ha - el))
                s1 = np.dot(Vb - sh, (el - sh) / L1) / L1
                s2 = np.maximum(0.0, np.dot(Vb - el, (ha - el) / L2)) / L2
                t = np.where(s1 <= 1.0, s1, 1.0 + s2)
                on_a = base[f"w_arm_{s}"] > 0.25
                if is_long:
                    arm_del |= on_a & (t < 1.78)
                else:
                    arm_del |= on_a & (t < 0.51)
            k &= ~arm_del
            # Delete covered pelvis/legs inside shorts or pants cleanly
            in_pelvis = (Vb[:, 1] < waist_y - 0.008) & (Vb[:, 1] > B["thigh_l"][1] - 0.11) & (base["w_arm"] < 0.35)
            if not is_long:
                for s in ("l", "r"):
                    th, ca = np.array(B[f"thigh_{s}"]), np.array(B[f"calf_{s}"])
                    L1 = float(np.linalg.norm(ca - th))
                    t = np.dot(Vb - th, (ca - th) / L1) / L1
                    in_pelvis &= ~((base[f"w_leg_{s}"] > 0.35) & (t > shorts_leg_end - 0.045))
            k &= ~in_pelvis
            if is_long:
                leg_keep = np.zeros(len(Vb), dtype=bool)
                for s in ("l", "r"):
                    th, ca, fo = np.array(B[f"thigh_{s}"]), np.array(B[f"calf_{s}"]), np.array(B[f"foot_{s}"])
                    L1, L2 = float(np.linalg.norm(ca - th)), float(np.linalg.norm(fo - ca))
                    s1 = np.dot(Vb - th, (ca - th) / L1) / L1
                    s2 = np.maximum(0.0, np.dot(Vb - ca, (fo - ca) / L2)) / L2
                    t = np.where(s1 <= 1.0, s1, 1.0 + s2)
                    leg_keep |= ((base[f"w_leg_{s}"] > 0.35) & (t > 1.81))
                k &= ~((base["w_leg_l"] > 0.35) | (base["w_leg_r"] > 0.35)) | leg_keep
            # Delete foot & ankle skin covered by socks + shoes cleanly up to sock rim
            in_shoe = (Vb[:, 1] < B["foot_l"][1] + 0.046) & ((base["w_leg_l"] > 0.35) | (base["w_leg_r"] > 0.35))
            k &= ~in_shoe
            return k

    elif kind == "suit":
        is_f = base["gender"] == "female"
        waist_y = B["spine_01"][1] - 0.012
        # Tailored blazer length ending cleanly at upper hip so sitting/sprinting never clashes with thighs
        j_hem = B["pelvis"][1] - 0.042
        v_depth = 0.45 if is_f else 0.47
        v_width = 0.068 if is_f else 0.076
        v_bot_y = neck_y - v_depth * torso_len

        # 1. UNIFIED SKINNING (cloth_kind=0.95) across ALL suit upper layers so neck/collar/lapel/pocket/plastron/tie NEVER shear apart in posed leans!
        # Trim plastron strictly to V-neck opening (never extends below top button -> ZERO white poke-through in bends!)
        plastron = build_shirt_plastron(base, 0xe0ded8, y_bot_frac=(1.0 - v_depth) - 0.012, max_half_w=v_width + 0.004, z_off=0.0026)
        add_mesh_part(plastron, 0xe0ded8, 0.95)
        # Snug white dress-shirt back/side neck-base yoke tucked strictly inside the shirt collar & jacket neck
        n_yk = 32
        th_yk = np.linspace(math.pi * 0.5 + 0.88, math.pi * 2.5 - 0.88, n_yk)
        cx_yk, cz_yk = B["neck_01"][0], B["neck_01"][2] + 0.006
        rn_yk = body_polar_radius(base, neck_y + 0.006, th_yk, cx_yk, cz_yk, r_max=0.095)
        yk_rings = [
            np.column_stack([cx_yk + np.cos(th_yk) * (rn_yk - 0.005), np.full(n_yk, neck_y + 0.006), cz_yk + np.sin(th_yk) * (rn_yk - 0.005)]),
            np.column_stack([cx_yk + np.cos(th_yk) * (rn_yk + 0.006), np.full(n_yk, neck_y - 0.014), cz_yk + np.sin(th_yk) * (rn_yk + 0.006)]),
            np.column_stack([cx_yk + np.cos(th_yk) * (rn_yk + 0.016), np.full(n_yk, neck_y - 0.032), cz_yk + np.sin(th_yk) * (rn_yk + 0.016)]),
        ]
        V_yk = gltf_to_bl(np.vstack(yk_rings))
        f_yk = [(ir * n_yk + m, ir * n_yk + m + 1, (ir + 1) * n_yk + m + 1, (ir + 1) * n_yk + m)
                for ir in range(len(yk_rings) - 1) for m in range(n_yk - 1)]
        yoke_o = create_blender_obj("ShirtNeckYoke", V_yk, f_yk)
        apply_solidify(yoke_o, 0.0014, offset=-0.5, thickness_clamp=0.5)
        add_mesh_part(yoke_o, 0xe0ded8, 0.95)
        collar = build_folded_shirt_collar(
            base,
            neck_r=0.054 if is_f else 0.060,
            height=0.033 if is_f else 0.036,
            flare=0.0034,
            open_front_rad=0.070,
            y_lift=0.000 if is_f else 0.002,
            in_suit=True,
            support_objs=[plastron],
        )
        # Share the EXACT same continuous body weight field (0.95) as neck skin & suit collar so collar NEVER pulls away when neck bends!
        add_mesh_part(collar, 0xe0ded8, 0.95, split_angle_deg=40.0)
        tie = build_necktie(base, plastron, collar, v_bottom_y=v_bot_y)
        add_mesh_part(tie, 0x781f2c, 0.95, split_angle_deg=42.0)

        for s in ("l", "r"):
            V_c, f_c = make_limb_tube(
                base, s, True, s_start=1.64, s_end=1.88,
                off_fn=lambda u, th: 0.0048, n_s=10, n_a=24, cuff_min_ratio=0.80, cap_ends=False,
            )
            cuff_o = create_blender_obj(f"ShirtCuff_{s}", V_c, f_c)
            apply_solidify(cuff_o, 0.0022)
            add_mesh_part(cuff_o, 0xe0ded8, 0.95)

        # 2. Tailored straight suit trousers trimmed cleanly 1.8 cm under blazer hem (zero buried waist poke-through!)
        # v10.3: mid grey (male) / warm brown (female) instead of near-black navy, so seams, rolled edges and the
        # front overlap read in the shading (user request); trousers a touch darker than the jacket
        suit_col, suit_trim_col, suit_trouser_col, suit_btn_col = (
            (0x6e5646, 0x67503f, 0x624c3e, 0x3a2b22) if is_f else (0x5c626d, 0x565c67, 0x545964, 0x24272d))
        tr_drape = {"legs": {"round": 0.30, "taper": 0.14, "t0": 0.10, "t1": 1.89},
                    "tension": {"iters": 24, "max_in": 0.0012},
                    "seams": [{"kind": "leg_out", "y1": j_hem + 0.10, "depth": 0.0018, "sigma": 0.0045},
                              {"kind": "center_back", "torso_only": False, "y0": B["pelvis"][1] - 0.10, "depth": 0.0018, "sigma": 0.0045}]}
        trousers = build_bottom_garment(
            base, leg_end=1.89, waist_y=j_hem + 0.018, off_base=0.0036,
            min_cuff_r=0.049 if is_f else 0.053, solidify_t=0.0018, bridge_iters=38,
            drape=tr_drape,
        )
        add_mesh_part(trousers, suit_trouser_col, 1.0, shade_attr="seam_ao", valley_darken=0.45)
        V_trousers_gl, _ = extract_obj_arrays(trousers)

        # 3. Structured tailored blazer jacket (neck_r cleanly outside white shirt collar -> ZERO dark rim inside collar!)
        sh_y_s = 0.5 * (B["upperarm_l"][1] + B["upperarm_r"][1])
        j_drape = {
                "torso": {"k": 0.45 if is_f else 0.55, "slope": 0.80 if is_f else 0.60, "k_back": 0.30,
                          "slope_back": 1.00, "y_top": sh_y_s + 0.02, "y_bot": j_hem - 0.01},
                "arms": {"round": 0.28, "taper": 0.16, "t0": 0.22, "t1": 1.78},
                # chest canvas / wool: span pec underline, sternum, abs and spine grooves without adding bulk
                "tension": {"iters": 40, "max_in": 0.0015},
                "seams": [{"kind": "center_back", "y1": sh_y_s + 0.04, "depth": 0.0020, "sigma": 0.0045},
                          {"kind": "shoulder", "depth": 0.0016, "sigma": 0.0045}, {"kind": "armhole", "depth": 0.0018, "sigma": 0.0045},
                          {"kind": "side", "y1": sh_y_s - 0.06, "depth": 0.0016, "sigma": 0.0045}],
            }
        j_obj = build_top_garment(
            base,
            sleeve_end=1.78,
            hem_y=j_hem,
            off_base=0.0064,
            neck_r=0.058 if is_f else 0.064,
            neck_dip=0.024,
            v_depth=v_depth,
            v_width=v_width + 0.004,
            solidify_t=0.0022,
            hip_flare=0.0038,
            front_cutaway=0.024,
            bridge_iters=52,
            shoulder_pad=0.0034,
            extra_clearance_gl=V_trousers_gl,
            extra_min_clear=0.0020,
            drape=j_drape,
        )
        add_mesh_part(j_obj, suit_col, 0.95, shade_attr="seam_ao", valley_darken=0.50)
        lapels, front_btns, cuff_btns = build_suit_lapels_and_buttons(base, j_obj, v_bot_y, v_width, j_hem, collar_obj=collar)
        for lp in lapels:
            if lp.name == "SuitCollarAndLapels":
                # Same bespoke wool hue with crisp 3D edge & gorge seam AO (0.95 -> identical weights to j_obj!)
                add_mesh_part(lp, suit_col, 0.95, split_angle_deg=38.0, shade_attr="edge_ao", valley_darken=0.34)
            else:
                add_mesh_part(lp, suit_trim_col, 0.95, split_angle_deg=36.0)
        for bt in front_btns:
            add_mesh_part(bt, suit_btn_col, 0.62, split_angle_deg=42.0)
        for cb in cuff_btns:
            add_mesh_part(cb, suit_btn_col, 0.55, split_angle_deg=42.0)

        # 4. Anatomical Dress Oxford shoes + dark socks
        for s in ("l", "r"):
            sk_o = build_sock_cuff(base, s, 0.012, B[f"foot_{s}"][1] + 0.058, off=0.0046)
            add_mesh_part(sk_o, 0x1e2128, 1.0)
            sole_o, up_o, lace_o = build_shoes_for_side(base, s, "oxford", sole_h)
            for m_o, m_col, m_ck, m_ang in ((sole_o, 0x13151a, 0.50, 42.0), (up_o, 0x1b1e24, 0.40, 0.0), (lace_o, 0x14171d, 0.40, 42.0)):
                if m_o is None:
                    continue
                V_m, t_m = extract_obj_arrays(m_o, split_angle_deg=m_ang)
                wd_m = compute_shoe_weights(V_m, base, s)
                parts_data.append((
                    V_m, t_m, wd_m,
                    np.tile(np.array(hex_to_linear_rgb(m_col), dtype=np.float32), (len(V_m), 1)),
                    np.full(len(V_m), m_ck, dtype=np.float32),
                ))

        def keep_body(Vb):
            k = np.ones(len(Vb), dtype=bool)
            # Keep continuous neck & upper-clavicle skin down to neck_y - 0.036 inside d_neck_s < 0.072/0.080 so looking inside
            # the shirt collar during extreme neck bends NEVER reveals a jagged black body-deletion hole!
            d_neck_s = np.hypot(Vb[:, 0] - B["neck_01"][0], Vb[:, 2] - (B["neck_01"][2] + 0.006))
            neck_lim_s = 0.070 if is_f else 0.078
            in_trapezius = (Vb[:, 1] > j_hem + 0.014) & (Vb[:, 1] < neck_y + 0.016) & (d_neck_s > neck_lim_s) & (base["w_arm"] < 0.50)
            in_torso = (Vb[:, 1] > j_hem + 0.014) & (Vb[:, 1] < neck_y - 0.036) & (base["w_arm"] < 0.50)
            k &= ~(in_torso | in_trapezius)
            arm_del = np.zeros(len(Vb), dtype=bool)
            for s in ("l", "r"):
                sh, el, ha = np.array(B[f"upperarm_{s}"]), np.array(B[f"lowerarm_{s}"]), np.array(B[f"hand_{s}"])
                L1, L2 = float(np.linalg.norm(el - sh)), float(np.linalg.norm(ha - el))
                s1 = np.dot(Vb - sh, (el - sh) / L1) / L1
                s2 = np.maximum(0.0, np.dot(Vb - el, (ha - el) / L2)) / L2
                t = np.where(s1 <= 1.0, s1, 1.0 + s2)
                arm_del |= ((base[f"w_arm_{s}"] > 0.25) & (t < 1.82))
            k &= ~arm_del
            k &= ~((Vb[:, 1] < waist_y - 0.006) & (base["w_arm"] < 0.35))
            k &= ~((base["w_leg_l"] > 0.35) | (base["w_leg_r"] > 0.35))
            return k

    elif kind == "uniform":
        # Female Academy Uniform: white blouse + navy sleeveless vest (torso-only 0.72) + satin bow + sleek 16-pleat knife skirt + loafers
        waist_y = B["spine_01"][1] - 0.005
        vest_hem = B["pelvis"][1] + 0.045
        skirt_top = vest_hem + 0.014
        skirt_hem = hip_y - 0.57 * (hip_y - B["calf_l"][1])

        # 1. Seamless white blouse upper shell (sleeved upper 0.95 -> zero leg weights)
        sh_y = 0.5 * (B["upperarm_l"][1] + B["upperarm_r"][1])
        v_depth = 0.40
        v_width = 0.066
        v_bot_y_u = neck_y - v_depth * torso_len
        blouse_hem = min(sh_y - 0.14, v_bot_y_u - 0.045)
        # v10.3: the blouse read as bare skin (2 mm ease, cool white): round the sleeves into tubes, add sleeve /
        # armhole seams and use a warmer cotton white than the cool studio skin
        bl_drape = {"arms": {"round": 0.40, "taper": 0.12, "t0": 0.20, "t1": 1.84},
                    "tension": {"iters": 20, "max_in": 0.0008},
                    "seams": [{"kind": "armhole", "depth": 0.0014, "sigma": 0.0045}, {"kind": "shoulder", "depth": 0.0012, "sigma": 0.0045}]}
        # 1. White blouse: keep ONLY visible sleeves, shoulders & V-neck front (tucked deeply under vest armhole for zero gap!)
        blouse = build_top_garment(
            base,
            sleeve_end=1.84,
            hem_y=blouse_hem,
            off_base=0.0020,
            neck_r=0.055,
            neck_dip=0.008,
            solidify_t=0.0015,
            bridge_iters=22,
            post_smooth_iters=2,
            drape=bl_drape,
        )
        # Cut away hidden blouse torso buried strictly underneath the opaque navy vest so it can NEVER poke through!
        cx_u, cz_u = B["pelvis"][0], B["pelvis"][2]
        sh_x_u = 0.5 * (abs(B["upperarm_l"][0] - cx_u) + abs(B["upperarm_r"][0] - cx_u))

        def keep_visible_blouse(Vg):
            u_v = np.clip((Vg[:, 1] - v_bot_y_u) / max(0.05, neck_y - v_bot_y_u), 0.0, 1.0)
            hw_v = (u_v ** 0.88) * v_width + 0.022
            in_v_front = (Vg[:, 2] > cz_u + 0.01) & (Vg[:, 1] > v_bot_y_u - 0.022) & (np.abs(Vg[:, 0] - cx_u) < hw_v)
            # Keep blouse strictly on outer sleeves & top shoulder cap so raised/supine arms NEVER poke white fabric out of vest side!
            on_sh_arm = (np.abs(Vg[:, 0] - cx_u) > sh_x_u * 0.85) | (Vg[:, 1] > sh_y + 0.022)
            return np.where(in_v_front | on_sh_arm, 1.0, -1.0)

        cut_by_field(blouse, keep_visible_blouse)
        add_mesh_part(blouse, 0xf1ede4, 0.95, shade_attr="seam_ao", valley_darken=0.30)
        V_blouse_gl, _ = extract_obj_arrays(blouse)

        # 3. Slim modest dark safety shorts trimmed cleanly below skirt waistband & overlapping upper thigh skin with zero gap!
        safety = build_bottom_garment(
            base, leg_end=0.22, waist_y=skirt_top - 0.014, off_base=0.0018,
            solidify_t=0.0012, bridge_iters=26,
        )
        add_mesh_part(safety, 0x232730, 1.0)
        V_safety_gl, _ = extract_obj_arrays(safety)

        # 5. Sleek waist-hugging 16-pleat knife-pleated skirt (flare=0.034, cloth_kind=0.85 -> attachSkirtHelpers)
        skirt = build_pleated_skirt(
            base, y_top=skirt_top, y_hem=skirt_hem, n_pleats=16, flare=0.034,
            extra_clearance_gl=V_safety_gl, extra_min_clear=0.0038,
        )
        add_mesh_part(
            skirt, 0x364258, 0.85,
            w_override=lambda Vg: compute_skirt_weights(Vg - np.array([0.0, sole_h, 0.0]), base, skirt_top),
            split_angle_deg=38.0,
            shade_attr="ridge_mask",
            valley_darken=0.25,
        )
        V_skirt_gl, _ = extract_obj_arrays(skirt)

        vest_drape = {"tension": {"iters": 30, "max_in": 0.0012},
                      "seams": [{"kind": "center_back", "y1": sh_y + 0.02, "depth": 0.0016, "sigma": 0.0045}, {"kind": "shoulder", "depth": 0.0014, "sigma": 0.0045},
                                {"kind": "side", "y1": sh_y - 0.08, "depth": 0.0014, "sigma": 0.0045}]}
        # 5b. Body-hugging navy V-neck sweater vest (built BEFORE collar so collar leaf drapes 100% FLUSH onto vest & chest!)
        vest = build_top_garment(
            base, sleeve_end=0.0, hem_y=vest_hem, off_base=0.0072,
            neck_r=0.064, neck_dip=0.012, sleeveless=True, v_depth=v_depth, v_width=v_width,
            solidify_t=0.0020, hip_flare=0.0065, bridge_iters=28, post_smooth_iters=3,
            extra_clearance_gl=V_skirt_gl, extra_min_clear=0.0032,
            drape=vest_drape,
        )
        blouse_torso = V_blouse_gl[
            (np.abs(V_blouse_gl[:, 0] - B["pelvis"][0]) < 0.195)
            & (V_blouse_gl[:, 1] < sh_y + 0.030)
        ]
        if len(blouse_torso) > 50:
            enforce_body_clearance(vest, blouse_torso, 0.0036)
        add_mesh_part(vest, 0x2b3852, 0.72, shade_attr="seam_ao", valley_darken=0.40)
        for vt in build_vest_v_trim(base, vest, v_bot_y_u, v_width):
            add_mesh_part(vt, 0x26324a, 0.72)

        # Crisp turn-down blouse collar draped FLUSH over vest & anchored to spine_03 (0.78) so it NEVER flies up when lying down!
        collar = build_folded_shirt_collar(
            base,
            neck_r=0.054,
            height=0.028,
            flare=0.008,
            open_front_rad=0.20,
            y_lift=-0.002,
            in_suit=False,
            support_objs=[blouse, vest],
        )
        add_mesh_part(
            collar, 0xf1ede4, 0.78,
            w_override=lambda Vg: compute_collar_weights(Vg - np.array([0.0, sole_h, 0.0]), base, collar),
            split_angle_deg=40.0,
        )

        # 2. Satin crimson ribbon bow pinned cleanly to spine_03 (0.50 -> keeps rigid bow shape in all poses!)
        bow = build_ribbon_bow(base, blouse, collar)
        add_mesh_part(bow, 0x922536, 0.50, w_override=lambda Vg: [{"spine_03": 1.0} for _ in range(len(Vg))], split_angle_deg=45.0)

        # 6. Navy mid-calf school socks (polar-fitted, zero shin clipping!) + bespoke sculpted brown penny loafers
        sock_top = B["calf_l"][1] - 0.11
        for s in ("l", "r"):
            sk_o = build_sock_cuff(base, s, 0.012, sock_top, off=0.0052)
            add_mesh_part(sk_o, 0x262e40, 1.0)
            sole_o, up_o, strap_o = build_shoes_for_side(base, s, "loafer", sole_h)
            for m_o, m_col, m_ck, m_ang in ((sole_o, 0x1e1310, 0.50, 42.0), (up_o, 0x3b231b, 0.40, 0.0), (strap_o, 0x321d16, 0.40, 42.0)):
                if m_o is None:
                    continue
                V_m, t_m = extract_obj_arrays(m_o, split_angle_deg=m_ang)
                wd_m = compute_shoe_weights(V_m, base, s)
                parts_data.append((
                    V_m, t_m, wd_m,
                    np.tile(np.array(hex_to_linear_rgb(m_col), dtype=np.float32), (len(V_m), 1)),
                    np.full(len(V_m), m_ck, dtype=np.float32),
                ))

        def keep_body(Vb):
            k = np.ones(len(Vb), dtype=bool)
            # Delete covered torso + blouse sleeves + hips under safety shorts + socks/feet cleanly
            k &= ~((Vb[:, 1] > waist_y - 0.008) & (Vb[:, 1] < neck_y - 0.008) & (base["w_arm"] < 0.50))
            arm_del = np.zeros(len(Vb), dtype=bool)
            for s in ("l", "r"):
                sh, el, ha = np.array(B[f"upperarm_{s}"]), np.array(B[f"lowerarm_{s}"]), np.array(B[f"hand_{s}"])
                L1, L2 = float(np.linalg.norm(el - sh)), float(np.linalg.norm(ha - el))
                s1 = np.dot(Vb - sh, (el - sh) / L1) / L1
                s2 = np.maximum(0.0, np.dot(Vb - el, (ha - el) / L2)) / L2
                t = np.where(s1 <= 1.0, s1, 1.0 + s2)
                arm_del |= ((base[f"w_arm_{s}"] > 0.25) & (t < 1.79))
            k &= ~arm_del
            k &= ~((Vb[:, 1] < waist_y - 0.008) & (Vb[:, 1] > hip_y - 0.08) & (base["w_arm"] < 0.35))
            # Delete shin/ankle/foot skin cleanly up to 6 mm below sock top -> ZERO white shin notches!
            k &= ~((Vb[:, 1] < sock_top - 0.006) & ((base["w_leg_l"] > 0.35) | (base["w_leg_r"] > 0.35)))
            return k

    # Assemble exposed skin + eyes + all garment/shoe sub-meshes (vertex-disjoint for razor-sharp material/color boundaries)
    V_skin_all, tris_skin_all, w_skin_all, is_eye_skin = build_exposed_body_and_eyes(base, keep_body, sole_h)
    skin_rgb = np.ones((len(V_skin_all), 3), dtype=np.float32)
    skin_ck = np.zeros(len(V_skin_all), dtype=np.float32)

    all_V = [V_skin_all]
    all_tris = [tris_skin_all]
    all_w = list(w_skin_all)
    all_rgb = [skin_rgb]
    all_ck = [skin_ck]
    all_eye = [is_eye_skin]
    v_off = len(V_skin_all)

    for V_p, t_p, wd_p, rgb_p, ck_p in parts_data:
        all_V.append(V_p)
        all_tris.append(t_p + v_off)
        all_w.extend(wd_p)
        all_rgb.append(rgb_p)
        all_ck.append(ck_p)
        all_eye.append(np.zeros(len(V_p), dtype=bool))
        v_off += len(V_p)

    V_final = np.vstack(all_V)
    tris_final = np.vstack(all_tris)
    rgb_final = np.vstack(all_rgb)
    ck_final = np.concatenate(all_ck)
    eye_final = np.concatenate(all_eye)

    # Shift bone heights identically with sole_h
    adj_heads = {k: (v[0], v[1] + sole_h if k != "Root" else 0.0, v[2]) for k, v in B.items()}
    adj_tails = {k: (v[0], v[1] + sole_h if k != "Root" else 0.1, v[2]) for k, v in base["bone_tails"].items()}

    return rc.compile_mannequin_glb(
        out_path=OUT_DIR / f"{outfit_spec['key']}.glb",
        model_key=outfit_spec["key"],
        gender=base["gender"],
        verts=V_final,
        tris=tris_final,
        uvs=np.zeros((len(V_final), 2), dtype=np.float32),
        uv_tris=None,
        vert_wdicts=all_w,
        is_eye=eye_final,
        bone_heads=adj_heads,
        bone_tails=adj_tails,
        copyright_str="CC0 1.0 Universal (PoseStudio Clothed Mannequins based on Blender Studio Human Base Meshes)",
        generator_str="PoseStudio-Blender4.2-Clothed-v9.9",
        cavity_ao_strength=8.0,
        clothed=True,
        vert_rgb=rgb_final,
        vert_cloth_kind=ck_final,
        bake_morphs=False,
    )


SPECS = [
    {"key": "studio_male_tee_shorts", "gender": "male", "kind": "tee_shorts", "sole_h": 0.018},
    {"key": "studio_male_longsleeve_pants", "gender": "male", "kind": "longsleeve_pants", "sole_h": 0.018},
    {"key": "studio_male_suit", "gender": "male", "kind": "suit", "sole_h": 0.022},
    {"key": "studio_female_tee_shorts", "gender": "female", "kind": "tee_shorts", "sole_h": 0.017},
    {"key": "studio_female_longsleeve_pants", "gender": "female", "kind": "longsleeve_pants", "sole_h": 0.017},
    {"key": "studio_female_suit", "gender": "female", "kind": "suit", "sole_h": 0.021},
    {"key": "studio_female_uniform", "gender": "female", "kind": "uniform", "sole_h": 0.020},
]


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    only = None
    if "--only" in argv:
        idx = argv.index("--only")
        if idx + 1 < len(argv):
            only = set(argv[idx + 1].split(","))

    blend_path = next(SCRATCH_DIR.glob("hbm/**/human_base_meshes_bundle.blend"))
    selected = [s for s in SPECS if only is None or s["key"] in only]
    genders_needed = {s["gender"] for s in selected}

    bases = {}
    for g in sorted(genders_needed):
        print(f"\n=== Extracting base studio_{g} ===")
        bases[g] = extract_base_studio(blend_path, g)

    manifest = {}
    for spec in selected:
        print(f"\n=== Building {spec['key']} ===")
        info = build_outfit_character(bases[spec["gender"]], spec)
        manifest[spec["key"]] = info

    manifest_path = OUT_DIR / "clothed_manifest.json"
    if only is not None and manifest_path.exists():
        old = json.loads(manifest_path.read_text(encoding="utf-8"))
        old.update(manifest)
        manifest = old
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print("\nWrote clothed_manifest.json")


if __name__ == "__main__":
    main()
