"""Bake the Blender Studio multires sculpt detail (levels 2-3) onto the exported level-1 mesh.

The GLB mannequins are built from multires level 1 (~42k verts). The sculpted grooves of the
body (abdominal tendinous lines, serratus, clavicle edges, knee/elbow landmarks, finger creases,
face) live in levels 2-3 (~670k verts) and were dropped. This script bakes them into one image:

    R,G = tangent-space normal X,Y (OpenGL convention, Z reconstructed in the shader)
    B   = cavity: 0.5 = on the level-1 surface, < 0.5 = sculpted groove (pushed in), > 0.5 = ridge

The body UVs are a UDIM layout (24 tiles, u 0..8, v 0..3). They are packed into a COLS x ROWS
atlas (one spare neutral tile for the eyeballs). `studio_detail_atlas.json` records the tile
order; js/mannequin.js remaps the GLB's TEXCOORD_0 with it at load time, so the GLBs stay as-is.

Run with Blender 4.2 (bundled numpy):
    blender -b <human_base_meshes_bundle.blend> --python tools/bake_studio_detail_maps.py -- <out_dir> [tile_px]
"""
import json
import sys
from pathlib import Path

import bpy
import numpy as np

BODIES = {
    "studio_male": "GEO-body_male_realistic",
    "studio_female": "GEO-body_female_realistic",
}
LOW_LEVEL = 1  # must match MODELS_SPEC["multires_level"] in build_blender_studio_mannequins.py
COLS = 5
ROWS = 5


def udim_tiles(obj):
    uv = np.array([d.uv[:] for d in obj.data.uv_layers.active.data], dtype=np.float64)
    tiles = sorted({(int(a), int(b)) for a, b in np.floor(uv)}, key=lambda t: (t[1], t[0]))
    return uv, tiles


def remap_to_atlas(obj, uv, tiles):
    index = {t: i for i, t in enumerate(tiles)}
    fl = np.floor(uv)
    fr = uv - fl
    out = np.empty_like(uv)
    for i in range(len(uv)):
        k = index[(int(fl[i, 0]), int(fl[i, 1]))]
        out[i, 0] = ((k % COLS) + fr[i, 0]) / COLS
        out[i, 1] = ((k // COLS) + fr[i, 1]) / ROWS
    obj.data.uv_layers.active.data.foreach_set("uv", out.astype(np.float32).ravel())


def _box_blur(a, r, axis):
    pad = [(0, 0)] * a.ndim
    pad[axis] = (r + 1, r)
    c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis, dtype=np.float64)
    n = a.shape[axis]
    hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=axis)
    lo = np.take(c, np.arange(0, n), axis=axis)
    return ((hi - lo) / (2 * r + 1)).astype(np.float32)


def masked_blur(values, mask, sigma):
    """Approximate Gaussian (3 box passes) that ignores pixels outside the UV islands."""
    r = max(1, int(round(sigma * 0.85)))
    num, den = values.astype(np.float32), mask.astype(np.float32)
    for _ in range(3):
        for ax in (0, 1):
            num = _box_blur(num, r, ax)
            den = _box_blur(den, r, ax)
    return num / np.maximum(den, 1e-4)


def bake(obj, kind, size):
    scene = bpy.context.scene
    img = bpy.data.images.new(f"bake_{kind}", size, size, alpha=False, float_buffer=True)
    img.generated_color = (0.5, 0.5, 1.0, 1.0) if kind == "NORMALS" else (0.0, 0.0, 0.0, 1.0)

    mat = bpy.data.materials.new(f"BakeMat_{kind}")
    mat.use_nodes = True
    node = mat.node_tree.nodes.new("ShaderNodeTexImage")
    node.image = img
    mat.node_tree.nodes.active = node
    obj.data.materials.clear()
    obj.data.materials.append(mat)

    scene.render.engine = "CYCLES"
    scene.render.use_bake_multires = True
    scene.render.bake_type = kind
    scene.render.bake_margin = 6
    scene.render.use_bake_clear = True
    scene.render.use_bake_lores_mesh = False
    if kind == "DISPLACEMENT":
        scene.render.use_bake_user_scale = False

    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.bake_image()
    return np.array(img.pixels[:], dtype=np.float32).reshape(size, size, 4)


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    out_dir = Path(argv[0]).resolve() if argv else Path(__file__).resolve().parent.parent / "assets" / "models"
    tile_px = int(argv[1]) if len(argv) > 1 else 512
    size = tile_px * COLS
    out_dir.mkdir(parents=True, exist_ok=True)

    atlas_tiles = None
    for key, obj_name in BODIES.items():
        bpy.ops.wm.open_mainfile(filepath=bpy.data.filepath)
        obj = bpy.data.objects[obj_name]
        for o in bpy.data.objects:
            o.hide_render = o is not obj
        uv, tiles = udim_tiles(obj)
        assert len(tiles) < COLS * ROWS, f"{len(tiles)} UDIM tiles do not fit a {COLS}x{ROWS} atlas"
        if atlas_tiles is None:
            atlas_tiles = tiles
        assert tiles == atlas_tiles, "male/female UDIM layouts differ"
        remap_to_atlas(obj, uv, tiles)

        mres = next(m for m in obj.modifiers if m.type == "MULTIRES")
        mres.levels = LOW_LEVEL  # low-res target = what the GLB contains
        mres.sculpt_levels = mres.total_levels
        mres.render_levels = mres.total_levels
        print(f"[{key}] multires {LOW_LEVEL} <- {mres.total_levels}, {len(tiles)} tiles -> {size}px atlas")

        nrm_s = bake(obj, "NORMALS", size)
        disp_s = bake(obj, "DISPLACEMENT", size)[..., 0]

        # Reference bake of the same cage subdivided WITHOUT sculpt. Level 1 vs level 3 always differs
        # by the faceting of the level-1 polygons (the female sculpt is mostly just that -> a waffle grid
        # in the render). Subtracting the unsculpted bake keeps only what was actually sculpted.
        total = mres.total_levels
        mres.levels = LOW_LEVEL
        mres.sculpt_levels = LOW_LEVEL
        mres.render_levels = LOW_LEVEL
        bpy.ops.object.multires_higher_levels_delete(modifier=mres.name)
        for _ in range(total - LOW_LEVEL):
            bpy.ops.object.multires_subdivide(modifier=mres.name, mode="CATMULL_CLARK")
        mres.levels = LOW_LEVEL
        mres.sculpt_levels = mres.total_levels
        mres.render_levels = mres.total_levels
        assert mres.total_levels == total, (mres.total_levels, total)
        nrm_f = bake(obj, "NORMALS", size)
        disp_f = bake(obj, "DISPLACEMENT", size)[..., 0]

        covered = np.abs(nrm_s[..., :3] - np.array([0.5, 0.5, 1.0])).sum(-1) > 1e-6
        # Small-angle difference of tangent-space normals (x,y in [-1,1]); z is rebuilt in the shader
        nxy = (nrm_s[..., :2] * 2 - 1) - (nrm_f[..., :2] * 2 - 1)
        nrm = np.empty_like(nrm_s)
        nrm[..., :2] = np.clip(nxy * 0.5 + 0.5, 0.0, 1.0)
        disp = disp_s - disp_f
        # High-pass the displacement: level 1 -> 3 also differs by broad, low-frequency offsets that
        # would paint blotches. Keep only grooves/ridges narrower than ~2 * sigma.
        mask = covered.astype(np.float32)
        sigma_px = max(2.0, tile_px / 64.0)
        low = masked_blur(disp * mask, mask, sigma_px)
        hp = (disp - low) * mask
        scale = float(np.percentile(np.abs(hp[covered]), 99.5))
        cav = np.clip(0.5 + 0.5 * hp / max(scale, 1e-6), 0.0, 1.0)
        cav[~covered] = 0.5

        packed = np.empty_like(nrm)
        packed[..., 0] = np.where(covered, nrm[..., 0], 0.5)
        packed[..., 1] = np.where(covered, nrm[..., 1], 0.5)
        packed[..., 2] = cav
        packed[..., 3] = 1.0

        out_img = bpy.data.images.new(f"{key}_detail", size, size, alpha=False)
        out_img.pixels.foreach_set(packed.ravel())
        out_img.filepath_raw = str(out_dir / f"{key}_detail.png")
        out_img.file_format = "PNG"
        out_img.save()
        # Lossless WebP for the web app (~half the PNG size; lossy would chroma-subsample the data)
        settings = bpy.context.scene.render.image_settings
        settings.file_format = "WEBP"
        settings.color_mode = "RGB"
        settings.quality = 100
        out_img.save_render(str(out_dir / f"{key}_detail.webp"))
        print(f"[{key}] wrote {key}_detail.png/.webp (high-pass p99.5={scale:.5f})")

    spare = len(atlas_tiles)
    (out_dir / "studio_detail_atlas.json").write_text(json.dumps({
        "cols": COLS,
        "rows": ROWS,
        "tiles": [list(t) for t in atlas_tiles],
        "spareTile": spare,
        "note": "UDIM tile (u,v) at index k -> atlas cell (k % cols, k // cols); Blender v-up UV space",
    }, indent=1), encoding="utf-8")
    print("wrote studio_detail_atlas.json")


if __name__ == "__main__":
    main()
