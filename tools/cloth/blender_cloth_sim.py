"""Blender cloth simulation for one cloth job (run by tools/cloth_server.py).

  blender --background --factory-startup --python tools/cloth/blender_cloth_sim.py -- <job_dir>
  python  tools/cloth/blender_cloth_sim.py <job_dir>          (python with the `bpy` module)

Reads job.json / job.npz (body frames, furniture) and coat.npz / coat_cuts.json (coat_builder.py).
Writes progress.json while running and result.npz {positions, indices, normals} + result.json at the end.

Coordinates stay in the app's Y-up world; gravity is set along -Y.

Timeline: SETTLE frames on the rest pose (the coat drops onto the shoulders), TRANSITION frames following
the baked stand -> pose body keyframes, HOLD frames on the final pose so the cloth comes to rest.
"""
from __future__ import annotations

import json
import math
import os
import sys
import time
from pathlib import Path

import bpy  # noqa: I001  (bpy first: as a pip module it provides bmesh)
import bmesh
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

FABRICS = {
    # Blender cloth parameters, metres / kg. Gabardine: a firm, mid-weight coat fabric.
    'gabardine': dict(mass=0.45, tension=30.0, compression=30.0, shear=12.0, bending=4.0,
                      tension_damping=6.0, compression_damping=6.0, shear_damping=6.0, bending_damping=0.6,
                      air_damping=1.0, friction=6.0),
    'wool': dict(mass=0.7, tension=25.0, compression=25.0, shear=10.0, bending=4.0,
                 tension_damping=6.0, compression_damping=6.0, shear_damping=6.0, bending_damping=0.8,
                 air_damping=1.0, friction=8.0),
    'light': dict(mass=0.25, tension=15.0, compression=15.0, shear=5.0, bending=0.4,
                  tension_damping=5.0, compression_damping=5.0, shear_damping=5.0, bending_damping=0.5,
                  air_damping=1.0, friction=5.0),
}
QUALITY = {
    # voxel size of the cloth grid, solver steps, frames: settle / transition / hold
    'draft': dict(res=0.018, steps=8, coll_q=2, settle=12, transition=36, hold=18),
    'normal': dict(res=0.013, steps=8, coll_q=3, settle=16, transition=48, hold=26),
    'high': dict(res=0.009, steps=10, coll_q=4, settle=20, transition=60, hold=34),
}


def progress(job: Path, stage: str, p: float, msg: str) -> None:
    (job / 'progress.json').write_text(json.dumps({'stage': stage, 'progress': p, 'message': msg}, ensure_ascii=False),
                                       encoding='utf-8')


def mesh_object(name: str, verts, faces) -> bpy.types.Object:
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(map(float, v)) for v in verts], [], [tuple(map(int, f)) for f in faces])
    me.validate(clean_customdata=False)
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


def set_coords(me: bpy.types.Mesh, co: np.ndarray) -> None:
    me.vertices.foreach_set('co', np.ascontiguousarray(co, dtype=np.float32).ravel())
    me.update()


def get_coords(me: bpy.types.Mesh) -> np.ndarray:
    a = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get('co', a)
    return a.reshape(-1, 3)


def add_collision(ob, thickness=0.004, friction=5.0, damping=0.2):
    ob.modifiers.new('Collision', 'COLLISION')
    c = ob.collision
    c.thickness_outer = thickness
    c.thickness_inner = 0.02
    c.cloth_friction = friction
    c.damping = damping
    c.use_culling = False


def make_room(pv, pt, body_v, body_t, clearance=0.018, max_edge=0.025):
    """Collision copy of a prop with room for the coat: where the seated body nearly touches the prop
    (seat, backrest), the prop surface is pushed away from the body to `clearance`. Only the simulation
    uses this copy; the prop shown in the app is unchanged (the coat may sink into it by that much)."""
    from mathutils.bvhtree import BVHTree as _B
    bm = bmesh.new()
    vs = [bm.verts.new(v) for v in np.asarray(pv, dtype=np.float64).tolist()]
    for t in np.asarray(pt).reshape(-1, 3).tolist():
        try:
            bm.faces.new([vs[k] for k in t])
        except ValueError:
            pass
    for _ in range(6):  # refine near the body so the push can bend the surface locally
        long_e = [e for e in bm.edges if e.calc_length() > max_edge]
        if not long_e:
            break
        bmesh.ops.subdivide_edges(bm, edges=long_e, cuts=1, use_grid_fill=False)
        bmesh.ops.triangulate(bm, faces=bm.faces)
    bvh = _B.FromPolygons([Vector(v) for v in np.asarray(body_v, dtype=np.float64).tolist()],
                          np.asarray(body_t).reshape(-1, 3).tolist(), all_triangles=True)
    moved = 0
    for v in bm.verts:
        loc, nrm, _i, dist = bvh.find_nearest(v.co, 0.08)
        if loc is None:
            continue
        signed = (v.co - loc).dot(nrm)
        if signed < clearance and dist < 0.08:
            v.co = v.co + nrm * (clearance - signed)
            moved += 1
    bm.verts.ensure_lookup_table()
    V = np.array([tuple(v.co) for v in bm.verts])
    T = np.array([[v.index for v in f.verts] for f in bm.faces if len(f.verts) == 3])
    bm.free()
    print(f'make_room: {moved} prop verts moved, {len(V)} verts')
    return V, T


# ----------------------------------------------------------------------------------------------- coat
def remesh(ob, res: float) -> None:
    mod = ob.modifiers.new('Remesh', 'REMESH')
    mod.mode = 'VOXEL'
    mod.voxel_size = res
    mod.adaptivity = 0.0
    dg = bpy.context.evaluated_depsgraph_get()
    ev = ob.evaluated_get(dg)
    new = bpy.data.meshes.new_from_object(ev)
    ob.modifiers.clear()
    old = ob.data
    ob.data = new
    bpy.data.meshes.remove(old)


PART_PANEL, PART_FLAP, PART_UNDERLAP, PART_LAPEL, PART_COLLAR = 0, 2, 3, 4, 5


def open_coat(ob, cuts: dict) -> dict:
    """Turn the closed coat surface into a trench coat: cut hem / collar / cuffs, open the front over the full
    length with a double-breasted overlap (left panel over right), fold the lapels back along their roll lines,
    fold the collar down over its stand and split the back vent. Writes a per-vertex `part` attribute."""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    part = bm.verts.layers.int.new('part')
    o = np.array(cuts['origin'])
    lat = np.array(cuts['lat'])
    fwd = np.array(cuts['fwd'])
    up = np.array([0.0, 1.0, 0.0])
    ov = cuts['overlap']

    def local(co):
        d = np.array(co) - o
        return float(d @ lat), float(co[1]), float(d @ fwd)

    def world(x, y, z):
        return o + lat * x + up * y + fwd * z

    def radial(co):
        d = np.array(co) - o
        d[1] = 0.0
        n = np.linalg.norm(d)
        return d / n if n > 1e-6 else fwd

    def region(pred):
        faces = [f for f in bm.faces if pred(f.calc_center_median())]
        edges = {e for f in faces for e in f.edges}
        verts = {v for f in faces for v in f.verts}
        return faces, list(edges), list(verts)

    def dbg(tag):
        if not os.environ.get('POSER_CLOTH_DEBUG_HOLES'):
            return
        bm.verts.ensure_lookup_table()
        b = np.array([tuple(v.co) for e in bm.edges if e.is_boundary for v in e.verts] or np.zeros((0, 3)))
        sel = b[(b[:, 1] > 1.25) & (b[:, 1] < 1.42) & (np.abs(b[:, 0]) > 0.1) & (np.abs(b[:, 0]) < 0.22)] if len(b) else b
        print('HOLES', tag, len(b), len(sel), sel[:3].round(3).tolist())

    def cut(plane_co, plane_no, inside):
        faces, edges, verts = region(inside)
        if faces:
            bmesh.ops.bisect_plane(bm, geom=verts + edges + faces, dist=1e-6,
                                   plane_co=plane_co, plane_no=plane_no, clear_outer=True)

    # ---- hem, collar top, cuffs -----------------------------------------------------------------------
    cut((0, cuts['y_hem'], 0), (0, -1, 0), lambda c: c[1] < cuts['y_hem'] + 0.06)
    nc = np.array(cuts['neck_center'])
    # collar top: tilted plane, higher at the front -> the folded collar ends in points over the lapels
    rise = cuts.get('collar_front_rise', 0.0)
    drop = cuts.get('fold_front_drop', 0.0)
    cn = up + fwd * ((drop - rise) / 0.12)
    cn /= np.linalg.norm(cn)
    pivot = np.array([nc[0], cuts['y_collar'], nc[2]]) - fwd * 0.06   # back of the neck keeps the full height
    cut(tuple(pivot), tuple(cn),
        lambda c: c[1] > cuts['y_collar'] - 0.06 and math.hypot(c[0] - nc[0], c[2] - nc[2]) < cuts['collar_radius'])
    for s in cuts['sleeves'].values():
        cp, cd, cr = np.array(s['cuff_point']), np.array(s['cuff_dir']), s['cuff_radius']
        cut(tuple(cp), tuple(cd), lambda c, cp=cp, cr=cr: np.linalg.norm(np.array(c) - cp) < cr + 0.05)

    # ---- centre splits: front over the whole length, back vent from the hem ----------------------------
    def split_center(front: bool, y_top: float):
        sgn = 1 if front else -1
        faces, edges, verts = region(lambda c: sgn * local(c)[2] > 0 and local(c)[1] < y_top + 0.03
                                     and abs(local(c)[0]) < 0.06)
        if not faces:
            return 0
        bmesh.ops.bisect_plane(bm, geom=verts + edges + faces, dist=1e-6, plane_co=tuple(o), plane_no=tuple(lat))
        on = [e for e in bm.edges
              if all(abs(local(v.co)[0]) < 1e-4 and sgn * local(v.co)[2] > 0 and local(v.co)[1] <= y_top
                     for v in e.verts)]
        if on:
            bmesh.ops.split_edges(bm, edges=on)
        return len(on)

    dbg('cuts')
    n_front = split_center(True, cuts['y_collar'] + 0.01)
    n_back = split_center(False, cuts['y_vent'])

    dbg('split')
    def side_of(v):
        return np.sign(np.mean([local(f.calc_center_median())[0] for f in v.link_faces])) if v.link_faces else 0

    def lift(v, d):
        v.co += Vector((radial(v.co) * d).tolist())

    # back vent lips 2 mm apart
    for v in bm.verts:
        x, y, z = local(v.co)
        if abs(x) < 1e-4 and z < 0 and y <= cuts['y_vent'] + 1e-4:
            v.co += Vector((lat * 0.002 * side_of(v)).tolist())

    # ---- double-breasted overlap ------------------------------------------------------------------------
    # The wearer's left panel (+x) continues as a flap over the right panel up to x = -ov; the right panel
    # continues underneath the left one up to x = +ov. Strips are copies of the opposite panel's surface.
    y_strip_top = cuts['y_notch']

    def add_strip(src_sign: int, offset: float, tag: int):
        dst_sign = -src_sign
        edge_twin = {}
        for v in bm.verts:
            x, y, z = local(v.co)
            if abs(x) < 1e-4 and z > 0:
                edge_twin.setdefault((round(y, 5), round(z, 5)), []).append(v)
        faces = [f for f in bm.faces
                 if src_sign * local(f.calc_center_median())[0] > 0 and local(f.calc_center_median())[2] > 0
                 and src_sign * local(f.calc_center_median())[0] < ov and local(f.calc_center_median())[1] < y_strip_top
                 and all(v[part] == PART_PANEL for v in f.verts)]
        if not faces:
            return 0
        orig = {v for f in faces for v in f.verts}
        res = bmesh.ops.duplicate(bm, geom=faces)
        vmap = res['vert_map']  # holds old -> new and new -> old
        weld = {}
        for old, new in vmap.items():
            if not isinstance(old, bmesh.types.BMVert) or old not in orig:
                continue
            x, y, z = local(old.co)
            if abs(x) < 1e-4:
                twins = edge_twin.get((round(y, 5), round(z, 5)), [])
                dst = [t for t in twins if t is not old and side_of(t) == dst_sign]
                if dst:
                    weld[new] = dst[0]
                    continue
            ramp = min(1.0, abs(x) / 0.015)
            lift(new, offset * (0.5 + 0.5 * ramp))
            new[part] = tag
        if weld:
            bmesh.ops.weld_verts(bm, targetmap=weld)
        return len(res['geom'])

    for xs in (-ov, ov):
        faces, edges, verts = region(lambda c, xs=xs: local(c)[2] > 0 and local(c)[1] < y_strip_top + 0.03
                                     and abs(local(c)[0] - xs) < 0.05)
        if faces:
            bmesh.ops.bisect_plane(bm, geom=verts + edges + faces, dist=1e-6,
                                   plane_co=tuple(o + lat * xs), plane_no=tuple(lat))
    faces, edges, verts = region(lambda c: local(c)[2] > 0 and abs(local(c)[1] - y_strip_top) < 0.03
                                 and abs(local(c)[0]) < ov + 0.03)
    if faces:
        bmesh.ops.bisect_plane(bm, geom=verts + edges + faces, dist=1e-6,
                               plane_co=(0, y_strip_top, 0), plane_no=(0, 1, 0))
    dbg('bisect')
    n_flap = add_strip(-1, 0.006, PART_FLAP)
    dbg('flap')
    n_under = add_strip(+1, -0.006, PART_UNDERLAP)
    dbg('under')
    # separate the crossing at the centre line: left panel lifted, right panel lowered near x = 0
    for v in bm.verts:
        x, y, z = local(v.co)
        if z > 0 and y < y_strip_top and abs(x) < 0.02 and v[part] == PART_PANEL:
            sd = 1 if x > 1e-5 else -1 if x < -1e-5 else side_of(v)
            lift(v, 0.003 * sd * (1 - abs(x) / 0.02))

    dbg('crossing')
    # ---- collar: fold the band above the fold line down over the stand -----------------------------------
    y_fold = cuts['y_fold']
    # the collar ends at the neck points: open its front between them (the lapels' gorge takes over there)
    gap = cuts.get('collar_gap') or (cuts['neck_point_x'] - 0.01)
    front = [f for f in bm.faces
             if all(v.co[1] > cuts['y_neckbase'] + 0.004 for v in f.verts)
             and local(f.calc_center_median())[2] > 0 and abs(local(f.calc_center_median())[0]) < gap]
    if front:
        bmesh.ops.delete(bm, geom=front, context='FACES')
    n_collar = 0
    # fold line: a plane through the back of the neck at y_fold, dropping toward the front
    fpt = np.array([nc[0], y_fold, nc[2]]) - fwd * 0.06
    fn = up + fwd * (cuts.get('fold_front_drop', 0.0) / 0.12)
    fn /= np.linalg.norm(fn)
    for v in bm.verts:
        p = np.array(v.co)
        h = float((p - fpt) @ fn)
        if h > 1e-5 and math.hypot(v.co[0] - nc[0], v.co[2] - nc[2]) < cuts['collar_radius']:
            d = np.array([v.co[0] - nc[0], 0.0, v.co[2] - nc[2]])
            r = np.linalg.norm(d)
            d = d / r if r > 1e-6 else fwd
            new = p - 2 * h * fn + d * (0.006 + 0.42 * h)
            v.co = Vector(new.tolist())
            v[part] = PART_COLLAR
            n_collar += 1

    dbg('collar')
    # ---- lapels: fold each front edge back along the roll line (neck point -> break at the panel edge) ----
    n_lapel = 0
    for sgn in (+1, -1):  # +1 wearer's left panel (its edge is at x = -ov), -1 right panel (edge at +ov)
        a = world(sgn * cuts['neck_point_x'], cuts['y_neckbase'], 0.0)
        b = world(-sgn * ov, cuts['y_break'], 0.0)
        roll = b - a
        m = np.cross(roll, fwd)
        m /= np.linalg.norm(m)
        edge_pt = world(-sgn * ov, cuts['y_break'] + 0.08, 0.0)
        side = np.sign((edge_pt - a) @ m)

        def mine_face(f, sgn=sgn):
            tags = {v[part] for v in f.verts}
            x = local(f.calc_center_median())[0]
            return (sgn * x > 0 and PART_UNDERLAP not in tags and PART_FLAP not in tags) or \
                   (PART_FLAP in tags if sgn > 0 else PART_UNDERLAP in tags)

        def own(y_lo, y_hi, edge_side_only=False):
            out = []
            for f in bm.faces:
                c = f.calc_center_median()
                x, y, z = local(c)
                if z <= 0 or y < y_lo or y > y_hi or any(v[part] == PART_COLLAR for v in f.verts) or not mine_face(f):
                    continue
                if edge_side_only and side * ((np.array(c) - a) @ m) <= 0:
                    continue
                out.append(f)
            return out

        def bisect(faces, co, no):
            if not faces:
                return
            es = list({e for f in faces for e in f.edges})
            vs = list({v for f in faces for v in f.verts})
            bmesh.ops.bisect_plane(bm, geom=vs + es + faces, dist=1e-6, plane_co=tuple(co), plane_no=tuple(no))

        y_lo, y_hi = cuts['y_break'] - 0.03, y_fold - 0.004
        bisect(own(y_lo, y_hi), a, m)                                   # clean roll line
        bisect(own(y_lo, y_hi, True), (0, cuts['y_notch'], 0), (0, 1, 0))  # clean notch line
        # lapel width: cut parallel to the roll line, everything on the edge side beyond it goes away
        lw = cuts.get('lapel_width', 0.085)
        far = [f for f in own(y_lo, y_hi, True) if side * ((np.array(f.calc_center_median()) - a) @ m) > lw - 0.03]
        bisect(far, a + side * m * lw, m)
        gone = [f for f in own(y_lo, y_hi, True) if side * ((np.array(f.calc_center_median()) - a) @ m) > lw]
        # V neckline: this panel's edge side above the notch goes away
        gone += [f for f in own(cuts['y_notch'], y_hi, True) if f not in set(gone)]
        if gone:
            bmesh.ops.delete(bm, geom=gone, context='FACES')
        # lapel: the edge side between break and notch folds over the roll line onto the chest
        fold = own(y_lo, cuts['y_notch'] + 1e-4, True)
        fold_set = set(fold)
        # the surface the lapel lies on: this panel's chest beyond the roll line (below the neck base)
        base = [f for f in own(y_lo - 0.05, cuts['y_neckbase']) if f not in fold_set]
        bvh = None
        if base:
            bv = list({v for f in base for v in f.verts})
            bix = {v: i for i, v in enumerate(bv)}
            bvh = BVHTree.FromPolygons([v.co.copy() for v in bv], [[bix[v] for v in f.verts] for f in base])
        moved = {}
        for v in {v for f in fold for v in f.verts}:
            p = np.array(v.co)
            dist = (p - a) @ m
            if side * dist > -1e-4 and v[part] != PART_COLLAR:
                q = p - 2 * dist * m
                lift_d = (0.005 if sgn > 0 else 0.0025) + 0.004 * min(1.0, abs(dist) / 0.08)
                hit = bvh.ray_cast(Vector((q + fwd * 0.12).tolist()), Vector((-fwd).tolist()), 0.3) if bvh else (None,)
                if hit[0] is not None:
                    target = np.array(hit[0]) + fwd * lift_d
                else:
                    target = q + radial(q) * (lift_d + 0.01)
                moved[v] = (q, target - q)
        # smooth the lift over the lapel so its edges stay straight
        for _ in range(12):
            nd = {}
            for v, (q, dv) in moved.items():
                nb = [moved[e.other_vert(v)][1] for e in v.link_edges if e.other_vert(v) in moved]
                nd[v] = 0.5 * dv + 0.5 * np.mean(nb, axis=0) if nb else dv
            moved = {v: (moved[v][0], nd[v]) for v in moved}
        for v, (q, dv) in moved.items():
            v.co = Vector((q + dv).tolist())
            v[part] = PART_LAPEL
            n_lapel += 1

    dbg('lapels')
    # ---- cleanup ------------------------------------------------------------------------------------------
    bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
    bm.verts.ensure_lookup_table()
    islands, seen = [], set()
    for v in bm.verts:
        if v.index in seen:
            continue
        stack, isl = [v], []
        seen.add(v.index)
        while stack:
            q = stack.pop()
            isl.append(q)
            for e in q.link_edges:
                w = e.other_vert(q)
                if w.index not in seen:
                    seen.add(w.index)
                    stack.append(w)
        islands.append(isl)
    islands.sort(key=len, reverse=True)
    for isl in islands[1:]:
        bmesh.ops.delete(bm, geom=isl, context='VERTS')
    dbg('cleanup')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()
    return {'front_split_edges': n_front, 'back_vent_edges': n_back, 'flap_geom': n_flap,
            'underlap_geom': n_under, 'collar_verts': n_collar, 'lapel_verts': n_lapel,
            'islands_dropped': len(islands) - 1}


def fix_outliers(pos, rest, me, ratio=2.5, iters=4):
    """Vertices squeezed between body and furniture can be shot away by the solver: any vertex whose
    edges are stretched far beyond their rest length goes to the mean of its well-behaved neighbours."""
    E = np.empty(len(me.edges) * 2, dtype=np.int64)
    me.edges.foreach_get('vertices', E)
    E = E.reshape(-1, 2)
    L0 = np.linalg.norm(rest[E[:, 0]] - rest[E[:, 1]], axis=1) + 1e-6
    pos = pos.copy()
    fixed = set()
    for _ in range(iters):
        L = np.linalg.norm(pos[E[:, 0]] - pos[E[:, 1]], axis=1)
        bad_e = L > ratio * L0 + 0.01
        if not bad_e.any():
            break
        cnt = np.bincount(E[bad_e].ravel(), minlength=len(pos))
        deg = np.bincount(E.ravel(), minlength=len(pos))
        bad = np.nonzero(cnt * 2 > deg)[0]           # most of its edges are overstretched
        if not len(bad):
            break
        bad_set = np.zeros(len(pos), dtype=bool)
        bad_set[bad] = True
        acc = np.zeros_like(pos)
        n = np.zeros(len(pos))
        for a, b in ((0, 1), (1, 0)):
            ok = bad_set[E[:, a]] & ~bad_set[E[:, b]]
            np.add.at(acc, E[ok, a], pos[E[ok, b]])
            np.add.at(n, E[ok, a], 1)
        good = n > 0
        pos[good] = acc[good] / n[good, None]
        fixed.update(np.nonzero(good)[0].tolist())
    return pos, len(fixed)


def shell_side(me, pos, body_v):
    """+1 if the mesh normals mostly point away from the body, else -1 (for Solidify's offset)."""
    nrm = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get('normal', nrm)
    nrm = nrm.reshape(-1, 3)
    from mathutils.kdtree import KDTree  # noqa: PLC0415  (Blender's own; no scipy inside Blender)
    kd = KDTree(len(body_v))
    for i, v in enumerate(np.asarray(body_v, dtype=np.float64).tolist()):
        kd.insert(v, i)
    kd.balance()
    idx = np.arange(0, len(pos), max(1, len(pos) // 2000))
    j = np.array([kd.find(Vector(pos[i].tolist()))[1] for i in idx])
    out = ((pos[idx] - body_v[j]) * nrm[idx]).sum(1)
    return 1.0 if np.median(out) >= 0 else -1.0


def keep_off_body(pos, body_v, body_t, clearance=0.007):
    """The shown body (GPU skinning, a little different from the baked one) must not poke through where the
    cloth lies on it: push cloth that ended up closer than `clearance` back out along the body normal."""
    bvh = BVHTree.FromPolygons([Vector(v) for v in np.asarray(body_v, dtype=np.float64).tolist()],
                               np.asarray(body_t).reshape(-1, 3).tolist(), all_triangles=True)
    pos = pos.copy()
    n = 0
    for i, p in enumerate(pos):
        loc, nrm, _f, dist = bvh.find_nearest(Vector(p.tolist()), 0.05)
        if loc is None:
            continue
        signed = (Vector(p.tolist()) - loc).dot(nrm)
        if signed < clearance:
            pos[i] = np.array(loc + nrm * clearance)
            n += 1
    return pos, n


# --------------------------------------------------------------------------------------------- buttons
def button_anchors(co, part, cuts):
    """For every button: the outermost coat vertex (top layer) at its spot on the front."""
    o, lat, fwd = np.array(cuts['origin']), np.array(cuts['lat']), np.array(cuts['fwd'])
    rel = co - o
    lx, lz = rel @ lat, rel @ fwd
    out = []
    for bx, by in cuts.get('buttons', []):
        d = np.hypot(lx - bx, co[:, 1] - by)
        cand = np.nonzero((lz > 0) & (d < 0.015) & np.isin(part, [PART_PANEL, PART_FLAP]))[0]
        if not len(cand):
            cand = np.nonzero(lz > 0)[0]
            cand = cand[np.argsort(d[cand])[:8]]
        out.append(int(cand[np.argmax(lz[cand])]))
    return out


def button_meshes(pos, nrm, anchors, origin, radius=0.0115, thick=0.004, seg=14):
    """Small flat cylinders sitting on the draped coat at the anchor vertices."""
    V, T, N = [], [], []
    for idx in anchors:
        p = pos[idx]
        n = nrm[idx] / max(np.linalg.norm(nrm[idx]), 1e-9)
        out_dir = p - origin
        out_dir[1] = 0.0
        if n @ out_dir < 0:
            n = -n
        u = np.cross(n, [0.0, 1.0, 0.0])
        u = u / np.linalg.norm(u) if np.linalg.norm(u) > 1e-6 else np.array([1.0, 0.0, 0.0])
        w = np.cross(n, u)
        c0, c1 = p + n * 0.0015, p + n * (0.0015 + thick)
        base = len(V)
        ang = np.linspace(0, 2 * np.pi, seg, endpoint=False)
        ring = np.cos(ang)[:, None] * u + np.sin(ang)[:, None] * w
        # top cap (own normals), side (radial normals)
        V += [c1] + list(c1 + ring * radius * 0.92)
        N += [n] * (seg + 1)
        for i in range(seg):
            T.append([base, base + 1 + i, base + 1 + (i + 1) % seg])
        sb = len(V)
        V += list(c1 + ring * radius) + list(c0 + ring * radius)
        N += list(ring) + list(ring)
        for i in range(seg):
            j = (i + 1) % seg
            T += [[sb + i, sb + seg + i, sb + j], [sb + j, sb + seg + i, sb + seg + j]]
    if not V:
        return np.zeros((0, 3), np.float32), np.zeros(0, np.uint32), np.zeros((0, 3), np.float32)
    return (np.array(V, np.float32), np.array(T, np.uint32).ravel(), np.array(N, np.float32))


# ----------------------------------------------------------------------------------------------- guide
def _dist_polyline(P, pts):
    best_d = np.full(len(P), np.inf)
    best_t = np.zeros(len(P))
    cum = 0.0
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        ab = b - a
        L = float(np.linalg.norm(ab))
        u = np.clip(((P - a) @ ab) / (L * L), 0, 1)
        d = np.linalg.norm(P - (a + u[:, None] * ab), axis=1)
        m = d < best_d
        best_d[m] = d[m]
        best_t[m] = cum + u[m] * L
        cum += L
    return best_d, best_t


def _tri_frames(V, T):
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]
    e1 = b - a
    e1 /= np.maximum(np.linalg.norm(e1, axis=1, keepdims=True), 1e-9)
    n = np.cross(b - a, c - a)
    n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
    e2 = np.cross(n, e1)
    return a, e1, e2, n


def bind_guides(coat_co, frames, tris, labels, segs, cuts):
    """Surface-bind every coat vertex to the body (like Blender's Surface Deform) and return
    (guide positions for every body frame, pin weight per vertex, kind per vertex)."""
    from mathutils import Vector as V3
    from mathutils.bvhtree import BVHTree
    S = {n: i for i, n in enumerate(segs)}
    tri_lab = labels[tris[:, 0]]
    y_armpit = cuts['y_armpit']
    n = len(coat_co)
    kind = np.zeros(n, dtype=np.int8)          # 0 torso, 1 left sleeve, 2 right sleeve
    sleeve_t = np.zeros(n)
    best = np.full(n, np.inf)
    for k, side in ((1, 'l'), (2, 'r')):
        sl = cuts['sleeves'][side]
        d, t = _dist_polyline(coat_co, np.array(sl['chain']))
        r = np.interp(t, sl['radius_t'], sl['radius'])
        m = (d < r + 0.03) & (t > sl.get('shoulder_t', 0.0) + 0.02) & (d < best)
        kind[m] = k
        sleeve_t[m] = t[m]
        best[m] = d[m]

    groups = {
        'shoulder': [S['torso'], S['neck'], S['upperarm_l'], S['upperarm_r']],
        'upper': [S['torso'], S['neck']],
        'lower': [S['torso'], S['thigh_l'], S['thigh_r']],
        1: [S['upperarm_l'], S['forearm_l']],
        2: [S['upperarm_r'], S['forearm_r']],
    }
    V0 = frames[0]
    tri_of = np.zeros(n, dtype=np.int64)
    for g, segids in groups.items():
        # only the shoulder line may ride on the upper arms; the coat's sides under the arm stay with the
        # torso (in the rest A-pose the arm hangs right next to them, and lifting it would drag them along)
        if g == 'shoulder':
            sel = (kind == 0) & (coat_co[:, 1] >= y_armpit + 0.06)
        elif g == 'upper':
            sel = (kind == 0) & (coat_co[:, 1] >= y_armpit) & (coat_co[:, 1] < y_armpit + 0.06)
        elif g == 'lower':
            sel = (kind == 0) & (coat_co[:, 1] < y_armpit)
        else:
            sel = kind == g
        if not sel.any():
            continue
        tid = np.nonzero(np.isin(tri_lab, segids))[0]
        bvh = BVHTree.FromPolygons([V3(v) for v in V0.tolist()], tris[tid].tolist(), all_triangles=True)
        for i in np.nonzero(sel)[0]:
            hit = bvh.find_nearest(V3(coat_co[i].tolist()))
            tri_of[i] = tid[hit[2]] if hit[2] is not None else tid[0]

    a, e1, e2, nn = _tri_frames(V0, tris[tri_of])
    rel = coat_co - a
    loc = np.stack([(rel * e1).sum(1), (rel * e2).sum(1), (rel * nn).sum(1)], axis=1)
    # a loose coat does not float at its rest distance from the body: gravity lays it on the body and the
    # surplus becomes folds. Guides sit at most `cap` off the body except along the shoulder line / collar.
    yy = coat_co[:, 1]
    cap = np.where((kind == 0) & (yy >= y_armpit + 0.06), 0.035, 0.018)
    loc[:, 2] = np.minimum(loc[:, 2], cap)
    guides = []
    for Vk in frames:
        a, e1, e2, nn = _tri_frames(Vk, tris[tri_of])
        guides.append(a + loc[:, :1] * e1 + loc[:, 1:2] * e2 + loc[:, 2:3] * nn)

    def ss(e0, e1_, x):
        t = np.clip((x - e0) / (e1_ - e0), 0, 1)
        return t * t * (3 - 2 * t)

    y = coat_co[:, 1]
    w = np.zeros(n)
    tors = kind == 0
    w[tors] = 0.9 * ss(y_armpit - 0.16, y_armpit + 0.05, y[tors]) ** 1.5
    # the body piece down to the hips follows the body moderately (the back more than the front), so the
    # moving body cannot sweep through the free cloth while it sits down; the skirt below stays free
    o, fwd = np.array(cuts['origin']), np.array(cuts['fwd'])
    is_back = ((coat_co - o) @ fwd) < 0
    base = np.where(is_back, 0.35, 0.15) * ss(cuts['y_vent'] - 0.02, cuts['y_vent'] + 0.12, y)
    w[tors] = np.maximum(w[tors], base[tors])
    w[tors & (y > cuts['y_collar'] - 0.07)] = 1.0
    for k, side in ((1, 'l'), (2, 'r')):
        m = kind == k
        wt = cuts['sleeves'][side]['wrist_t']
        w[m] = 0.30 + 0.30 * ss(wt - 0.10, wt, sleeve_t[m])
    return guides, w, kind

# ----------------------------------------------------------------------------------------------- run
def main(job: Path) -> None:
    t0 = time.time()
    meta = json.loads((job / 'job.json').read_text(encoding='utf-8'))
    cuts = json.loads((job / 'coat_cuts.json').read_text(encoding='utf-8'))
    data = np.load(job / 'job.npz')
    coat = np.load(job / 'coat.npz')
    fab = FABRICS.get(meta.get('fabric', 'gabardine'), FABRICS['gabardine'])
    q = QUALITY.get(meta.get('quality', 'normal'), QUALITY['normal'])

    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    scene.gravity = (0.0, -9.81, 0.0)
    scene.render.fps = 24

    progress(job, 'sim', 0.1, '整理风衣网格…')
    coat_ob = mesh_object('Coat', coat['verts'], coat['faces'])
    remesh(coat_ob, q['res'])
    info = open_coat(coat_ob, cuts)

    # body: shape keys for the baked frames, driven linearly over the transition
    frames = data['frames']
    K = len(frames) - 1
    body = mesh_object('Body', frames[0], data['tris'])
    body.shape_key_add(name='Basis', from_mix=False)
    keys = []
    for k in range(1, K + 1):
        sk = body.shape_key_add(name=f'f{k}', from_mix=False)
        sk.data.foreach_set('co', np.ascontiguousarray(frames[k], dtype=np.float32).ravel())
        keys.append(sk)
    f_settle, f_trans, f_hold = q['settle'], q['transition'], q['hold']
    f_end = f_settle + f_trans + f_hold
    key_frame = [f_settle + 1 + f_trans * k / K for k in range(K + 1)]
    for k, sk in enumerate(keys, start=1):
        for kk in (k - 1, k, k + 1):
            if 0 <= kk <= K:
                sk.value = 1.0 if kk == k else 0.0
                sk.keyframe_insert('value', frame=key_frame[kk])
    for fc in body.data.shape_keys.animation_data.action.fcurves:
        for kp in fc.keyframe_points:
            kp.interpolation = 'LINEAR'
    add_collision(body, thickness=0.0025, friction=fab['friction'])

    for p in meta.get('props', []):
        i = p['index']
        pv, pt = make_room(data[f'prop{i}_verts'], data[f'prop{i}_tris'], frames[-1], data['tris'])
        ob = mesh_object(f"Prop_{p['name']}", pv, pt)
        add_collision(ob, thickness=0.0025, friction=fab['friction'] + 2)
    fy = float(meta.get('floorY', 0.0))
    floor = mesh_object('Floor', [(-20, fy, -20), (20, fy, -20), (20, fy, 20), (-20, fy, 20)], [(0, 3, 2, 1)])
    add_collision(floor, thickness=0.003, friction=8.0)

    # guides: the coat follows the body by surface binding; pin weights decide how much each part listens
    coat_co = get_coords(coat_ob.data).astype(np.float64)
    guides, pin_w, kind = bind_guides(coat_co, frames.astype(np.float64), data['tris'].astype(np.int64),
                                      data['labels'], meta['segments'], cuts)
    coat_ob.shape_key_add(name='Basis', from_mix=False)
    ckeys = []
    for k in range(1, K + 1):
        sk = coat_ob.shape_key_add(name=f'g{k}', from_mix=False)
        sk.data.foreach_set('co', np.ascontiguousarray(guides[k], dtype=np.float32).ravel())
        ckeys.append(sk)
    for k, sk in enumerate(ckeys, start=1):
        for kk in (k - 1, k, k + 1):
            if 0 <= kk <= K:
                sk.value = 1.0 if kk == k else 0.0
                sk.keyframe_insert('value', frame=key_frame[kk])
    for fc in coat_ob.data.shape_keys.animation_data.action.fcurves:
        for kp in fc.keyframe_points:
            kp.interpolation = 'LINEAR'
    part = np.empty(len(coat_co), dtype=np.int32)
    coat_ob.data.attributes['part'].data.foreach_get('value', part)
    # collar and lapels keep their folded shape; the buttoned layers stay together around every button
    pin_w = np.where(np.isin(part, [PART_LAPEL, PART_COLLAR]), np.maximum(pin_w, 0.45), pin_w)
    buttons = button_anchors(coat_co, part, cuts)
    o, lat, fwd = np.array(cuts['origin']), np.array(cuts['lat']), np.array(cuts['fwd'])
    rel = coat_co - o
    lx, lz = rel @ lat, rel @ fwd
    for bx, by in cuts.get('buttons', []):
        near = (lz > 0) & (np.hypot(lx - bx, coat_co[:, 1] - by) < 0.028)
        pin_w[near] = np.maximum(pin_w[near], 0.6)
    vg = coat_ob.vertex_groups.new(name='pin')
    wq = np.round(pin_w, 2)
    for val in np.unique(wq):
        if val > 0:
            vg.add(np.nonzero(wq == val)[0].tolist(), float(val), 'REPLACE')
    info['pinned_verts'] = int((pin_w > 0).sum())
    info['sleeve_verts'] = int((kind > 0).sum())

    mod = coat_ob.modifiers.new('Cloth', 'CLOTH')
    cs = mod.settings
    cs.quality = q['steps']
    cs.mass = fab['mass']
    cs.air_damping = fab['air_damping']
    cs.tension_stiffness = fab['tension']
    cs.compression_stiffness = fab['compression']
    cs.shear_stiffness = fab['shear']
    cs.bending_stiffness = fab['bending']
    cs.tension_damping = fab['tension_damping']
    cs.compression_damping = fab['compression_damping']
    cs.shear_damping = fab['shear_damping']
    cs.bending_damping = fab['bending_damping']
    cs.bending_model = 'ANGULAR'
    cs.vertex_group_mass = 'pin'
    cs.pin_stiffness = float(os.environ.get('POSER_CLOTH_PIN', '30'))
    cc = mod.collision_settings
    cc.collision_quality = q['coll_q']
    cc.distance_min = 0.003
    cc.use_collision = True
    cc.use_self_collision = True
    cc.self_distance_min = 0.003
    cc.self_friction = 5.0
    cc.friction = fab['friction']
    mod.point_cache.frame_start = 1
    mod.point_cache.frame_end = f_end
    scene.frame_start, scene.frame_end = 1, f_end

    nv = len(coat_ob.data.vertices)
    progress(job, 'sim', 0.12, f'布料网格 {nv} 顶点，开始模拟…')
    t_sim = time.time()
    debug_every = int(os.environ.get('POSER_CLOTH_DEBUG_EVERY', '0'))
    debug = {}
    for f in range(1, f_end + 1):
        scene.frame_set(f)
        if debug_every and (f % debug_every == 0 or f == 1):
            dg = bpy.context.evaluated_depsgraph_get()
            debug[f'f{f}'] = get_coords(coat_ob.evaluated_get(dg).data)
            debug[f'body{f}'] = get_coords(body.evaluated_get(dg).data)
        if f % 2 == 0 or f == f_end:
            el = time.time() - t_sim
            eta = el / f * (f_end - f)
            phase = '穿上风衣' if f <= f_settle else ('坐下' if f <= f_settle + f_trans else '静置')
            progress(job, 'sim', 0.12 + 0.83 * f / f_end, f'模拟 {f}/{f_end} 帧（{phase}）· 约剩 {eta:.0f} 秒')

    if debug:
        tmp = bpy.data.meshes.new_from_object(coat_ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        tri = [tuple(p.vertices) for p in tmp.polygons]
        debug['faces_flat'] = np.array([i for f in tri for i in f], dtype=np.int32)
        debug['faces_len'] = np.array([len(f) for f in tri], dtype=np.int32)
        np.savez(job / 'debug_frames.npz', **debug)

    # ---- export: cloth result -> subdivide once -> thin solidify -------------------------------------
    progress(job, 'export', 0.96, '导出结果…')
    dg = bpy.context.evaluated_depsgraph_get()
    draped = bpy.data.meshes.new_from_object(coat_ob.evaluated_get(dg))
    raw = get_coords(draped)
    raw, n_fixed = fix_outliers(raw, coat_co, draped)
    raw, n_pushed = keep_off_body(raw, frames[-1], data['tris'])
    info['pushed_off_body'] = n_pushed
    draped.vertices.foreach_set('co', raw.astype(np.float32).ravel())
    draped.update()
    info['outliers_fixed'] = n_fixed
    out = bpy.data.objects.new('CoatOut', draped)
    scene.collection.objects.link(out)
    sub = out.modifiers.new('Sub', 'SUBSURF')
    sub.levels = 1
    sub.render_levels = 1
    sol = out.modifiers.new('Solid', 'SOLIDIFY')
    sol.thickness = 0.0028
    sol.offset = shell_side(draped, raw, frames[-1])   # thickness grows away from the body
    sol.use_rim = True
    sol.use_even_offset = False          # even offset spikes out at sharp cloth folds
    sol.thickness_clamp = 1.0
    dg = bpy.context.evaluated_depsgraph_get()
    me = out.evaluated_get(dg).to_mesh()
    me.calc_loop_triangles()
    pos = get_coords(me)
    tri = np.empty(len(me.loop_triangles) * 3, dtype=np.int32)
    me.loop_triangles.foreach_get('vertices', tri)
    nrm = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get('normal', nrm)
    dn = np.empty(len(draped.vertices) * 3, dtype=np.float32)
    draped.vertices.foreach_get('normal', dn)
    bV, bT, bN = button_meshes(raw, dn.reshape(-1, 3), buttons, np.array(cuts['origin']))
    np.savez(job / 'result.npz', positions=pos, indices=tri.astype(np.uint32), normals=nrm.reshape(-1, 3),
             cloth=raw, buttonPositions=bV, buttonIndices=bT, buttonNormals=bN)
    info['buttons'] = len(buttons)
    stats = {
        'clothVerts': nv,
        'outVerts': int(len(pos)),
        'frames': f_end,
        'simSeconds': round(time.time() - t_sim, 1),
        'totalSeconds': round(time.time() - t0, 1),
        'quality': meta.get('quality', 'normal'),
        'fabric': meta.get('fabric', 'gabardine'),
        **info,
    }
    (job / 'result.json').write_text(json.dumps(stats, ensure_ascii=False), encoding='utf-8')
    progress(job, 'export', 0.99, '完成')
    print('CLOTH_DONE', json.dumps(stats))


if __name__ == '__main__':
    main(Path(sys.argv[-1]))
