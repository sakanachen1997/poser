"""Build child mannequins (boy / girl, ages 3-14) from MakeHuman / MPFB2 CC0 age targets.

Output: assets/models/child_male.glb, assets/models/child_female.glb (59-bone rig, same bone names
as every other model, so poses / hand shapes / mirroring work unchanged).

One GLB per gender covers every integer age 3-14:
  * the mesh in the GLB is the reference age (REF_AGE);
  * three application-specific vertex attributes (_AGE_BABY, _AGE_CHILD, _AGE_YOUNG) hold the
    MakeHuman age basis shapes (race-mixed ethnic macro targets, in metres, unscaled);
  * the mesh node's extras.ageRig holds, per age, the basis weights, the uniform scale that brings
    the figure to the WHO median height for that age, the ground offset and the local TRS of all
    59 bones.
js/mannequin.js `_applyChildAge` bakes the chosen age into the rest pose before any of the
load-time rig processing runs.

MakeHuman age mapping (apps/humanmodifier / human.py): slider a in [0, 1], 1 y -> 0, 11 y -> 0.1875,
25 y -> 0.5; baby = max(0, 1 - 5.333 a), young = max(0, (a - 0.1875) * 3.2),
child = max(0, min(1, 5.333 a) - young).

Run: python tools/download_mpfb_sources.py && python tools/build_child_mannequins.py
"""
import json
import math
import struct
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_and_build_assets as fb  # noqa: E402

CACHE_DIR = fb.CACHE_DIR
OUT_DIR = fb.OUT_DIR

AGES = list(range(3, 15))
REF_AGE = 8

# WHO 2007 growth reference (5-19 y) / WHO child growth standards (< 5 y), median height in metres
WHO_HEIGHT = {
    "male": {3: 0.961, 4: 1.033, 5: 1.100, 6: 1.160, 7: 1.217, 8: 1.273, 9: 1.326, 10: 1.378,
             11: 1.431, 12: 1.491, 13: 1.560, 14: 1.632},
    "female": {3: 0.951, 4: 1.027, 5: 1.094, 6: 1.151, 7: 1.208, 8: 1.266, 9: 1.325, 10: 1.386,
               11: 1.450, 12: 1.512, 13: 1.564, 14: 1.598},
}

# Same race mix as the adult classic models (male.glb / female.glb)
RACES = {"male": {"caucasian": 0.82, "asian": 0.18}, "female": {"caucasian": 0.80, "asian": 0.20}}
BASIS = ("baby", "child", "young")


def age_weights(years: float):
    a = (years - 1.0) / 10.0 * 0.1875 if years < 11 else 0.1875 + (years - 11.0) / 14.0 * 0.3125
    young = max(0.0, (a - 0.1875) * 3.2)
    baby = max(0.0, 1.0 - a * 5.333)
    child = max(0.0, min(1.0, 5.333 * a) - young)
    return {"baby": baby, "child": child, "young": young}


def target_array(name: str, n: int) -> np.ndarray:
    d = np.zeros((n, 3))
    for idx, v in fb.load_target_gz(CACHE_DIR / name).items():
        if idx < n:
            d[idx] = v
    return d


def rig_for(verts_m, rig_data, groups_verts, ordered_base):
    """World rest matrices (59 bones) for one morphed base mesh (metres, unscaled)."""
    vlist = verts_m.tolist()
    heads, tails, parents = {}, {}, {}
    for b in ordered_base:
        info = rig_data[b]
        heads[b] = fb.resolve_bone_point(info["head"], vlist, groups_verts)
        tails[b] = fb.resolve_bone_point(info["tail"], vlist, groups_verts)
        parents[b] = info["parent"]
    heads["Root"] = (0.0, 0.0, 0.0)
    world, _ = fb.build_biomechanical_axes(ordered_base, heads, tails)
    ordered, parents, world = fb.add_twist_roll_bones_and_weights(ordered_base, parents, world, heads, tails, [], [])
    return ordered, parents, world, heads, tails


def scaled_world(world, s, off_y):
    out = {}
    for b, m in world.items():
        mm = [list(r) for r in m]
        mm[0][3] *= s
        mm[1][3] = mm[1][3] * s + off_y
        mm[2][3] *= s
        out[b] = mm
    return out


def local_trs(ordered, parents, world):
    res = {}
    for b in ordered:
        p = parents[b]
        lm = fb.mat4_mul(fb.mat4_rigid_inv(world[p]), world[b]) if p else world[b]
        res[b] = [lm[0][3], lm[1][3], lm[2][3]] + fb.mat3_to_quat(lm)
    return res


def cavity_ao(verts, quads, normals):
    n = len(verts)
    nb = [set() for _ in range(n)]
    for q in quads:
        for k in range(4):
            a, b = q[k][0], q[(k + 1) % 4][0]
            nb[a].add(b)
            nb[b].add(a)
    V = np.asarray(verts)
    N = np.asarray(normals)
    ao = np.ones(n)
    for i, s in enumerate(nb):
        if not s:
            continue
        m = V[list(s)].mean(0) - V[i]
        ao[i] = max(0.64, min(1.0, 1.0 - max(0.0, float(m @ N[i])) * 26.0))
    return ao


def build(gender: str):
    base_verts, base_uvs, groups_faces, groups_verts = fb.load_base_obj(CACHE_DIR / "base.obj")
    rig_data = json.loads((CACHE_DIR / "rig.game_engine.json").read_text(encoding="utf-8"))
    weight_map = json.loads((CACHE_DIR / "weights.game_engine.json").read_text(encoding="utf-8"))["weights"]
    nv = len(base_verts)
    V0 = np.asarray(base_verts) * 0.1  # decimetres -> metres

    # Age basis deltas (metres)
    D = {}
    for k in BASIS:
        acc = np.zeros((nv, 3))
        for race, rw in RACES[gender].items():
            acc += rw * target_array(f"{race}-{gender}-{k}.target.gz", nv)
        D[k] = acc * 0.1

    def raw_mesh(age):
        w = age_weights(age)
        return V0 + sum(w[k] * D[k] for k in BASIS)

    body_idx = sorted(groups_verts["body"])

    ordered_base = []
    seen = set()

    def visit(b):
        if b in seen:
            return
        p = rig_data[b]["parent"]
        if p:
            visit(p)
        seen.add(b)
        ordered_base.append(b)

    for b in sorted(rig_data.keys()):
        visit(b)

    # Per-age scale / ground offset / skeleton
    samples = {}
    for age in AGES:
        R = raw_mesh(age)
        ys = R[body_idx, 1]
        raw_h = float(ys.max() - ys.min())
        s = WHO_HEIGHT[gender][age] / raw_h
        off_y = -float(ys.min()) * s
        ordered, parents, world, heads, tails = rig_for(R, rig_data, groups_verts, ordered_base)
        sw = scaled_world(world, s, off_y)
        samples[age] = {"scale": s, "offY": off_y, "world": sw, "heads": heads, "tails": tails,
                        "ordered": ordered, "parents": parents}

    ref = samples[REF_AGE]
    ordered, parents_map = ref["ordered"], ref["parents"]
    bone_to_idx = {b: i for i, b in enumerate(ordered)}
    world_ref = ref["world"]
    s_ref, off_ref = ref["scale"], ref["offY"]
    Vref = raw_mesh(REF_AGE) * s_ref + np.array([0.0, off_ref, 0.0])

    # Weights on the base mesh; eyes rigid with the head
    wd = [{} for _ in range(nv)]
    for bname, pairs in weight_map.items():
        if bname not in rig_data:
            continue
        for vid, w in pairs:
            if vid < nv and w > 1e-6:
                wd[vid][bname] = wd[vid].get(bname, 0.0) + float(w)
    is_eye = [False] * nv
    for g in ("helper-l-eye", "helper-r-eye"):
        for vid in groups_verts.get(g, ()):
            is_eye[vid] = True
            wd[vid] = {"head": 1.0}
    quads_in = list(groups_faces["body"]) + list(groups_faces.get("helper-l-eye", [])) + list(groups_faces.get("helper-r-eye", []))

    # 1-level Catmull-Clark (linear in the control points: the basis deltas subdivide the same way)
    sub_v, sub_uv, sub_q, sub_wd, sub_eye = fb.subdivide_catmull_clark(Vref.tolist(), base_uvs, quads_in, wd, is_eye)
    sub_D = {}
    for k in BASIS:
        dv, _, _, _, _ = fb.subdivide_catmull_clark(D[k].tolist(), base_uvs, quads_in, [{} for _ in range(nv)], is_eye)
        sub_D[k] = np.asarray(dv)
    normals = fb.compute_smooth_normals(sub_v, sub_q)
    ao = cavity_ao(sub_v, sub_q, normals)

    # Twist / roll weight split, measured on the reference skeleton (same as the adult classic models)
    heads_m = {b: tuple(np.asarray(h) * s_ref + np.array([0, off_ref, 0])) for b, h in ref["heads"].items()}
    tails_m = {b: tuple(np.asarray(t) * s_ref + np.array([0, off_ref, 0])) for b, t in ref["tails"].items()}
    fb.add_twist_roll_bones_and_weights(ordered_base, dict((b, rig_data[b]["parent"]) for b in ordered_base),
                                        {b: world_ref[b] for b in ordered_base}, heads_m, tails_m, sub_v, sub_wd)

    arm_bones = {f"{p}_{s}" for s in "lr" for p in ("clavicle", "upperarm", "upperarm_roll", "lowerarm", "lowerarm_twist", "hand")}
    pel = bone_to_idx["pelvis"]
    vj, vw, varm = [], [], []
    for wdict in sub_wd:
        inf = sorted(((bone_to_idx[b], w) for b, w in wdict.items() if b in bone_to_idx and w > 1e-6), key=lambda t: -t[1])[:4]
        if not inf:
            vj.append([pel, 0, 0, 0]); vw.append([1.0, 0, 0, 0]); varm.append(0.0)
            continue
        tot = sum(w for _, w in inf)
        j = [0, 0, 0, 0]; w = [0.0] * 4
        for k, (bi, wi) in enumerate(inf):
            j[k] = bi; w[k] = wi / tot
        vj.append(j); vw.append(w); varm.append(1.0 if ordered[j[0]] in arm_bones else 0.0)

    # (vertex, uv) dedup
    cache = {}
    out_v, idx_out = [], []
    for q in sub_q:
        ids = []
        for vi, ti in q:
            key = (vi, ti)
            if key not in cache:
                cache[key] = len(out_v)
                out_v.append(key)
            ids.append(cache[key])
        idx_out += [ids[0], ids[1], ids[2], ids[0], ids[2], ids[3]]
    vi_arr = np.array([k[0] for k in out_v])
    ti_arr = np.array([k[1] for k in out_v])
    P = np.asarray(sub_v)[vi_arr].astype(np.float32)
    N = np.asarray(normals)[vi_arr].astype(np.float32)
    UVa = np.asarray(sub_uv)
    UV = np.where((ti_arr < len(UVa))[:, None], UVa[np.minimum(ti_arr, len(UVa) - 1)], 0.0).astype(np.float32)
    COL = np.stack([1.0 - np.asarray(varm)[vi_arr], ao[vi_arr], np.ones(len(vi_arr))], 1).astype(np.float32)
    J = np.asarray(vj, dtype=np.uint16)[vi_arr]
    W = np.asarray(vw, dtype=np.float32)[vi_arr]
    IDX = np.asarray(idx_out, dtype=np.uint32)
    AGE = {k: sub_D[k][vi_arr].astype(np.float32) for k in BASIS}

    inv_bind = [fb.mat4_to_col_major(fb.mat4_rigid_inv(world_ref[b])) for b in ordered]
    IBM = np.asarray(inv_bind, dtype=np.float32)

    # ---- glTF
    buf = bytearray()
    views, accessors = [], []

    def add(arr: np.ndarray, gl_type: str, comp: int, target=None, minmax=False):
        nonlocal buf
        pad = (-len(buf)) % 4
        buf += b"\x00" * pad
        raw = arr.tobytes()
        view = {"buffer": 0, "byteOffset": len(buf), "byteLength": len(raw)}
        if target:
            view["target"] = target
        views.append(view)
        buf += raw
        acc = {"bufferView": len(views) - 1, "componentType": comp, "count": int(arr.shape[0]), "type": gl_type}
        if minmax:
            acc["min"] = arr.min(0).tolist()
            acc["max"] = arr.max(0).tolist()
        accessors.append(acc)
        return len(accessors) - 1

    a_pos = add(P, "VEC3", 5126, 34962, True)
    a_nrm = add(N, "VEC3", 5126, 34962)
    a_uv = add(UV, "VEC2", 5126, 34962)
    a_col = add(COL, "VEC3", 5126, 34962)
    a_j = add(J, "VEC4", 5123, 34962)
    a_w = add(W, "VEC4", 5126, 34962)
    # age deltas: normalized int16 (x ageRig.deltaScale in js), ~3 um steps
    d_scale = float(max(np.abs(AGE[k]).max() for k in BASIS)) * 1.0001
    a_age = {}
    for k in BASIS:
        a_age[k] = add(np.round(AGE[k] / d_scale * 32767).astype(np.int16), "VEC3", 5122, 34962)
        accessors[a_age[k]]["normalized"] = True
    a_idx = add(IDX, "SCALAR", 5125, 34963)
    a_ibm = add(IBM.reshape(-1, 16), "MAT4", 5126)

    children = {b: [] for b in ordered}
    for b in ordered:
        if parents_map[b]:
            children[parents_map[b]].append(b)
    trs_ref = local_trs(ordered, parents_map, world_ref)
    nodes = []
    for b in ordered:
        t = trs_ref[b]
        node = {"name": b, "translation": t[:3], "rotation": t[3:]}
        if children[b]:
            node["children"] = [bone_to_idx[c] for c in children[b]]
        nodes.append(node)

    age_rig = {
        "refAge": REF_AGE,
        "basis": list(BASIS),
        "ages": {},
        "source": "MakeHuman / MPFB2 CC0 macrodetails age targets; heights: WHO median",
        "deltaScale": d_scale,
    }
    for age in AGES:
        smp = samples[age]
        trs = local_trs(smp["ordered"], smp["parents"], smp["world"])
        age_rig["ages"][str(age)] = {
            "w": [round(age_weights(age)[k], 6) for k in BASIS],
            "scale": round(smp["scale"], 6),
            "offY": round(smp["offY"], 6),
            "height": WHO_HEIGHT[gender][age],
            "bones": {b: [round(x, 6) for x in trs[b]] for b in ordered},
        }
    w_ref = age_weights(REF_AGE)
    age_rig["refW"] = [w_ref[k] for k in BASIS]
    age_rig["refScale"] = s_ref
    age_rig["refOffY"] = off_ref

    mesh_node = len(nodes)
    nodes.append({"name": f"Mannequin_child_{gender}", "mesh": 0, "skin": 0, "extras": {"ageRig": age_rig}})
    root_idx = bone_to_idx["Root"]
    nodes.append({"name": f"PoseCharacter_child_{gender}", "children": [root_idx, mesh_node]})

    attrs = {"POSITION": a_pos, "NORMAL": a_nrm, "TEXCOORD_0": a_uv, "COLOR_0": a_col, "JOINTS_0": a_j, "WEIGHTS_0": a_w}
    for k in BASIS:
        attrs[f"_AGE_{k.upper()}"] = a_age[k]
    gltf = {
        "asset": {"version": "2.0", "generator": "PoseStudio-MPFB2-Child-Compiler-v1",
                  "copyright": "Derived from MakeHuman / MPFB2 CC0 Assets"},
        "scene": 0,
        "scenes": [{"name": "Scene", "nodes": [len(nodes) - 1]}],
        "nodes": nodes,
        "skins": [{"name": "HumanRig_Biomechanical_59", "inverseBindMatrices": a_ibm, "skeleton": root_idx,
                   "joints": list(range(len(ordered)))}],
        "materials": [{"name": "StudioPlasterMat", "pbrMetallicRoughness": {
            "baseColorFactor": [0.87, 0.90, 0.96, 1.0], "metallicFactor": 0.04, "roughnessFactor": 0.72}}],
        "meshes": [{"name": f"BodyMesh_child_{gender}", "primitives": [{"attributes": attrs, "indices": a_idx, "material": 0}]}],
        "buffers": [{"byteLength": len(buf)}],
        "bufferViews": views,
        "accessors": accessors,
    }
    js = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    js += b" " * ((-len(js)) % 4)
    buf += b"\x00" * ((-len(buf)) % 4)
    out = OUT_DIR / f"child_{gender}.glb"
    with out.open("wb") as f:
        f.write(struct.pack("<III", 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(buf)))
        f.write(struct.pack("<II", len(js), 0x4E4F534A))
        f.write(js)
        f.write(struct.pack("<II", len(buf), 0x004E4942))
        f.write(buf)
    hs = {a: round(float((samples[a]["world"]["head"][1][3])), 3) for a in (3, 8, 14)}
    print(f"Built {out.name}: verts={len(P)} tris={len(IDX)//3} bones={len(ordered)} "
          f"size={out.stat().st_size//1024}KB headJointY={hs}")
    return {
        "file": out.name,
        "vertices": int(len(P)),
        "triangles": int(len(IDX) // 3),
        "bones": len(ordered),
        "ages": AGES,
        "refAge": REF_AGE,
        "heightMeters": WHO_HEIGHT[gender][REF_AGE],
    }


def main():
    info = {g: build(g) for g in ("male", "female")}
    man_path = OUT_DIR / "manifest.json"
    man = json.loads(man_path.read_text(encoding="utf-8"))
    man["models"]["child_male"] = info["male"]
    man["models"]["child_female"] = info["female"]
    man_path.write_text(json.dumps(man, indent=2, ensure_ascii=False), encoding="utf-8")
    print("manifest updated")


if __name__ == "__main__":
    main()
