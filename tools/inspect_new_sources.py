"""Audit Blender Studio human_base_meshes_bundle.blend and Meta MHR rig.npz/lod*.npz."""
import json
import sys
from pathlib import Path


def inspect_hbm(blend_path: Path):
    import bpy

    bpy.ops.wm.open_mainfile(filepath=str(blend_path))
    info = {"blend_file": str(blend_path), "collections": {}, "objects": []}

    for col in bpy.data.collections:
        info["collections"][col.name] = [obj.name for obj in col.objects]

    depsgraph = bpy.context.evaluated_depsgraph_get()
    for obj in bpy.data.objects:
        if obj.type != "MESH":
            continue
        mesh = obj.data
        mods = [{"name": m.name, "type": m.type} for m in obj.modifiers]
        for m in obj.modifiers:
            if m.type == "MULTIRES":
                mods[-1].update({"levels": m.levels, "sculpt_levels": m.sculpt_levels, "render_levels": m.render_levels})
            elif m.type == "SUBSURF":
                mods[-1].update({"levels": m.levels, "render_levels": m.render_levels})

        ev = obj.evaluated_get(depsgraph)
        ev_mesh = ev.to_mesh()
        coords = [obj.matrix_world @ v.co for v in ev_mesh.vertices]
        if coords:
            xs = [c.x for c in coords]
            ys = [c.y for c in coords]
            zs = [c.z for c in coords]
            bbox = {
                "x": [round(min(xs), 4), round(max(xs), 4)],
                "y": [round(min(ys), 4), round(max(ys), 4)],
                "z": [round(min(zs), 4), round(max(zs), 4)],
            }
        else:
            bbox = {}

        # Count connected components via union-find on base mesh
        n = len(mesh.vertices)
        parent = list(range(n))

        def find(a):
            while parent[a] != a:
                parent[a] = parent[parent[a]]
                a = parent[a]
            return a

        for e in mesh.edges:
            ra, rb = find(e.vertices[0]), find(e.vertices[1])
            if ra != rb:
                parent[rb] = ra
        comps = {}
        for i in range(n):
            r = find(i)
            comps[r] = comps.get(r, 0) + 1
        top_comps = sorted(comps.values(), reverse=True)[:10]

        info["objects"].append({
            "name": obj.name,
            "collections": [c.name for c in obj.users_collection],
            "base_verts": len(mesh.vertices),
            "base_polys": len(mesh.polygons),
            "eval_verts": len(ev_mesh.vertices),
            "eval_polys": len(ev_mesh.polygons),
            "modifiers": mods,
            "world_bbox": bbox,
            "components_top10": top_comps,
            "materials": [m.name if m else None for m in mesh.materials],
            "vertex_groups": [vg.name for vg in obj.vertex_groups],
        })
        ev.to_mesh_clear()
    return info


def inspect_mhr(mhr_dir: Path):
    import numpy as np

    out = {"mhr_dir": str(mhr_dir)}
    rig_path = mhr_dir / "rig.npz"
    if rig_path.exists():
        with np.load(rig_path, allow_pickle=False) as rig:
            jnames = [str(x) for x in rig["joint_names"]]
            jparents = [int(x) for x in rig["joint_parents"]]
            joff = rig["joint_offsets"]
            jpre = rig["joint_prerotations"]
            ibp = rig["inverse_bind_pose"]
            pnames = [str(x) for x in rig["parameter_names"]]

            # Compute rest world positions using inverse_bind_pose:
            # _state_multiply(skel, inv_bind) = identity => skel = inv(inv_bind)
            # inv_bind = [t, q, s] where skel * inv_bind = I -> t_world = -R_inv * t / s
            world_pos = {}
            for idx, name in enumerate(jnames):
                t = ibp[idx, :3]
                q = ibp[idx, 3:7]
                s = float(ibp[idx, 7])
                # Invert state: q_inv = [-x, -y, -z, w], t_inv = -rot(q_inv, t) / s
                qi = np.array([-q[0], -q[1], -q[2], q[3]], dtype=np.float64)
                qi /= max(1e-9, np.linalg.norm(qi))
                axis, w = qi[:3], qi[3]
                ax_t = np.cross(axis, t)
                rot_t = t + 2.0 * (w * ax_t + np.cross(axis, ax_t))
                wp = (-rot_t / max(1e-9, s)).tolist()
                world_pos[name] = [round(v, 4) for v in wp]

            key_joints = [
                "body_world", "root", "c_spine0", "c_spine1", "c_spine2", "c_spine3",
                "c_neck", "c_head", "l_clavicle", "l_uparm", "l_lowarm", "l_wrist",
                "l_upleg", "l_lowleg", "l_foot", "l_ball", "l_eye", "r_eye",
                "l_thumb1", "l_index1", "l_middle1", "l_ring1", "l_pinky1",
            ]
            out["rig"] = {
                "num_joints": len(jnames),
                "num_params": len(pnames),
                "key_world_pos": {k: world_pos.get(k) for k in key_joints},
                "pose_param_names": [p for p in pnames if not p.startswith("blend_") and not p.startswith("scale_")],
            }

    for lod_name in ("lod1.npz", "lod0.npz"):
        lp = mhr_dir / lod_name
        if not lp.exists():
            continue
        with np.load(lp, allow_pickle=False) as lod:
            V = lod["base_shape"]
            F = lod["faces"]
            # Find connected components of base mesh
            n = len(V)
            parent = list(range(n))

            def find(a):
                while parent[a] != a:
                    parent[a] = parent[parent[a]]
                    a = parent[a]
                return a

            for tri in F:
                r0, r1, r2 = find(int(tri[0])), find(int(tri[1])), find(int(tri[2]))
                if r0 != r1:
                    parent[r1] = r0
                if r0 != r2:
                    parent[r2] = r0

            comp_verts = {}
            for i in range(n):
                r = find(i)
                comp_verts.setdefault(r, []).append(i)

            comp_info = []
            for r, vids in sorted(comp_verts.items(), key=lambda kv: len(kv[1]), reverse=True):
                pts = V[vids]
                comp_info.append({
                    "vert_count": len(vids),
                    "bbox_min": [round(float(x), 3) for x in pts.min(axis=0)],
                    "bbox_max": [round(float(x), 3) for x in pts.max(axis=0)],
                    "center": [round(float(x), 3) for x in pts.mean(axis=0)],
                })

            out[lod_name] = {
                "verts": int(n),
                "tris": int(len(F)),
                "shape_vectors": list(lod["shape_vectors"].shape),
                "bbox_min": [round(float(x), 3) for x in V.min(axis=0)],
                "bbox_max": [round(float(x), 3) for x in V.max(axis=0)],
                "components": comp_info,
            }
    return out


def main():
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    else:
        argv = []
    scratch_dir = Path(argv[0]) if argv else Path(__file__).resolve().parent / ".cache"
    blend_path = next(scratch_dir.glob("hbm/**/human_base_meshes_bundle.blend"))
    mhr_dir = scratch_dir / "mhr"

    report = {
        "hbm": inspect_hbm(blend_path),
        "mhr": inspect_mhr(mhr_dir),
    }
    out_file = scratch_dir / "source_inspection.json"
    out_file.write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print("Wrote inspection:", out_file)
    for obj in report["hbm"]["objects"]:
        print(f"HBM: {obj['name']:42s} base_v={obj['base_verts']:6d} eval_v={obj['eval_verts']:6d} comps={obj['components_top10'][:4]} bbox={obj['world_bbox']}")
    for k in ("lod1.npz", "lod0.npz"):
        if k in report["mhr"]:
            d = report["mhr"][k]
            print(f"MHR {k}: verts={d['verts']} tris={d['tris']} bbox=({d['bbox_min']}..{d['bbox_max']}) comps={len(d['components'])}")
            for ci, c in enumerate(d["components"]):
                print(f"   comp[{ci}]: v={c['vert_count']:6d} center={c['center']} min={c['bbox_min']} max={c['bbox_max']}")


if __name__ == "__main__":
    main()
