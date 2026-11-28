"""Build Pro 59-bone Dynamic-Muscle GLB mannequins (male_pro.glb & female_pro.glb) without modifying male.glb / female.glb."""
import json
import math
import struct
from pathlib import Path

import fetch_and_build_assets as base

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = Path(__file__).resolve().parent / ".cache"
OUT_DIR = ROOT_DIR / "assets" / "models"

TARGET_NAMES = [
    "bicep_l",
    "bicep_r",
    "tricep_l",
    "tricep_r",
    "deltoid_l",
    "deltoid_r",
    "pec_l",
    "pec_r",
    "quad_knee_l",
    "quad_knee_r",
    "glute_hip_l",
    "glute_hip_r",
    "calf_l",
    "calf_r",
    "abs_crunch",
    "back_arch",
]


def gauss(x, mu, sig):
    d = (x - mu) / sig
    return math.exp(-0.5 * d * d)


def clamp(v, lo, hi):
    return lo if v < lo else (hi if v > hi else v)


def smoothstep(e0, e1, x):
    return base.smoothstep(e0, e1, x)


def project_seg(p, a, b):
    ab = base.v_sub(b, a)
    l2 = max(1e-8, base.v_dot(ab, ab))
    t = clamp(base.v_dot(base.v_sub(p, a), ab) / l2, 0.0, 1.0)
    closest = base.v_add(a, base.v_scale(ab, t))
    rad_vec = base.v_sub(p, closest)
    return t, base.v_len(rad_vec), rad_vec, base.v_norm(ab)


def apply_pro_sculpt_and_ao(verts, quads, normals, is_eye, height, gender, bone_heads, bone_tails):
    """360-degree planar, bony, and muscular anatomical sculpt + high-definition Cavity AO."""
    m_amp = 1.0 if gender == "male" else 0.42
    abs_amp = 1.0 if gender == "male" else 0.25

    u_lh, u_lt = bone_heads["upperarm_l"], bone_tails["upperarm_l"]
    u_rh, u_rt = bone_heads["upperarm_r"], bone_tails["upperarm_r"]
    l_lh, l_lt = bone_heads["lowerarm_l"], bone_tails["lowerarm_l"]
    l_rh, l_rt = bone_heads["lowerarm_r"], bone_tails["lowerarm_r"]

    for i, p in enumerate(verts):
        if is_eye[i]:
            continue
        x, y, z = p
        ax = abs(x)
        ry = y / height
        nx, ny, nz = normals[i]
        disp = 0.0

        # --- ANTERIOR TORSO & NECK ---
        if z > 0.015 and ax < 0.175:
            front_z = smoothstep(0.03, 0.08, z)
            # Sternocleidomastoid V-tendons & suprasternal notch
            if 0.815 <= ry <= 0.885:
                scm_x = 0.011 + 0.044 * ((ry - 0.820) / 0.055)
                disp += 0.0018 * (0.65 + 0.35 * m_amp) * gauss(ax, scm_x, 0.008) * smoothstep(0.818, 0.832, ry) * (1.0 - smoothstep(0.868, 0.882, ry))
                disp -= 0.0022 * gauss(ax, 0.0, 0.010) * gauss(ry, 0.822, 0.009) * front_z

            # Clavicle S-ridge & infraclavicular hollow
            clav_x = smoothstep(0.014, 0.038, ax) * (1.0 - smoothstep(0.115, 0.150, ax))
            clav_y = 0.819 - 0.011 * (ax / 0.13)
            disp += 0.0019 * (0.7 + 0.3 * m_amp) * clav_x * gauss(ry, clav_y, 0.008) * smoothstep(0.02, 0.055, z)
            disp -= 0.0012 * clav_x * gauss(ry, clav_y - 0.016, 0.009) * smoothstep(0.02, 0.055, z)

            # Linea alba & semilunaris
            if 0.53 <= ry <= 0.76:
                disp -= 0.0022 * (0.55 + 0.45 * abs_amp) * gauss(ax, 0.0, 0.009) * smoothstep(0.53, 0.57, ry) * (1.0 - smoothstep(0.71, 0.75, ry)) * front_z
                disp -= 0.0016 * (0.45 + 0.55 * m_amp) * gauss(ax, 0.064, 0.010) * smoothstep(0.54, 0.58, ry) * (1.0 - smoothstep(0.70, 0.73, ry)) * front_z

            # Male 6-pack + pectoralis + thoracic arch + serratus
            if gender == "male":
                if 0.55 <= ry <= 0.73:
                    rect_x = smoothstep(0.008, 0.020, ax) * (1.0 - smoothstep(0.048, 0.062, ax))
                    rect_y = smoothstep(0.555, 0.580, ry) * (1.0 - smoothstep(0.705, 0.728, ry))
                    inter = gauss(ry, 0.602, 0.006) + gauss(ry, 0.646, 0.006) + gauss(ry, 0.688, 0.006)
                    disp += 0.0028 * rect_x * rect_y * (1.0 - 0.94 * inter) * front_z
                pec_x = smoothstep(0.012, 0.032, ax) * (1.0 - smoothstep(0.115, 0.155, ax))
                disp += 0.0026 * pec_x * gauss(ry, 0.756, 0.018) * front_z
                disp -= 0.0020 * pec_x * gauss(ry, 0.726, 0.007) * front_z
                disp -= 0.0018 * gauss(ax, 0.0, 0.010) * gauss(ry, 0.758, 0.024) * front_z

            # Serratus anterior digitations & external oblique flank
            if 0.62 <= ry <= 0.73 and 0.085 <= ax <= 0.152:
                serr = math.sin((ry - 0.63) * 140.0)
                disp += 0.0012 * m_amp * serr * smoothstep(0.085, 0.105, ax) * (1.0 - smoothstep(0.135, 0.152, ax))
            if 0.53 <= ry <= 0.62 and 0.095 <= ax <= 0.155:
                disp += 0.0018 * m_amp * gauss(ry, 0.575, 0.022) * smoothstep(0.095, 0.115, ax)

            # ASIS bony hip points & Adonis iliac furrow
            if 0.51 <= ry <= 0.58:
                disp += 0.0017 * (0.6 + 0.4 * m_amp) * gauss(ax, 0.096, 0.015) * gauss(ry, 0.545, 0.014) * smoothstep(0.03, 0.08, z)
                iliac_y = 0.566 - 0.35 * max(0.0, 0.115 - ax)
                disp -= 0.0015 * (0.4 + 0.6 * m_amp) * smoothstep(0.045, 0.075, ax) * (1.0 - smoothstep(0.112, 0.140, ax)) * gauss(ry, iliac_y, 0.008) * smoothstep(0.02, 0.06, z)

        # --- POSTERIOR BACK & GLUTES (360-degree planar/bony form) ---
        if z < -0.02 and ax < 0.185:
            back_z = smoothstep(-0.025, -0.065, z)
            # C7 vertebra prominens
            disp += 0.0022 * (0.7 + 0.3 * m_amp) * gauss(ax, 0.0, 0.012) * gauss(ry, 0.835, 0.010) * back_z
            # Median spinal furrow (脊柱沟)
            if 0.54 <= ry <= 0.825:
                disp -= 0.0032 * (0.65 + 0.35 * m_amp) * gauss(ax, 0.0, 0.013) * smoothstep(0.54, 0.57, ry) * (1.0 - smoothstep(0.80, 0.825, ry)) * back_z
            # Erector spinae columns (竖脊肌)
            if 0.54 <= ry <= 0.76:
                er_x = smoothstep(0.016, 0.026, ax) * (1.0 - smoothstep(0.046, 0.060, ax))
                disp += 0.0025 * (0.55 + 0.45 * m_amp) * er_x * smoothstep(0.54, 0.58, ry) * (1.0 - smoothstep(0.72, 0.76, ry)) * back_z
            # Scapula spine, medial border & latissimus V-taper
            if 0.69 <= ry <= 0.815:
                disp += 0.0020 * (0.6 + 0.4 * m_amp) * smoothstep(0.042, 0.065, ax) * (1.0 - smoothstep(0.125, 0.150, ax)) * gauss(ry, 0.790, 0.011) * back_z
                disp += 0.0020 * (0.55 + 0.45 * m_amp) * gauss(ax, 0.068, 0.014) * smoothstep(0.70, 0.72, ry) * (1.0 - smoothstep(0.775, 0.795, ry)) * back_z
            if 0.63 <= ry <= 0.76 and 0.095 <= ax <= 0.175:
                disp += 0.0024 * m_amp * gauss(ry, 0.705, 0.036) * smoothstep(0.095, 0.120, ax) * back_z
            # Sacral dimples (腰窝) & infragluteal fold
            disp -= 0.0019 * (0.7 + 0.3 * m_amp) * gauss(ax, 0.038, 0.011) * gauss(ry, 0.536, 0.011) * back_z
            if 0.425 <= ry <= 0.460 and 0.025 <= ax <= 0.135:
                disp -= 0.0024 * gauss(ry, 0.438, 0.008) * back_z

        # --- PLANAR & BONY ARMS (upperarm + forearm + rectangular wrist) ---
        for uh, ut, lh, lt, sign in ((u_lh, u_lt, l_lh, l_lt, 1.0), (u_rh, u_rt, l_rh, l_rt, -1.0)):
            tu, ru, rvu, du = project_seg(p, uh, ut)
            if 0.03 < tu < 0.98 and ru < 0.082:
                # Deltoid V-insertion at t~0.44
                lat_w = max(0.0, nx * sign)
                disp += 0.0024 * m_amp * gauss(tu, 0.34, 0.16) * lat_w
                # Bicipital medial/lateral grooves
                disp -= 0.0015 * m_amp * gauss(abs(nz), 0.35, 0.25) * smoothstep(0.25, 0.42, tu) * (1.0 - smoothstep(0.75, 0.90, tu))
                # Posterior triceps flat aponeurosis & olecranon elbow bone tip
                if nz < -0.3:
                    disp += 0.0026 * (0.7 + 0.3 * m_amp) * smoothstep(0.84, 0.98, tu) * (-nz)
                    disp -= 0.0014 * m_amp * gauss(tu, 0.66, 0.12) * (-nz)

            tl, rl, rvl, dl = project_seg(p, lh, lt)
            if 0.02 < tl < 0.98 and rl < 0.068:
                # Proximal brachioradialis swell
                disp += 0.0024 * m_amp * gauss(tl, 0.24, 0.14) * max(0.0, nz + 0.3)
                # Flatten distal wrist dorsoventrally so wrist is bony & rectangular instead of round tube
                if tl > 0.72:
                    flat_w = smoothstep(0.72, 0.95, tl)
                    # Flatten along Z/Y palmar-dorsal normal, keep X/ulnar styloid bump
                    disp -= 0.0015 * flat_w * abs(nz)
                    if nx * sign > 0.45 and tl > 0.85:
                        disp += 0.0016 * (nx * sign) * smoothstep(0.85, 0.96, tl)

        # --- PLANAR & BONY LEGS (IT band flat, vastus medialis, patella, tibial crest, ankle malleolus) ---
        if ry < 0.48 and ax < 0.23:
            # IT band lateral flattening on outer thighs
            if 0.30 <= ry <= 0.46 and abs(nx) > 0.68:
                disp -= 0.0020 * (0.7 + 0.3 * m_amp) * smoothstep(0.68, 0.92, abs(nx)) * smoothstep(0.30, 0.34, ry) * (1.0 - smoothstep(0.42, 0.46, ry))
            # Vastus medialis teardrop (low inner quad) & patella shield
            if 0.25 <= ry <= 0.38 and z > 0.01:
                disp += 0.0026 * m_amp * gauss(ry, 0.308, 0.018) * smoothstep(0.02, 0.06, ax) * (1.0 - smoothstep(0.09, 0.12, ax)) * smoothstep(0.02, 0.07, z)
                disp += 0.0025 * (0.75 + 0.25 * m_amp) * gauss(ry, 0.282, 0.011) * smoothstep(0.45, 0.85, nz)
                disp -= 0.0012 * gauss(ry, 0.262, 0.008) * smoothstep(0.45, 0.85, nz)
                disp += 0.0015 * (0.7 + 0.3 * m_amp) * gauss(ry, 0.250, 0.008) * smoothstep(0.45, 0.85, nz)
            # Anterior tibial crest (sharp shin bone)
            if 0.085 <= ry <= 0.240 and nz > 0.60:
                disp += 0.0016 * (0.7 + 0.3 * m_amp) * smoothstep(0.60, 0.92, nz) * smoothstep(0.085, 0.11, ry) * (1.0 - smoothstep(0.21, 0.24, ry))
            # Asymmetric gastrocnemius calves (medial lower than lateral)
            if 0.13 <= ry <= 0.25 and z < -0.02 and nz < -0.35:
                calves_l_r = gauss(ry, 0.192, 0.024) if ax < 0.145 else gauss(ry, 0.212, 0.022)
                disp += 0.0030 * m_amp * calves_l_r * (-nz)
            # Achilles tendon narrowing & ankle malleolus bones
            if 0.042 <= ry <= 0.125:
                if abs(nx) > 0.55 and z < -0.01:
                    disp -= 0.0020 * (0.65 + 0.35 * m_amp) * smoothstep(0.55, 0.88, abs(nx)) * smoothstep(0.055, 0.08, ry) * (1.0 - smoothstep(0.105, 0.125, ry))
                # Medial malleolus higher (0.053), lateral lower (0.043)
                disp += 0.0022 * gauss(ry, 0.053, 0.007) * max(0.0, -nx * (1.0 if x > 0 else -1.0))
                disp += 0.0020 * gauss(ry, 0.043, 0.007) * max(0.0, nx * (1.0 if x > 0 else -1.0))

        if abs(disp) > 1e-6:
            p[0] += nx * disp
            p[1] += ny * disp
            p[2] += nz * disp

    final_normals = base.compute_smooth_normals(verts, quads)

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
        ao_vals[i] = max(0.60, min(1.0, 1.0 - concavity * 30.0))

    return final_normals, ao_vals


def sharpen_pro_weights(verts, wdicts, bone_heads, bone_tails):
    """Sharpen long-bone shaft rigidity and flexor joint creases so limbs don't bend like rubber hoses."""
    shaft_bones = (
        "upperarm_l", "upperarm_r", "lowerarm_l", "lowerarm_r",
        "thigh_l", "thigh_r", "calf_l", "calf_r",
    )
    for vid, wdict in enumerate(wdicts):
        if len(wdict) <= 1:
            continue
        p = verts[vid]
        dom_b = max(wdict.items(), key=lambda kv: kv[1])[0]

        sharpen_pow = 1.0
        if dom_b in shaft_bones:
            t, _, _, _ = project_seg(p, bone_heads[dom_b], bone_tails[dom_b])
            if 0.22 <= t <= 0.78:
                sharpen_pow = 1.35

        # Sharpen anterior hip inguinal crease, anterior elbow crease, posterior knee crease
        for s in ("l", "r"):
            hip_h = bone_heads[f"thigh_{s}"]
            if base.v_len(base.v_sub(p, hip_h)) < 0.085 and p[2] > hip_h[2] + 0.015:
                sharpen_pow = max(sharpen_pow, 1.45)
            elb_h = bone_heads[f"lowerarm_{s}"]
            if base.v_len(base.v_sub(p, elb_h)) < 0.065 and p[2] > elb_h[2] + 0.01:
                sharpen_pow = max(sharpen_pow, 1.40)
            knee_h = bone_heads[f"calf_{s}"]
            if base.v_len(base.v_sub(p, knee_h)) < 0.075 and p[2] < knee_h[2] - 0.01:
                sharpen_pow = max(sharpen_pow, 1.45)

        if sharpen_pow > 1.01:
            for k in list(wdict.keys()):
                wdict[k] = math.pow(wdict[k], sharpen_pow)
            tot = sum(wdict.values())
            if tot > 1e-9:
                for k in list(wdict.keys()):
                    wdict[k] /= tot


def build_muscle_morph_targets(
    verts, normals, quads, is_eye, height, gender, bone_heads, bone_tails, vert_faces
):
    """Compute 16 sparse Pose-Space Deformation (PSD) muscle & joint-corrective morph targets."""
    amp = 1.0 if gender == "male" else 0.62
    targets = {name: {} for name in TARGET_NAMES}

    def add_disp(tname, vid, vec):
        if is_eye[vid]:
            return
        cur = targets[tname].get(vid)
        if cur is None:
            targets[tname][vid] = [vec[0], vec[1], vec[2]]
        else:
            cur[0] += vec[0]
            cur[1] += vec[1]
            cur[2] += vec[2]

    for i, p in enumerate(verts):
        if is_eye[i]:
            continue
        x, y, z = p
        ax = abs(x)
        ry = y / height
        n = normals[i]

        # Per-side upper/lower limb & chest morphs
        for s, sign in (("l", 1.0), ("r", -1.0)):
            uh, ut = bone_heads[f"upperarm_{s}"], bone_tails[f"upperarm_{s}"]
            lh, lt = bone_heads[f"lowerarm_{s}"], bone_tails[f"lowerarm_{s}"]
            th, tt = bone_heads[f"thigh_{s}"], bone_tails[f"thigh_{s}"]
            ch, ct = bone_heads[f"calf_{s}"], bone_tails[f"calf_{s}"]

            tu, ru, rvu, du = project_seg(p, uh, ut)
            tl, rl, rvl, dl = project_seg(p, lh, lt)
            dist_elb = base.v_len(base.v_sub(p, lh))

            # 1. Bicep + brachioradialis bulge + olecranon elbow bone point + cubital fold
            if 0.18 < tu < 0.86 and ru < 0.085:
                # Anterior/medial face of humerus
                bicep_dir = base.v_norm((-sign * 0.22, 0.35, 0.91))
                front_dot = max(0.0, base.v_dot(n, bicep_dir))
                env = smoothstep(0.18, 0.38, tu) * (1.0 - smoothstep(0.68, 0.86, tu)) * front_dot
                if env > 1e-4:
                    vec = base.v_add(base.v_scale(n, 0.0095 * amp * env), base.v_scale(du, -0.0035 * amp * env))
                    add_disp(f"bicep_{s}", i, vec)
            if 0.04 < tl < 0.48 and rl < 0.070:
                brach_dot = max(0.0, base.v_dot(n, (sign * 0.45, 0.35, 0.82)))
                env = smoothstep(0.04, 0.16, tl) * (1.0 - smoothstep(0.34, 0.48, tl)) * brach_dot
                if env > 1e-4:
                    add_disp(f"bicep_{s}", i, base.v_scale(n, 0.0045 * amp * env))
            if dist_elb < 0.052:
                # Bony olecranon tip behind elbow (-Z, slightly -Y)
                back_dot = max(0.0, -n[2] * 0.85 - n[1] * 0.35)
                if back_dot > 0.1:
                    k_ole = math.exp(-((dist_elb / 0.026) ** 2)) * back_dot
                    add_disp(f"bicep_{s}", i, base.v_scale(n, 0.0052 * k_ole))
                # Anterior cubital fold tuck
                ant_dot = max(0.0, n[2] * 0.8 + n[1] * 0.3)
                if ant_dot > 0.15 and dist_elb < 0.042:
                    k_fold = math.exp(-((dist_elb / 0.022) ** 2)) * ant_dot
                    add_disp(f"bicep_{s}", i, base.v_scale(n, -0.0028 * k_fold))

            # 2. Tricep extension contraction
            if 0.22 < tu < 0.78 and ru < 0.085 and n[2] < -0.2:
                env = smoothstep(0.22, 0.38, tu) * (1.0 - smoothstep(0.60, 0.78, tu)) * (-n[2])
                if env > 1e-4:
                    add_disp(f"tricep_{s}", i, base.v_scale(n, 0.0055 * amp * env))

            # 3. Deltoid & axillary/pectoral lift when raising arm
            dist_sh = base.v_len(base.v_sub(p, uh))
            if dist_sh < 0.095 and (p[1] > uh[1] - 0.045):
                lat_up = max(0.0, n[0] * sign * 0.65 + n[1] * 0.75)
                k_del = math.exp(-((dist_sh / 0.058) ** 2)) * lat_up
                if k_del > 1e-4:
                    add_disp(f"deltoid_{s}", i, (n[0] * 0.0065 * amp * k_del, (n[1] * 0.005 + 0.0045) * amp * k_del, n[2] * 0.005 * amp * k_del))
            if x * sign > 0.03 and 0.72 <= ry <= 0.82 and p[2] > 0.02:
                k_pec_lift = smoothstep(0.03, 0.12, x * sign) * (1.0 - smoothstep(0.14, 0.20, x * sign)) * gauss(ry, 0.765, 0.028)
                if k_pec_lift > 1e-4:
                    add_disp(f"deltoid_{s}", i, (0.0, 0.0075 * k_pec_lift, 0.0015 * amp * k_pec_lift))

            # 4. Pectoral medial contraction
            if x * sign > 0.012 and x * sign < 0.145 and 0.72 <= ry <= 0.81 and p[2] > 0.04:
                k_pec = smoothstep(0.012, 0.038, x * sign) * (1.0 - smoothstep(0.115, 0.145, x * sign)) * gauss(ry, 0.758, 0.024) * smoothstep(0.04, 0.08, p[2])
                if k_pec > 1e-4:
                    add_disp(f"pec_{s}", i, (-sign * 0.0025 * amp * k_pec, 0.0015 * amp * k_pec, 0.0052 * amp * k_pec))

            # 5. Quad & patella cap + popliteal crease during knee flexion
            tt_proj, rt, _, _ = project_seg(p, th, tt)
            if 0.20 < tt_proj < 0.88 and rt < 0.115 and n[2] > 0.15:
                env = smoothstep(0.20, 0.36, tt_proj) * (1.0 - smoothstep(0.74, 0.88, tt_proj)) * n[2]
                if env > 1e-4:
                    add_disp(f"quad_knee_{s}", i, base.v_scale(n, 0.0065 * amp * env))
            dist_knee = base.v_len(base.v_sub(p, ch))
            if dist_knee < 0.062:
                if n[2] > 0.25 and p[2] > ch[2] + 0.01:
                    k_pat = math.exp(-((dist_knee / 0.030) ** 2)) * n[2]
                    add_disp(f"quad_knee_{s}", i, (n[0] * 0.004 * k_pat, -0.0025 * k_pat, 0.0060 * k_pat))
                elif n[2] < -0.25 and p[2] < ch[2] - 0.01:
                    k_pop = math.exp(-((dist_knee / 0.028) ** 2)) * (-n[2])
                    add_disp(f"quad_knee_{s}", i, base.v_scale(n, -0.0038 * k_pop))

            # 6. Glute fullness & anterior inguinal hip crease during hip flexion
            dist_hip = base.v_len(base.v_sub(p, th))
            if dist_hip < 0.13 and x * sign > -0.01:
                if p[2] < th[2] - 0.025 and n[2] < -0.2:
                    k_gl = math.exp(-((dist_hip / 0.075) ** 2)) * (-n[2])
                    add_disp(f"glute_hip_{s}", i, (0.0, -0.0020 * k_gl, -0.0062 * amp * k_gl))
                elif p[2] > th[2] + 0.018 and dist_hip < 0.078 and n[2] > 0.2:
                    k_ing = math.exp(-((dist_hip / 0.040) ** 2)) * n[2]
                    add_disp(f"glute_hip_{s}", i, base.v_scale(n, -0.0040 * k_ing))

            # 7. Gastrocnemius calf contraction on plantarflexion
            tc, rc, _, _ = project_seg(p, ch, ct)
            if 0.12 < tc < 0.56 and rc < 0.085 and n[2] < -0.25:
                env = smoothstep(0.12, 0.24, tc) * (1.0 - smoothstep(0.44, 0.56, tc)) * (-n[2])
                if env > 1e-4:
                    add_disp(f"calf_{s}", i, (n[0] * 0.003 * amp * env, 0.0042 * amp * env, n[2] * 0.0062 * amp * env))

        # 8. Spinal flexion abs crunch & backward extension erector arch
        if 0.54 <= ry <= 0.73 and ax < 0.085 and z > 0.045 and n[2] > 0.25:
            k_abs = smoothstep(0.54, 0.58, ry) * (1.0 - smoothstep(0.69, 0.73, ry)) * (1.0 - smoothstep(0.045, 0.085, ax)) * n[2]
            if k_abs > 1e-4:
                add_disp("abs_crunch", i, base.v_scale(n, 0.0044 * amp * k_abs))
                add_disp("back_arch", i, base.v_scale(n, -0.0022 * k_abs))
        if 0.54 <= ry <= 0.77 and 0.015 <= ax <= 0.072 and z < -0.03 and n[2] < -0.25:
            k_er = smoothstep(0.54, 0.58, ry) * (1.0 - smoothstep(0.72, 0.77, ry)) * (-n[2])
            if k_er > 1e-4:
                add_disp("back_arch", i, base.v_scale(n, 0.0050 * amp * k_er))

    # Compute fast local normal deltas only on faces adjacent to displaced vertices
    results = {}
    for tname in TARGET_NAMES:
        dmap = targets[tname]
        if not dmap:
            results[tname] = ({}, {})
            continue
        disp_verts = list(verts)
        affected_faces = set()
        affected_verts = set()
        for vid, dv in dmap.items():
            disp_verts[vid] = [verts[vid][0] + dv[0], verts[vid][1] + dv[1], verts[vid][2] + dv[2]]
            for fi in vert_faces[vid]:
                affected_faces.add(fi)
                for qv, _ in quads[fi]:
                    affected_verts.add(qv)

        accum = {vi: [0.0, 0.0, 0.0] for vi in affected_verts}
        for fi in affected_faces:
            q = quads[fi]
            for tri in ((0, 1, 2), (0, 2, 3)):
                ia, ib, ic = q[tri[0]][0], q[tri[1]][0], q[tri[2]][0]
                a, b, c = disp_verts[ia], disp_verts[ib], disp_verts[ic]
                fn = base.v_cross(base.v_sub(b, a), base.v_sub(c, a))
                for idx in (ia, ib, ic):
                    accum[idx][0] += fn[0]
                    accum[idx][1] += fn[1]
                    accum[idx][2] += fn[2]

        dn_map = {}
        for vi, fn_sum in accum.items():
            # Only vertices directly displaced or immediate neighbors get normal adjustment
            if vi in dmap:
                nn = base.v_norm(fn_sum)
                dn = [nn[0] - normals[vi][0], nn[1] - normals[vi][1], nn[2] - normals[vi][2]]
                if base.v_len(dn) > 0.003:
                    dn_map[vi] = dn

        results[tname] = (dmap, dn_map)

    return results


def build_pro_glb(gender: str, morph_blend: list[tuple[str, float]], out_path: Path, post_scale: float):
    base_verts, base_uvs, groups_faces, groups_verts = base.load_base_obj(CACHE_DIR / "base.obj")
    rig_data = json.loads((CACHE_DIR / "rig.game_engine.json").read_text(encoding="utf-8"))
    weights_json = json.loads((CACHE_DIR / "weights.game_engine.json").read_text(encoding="utf-8"))
    weight_map = weights_json["weights"]

    verts = [list(v) for v in base_verts]
    for fname, weight in morph_blend:
        if abs(weight) < 1e-6:
            continue
        deltas = base.load_target_gz(CACHE_DIR / fname)
        for idx, (dx, dy, dz) in deltas.items():
            if idx < len(verts):
                verts[idx][0] += dx * weight
                verts[idx][1] += dy * weight
                verts[idx][2] += dz * weight

    scale = 0.1 * post_scale
    for v in verts:
        v[0] *= scale
        v[1] *= scale
        v[2] *= scale

    body_v_indices = sorted(groups_verts["body"])
    min_y = min(verts[i][1] for i in body_v_indices)
    max_y = max(verts[i][1] for i in body_v_indices)
    height = max_y - min_y
    for v in verts:
        v[1] -= min_y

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
        bone_heads[b] = base.resolve_bone_point(info["head"], verts, groups_verts)
        bone_tails[b] = base.resolve_bone_point(info["tail"], verts, groups_verts)
        parents_map[b] = info["parent"]
    bone_heads["Root"] = (0.0, 0.0, 0.0)

    base_world_mats, rest_elbow_deg = base.build_biomechanical_axes(ordered_base, bone_heads, bone_tails)

    base_wdicts = [{} for _ in range(len(verts))]
    for bname, pairs in weight_map.items():
        if bname not in base_world_mats:
            continue
        for vid, wval in pairs:
            if vid < len(base_wdicts) and wval > 1e-6:
                base_wdicts[vid][bname] = base_wdicts[vid].get(bname, 0.0) + float(wval)

    is_eye_orig = [False] * len(verts)
    for eye_group in ("helper-l-eye", "helper-r-eye"):
        for vid in groups_verts.get(eye_group, ()):
            is_eye_orig[vid] = True
            base_wdicts[vid] = {"head": 1.0}

    combined_quads = (
        list(groups_faces["body"])
        + list(groups_faces.get("helper-l-eye", []))
        + list(groups_faces.get("helper-r-eye", []))
    )

    sub_verts, sub_uvs, sub_quads, sub_wdicts, sub_is_eye = base.subdivide_catmull_clark(
        verts, base_uvs, combined_quads, base_wdicts, is_eye_orig
    )

    prelim_normals = base.compute_smooth_normals(sub_verts, sub_quads)
    sub_normals, ao_vals = apply_pro_sculpt_and_ao(
        sub_verts, sub_quads, prelim_normals, sub_is_eye, height, gender, bone_heads, bone_tails
    )

    # Sharpen bone-shaft rigidity & joint creases BEFORE twist/roll weight splitting
    sharpen_pro_weights(sub_verts, sub_wdicts, bone_heads, bone_tails)

    ordered_bones, parents_map, world_mats = base.add_twist_roll_bones_and_weights(
        ordered_base, parents_map, base_world_mats, bone_heads, bone_tails, sub_verts, sub_wdicts
    )
    bone_to_idx = {b: i for i, b in enumerate(ordered_bones)}
    children_map = {b: [] for b in ordered_bones}
    for b in ordered_bones:
        p = parents_map[b]
        if p:
            children_map[p].append(b)
    inv_bind_matrices = [base.mat4_to_col_major(base.mat4_rigid_inv(world_mats[b])) for b in ordered_bones]

    # Build vertex->faces lookup on sub_quads for fast morph normal recomputation
    vert_faces = [[] for _ in range(len(sub_verts))]
    for fi, q in enumerate(sub_quads):
        for qv, _ in q:
            vert_faces[qv].append(fi)

    morph_results = build_muscle_morph_targets(
        sub_verts, sub_normals, sub_quads, sub_is_eye, height, gender, bone_heads, bone_tails, vert_faces
    )

    arm_bones = {
        "clavicle_l", "clavicle_r",
        "upperarm_l", "upperarm_r", "upperarm_roll_l", "upperarm_roll_r",
        "lowerarm_l", "lowerarm_r", "lowerarm_twist_l", "lowerarm_twist_r",
        "hand_l", "hand_r",
    }
    vert_joints, vert_weights, vert_is_arm = [], [], []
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
            j, w = [0, 0, 0, 0], [0.0, 0.0, 0.0, 0.0]
            for k, (bi, wi) in enumerate(inf):
                j[k] = bi
                w[k] = wi / total if total > 1e-9 else (1.0 if k == 0 else 0.0)
            vert_joints.append(j)
            vert_weights.append(w)
            vert_is_arm.append(1.0 if ordered_bones[j[0]] in arm_bones else 0.0)

    out_pos, out_norm, out_uv, out_col, out_joints, out_weights, out_indices = [], [], [], [], [], [], []
    out_orig_vi = []
    vert_cache = {}

    def get_vertex(vi, ti):
        key = (vi, ti)
        existing = vert_cache.get(key)
        if existing is not None:
            return existing
        idx = len(out_pos)
        vert_cache[key] = idx
        out_orig_vi.append(vi)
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

    buf = bytearray()

    def append_bytes(raw: bytes, align=4):
        pad = (-len(buf)) % align
        if pad:
            buf.extend(b"\x00" * pad)
        offset = len(buf)
        buf.extend(raw)
        return offset, len(raw)

    bv_pos = append_bytes(struct.pack(f"<{len(out_pos)*3}f", *(c for p in out_pos for c in p)))
    bv_norm = append_bytes(struct.pack(f"<{len(out_norm)*3}f", *(c for n in out_norm for c in n)))
    bv_uv = append_bytes(struct.pack(f"<{len(out_uv)*2}f", *(c for u in out_uv for c in u)))
    bv_col = append_bytes(struct.pack(f"<{len(out_col)*3}f", *(c for cl in out_col for c in cl)))
    bv_joint = append_bytes(struct.pack(f"<{len(out_joints)*4}H", *(c for j in out_joints for c in j)))
    bv_weight = append_bytes(struct.pack(f"<{len(out_weights)*4}f", *(c for w in out_weights for c in w)))
    bv_idx = append_bytes(struct.pack(f"<{len(out_indices)}I", *out_indices))
    bv_ibm = append_bytes(struct.pack(f"<{len(inv_bind_matrices)*16}f", *(val for m in inv_bind_matrices for val in m)))

    pos_min = [min(p[k] for p in out_pos) for k in range(3)]
    pos_max = [max(p[k] for p in out_pos) for k in range(3)]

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
    accessors = [
        {"bufferView": 0, "componentType": 5126, "count": len(out_pos), "type": "VEC3", "min": pos_min, "max": pos_max},
        {"bufferView": 1, "componentType": 5126, "count": len(out_norm), "type": "VEC3"},
        {"bufferView": 2, "componentType": 5126, "count": len(out_uv), "type": "VEC2"},
        {"bufferView": 3, "componentType": 5126, "count": len(out_col), "type": "VEC3"},
        {"bufferView": 4, "componentType": 5123, "count": len(out_joints), "type": "VEC4"},
        {"bufferView": 5, "componentType": 5126, "count": len(out_weights), "type": "VEC4"},
        {"bufferView": 6, "componentType": 5125, "count": len(out_indices), "type": "SCALAR"},
        {"bufferView": 7, "componentType": 5126, "count": len(inv_bind_matrices), "type": "MAT4"},
    ]

    # Append 16 sparse morph targets (POSITION + NORMAL)
    primitive_targets = []
    for tname in TARGET_NAMES:
        dmap, dn_map = morph_results[tname]
        p_idx, p_vals = [], []
        n_idx, n_vals = [], []
        for out_i, sub_vi in enumerate(out_orig_vi):
            dp = dmap.get(sub_vi)
            if dp is not None and (abs(dp[0]) > 1.8e-4 or abs(dp[1]) > 1.8e-4 or abs(dp[2]) > 1.8e-4):
                p_idx.append(out_i)
                p_vals.append(dp)
            dn = dn_map.get(sub_vi)
            if dn is not None and (abs(dn[0]) > 0.003 or abs(dn[1]) > 0.003 or abs(dn[2]) > 0.003):
                n_idx.append(out_i)
                n_vals.append(dn)

        # Ensure at least 1 entry so sparse accessor is strictly valid
        if not p_idx:
            p_idx = [0]
            p_vals = [[0.0, 0.0, 0.0]]
        if not n_idx:
            n_idx = [0]
            n_vals = [[0.0, 0.0, 0.0]]

        bv_pi = append_bytes(struct.pack(f"<{len(p_idx)}I", *p_idx))
        bv_pv = append_bytes(struct.pack(f"<{len(p_vals)*3}f", *(c for v in p_vals for c in v)))
        pi_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_pi[0], "byteLength": bv_pi[1]})
        pv_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_pv[0], "byteLength": bv_pv[1]})

        p_min = [min(0.0, min(v[k] for v in p_vals)) for k in range(3)]
        p_max = [max(0.0, max(v[k] for v in p_vals)) for k in range(3)]
        pos_acc_idx = len(accessors)
        accessors.append({
            "componentType": 5126,
            "count": len(out_pos),
            "type": "VEC3",
            "min": p_min,
            "max": p_max,
            "sparse": {
                "count": len(p_idx),
                "indices": {"bufferView": pi_bv_idx, "componentType": 5125},
                "values": {"bufferView": pv_bv_idx},
            },
        })

        bv_ni = append_bytes(struct.pack(f"<{len(n_idx)}I", *n_idx))
        bv_nv = append_bytes(struct.pack(f"<{len(n_vals)*3}f", *(c for v in n_vals for c in v)))
        ni_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_ni[0], "byteLength": bv_ni[1]})
        nv_bv_idx = len(buffer_views)
        buffer_views.append({"buffer": 0, "byteOffset": bv_nv[0], "byteLength": bv_nv[1]})

        norm_acc_idx = len(accessors)
        accessors.append({
            "componentType": 5126,
            "count": len(out_norm),
            "type": "VEC3",
            "sparse": {
                "count": len(n_idx),
                "indices": {"bufferView": ni_bv_idx, "componentType": 5125},
                "values": {"bufferView": nv_bv_idx},
            },
        })

        primitive_targets.append({"POSITION": pos_acc_idx, "NORMAL": norm_acc_idx})

    nodes = []
    for b in ordered_bones:
        p = parents_map[b]
        local_m = base.mat4_mul(base.mat4_rigid_inv(world_mats[p]), world_mats[b]) if p else world_mats[b]
        node = {
            "name": b,
            "translation": [local_m[0][3], local_m[1][3], local_m[2][3]],
            "rotation": base.mat3_to_quat(local_m),
        }
        if children_map[b]:
            node["children"] = [bone_to_idx[ch] for ch in children_map[b]]
        nodes.append(node)

    mesh_node_idx = len(nodes)
    nodes.append({"name": f"Mannequin_{gender}_Pro", "mesh": 0, "skin": 0})
    root_armature_idx = bone_to_idx["Root"]
    scene_root_idx = len(nodes)
    nodes.append({"name": f"PoseCharacter_{gender}_Pro", "children": [root_armature_idx, mesh_node_idx]})

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "PoseStudio-Pro-PSD-Compiler-v3",
            "copyright": "Derived from MakeHuman / MPFB2 CC0 Assets",
        },
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [scene_root_idx]}],
        "nodes": nodes,
        "skins": [
            {
                "name": "HumanRig_Pro_59",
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
                "name": f"BodyMesh_{gender}_Pro",
                "weights": [0.0] * len(TARGET_NAMES),
                "extras": {"targetNames": TARGET_NAMES},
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
                        "targets": primitive_targets,
                    }
                ],
            }
        ],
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

    shoulder_width = abs(bone_heads["upperarm_l"][0] - bone_heads["upperarm_r"][0])
    hip_width = abs(bone_heads["thigh_l"][0] - bone_heads["thigh_r"][0])
    print(
        f"Built {out_path.name}: verts={len(out_pos)}, tris={len(out_indices)//3}, "
        f"bones={len(ordered_bones)}, morphs={len(TARGET_NAMES)}, height={height:.3f}m, "
        f"shoulder_w={shoulder_width:.3f}m, hip_w={hip_width:.3f}m, size={total_len//1024}KB"
    )
    return {
        "file": out_path.name,
        "vertices": len(out_pos),
        "triangles": len(out_indices) // 3,
        "bones": len(ordered_bones),
        "morphTargets": TARGET_NAMES,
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

    male_pro_info = build_pro_glb("male", male_morphs, OUT_DIR / "male_pro.glb", post_scale=1.03)
    female_pro_info = build_pro_glb("female", female_morphs, OUT_DIR / "female_pro.glb", post_scale=0.985)

    manifest_path = OUT_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    models = manifest.get("models", {})
    models["male_pro"] = male_pro_info
    models["female_pro"] = female_pro_info
    manifest["models"] = models
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")
    print("Manifest updated:", manifest_path)


if __name__ == "__main__":
    main()
