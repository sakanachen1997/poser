"""Compile Blender Studio Human Base Meshes (CC0) into 59-bone 18-morph GLB mannequins."""
import heapq
import json
import math
import sys
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import rig_and_compile_glb as rc  # noqa: E402


MODELS_SPEC = [
    {
        "key": "studio_male",
        "gender": "male",
        "body_obj": "GEO-body_male_realistic",
        "eye_l": "GEO-body_male_realistic.eye.L",
        "eye_r": "GEO-body_male_realistic.eye.R",
        "target_height": 1.78,
        "multires_level": 1,
        "subsurf_level": 0,
        "smooth_groin": True,
    },
    {
        "key": "studio_female",
        "gender": "female",
        "body_obj": "GEO-body_female_realistic",
        "eye_l": "GEO-body_female_realistic.eye.L",
        "eye_r": "GEO-body_female_realistic.eye.R",
        "target_height": 1.66,
        "multires_level": 1,
        "subsurf_level": 0,
        "smooth_groin": False,
    },
]


def extract_eval_mesh_gltf(obj_name: str, multires_level: int | None, subsurf_level: int):
    import bpy
    import bmesh

    obj = bpy.data.objects[obj_name]
    for mod in list(obj.modifiers):
        if mod.type == "MULTIRES" and multires_level is not None:
            mod.levels = multires_level
            mod.sculpt_levels = multires_level
            mod.render_levels = multires_level

    if subsurf_level > 0 and not any(m.type in ("MULTIRES", "SUBSURF") for m in obj.modifiers):
        mod = obj.modifiers.new(name="Subsurf_Export", type="SUBSURF")
        mod.levels = subsurf_level
        mod.render_levels = subsurf_level

    depsgraph = bpy.context.evaluated_depsgraph_get()
    ev = obj.evaluated_get(depsgraph)
    mesh = ev.to_mesh()

    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.transform(bm, matrix=obj.matrix_world, verts=bm.verts)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()

    verts_blender = np.array([[v.co.x, v.co.y, v.co.z] for v in bm.verts], dtype=np.float64)
    tris = np.array([[f.verts[0].index, f.verts[1].index, f.verts[2].index] for f in bm.faces], dtype=np.int32)

    uv_layer = bm.loops.layers.uv.active
    uvs_list = []
    uv_cache = {}
    uv_tris = np.zeros((len(bm.faces), 3), dtype=np.int32)
    if uv_layer is not None:
        for fi, f in enumerate(bm.faces):
            for k in range(3):
                uv = f.loops[k][uv_layer].uv
                key = (round(float(uv.x), 5), round(1.0 - float(uv.y), 5))
                ti = uv_cache.get(key)
                if ti is None:
                    ti = len(uvs_list)
                    uv_cache[key] = ti
                    uvs_list.append([key[0], key[1]])
                uv_tris[fi, k] = ti
    else:
        uvs_list = [[0.0, 0.0]]
        uv_tris.fill(0)

    bm.free()
    ev.to_mesh_clear()
    return verts_blender, tris, np.array(uvs_list, dtype=np.float32), uv_tris


def _slice_center(V: np.ndarray, mask: np.ndarray, fallback):
    if not np.any(mask):
        return fallback
    pts = V[mask]
    return (float(pts[:, 0].mean()), float(pts[:, 1].mean()), float(pts[:, 2].mean()))


def _fit_left_fingers(V: np.ndarray, tris: np.ndarray, s_arm: np.ndarray, arm_mask: np.ndarray, s_wrist: float, wrist_pt):
    """Detect all 5 finger medial centerlines via hand geodesic graph & cross-section tracing."""
    hand_mask = arm_mask & (s_arm > s_wrist - 0.012)
    hand_vids = np.nonzero(hand_mask)[0]
    g2l = {int(g): i for i, g in enumerate(hand_vids)}
    n_h = len(hand_vids)

    adj = [[] for _ in range(n_h)]
    for t in tris:
        a, b, c = int(t[0]), int(t[1]), int(t[2])
        if a in g2l and b in g2l and c in g2l:
            la, lb, lc = g2l[a], g2l[b], g2l[c]
            for u, v in ((la, lb), (lb, lc), (lc, la)):
                d = float(np.linalg.norm(V[hand_vids[u]] - V[hand_vids[v]]))
                adj[u].append((v, d))
                adj[v].append((u, d))

    # Multi-source Dijkstra from wrist ring
    wrist_ring = np.nonzero(hand_mask & (np.abs(s_arm - s_wrist) < 0.012))[0]
    if len(wrist_ring) == 0:
        wrist_ring = hand_vids[np.argsort(s_arm[hand_vids])[:12]]

    def dijkstra(sources):
        dist = np.full(n_h, np.inf, dtype=np.float64)
        pq = []
        for s in sources:
            dist[s] = 0.0
            heapq.heappush(pq, (0.0, int(s)))
        while pq:
            d, u = heapq.heappop(pq)
            if d > dist[u]:
                continue
            for v, w in adj[u]:
                nd = d + w
                if nd < dist[v]:
                    dist[v] = nd
                    heapq.heappush(pq, (nd, v))
        return dist

    geo_wrist = dijkstra([g2l[int(g)] for g in wrist_ring])
    finite = np.isfinite(geo_wrist)
    max_geo = float(np.max(geo_wrist[finite])) if np.any(finite) else 0.16

    # Local maxima of geo_wrist with greedy 15mm NMS -> 5 fingertips
    cand = np.nonzero(finite & (geo_wrist > 0.045))[0]
    local_max = []
    for u in cand:
        du = geo_wrist[u]
        if all(du >= geo_wrist[v] - 1e-6 for v, _ in adj[u]):
            local_max.append((du, u))
    local_max.sort(reverse=True)

    tips = []
    for du, u in local_max:
        pu = V[hand_vids[u]]
        if all(np.linalg.norm(pu - V[hand_vids[t]]) > 0.014 for t in tips):
            tips.append(u)
            if len(tips) == 5:
                break

    if len(tips) < 5:
        # Relax local-max condition and take greedy 14mm NMS farthest peaks
        order = cand[np.argsort(-geo_wrist[cand])]
        for u in order:
            if u in tips:
                continue
            pu = V[hand_vids[u]]
            if all(np.linalg.norm(pu - V[hand_vids[t]]) > 0.014 for t in tips):
                tips.append(int(u))
                if len(tips) == 5:
                    break

    # Identify thumb vs index/middle/ring/pinky
    # Thumb has smallest geo_wrist OR is most anterior (+Z) and medial (-X) relative to other tips
    tip_geos = np.array([geo_wrist[t] for t in tips])
    tip_pts = np.array([V[hand_vids[t]] for t in tips])
    # Score thumb-likeness: shortest distance from wrist & forward (+Z)
    thumb_idx = int(np.argmin(tip_geos - 0.5 * (tip_pts[:, 2] - tip_pts[:, 2].mean())))
    other_idxs = [i for i in range(5) if i != thumb_idx]
    # Sort the 4 fingers along the palm width vector (index -> pinky: anterior +Z -> posterior -Z)
    other_idxs.sort(key=lambda i: -tip_pts[i, 2])
    ordered_tips = [tips[thumb_idx]] + [tips[i] for i in other_idxs]
    finger_names = ["thumb", "index", "middle", "ring", "pinky"]

    # Voronoi partition from the 5 tips
    d_from_tips = np.vstack([dijkstra([t]) for t in ordered_tips])
    owner = np.argmin(d_from_tips, axis=0)

    bones = {}
    for fi, fname in enumerate(finger_names):
        tip_local = ordered_tips[fi]
        tip_pos = V[hand_vids[tip_local]]
        tip_geo = float(geo_wrist[tip_local])
        f_mask = finite & (owner == fi)
        f_pts = V[hand_vids[f_mask]]
        f_geos = geo_wrist[f_mask]

        # Anatomical MCP / PIP / DIP ratios along wrist-to-tip geodesic
        # (prevents Voronoi bleed near knuckles from collapsing proximal phalanges)
        if fname == "thumb":
            fracs_geo = [0.34, 0.56, 0.78, 0.97]
        else:
            fracs_geo = [0.49, 0.71, 0.86, 0.97]
        joint_pts = []
        for fr in fracs_geo:
            tg = fr * tip_geo
            band = f_mask & (np.abs(geo_wrist - tg) < max(0.007, tip_geo * 0.065))
            if np.sum(band) >= 3:
                joint_pts.append(V[hand_vids[band]].mean(axis=0))
            else:
                joint_pts.append(np.asarray(wrist_pt) * (1.0 - fr) + tip_pos * fr)

        # Ensure strictly progressive segments
        for seg_i in range(3):
            bname = f"{fname}_0{seg_i + 1}_l"
            h_pt = joint_pts[seg_i]
            t_pt = joint_pts[seg_i + 1]
            bones[bname] = (
                (float(h_pt[0]), float(h_pt[1]), float(h_pt[2])),
                (float(t_pt[0]), float(t_pt[1]), float(t_pt[2])),
            )

    return bones


def fit_53_bones(V: np.ndarray, tris: np.ndarray, eye_l_center, eye_r_center):
    """Detect all 53 canonical anatomical joint positions inside the normalized glTF mesh."""
    H = float(V[:, 1].max() - V[:, 1].min())
    eye_y = 0.5 * (eye_l_center[1] + eye_r_center[1])
    eye_z = 0.5 * (eye_l_center[2] + eye_r_center[2])

    # 1. Exact groin cleft (lowest point of midline |x| < 0.008*H above 0.36*H)
    mid_pelvis = (np.abs(V[:, 0]) < 0.008 * H) & (V[:, 1] > 0.36 * H) & (V[:, 1] < 0.56 * H)
    groin_y = float(V[mid_pelvis, 1].min()) if np.any(mid_pelvis) else 0.44 * H

    # 2. Neck minimum width & torso centerlines
    best_neck_y = 0.835 * H
    best_neck_w = 999.0
    for yy in np.linspace(0.76 * H, 0.89 * H, 40):
        sl = (np.abs(V[:, 1] - yy) < 0.008 * H) & (np.abs(V[:, 0]) < 0.11 * H)
        if np.sum(sl) > 10:
            w = float(V[sl, 0].max() - V[sl, 0].min())
            if w < best_neck_w:
                best_neck_w = w
                best_neck_y = float(yy)

    clavicle_y = best_neck_y - 0.032 * H
    pelvis_y = groin_y + 0.048 * H
    sp1_y = pelvis_y + (clavicle_y - pelvis_y) * 0.18
    sp2_y = pelvis_y + (clavicle_y - pelvis_y) * 0.44
    sp3_y = pelvis_y + (clavicle_y - pelvis_y) * 0.72

    def torso_pt(yy, half_w=0.07):
        sl = (np.abs(V[:, 1] - yy) < 0.015 * H) & (np.abs(V[:, 0]) < half_w * H)
        c = _slice_center(V, sl, (0.0, yy, 0.0))
        return (0.0, float(yy), c[2])

    pelvis_h = torso_pt(pelvis_y, 0.09)
    sp1_h = torso_pt(sp1_y, 0.08)
    sp2_h = torso_pt(sp2_y, 0.08)
    sp3_h = torso_pt(sp3_y, 0.08)
    neck_h = torso_pt(clavicle_y, 0.055)
    neck_mid_c = torso_pt(best_neck_y, 0.045)
    head_h = (0.0, float(best_neck_y + 0.025 * H), float(neck_mid_c[2] + 0.008 * H))
    head_t = (0.0, float(eye_y + 0.055 * H), float(eye_z - 0.040 * H))

    # 3. Armpit cleft -> shoulder / elbow / wrist (scan downward from 0.76H to 0.58H)
    armpit_x = 0.14 * H
    armpit_y = 0.69 * H
    for yy in np.linspace(0.76 * H, 0.58 * H, 38):
        sl = (np.abs(V[:, 1] - yy) < 0.010 * H) & (V[:, 0] > 0.02)
        if np.sum(sl) < 12:
            continue
        xs = np.sort(V[sl, 0])
        gaps = np.diff(xs)
        if np.max(gaps) > 0.020:
            gi = int(np.argmax(gaps))
            armpit_x = float(xs[gi])
            armpit_y = float(yy)
            break

    sh_y = min(clavicle_y - 0.010 * H, armpit_y + 0.062 * H)
    sh_x = armpit_x + 0.016 * H
    sh_slice = (np.abs(V[:, 0] - sh_x) < 0.025 * H) & (np.abs(V[:, 1] - sh_y) < 0.025 * H)
    sh_c = _slice_center(V, sh_slice, (sh_x, sh_y, 0.0))
    sh_pt = (sh_x, sh_y, sh_c[2])

    clav_h = (0.022 * H, clavicle_y, sh_pt[2] + 0.02 * H)

    # Left arm vertices: single connected component containing max_x (hand tip) inside x > armpit_x + 0.006
    arm_cand = (V[:, 0] > armpit_x + 0.006) & (V[:, 1] < sh_y + 0.06 * H) & (V[:, 1] > 0.28 * H)
    seed_tip = int(np.argmax(np.where(arm_cand, V[:, 0], -1e9)))
    arm_mask = np.zeros(len(V), dtype=bool)
    adj_full = [[] for _ in range(len(V))]
    for a, b, c in tris:
        if arm_cand[a] and arm_cand[b]:
            adj_full[a].append(b); adj_full[b].append(a)
        if arm_cand[b] and arm_cand[c]:
            adj_full[b].append(c); adj_full[c].append(b)
        if arm_cand[c] and arm_cand[a]:
            adj_full[c].append(a); adj_full[a].append(c)
    stack = [seed_tip]
    arm_mask[seed_tip] = True
    while stack:
        u = stack.pop()
        for w in adj_full[u]:
            if not arm_mask[w]:
                arm_mask[w] = True
                stack.append(w)
    arm_pts = V[arm_mask]
    # Primary arm axis via furthest distal arm tip
    dists_sh = np.linalg.norm(arm_pts - np.asarray(sh_pt), axis=1)
    far_pts = arm_pts[dists_sh > np.percentile(dists_sh, 92)]
    d_arm = far_pts.mean(axis=0) - np.asarray(sh_pt)
    d_arm /= max(1e-9, float(np.linalg.norm(d_arm)))

    s_arm = np.dot(V - np.asarray(sh_pt), d_arm)
    s_max = float(s_arm[arm_mask].max())

    # Wrist = narrowest cross-section span in s ∈ [0.56*s_max, 0.85*s_max]
    best_w_span = 999.0
    s_wrist = 0.75 * s_max
    for ss in np.linspace(0.56 * s_max, 0.85 * s_max, 45):
        sl = arm_mask & (np.abs(s_arm - ss) < 0.010)
        if np.sum(sl) >= 6:
            pts = V[sl]
            c = pts.mean(axis=0)
            rad = float(np.percentile(np.linalg.norm(pts - c, axis=1), 90))
            if rad < best_w_span:
                best_w_span = rad
                s_wrist = float(ss)

    s_elbow = 0.525 * s_wrist
    elb_pt = _slice_center(V, arm_mask & (np.abs(s_arm - s_elbow) < 0.016), tuple(np.asarray(sh_pt) + d_arm * s_elbow))
    wrist_pt = _slice_center(V, arm_mask & (np.abs(s_arm - s_wrist) < 0.012), tuple(np.asarray(sh_pt) + d_arm * s_wrist))

    finger_bones_l = _fit_left_fingers(V, tris, s_arm, arm_mask, s_wrist, wrist_pt)
    hand_tail_l = finger_bones_l["middle_01_l"][0]

    # 4. Left leg: thigh -> knee -> ankle -> ball (exclude arms completely)
    leg_mask = (V[:, 0] > 0.002) & (~arm_mask) & (V[:, 0] < armpit_x + 0.01) & (V[:, 1] < pelvis_y + 0.02 * H)
    hip_y = groin_y + 0.045 * H
    thigh_top_sl = leg_mask & (np.abs(V[:, 1] - (groin_y - 0.028 * H)) < 0.015 * H)
    thigh_top_c = _slice_center(V, thigh_top_sl, (0.055 * H, hip_y, pelvis_h[2]))
    hip_pt = (thigh_top_c[0], float(hip_y), thigh_top_c[2])

    knee_y = 0.282 * H
    knee_pt = _slice_center(V, leg_mask & (np.abs(V[:, 1] - knee_y) < 0.016 * H), (hip_pt[0], knee_y, hip_pt[2]))

    # Ankle = narrowest cross-section in [0.03*H, 0.10*H]
    best_a_r = 999.0
    ankle_y = 0.050 * H
    for yy in np.linspace(0.030 * H, 0.095 * H, 28):
        sl = leg_mask & (np.abs(V[:, 1] - yy) < 0.008 * H)
        if np.sum(sl) >= 6:
            pts = V[sl]
            c = pts.mean(axis=0)
            rad = float(np.percentile(np.linalg.norm(pts - c, axis=1), 90))
            if rad < best_a_r:
                best_a_r = rad
                ankle_y = float(yy)
    ankle_pt = _slice_center(V, leg_mask & (np.abs(V[:, 1] - ankle_y) < 0.010 * H), (knee_pt[0], ankle_y, knee_pt[2]))

    foot_mask = leg_mask & (V[:, 1] < ankle_y + 0.008 * H)
    foot_pts = V[foot_mask]
    fz_min, fz_max = float(foot_pts[:, 2].min()), float(foot_pts[:, 2].max())
    ball_z = fz_min + 0.66 * (fz_max - fz_min)
    ball_sl = foot_mask & (np.abs(V[:, 2] - ball_z) < 0.018 * H)
    ball_c = _slice_center(V, ball_sl, (ankle_pt[0], 0.015 * H, ball_z))
    ball_h = (ball_c[0], 0.014 * H, ball_z)
    ball_t = (ball_c[0], 0.012 * H, fz_max - 0.014 * H)

    # Assemble 53 bones with exact L -> R mirror symmetry
    def mirror_x(pt):
        return (-pt[0], pt[1], pt[2])

    heads = {
        "Root": (0.0, 0.0, 0.0),
        "pelvis": pelvis_h,
        "spine_01": sp1_h,
        "spine_02": sp2_h,
        "spine_03": sp3_h,
        "neck_01": neck_h,
        "head": head_h,
        "clavicle_l": clav_h,
        "upperarm_l": sh_pt,
        "lowerarm_l": elb_pt,
        "hand_l": wrist_pt,
        "thigh_l": hip_pt,
        "calf_l": knee_pt,
        "foot_l": ankle_pt,
        "ball_l": ball_h,
    }
    tails = {
        "Root": (0.0, 0.1, 0.0),
        "pelvis": sp1_h,
        "spine_01": sp2_h,
        "spine_02": sp3_h,
        "spine_03": neck_h,
        "neck_01": head_h,
        "head": head_t,
        "clavicle_l": sh_pt,
        "upperarm_l": elb_pt,
        "lowerarm_l": wrist_pt,
        "hand_l": hand_tail_l,
        "thigh_l": knee_pt,
        "calf_l": ankle_pt,
        "foot_l": ball_h,
        "ball_l": ball_t,
    }

    for b, (fh, ft) in finger_bones_l.items():
        heads[b] = fh
        tails[b] = ft

    for b in list(heads.keys()):
        if b.endswith("_l"):
            rb = b[:-2] + "_r"
            heads[rb] = mirror_x(heads[b])
            tails[rb] = mirror_x(tails[b])

    return heads, tails


def compute_blender_heat_weights(V_body: np.ndarray, tris_body: np.ndarray, bone_heads: dict, bone_tails: dict):
    """Run Blender C++ Geodesic Bone Heat (ARMATURE_AUTO) at 10x scale and return per-vertex weight dicts."""
    import bpy

    # Create clean temporary scene for heat weighting
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scale_heat = 10.0

    me = bpy.data.meshes.new("HeatBody")
    # Use glTF coords directly (or rotated, heat solver is axis-independent)
    me.from_pydata((V_body * scale_heat).tolist(), [], tris_body.tolist())
    me.update()
    body_obj = bpy.data.objects.new("HeatBodyObj", me)
    bpy.context.collection.objects.link(body_obj)

    arm_data = bpy.data.armatures.new("HeatArm")
    arm_obj = bpy.data.objects.new("HeatArmObj", arm_data)
    bpy.context.collection.objects.link(arm_obj)

    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.mode_set(mode="EDIT")
    ebones = arm_data.edit_bones
    created = {}
    for b in rc.ORDERED_BASE_53:
        if b == "Root":
            continue
        eb = ebones.new(b)
        h = bone_heads[b]
        t = bone_tails[b]
        eb.head = (h[0] * scale_heat, h[1] * scale_heat, h[2] * scale_heat)
        # Guard against zero-length bones
        if math.dist(h, t) < 1e-4:
            eb.tail = (t[0] * scale_heat, t[1] * scale_heat + 0.05, t[2] * scale_heat)
        else:
            eb.tail = (t[0] * scale_heat, t[1] * scale_heat, t[2] * scale_heat)
        eb.use_deform = True
        created[b] = eb
    for b, eb in created.items():
        p = rc.CANONICAL_PARENTS.get(b, "")
        if p in created:
            eb.parent = created[p]
            if math.dist(bone_heads[b], bone_tails[p]) < 1e-4:
                eb.use_connect = True
    bpy.ops.object.mode_set(mode="OBJECT")

    bpy.ops.object.select_all(action="DESELECT")
    body_obj.select_set(True)
    arm_obj.select_set(True)
    bpy.context.view_layer.objects.active = arm_obj
    bpy.ops.object.parent_set(type="ARMATURE_AUTO")

    vg_names = [vg.name for vg in body_obj.vertex_groups]
    wdicts = [{} for _ in range(len(V_body))]
    empty_count = 0
    for vid, v in enumerate(body_obj.data.vertices):
        wd = {}
        for g in v.groups:
            if g.weight > 1e-6:
                wd[vg_names[g.group]] = float(g.weight)
        if not wd:
            empty_count += 1
        wdicts[vid] = wd

    # Heal any rare unweighted vertex from nearest weighted neighbor
    if empty_count > 0:
        adj = [set() for _ in range(len(V_body))]
        for a, b, c in tris_body:
            adj[a].update((b, c))
            adj[b].update((a, c))
            adj[c].update((a, b))
        for _ in range(8):
            rem = 0
            for vid in range(len(V_body)):
                if not wdicts[vid]:
                    nbrs = [wdicts[nb] for nb in adj[vid] if wdicts[nb]]
                    if nbrs:
                        merged = {}
                        for nw in nbrs:
                            for k, val in nw.items():
                                merged[k] = merged.get(k, 0.0) + val / len(nbrs)
                        wdicts[vid] = merged
                    else:
                        rem += 1
            if rem == 0:
                break
        # Fallback to nearest bone centroid if still empty
        for vid in range(len(V_body)):
            if not wdicts[vid]:
                p = V_body[vid]
                best_b = min(
                    (b for b in rc.ORDERED_BASE_53 if b != "Root"),
                    key=lambda b: (p[0] - bone_heads[b][0]) ** 2 + (p[1] - bone_heads[b][1]) ** 2 + (p[2] - bone_heads[b][2]) ** 2,
                )
                wdicts[vid] = {best_b: 1.0}

    print(f"  ARMATURE_AUTO heat weights: verts={len(V_body)}, healed_empty={empty_count}")
    return wdicts


def smooth_explicit_groin(V: np.ndarray, tris: np.ndarray):
    """Gently harmonize central anterior groin region on realistic male into classical mannequin form."""
    H = float(V[:, 1].max() - V[:, 1].min())
    mid = (np.abs(V[:, 0]) < 0.022 * H) & (V[:, 1] > 0.36 * H) & (V[:, 1] < 0.56 * H)
    groin_y = float(V[mid, 1].min()) if np.any(mid) else 0.46 * H
    mask = (np.abs(V[:, 0]) < 0.042 * H) & (V[:, 1] >= groin_y - 0.008 * H) & (V[:, 1] <= groin_y + 0.068 * H) & (V[:, 2] > 0.02 * H)
    if not np.any(mask):
        return V
    src, dst, deg, _ = rc.build_neighbor_edges(len(V), tris)
    inv_deg = 1.0 / deg
    V_sm = rc.smooth_laplacian(V, src, dst, inv_deg, iters=28, lam=0.55)
    # Softly blend only forward-protruding Z and downward drop in that local mask
    ax = np.abs(V[:, 0]) / (0.042 * H)
    ry = (V[:, 1] - (groin_y + 0.03 * H)) / (0.038 * H)
    blend = np.clip(1.0 - ax * ax, 0.0, 1.0) * np.clip(1.0 - ry * ry, 0.0, 1.0) * mask
    out = V.copy()
    out[:, 0] = out[:, 0] * (1.0 - blend * 0.5) + V_sm[:, 0] * (blend * 0.5)
    out[:, 1] = out[:, 1] * (1.0 - blend * 0.7) + V_sm[:, 1] * (blend * 0.7)
    out[:, 2] = out[:, 2] * (1.0 - blend * 0.9) + V_sm[:, 2] * (blend * 0.9)
    return out


def compute_anatomical_profile(V: np.ndarray, bone_heads: dict):
    """Export normalized 20-slice anatomical width/depth profile for MHR identity fitting."""
    H = float(V[:, 1].max() - V[:, 1].min())
    armpit_x = abs(bone_heads["upperarm_l"][0])
    slices = []
    for ry in np.linspace(0.08, 0.96, 23):
        yy = ry * H
        sl = np.abs(V[:, 1] - yy) < 0.016 * H
        if ry > 0.48 and ry < 0.78:
            sl = sl & (np.abs(V[:, 0]) < armpit_x + 0.02)
        if np.sum(sl) >= 8:
            pts = V[sl]
            slices.append({
                "ry": round(float(ry), 4),
                "width": round(float((pts[:, 0].max() - pts[:, 0].min()) / H), 4),
                "depth": round(float((pts[:, 2].max() - pts[:, 2].min()) / H), 4),
            })
    return {
        "height": round(H, 4),
        "shoulderRatio": round(abs(bone_heads["upperarm_l"][0] - bone_heads["upperarm_r"][0]) / H, 4),
        "hipRatio": round(abs(bone_heads["thigh_l"][0] - bone_heads["thigh_r"][0]) / H, 4),
        "slices": slices,
    }


def main():
    import bpy

    argv = sys.argv
    argv = argv[argv.index("--") + 1:] if "--" in argv else []
    scratch_dir = Path(argv[0]) if len(argv) >= 1 else Path(__file__).resolve().parent / ".cache"
    out_dir = Path(argv[1]) if len(argv) >= 2 else Path(__file__).resolve().parent.parent / "assets" / "models"
    out_dir.mkdir(parents=True, exist_ok=True)
    blend_path = next(scratch_dir.glob("hbm/**/human_base_meshes_bundle.blend"))

    manifest_models = {}
    profiles = {}

    for spec in MODELS_SPEC:
        print(f"\n=== Building {spec['key']} ===")
        bpy.ops.wm.open_mainfile(filepath=str(blend_path))

        Vb_body, tris_body, uvs_body, uv_tris_body = extract_eval_mesh_gltf(
            spec["body_obj"], spec["multires_level"], spec["subsurf_level"]
        )
        Vb_el, tris_el, uvs_el, uv_tris_el = extract_eval_mesh_gltf(spec["eye_l"], None, 0)
        Vb_er, tris_er, uvs_er, uv_tris_er = extract_eval_mesh_gltf(spec["eye_r"], None, 0)

        eye_l_c_bl = Vb_el.mean(axis=0)
        eye_r_c_bl = Vb_er.mean(axis=0)
        cx_bl = 0.5 * (eye_l_c_bl[0] + eye_r_c_bl[0])
        min_bz = float(Vb_body[:, 2].min())
        raw_h = float(Vb_body[:, 2].max() - min_bz)
        scale = spec["target_height"] / max(1e-6, raw_h)

        def to_gltf(Vb):
            return np.column_stack([
                (Vb[:, 0] - cx_bl) * scale,
                (Vb[:, 2] - min_bz) * scale,
                -Vb[:, 1] * scale,
            ])

        V_body = to_gltf(Vb_body)
        V_el = to_gltf(Vb_el)
        V_er = to_gltf(Vb_er)

        if spec["smooth_groin"]:
            V_body = smooth_explicit_groin(V_body, tris_body)

        bone_heads, bone_tails = fit_53_bones(V_body, tris_body, V_el.mean(axis=0), V_er.mean(axis=0))
        body_wdicts = compute_blender_heat_weights(V_body, tris_body, bone_heads, bone_tails)

        # Combine body + left/right eyeballs
        n_b = len(V_body)
        n_el = len(V_el)
        V_all = np.vstack([V_body, V_el, V_er])
        tris_all = np.vstack([tris_body, tris_el + n_b, tris_er + n_b + n_el])

        uv_all = np.vstack([uvs_body, uvs_el, uvs_er])
        uv_tris_all = np.vstack([
            uv_tris_body,
            uv_tris_el + len(uvs_body),
            uv_tris_er + len(uvs_body) + len(uvs_el),
        ])

        is_eye = np.zeros(len(V_all), dtype=bool)
        is_eye[n_b:] = True
        wdicts_all = body_wdicts + [{"head": 1.0} for _ in range(len(V_el) + len(V_er))]

        info = rc.compile_mannequin_glb(
            out_path=out_dir / f"{spec['key']}.glb",
            model_key=spec["key"],
            gender=spec["gender"],
            verts=V_all,
            tris=tris_all,
            uvs=uv_all,
            uv_tris=uv_tris_all,
            vert_wdicts=wdicts_all,
            is_eye=is_eye,
            bone_heads=bone_heads,
            bone_tails=bone_tails,
            copyright_str="CC0 1.0 Universal (Blender Studio Human Base Meshes)",
            generator_str="PoseStudio-BlenderStudio-v5-Compiler",
            cavity_ao_strength=22.0,
        )
        manifest_models[spec["key"]] = info
        if spec["key"] in ("studio_male", "studio_female"):
            profiles[spec["gender"]] = compute_anatomical_profile(V_body, bone_heads)

    (out_dir / "studio_manifest.json").write_text(json.dumps(manifest_models, indent=2, ensure_ascii=False), encoding="utf-8")
    (scratch_dir / "studio_profiles.json").write_text(json.dumps(profiles, indent=2, ensure_ascii=False), encoding="utf-8")
    print("\nWrote studio_manifest.json and studio_profiles.json")


if __name__ == "__main__":
    main()
