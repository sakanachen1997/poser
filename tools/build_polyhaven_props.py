"""Turn the Poly Haven glTF downloads into PoseStudio prop GLBs (single mesh, POSITION + NORMAL, real-world metres).

Run with plain Python; it re-launches itself inside the cached Blender 4.2 (tools/.cache/blender):
    python tools/build_polyhaven_props.py                 build every prop in tools/polyhaven_props.json
    python tools/build_polyhaven_props.py hq_sofa hq_bed  build only these keys
    python tools/build_polyhaven_props.py --preview       also render a labelled contact sheet (front + 3/4 view)
                                                         to %TEMP%/posestudio_props_preview/

Per prop (see the _doc field of the spec): keep the picked objects, bake transforms, join, weld coincident
vertices (glTF splits them along UV seams), drop materials/UVs/custom normals, collapse-decimate to maxTris,
rotate into the app's frame (seat front = +Z, hand props along +X), re-derive normals with a 30 deg sharp-edge
split, move the anchor to the origin, export a GLB to assets/props/ and merge its entry into manifest.json.
Poly Haven models are already modelled in metres, so no rescaling is applied.
"""
import json
import math
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SPEC_PATH = ROOT_DIR / "tools" / "polyhaven_props.json"
CACHE_DIR = ROOT_DIR / "tools" / ".cache" / "polyhaven"
OUT_DIR = ROOT_DIR / "assets" / "props"
BLENDER = ROOT_DIR / "tools" / ".cache" / "blender" / "blender-4.2.3-windows-x64" / "blender.exe"
PREVIEW_DIR = Path(tempfile.gettempdir()) / "posestudio_props_preview"


def launch() -> int:
    if not BLENDER.exists():
        print(f"Blender not found at {BLENDER}")
        return 1
    cmd = [str(BLENDER), "--background", "--factory-startup", "--python", str(Path(__file__).resolve()), "--", *sys.argv[1:]]
    return subprocess.run(cmd).returncode


# ---------------------------------------------------------------- inside Blender
def _gltf_to_blender_rot(rx, ry, rz):
    """Rotation given in glTF axes (X right, Y up, Z front) as a Blender matrix (glTF Y = Blender Z, glTF Z = -Blender Y)."""
    from mathutils import Matrix
    return Matrix.Rotation(math.radians(ry), 4, "Z") @ Matrix.Rotation(math.radians(-rz), 4, "Y") @ Matrix.Rotation(math.radians(rx), 4, "X")


def _reset():
    import bpy
    bpy.ops.wm.read_factory_settings(use_empty=True)


def _select_only(objs, active):
    import bpy
    bpy.ops.object.select_all(action="DESELECT")
    for o in objs:
        o.select_set(True)
    bpy.context.view_layer.objects.active = active


def build_one(key, spec):
    import bpy
    import bmesh
    from mathutils import Matrix, Vector

    _reset()
    src_dir = CACHE_DIR / spec["source"]
    info = json.loads((src_dir / "info.json").read_text(encoding="utf-8"))
    bpy.ops.import_scene.gltf(filepath=str(src_dir / info["gltf"]))

    pick = [p.lower() for p in spec.get("pick", [])]
    excl = [p.lower() for p in spec.get("exclude", [])]
    keep = []
    for o in list(bpy.context.scene.objects):
        name = o.name.lower()
        ok = o.type == "MESH" and (not pick or any(p in name for p in pick)) and not any(e in name for e in excl)
        if ok:
            keep.append((o, o.matrix_world.copy()))
    if not keep:
        raise RuntimeError(f"{key}: no mesh object matched pick={pick} exclude={excl}")
    keep_set = {o for o, _ in keep}
    for o in list(bpy.context.scene.objects):
        if o not in keep_set:
            bpy.data.objects.remove(o, do_unlink=True)
    for o, mw in keep:
        o.parent = None
        if o.data.users > 1:
            o.data = o.data.copy()
        o.data.transform(mw)
        o.matrix_world = Matrix.Identity(4)
    objs = [o for o, _ in keep]
    _select_only(objs, objs[0])
    if len(objs) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    me = ob.data

    me.materials.clear()
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    for attr in [a.name for a in me.attributes if a.name not in ("position",) and not a.name.startswith(".")]:
        try:
            me.attributes.remove(me.attributes[attr])
        except Exception:
            pass
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.customdata_custom_splitnormals_clear()
    bpy.ops.object.mode_set(mode="OBJECT")

    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-5)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bm.to_mesh(me)
    bm.free()
    src_tris = len(me.polygons)

    if src_tris > spec["maxTris"]:
        mod = ob.modifiers.new("dec", "DECIMATE")
        mod.decimate_type = "COLLAPSE"
        mod.ratio = spec["maxTris"] / src_tris
        mod.use_collapse_triangulate = True
        bpy.ops.object.modifier_apply(modifier=mod.name)

    R = _gltf_to_blender_rot(spec.get("rotX", 0), spec.get("rotY", 0), spec.get("rotZ", 0))
    me.transform(R)
    me.update()

    # Bounding box in glTF axes: (bx, bz, -by)
    vs = [v.co for v in me.vertices]
    gx = [v.x for v in vs]
    gy = [v.z for v in vs]
    gz = [-v.y for v in vs]
    mn = Vector((min(gx), min(gy), min(gz)))
    mx = Vector((max(gx), max(gy), max(gz)))
    sz = mx - mn
    anchor = spec.get("anchor", "center")
    if anchor == "floor_center":
        o = Vector(((mn.x + mx.x) / 2, mn.y, (mn.z + mx.z) / 2))
    elif anchor == "center":
        o = (mn + mx) / 2
    else:  # grip fractions [fx, fy, fz]
        f = anchor
        o = Vector((mn.x + f[0] * sz.x, mn.y + f[1] * sz.y, mn.z + f[2] * sz.z))
    me.transform(Matrix.Translation(Vector((-o.x, o.z, -o.y))))  # back to Blender axes
    me.update()

    _select_only([ob], ob)
    bpy.ops.object.shade_smooth_by_angle(angle=math.radians(30), keep_sharp_edges=False)
    ob.name = key
    me.name = key

    out = OUT_DIR / f"{key}.glb"
    bpy.ops.export_scene.gltf(
        filepath=str(out), export_format="GLB", use_selection=True, export_texcoords=False, export_normals=True,
        export_materials="NONE", export_yup=True, export_apply=True, export_animations=False, export_skins=False,
        export_morph=False, export_extras=False, export_cameras=False, export_lights=False,
    )
    tris = len(me.polygons)
    verts = len(me.vertices)
    size = [round(sz.x, 4), round(sz.y, 4), round(sz.z, 4)]
    print(f"OK {key:18s} {spec['source']:26s} tris {src_tris:6d} -> {tris:6d}  size(m) {size}  {out.stat().st_size // 1024} KB")
    return {
        "file": f"{key}.glb",
        "verts": verts,
        "tris": tris,
        "sizeMeters": size,
        "sourceRepo": "Poly Haven (polyhaven.com)",
        "sourcePath": info["url"],
        "author": ", ".join(info.get("authors", [])),
        "license": "CC0-1.0",
    }


def render_preview(keys):
    """Contact sheet: each prop fit into a unit cell, red dot = origin (anchor), green bar = +X, blue bar = +Z (front)."""
    import bpy
    from mathutils import Vector

    _reset()
    scene = bpy.context.scene
    cols = 6
    cell = 1.6
    def mat(name, rgb):
        m = bpy.data.materials.new(name)
        m.diffuse_color = (*rgb, 1)
        return m
    m_red, m_grn, m_blu = mat("r", (1, 0.1, 0.1)), mat("g", (0.1, 0.8, 0.1)), mat("b", (0.15, 0.3, 1))
    props = []
    for i, key in enumerate(keys):
        before = set(scene.objects)
        bpy.ops.import_scene.gltf(filepath=str(OUT_DIR / f"{key}.glb"))
        new = [o for o in scene.objects if o not in before and o.type == "MESH"]
        ob = new[0]
        props.append(ob)
        dims = max(ob.dimensions)
        s = 1.0 / max(dims, 1e-6)
        cx, cy = (i % cols) * cell, -(i // cols) * cell * 1.15
        ob.scale = (s, s, s)
        ob.location = (cx, 0, cy)  # grid in the Blender XZ plane, camera looks along +Y
        bpy.ops.mesh.primitive_uv_sphere_add(radius=0.035, location=(cx, -0.6, cy))
        bpy.context.active_object.data.materials.append(m_red)
        bpy.ops.mesh.primitive_cube_add(size=1, location=(cx + 0.2, -0.6, cy))
        bpy.context.active_object.scale = (0.4, 0.012, 0.012)
        bpy.context.active_object.data.materials.append(m_grn)
        bpy.ops.object.text_add(location=(cx - 0.6, -0.6, cy - 0.68), rotation=(math.radians(90), 0, 0))
        t = bpy.context.active_object
        t.data.body = key.replace("hq_", "")
        t.data.size = 0.17
        t.data.materials.append(m_blu)
    rows = (len(keys) + cols - 1) // cols
    w, h = cols * cell, rows * cell * 1.15
    cam_data = bpy.data.cameras.new("cam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = max(w, h) + 0.4
    scene.render.engine = "BLENDER_WORKBENCH"
    scene.display.shading.light = "STUDIO"
    scene.display.shading.color_type = "MATERIAL"
    scene.render.resolution_x = 1500
    scene.render.resolution_y = int(1500 * (h + 0.4) / (w + 0.4))
    cam_data.ortho_scale = w + 0.4
    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    center = Vector(((cols - 1) * cell / 2, 0, -(rows - 1) * cell * 1.15 / 2))
    cam = bpy.data.objects.new("cam", cam_data)
    scene.collection.objects.link(cam)
    scene.camera = cam
    # front: looking along +Blender Y, i.e. at each prop's +Z (glTF) face; side: from glTF +X
    cam.location = center + Vector((0, -10, 0))
    cam.rotation_euler = (math.radians(90), 0, 0)
    # "front": each prop's +Z (glTF) face; "side": every prop turned 90 deg in place, front (+Z) now pointing right
    for name, turn in (("front", 0), ("side", 90)):
        for ob in props:
            ob.rotation_mode = "XYZ"
            ob.rotation_euler = (0, 0, math.radians(turn))
        scene.render.filepath = str(PREVIEW_DIR / f"{name}.png")
        bpy.ops.render.render(write_still=True)
    print(f"preview -> {PREVIEW_DIR}")


def write_license(manifest):
    """assets/props/LICENSE_CC0.md, regenerated from manifest.json (Poly Haven entries + Kenney entries)."""
    ph = {k: v for k, v in manifest.items() if "Poly Haven" in v.get("sourceRepo", "")}
    kenney = {k: v for k, v in manifest.items() if k not in ph}
    md = [
        "# PoseStudio Web CC0 3D Prop & Furniture Assets",
        "",
        "Every `.glb` in this directory is a single-mesh binary glTF 2.0 (POSITION + NORMAL only, metres, Y up) derived",
        "from public-domain **CC0 1.0 Universal** models. No attribution is required; it is given here as a courtesy.",
        "",
        "## Poly Haven (polyhaven.com)",
        "",
        "Built by `tools/fetch_polyhaven_props.py` + `tools/build_polyhaven_props.py` (spec: `tools/polyhaven_props.json`):",
        "picked objects joined, decimated to the spec's triangle budget, re-oriented and anchored; textures not used.",
        "",
        "| File | Size (m) | Tris | Source | Author | License |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for v in ph.values():
        md.append(f"| `{v['file']}` | `{v['sizeMeters']}` | {v['tris']} | {v['sourcePath']} | {v.get('author', '')} | CC0 1.0 |")
    md += [
        "",
        "## Kenney (kenney.nl)",
        "",
        "Via [shorepine/kenney](https://github.com/shorepine/kenney), built by `tools/fetch_cc0_props.py` + `tools/normalize_cc0_props.py`.",
        "",
        "| File | Size (m) | Source Path | License |",
        "| --- | --- | --- | --- |",
    ]
    for v in kenney.values():
        md.append(f"| `{v['file']}` | `{v['sizeMeters']}` | `{v['sourcePath']}` | {v['license']} |")
    (OUT_DIR / "LICENSE_CC0.md").write_text("\n".join(md) + "\n", encoding="utf-8")


def blender_main(argv):
    spec = json.loads(SPEC_PATH.read_text(encoding="utf-8"))["props"]
    preview = "--preview" in argv
    only = [a for a in argv if not a.startswith("--")]
    keys = [k for k in spec if not only or k in only]
    manifest_path = OUT_DIR / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.exists() else {}
    failed = []
    for key in keys:
        try:
            manifest[key] = build_one(key, spec[key])
        except Exception as err:
            failed.append(key)
            print(f"FAIL {key}: {err}")
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    write_license(manifest)
    if preview:
        render_preview([k for k in keys if k not in failed])
    return 1 if failed else 0


if __name__ == "__main__":
    try:
        import bpy  # noqa: F401
    except ImportError:
        sys.exit(launch())
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    code = blender_main(argv)
    sys.stdout.flush()
    os._exit(code)
