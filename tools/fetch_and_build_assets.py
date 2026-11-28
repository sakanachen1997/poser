"""Compile realistic MakeHuman/MPFB2 CC0 Male and Female rigged GLB mannequins."""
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


def mat4_mul(a, b):
    """Row-major 4x4 matrix multiply."""
    out = [[0.0] * 4 for _ in range(4)]
    for i in range(4):
        for j in range(4):
            out[i][j] = sum(a[i][k] * b[k][j] for k in range(4))
    return out


def mat4_rigid_inv(m):
    """Inverse of a rigid 4x4 transform [R t; 0 1]."""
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
    """Convert 3x3 rotation matrix (embedded in 4x4 row-major) to [x, y, z, w]."""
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


def build_uv_sphere(center, radius, bone_idx, rings=14, sectors=18):
    """Create a smooth sculptural eyeball sphere bound 100% to head bone."""
    positions = []
    normals = []
    uvs = []
    colors = []
    joints = []
    weights = []
    indices = []
    cx, cy, cz = center
    for r in range(rings + 1):
        v = r / rings
        phi = math.pi * v
        sin_phi = math.sin(phi)
        cos_phi = math.cos(phi)
        for s in range(sectors + 1):
            u = s / sectors
            theta = 2.0 * math.pi * u
            nx = sin_phi * math.cos(theta)
            ny = cos_phi
            nz = sin_phi * math.sin(theta)
            positions.append([cx + nx * radius, cy + ny * radius, cz + nz * radius])
            normals.append([nx, ny, nz])
            uvs.append([u, v])
            colors.append([0.94, 0.95, 0.98])
            joints.append([bone_idx, 0, 0, 0])
            weights.append([1.0, 0.0, 0.0, 0.0])

    stride = sectors + 1
    for r in range(rings):
        for s in range(sectors):
            a = r * stride + s
            b = a + stride
            c = a + 1
            d = b + 1
            if r != 0:
                indices.extend([a, b, c])
            if r != rings - 1:
                indices.extend([c, b, d])
    return positions, normals, uvs, colors, joints, weights, indices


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

    # Fallback: convert Blender default_position [x, y, z] -> OBJ meters [x, z, -y]
    dp = spec.get("default_position", [0.0, 0.0, 0.0])
    return (dp[0], dp[2], -dp[1])


def basis_from_bone_dir(head, tail, is_root=False):
    if is_root:
        return (1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0)
    y_axis = v_norm(v_sub(tail, head))
    ref_fwd = (0.0, 0.0, 1.0)
    if abs(v_dot(y_axis, ref_fwd)) > 0.92:
        ref_up = (0.0, 1.0, 0.0)
        x_axis = v_norm(v_cross(ref_up, y_axis))
    else:
        x_axis = v_norm(v_cross(y_axis, ref_fwd))
    z_axis = v_norm(v_cross(x_axis, y_axis))
    return x_axis, y_axis, z_axis


def classify_quad_garment(center, body_min_y, body_height, gender, is_arm_quad=False):
    """Classify quad into 'skin', 'fabric', or 'trim' for athletic shorts/top."""
    x, y, z = center
    rel_y = (y - body_min_y) / body_height
    ax = abs(x)
    if gender == "male":
        # Boxer-briefs matching reference image: waist at ~49.2% height, legs down to ~39.8%
        if ax < 0.215:
            if 0.402 <= rel_y <= 0.494:
                if rel_y >= 0.483 or rel_y <= 0.410:
                    return "trim"
                return "fabric"
        return "skin"
    else:
        # Female: sleek studio sports shorts + athletic sports bra top
        if ax < 0.215:
            if 0.408 <= rel_y <= 0.496:
                if rel_y >= 0.485 or rel_y <= 0.416:
                    return "trim"
                return "fabric"
        # Sports bra band across upper ribcage/bust (never on arm bones)
        if not is_arm_quad and ax < 0.175 and 0.658 <= rel_y <= 0.742:
            if rel_y <= 0.667:
                return "trim"
            return "fabric"
        return "skin"


def build_character_glb(gender: str, morph_blend: list[tuple[str, float]], out_path: Path):
    base_verts, base_uvs, groups_faces, groups_verts = load_base_obj(CACHE_DIR / "base.obj")
    rig_data = json.loads((CACHE_DIR / "rig.game_engine.json").read_text(encoding="utf-8"))
    weights_json = json.loads((CACHE_DIR / "weights.game_engine.json").read_text(encoding="utf-8"))
    weight_map = weights_json["weights"]

    # Apply morph targets to all vertices (body + joint cubes + eye helpers)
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
    for v in verts:
        v[0] *= 0.1
        v[1] *= 0.1
        v[2] *= 0.1

    body_v_indices = sorted(groups_verts["body"])
    min_y = min(verts[i][1] for i in body_v_indices)
    max_y = max(verts[i][1] for i in body_v_indices)
    height = max_y - min_y

    # Ground alignment: soles flush at y = 0.0
    for v in verts:
        v[1] -= min_y
    min_y_after = 0.0

    # Topological ordering of 53 bones (parent before child)
    ordered_bones = []
    visited = set()

    def visit_bone(bname):
        if bname in visited:
            return
        parent = rig_data[bname]["parent"]
        if parent:
            visit_bone(parent)
        visited.add(bname)
        ordered_bones.append(bname)

    for b in sorted(rig_data.keys()):
        visit_bone(b)
    bone_to_idx = {b: i for i, b in enumerate(ordered_bones)}

    # Compute world rest matrices and local node transforms
    world_mats = {}
    bone_world_positions = {}
    children_map = {b: [] for b in ordered_bones}
    for b in ordered_bones:
        p = rig_data[b]["parent"]
        if p:
            children_map[p].append(b)

    for b in ordered_bones:
        info = rig_data[b]
        h = resolve_bone_point(info["head"], verts, groups_verts)
        t = resolve_bone_point(info["tail"], verts, groups_verts)
        if b == "Root":
            h = (0.0, 0.0, 0.0)
        x_ax, y_ax, z_ax = basis_from_bone_dir(h, t, is_root=(b == "Root"))
        m = [
            [x_ax[0], y_ax[0], z_ax[0], h[0]],
            [x_ax[1], y_ax[1], z_ax[1], h[1]],
            [x_ax[2], y_ax[2], z_ax[2], h[2]],
            [0.0, 0.0, 0.0, 1.0],
        ]
        world_mats[b] = m
        bone_world_positions[b] = list(h)

    inv_bind_matrices = [mat4_to_col_major(mat4_rigid_inv(world_mats[b])) for b in ordered_bones]

    # Build per-base-vertex top-4 skinning influences
    per_vert_influences = [[] for _ in range(len(verts))]
    for bname, pairs in weight_map.items():
        if bname not in bone_to_idx:
            continue
        bidx = bone_to_idx[bname]
        for vid, wval in pairs:
            if vid < len(per_vert_influences) and wval > 1e-6:
                per_vert_influences[vid].append((bidx, float(wval)))

    vert_joints = []
    vert_weights = []
    for vid in range(len(verts)):
        inf = sorted(per_vert_influences[vid], key=lambda item: item[1], reverse=True)[:4]
        if not inf:
            # Fallback to pelvis
            pidx = bone_to_idx.get("pelvis", 0)
            vert_joints.append([pidx, 0, 0, 0])
            vert_weights.append([1.0, 0.0, 0.0, 0.0])
        else:
            total = sum(w for _, w in inf)
            j = [0, 0, 0, 0]
            w = [0.0, 0.0, 0.0, 0.0]
            for k, (bi, wi) in enumerate(inf):
                j[k] = bi
                w[k] = wi / total if total > 1e-9 else (1.0 if k == 0 else 0.0)
            vert_joints.append(j)
            vert_weights.append(w)

    # Compute smooth vertex normals on the morphed body mesh BEFORE splitting garment seams
    body_faces = groups_faces["body"]
    accum_normals = [[0.0, 0.0, 0.0] for _ in range(len(verts))]
    for quad in body_faces:
        v0, v1, v2, v3 = (verts[quad[k][0]] for k in range(4))
        for tri in ((0, 1, 2), (0, 2, 3)):
            ia, ib, ic = quad[tri[0]][0], quad[tri[1]][0], quad[tri[2]][0]
            a, b, c = verts[ia], verts[ib], verts[ic]
            fn = v_cross(v_sub(b, a), v_sub(c, a))
            for idx in (ia, ib, ic):
                accum_normals[idx][0] += fn[0]
                accum_normals[idx][1] += fn[1]
                accum_normals[idx][2] += fn[2]

    smooth_normals = [v_norm(n) for n in accum_normals]

    # Encode clean garment/limb mask in COLOR_0: R=0.0 on arm/hand bones, R=1.0 elsewhere (G=B=1.0)
    arm_bone_indices = {
        bone_to_idx[b]
        for b in (
            "clavicle_l", "clavicle_r",
            "upperarm_l", "upperarm_r",
            "lowerarm_l", "lowerarm_r",
            "hand_l", "hand_r",
        )
        if b in bone_to_idx
    }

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
        out_pos.append(list(verts[vi]))
        out_norm.append(list(smooth_normals[vi]))
        out_uv.append(list(base_uvs[ti]) if ti < len(base_uvs) else [0.0, 0.0])
        is_arm = 1.0 if vert_joints[vi][0] in arm_bone_indices else 0.0
        out_col.append([1.0 - is_arm, 1.0, 1.0])
        out_joints.append(list(vert_joints[vi]))
        out_weights.append(list(vert_weights[vi]))
        return idx

    for quad in body_faces:
        q_idx = [get_vertex(quad[k][0], quad[k][1]) for k in range(4)]
        out_indices.extend([q_idx[0], q_idx[1], q_idx[2], q_idx[0], q_idx[2], q_idx[3]])

    # Add solid sculpted eyeballs from helper-l-eye and helper-r-eye bounds
    head_bone_idx = bone_to_idx["head"]
    for eye_group in ("helper-l-eye", "helper-r-eye"):
        ev = groups_verts.get(eye_group)
        if ev:
            pts = [verts[i] for i in ev]
            ecx = (min(p[0] for p in pts) + max(p[0] for p in pts)) * 0.5
            ecy = (min(p[1] for p in pts) + max(p[1] for p in pts)) * 0.5
            ecz = (min(p[2] for p in pts) + max(p[2] for p in pts)) * 0.5
            rx = (max(p[0] for p in pts) - min(p[0] for p in pts)) * 0.5
            ry = (max(p[1] for p in pts) - min(p[1] for p in pts)) * 0.5
            rz = (max(p[2] for p in pts) - min(p[2] for p in pts)) * 0.5
            rad = max(rx, ry, rz) * 0.96
            ep, en, eu, ec, ej, ew, ei = build_uv_sphere((ecx, ecy, ecz), rad, head_bone_idx)
            base_offset = len(out_pos)
            out_pos.extend(ep)
            out_norm.extend(en)
            out_uv.extend(eu)
            out_col.extend(ec)
            out_joints.extend(ej)
            out_weights.extend(ew)
            out_indices.extend([base_offset + k for k in ei])

    # Pack binary buffer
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

    # Nodes: 0..N-1 are bones, N is SkinnedMesh node, N+1 is Scene Root wrapper
    nodes = []
    for b in ordered_bones:
        p = rig_data[b]["parent"]
        if p:
            local_m = mat4_mul(mat4_rigid_inv(world_mats[p]), world_mats[b])
        else:
            local_m = world_mats[b]
        trans = [local_m[0][3], local_m[1][3], local_m[2][3]]
        rot = mat3_to_quat(local_m)
        node = {
            "name": b,
            "translation": trans,
            "rotation": rot,
        }
        if children_map[b]:
            node["children"] = [bone_to_idx[ch] for ch in children_map[b]]
        nodes.append(node)

    mesh_node_idx = len(nodes)
    nodes.append({
        "name": f"Mannequin_{gender}",
        "mesh": 0,
        "skin": 0,
    })

    root_armature_idx = bone_to_idx["Root"]
    scene_root_idx = len(nodes)
    nodes.append({
        "name": f"PoseCharacter_{gender}",
        "children": [root_armature_idx, mesh_node_idx],
    })

    gltf = {
        "asset": {
            "version": "2.0",
            "generator": "PoseStudio-MPFB2-Compiler",
            "copyright": "Derived from MakeHuman / MPFB2 CC0 Assets",
        },
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [scene_root_idx]}],
        "nodes": nodes,
        "skins": [
            {
                "name": "HumanRig_GameEngine",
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
                    "roughnessFactor": 0.76,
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

    shoulder_width = abs(bone_world_positions["upperarm_l"][0] - bone_world_positions["upperarm_r"][0])
    hip_width = abs(bone_world_positions["thigh_l"][0] - bone_world_positions["thigh_r"][0])
    print(
        f"Built {out_path.name}: verts={len(out_pos)}, tris={len(out_indices)//3}, "
        f"bones={len(ordered_bones)}, height={height:.3f}m, "
        f"shoulder_w={shoulder_width:.3f}m, hip_w={hip_width:.3f}m, size={total_len//1024}KB"
    )
    return {
        "file": out_path.name,
        "vertices": len(out_pos),
        "triangles": len(out_indices) // 3,
        "bones": len(ordered_bones),
        "heightMeters": round(height, 4),
        "shoulderWidth": round(shoulder_width, 4),
        "hipWidth": round(hip_width, 4),
    }


def main():
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    male_morphs = [
        ("caucasian-male-young.target.gz", 0.65),
        ("asian-male-young.target.gz", 0.35),
        ("universal-male-young-maxmuscle-averageweight.target.gz", 0.45),
        ("male-young-averagemuscle-averageweight-idealproportions.target.gz", 0.35),
        ("male-young-averagemuscle-averageweight-maxheight.target.gz", 0.08),
    ]
    female_morphs = [
        ("caucasian-female-young.target.gz", 0.80),
        ("asian-female-young.target.gz", 0.20),
        ("female-young-averagemuscle-averageweight-idealproportions.target.gz", 0.45),
        ("female-young-averagemuscle-averageweight-averagecup-maxfirmness.target.gz", 0.35),
        ("female-young-averagemuscle-averageweight-maxcup-averagefirmness.target.gz", 0.20),
        ("male-young-averagemuscle-averageweight-maxheight.target.gz", 0.08),
    ]

    male_info = build_character_glb("male", male_morphs, OUT_DIR / "male.glb")
    female_info = build_character_glb("female", female_morphs, OUT_DIR / "female.glb")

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
