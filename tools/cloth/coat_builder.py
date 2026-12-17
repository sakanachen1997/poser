"""Build a closed trench-coat volume around the rest-pose body of a cloth job.

Input  (job dir): job.json + job.npz from jobio.save_job (frames[0] = rest pose at the start position).
Output (job dir): coat.npz {verts, faces} (closed surface, world space) + coat_cuts.json (where Blender opens
the hem, collar, cuffs, front and back vent).

The coat is a voxel solid in a figure-local frame (x = figure right, y = up, z = figure forward):
  * torso: per 6 mm slice, the convex hull of torso / neck / leg skin (arms, hands, head, feet excluded).
    Below the armpit each slice also contains the slice above it, so the cloth falls straight from the
    chest and shoulder blades instead of following the waist; below the hips it flares out a little (A-line).
    Ease is added by offsetting each hull outward. Voxels close to the arms are carved out, so sleeve and body
    only meet at the shoulder (no web under the arm).
  * sleeves: tubes along shoulder -> elbow -> wrist with the arm's measured radius plus ease.
The union is blurred slightly and extracted with marching cubes. Blender remeshes it to an even cloth grid.
"""
from __future__ import annotations

import json
import os
import sys
from pathlib import Path

import numpy as np
from scipy import ndimage
from scipy.spatial import ConvexHull
from skimage import measure
from skimage.draw import polygon as fill_polygon

VOX = 0.006

# coat proportions (fractions refer to the rest-pose body)
DEFAULTS = {
    'hem_below_knee': 0.48,   # hem at knee - 0.48 * (knee - ankle): mid-calf
    'ease_chest': 0.017,
    'ease_shoulder': 0.010,
    'ease_collar': 0.012,
    'flare_per_m': 0.085,      # radial growth per metre below the hip
    'sleeve_ease': 0.015,
    'sleeve_cap_ease': 0.011,  # at the shoulder point: the sleeve cap sits on the deltoid
    'cuff_ease': 0.020,
    'sleeve_past_wrist': 0.012,
    'arm_gap': 0.016,
    'collar_stand': 0.030,     # stand above the neck base, then the fall folds down over it
    'collar_fall': 0.070,
    'lapel_width': 0.085,
    'collar_front_rise': 0.045,  # the collar band is this much taller at the front: points after folding
    'overlap': 0.095,          # double-breasted: each front panel runs this far past the centre line
    'belt_above_pelvis': 0.17,
    'break_below_neck': 0.27,  # lapel break / top button, measured down from the neck base
    'notch_below_neck': 0.03,   # top edge of the lapels
    'vent_below_pelvis': 0.13,
    'cuff_taper': 0.68,         # cuff radius as a fraction of the widest sleeve radius
    'collar_gap': 0.0,
    'fold_front_drop': 0.0,     # the collar's fold line is this much lower at the front than at the back          # half width of the collar's front opening (0: ends at the neck points)
    'belt': True,
    'buttons': 'double',
}

# garment styles: parameter overrides on top of DEFAULTS
STYLES = {
    # double-breasted trench: wide lapels, belt, 2 x 3 buttons
    'trench': {},
    # single-breasted balmacaan / mac (the default): small point collar, short revers at the throat, no belt,
    # roomy A-line body, soft sloping shoulders, wide straight sleeves
    'balmacaan': {
        'hem_below_knee': 0.42,
        'ease_chest': 0.032,
        'ease_shoulder': 0.016,
        'flare_per_m': 0.16,
        'sleeve_ease': 0.024,
        'sleeve_cap_ease': 0.016,
        'cuff_ease': 0.030,
        'cuff_taper': 0.82,
        'sleeve_past_wrist': 0.035,
        'collar_stand': 0.065,   # measured from the neck joint, which sits low inside the trapezius
        'collar_fall': 0.072,
        'collar_front_rise': 0.035,
        'collar_gap': 0.022,
        'fold_front_drop': 0.04,
        'overlap': 0.040,
        'lapel_width': 0.045,
        'break_below_neck': 0.15,
        'notch_below_neck': 0.035,
        'belt': False,
        'buttons': 'single',
    },
}
DEFAULT_STYLE = 'balmacaan'


def _tri_samples(V, F, spacing):
    """Uniform-ish points on the triangles (and the triangle each came from)."""
    a, b, c = V[F[:, 0]], V[F[:, 1]], V[F[:, 2]]
    area = 0.5 * np.linalg.norm(np.cross(b - a, c - a), axis=1)
    n = np.maximum(1, np.round(area / (spacing * spacing * 0.5)).astype(int))
    tri = np.repeat(np.arange(len(F)), n)
    r1 = np.sqrt(np.random.default_rng(1).random(len(tri)))
    r2 = np.random.default_rng(2).random(len(tri))
    w0, w1, w2 = 1 - r1, r1 * (1 - r2), r1 * r2
    P = a[tri] * w0[:, None] + b[tri] * w1[:, None] + c[tri] * w2[:, None]
    return np.vstack([P, V]), np.concatenate([tri, -1 - np.arange(len(V))])


def _hull_poly(pts):
    if len(pts) < 3:
        return None
    try:
        h = ConvexHull(pts)
    except Exception:  # noqa: BLE001  (degenerate slice)
        return None
    return pts[h.vertices]


def _grow(poly, d):
    """Push a convex polygon outward by d (scale about its centroid, good enough for small d)."""
    c = poly.mean(axis=0)
    r = np.linalg.norm(poly - c, axis=1, keepdims=True)
    return c + (poly - c) * (1 + d / np.maximum(r, 1e-3))


def _dist_to_polyline(P, pts, cum):
    """Distance from P (n,3) to a polyline and the arc-length parameter of the closest point."""
    best_d = np.full(len(P), np.inf)
    best_t = np.zeros(len(P))
    for i in range(len(pts) - 1):
        a, b = pts[i], pts[i + 1]
        ab = b - a
        L2 = float(ab @ ab)
        u = np.clip(((P - a) @ ab) / L2, 0, 1)
        q = a + u[:, None] * ab
        d = np.linalg.norm(P - q, axis=1)
        m = d < best_d
        best_d[m] = d[m]
        best_t[m] = cum[i] + u[m] * np.sqrt(L2)
    return best_d, best_t


def build(job_dir: Path, params: dict | None = None, style: str = DEFAULT_STYLE) -> dict:
    p = dict(DEFAULTS, **STYLES.get(style, {}), **(params or {}))
    meta = json.loads((job_dir / 'job.json').read_text(encoding='utf-8'))
    data = np.load(job_dir / 'job.npz')
    segs = meta['segments']
    S = {name: i for i, name in enumerate(segs)}
    body = data['frames'][0].astype(np.float64)
    tris = data['tris'].astype(np.int64)
    labels = data['labels']
    bones = {k: np.array(v, dtype=np.float64) for k, v in meta['restBones'].items()}

    # ---- local frame ------------------------------------------------------------------------------
    fwd = np.array(meta['forward'], dtype=np.float64)
    fwd /= np.linalg.norm(fwd)
    lat = np.array([fwd[2], 0.0, -fwd[0]])
    origin = np.array([bones['pelvis'][0], 0.0, bones['pelvis'][2]])
    R = np.stack([lat, [0.0, 1.0, 0.0], fwd])  # rows: local axes in world

    def to_local(X):
        return (np.asarray(X) - origin) @ R.T

    def to_world(X):
        return np.asarray(X) @ R + origin

    B = {k: to_local(v) for k, v in bones.items()}
    Vb = to_local(body)
    scale = float(meta.get('scale') or 1.0)

    # ---- landmarks --------------------------------------------------------------------------------
    knee_y = 0.5 * (B['calf_l'][1] + B['calf_r'][1])
    ankle_y = 0.5 * (B['foot_l'][1] + B['foot_r'][1])
    pelvis_y = B['pelvis'][1]
    neck_y = B['neck_01'][1]
    head_y = B['head'][1]
    shoulder_y = 0.5 * (B['upperarm_l'][1] + B['upperarm_r'][1])
    y_hem = knee_y - p['hem_below_knee'] * (knee_y - ankle_y)
    y_neckbase = neck_y
    y_fold = y_neckbase + p['collar_stand'] * scale
    y_collar = y_fold + p['collar_fall'] * scale     # top of the (unfolded) collar band
    y_armpit = shoulder_y - 0.085 * scale
    y_belt = pelvis_y + p['belt_above_pelvis'] * scale
    y_break = y_neckbase - p['break_below_neck'] * scale
    y_hip = pelvis_y - 0.06 * scale
    y_vent = pelvis_y - p['vent_below_pelvis'] * scale

    # ---- surface samples --------------------------------------------------------------------------
    P, src = _tri_samples(Vb, tris, 0.004)
    lab = np.where(src >= 0, labels[tris[np.maximum(src, 0), 0]], labels[np.maximum(-1 - src, 0)])

    # ---- voxel grid -------------------------------------------------------------------------------
    pad = 0.05
    lo = np.array([Vb[:, 0].min() - pad, y_hem - 0.03, Vb[:, 2].min() - 0.12])
    hi = np.array([Vb[:, 0].max() + pad, y_collar + 0.07, Vb[:, 2].max() + 0.12])
    shape = np.ceil((hi - lo) / VOX).astype(int) + 1
    xs = lo[0] + np.arange(shape[0]) * VOX
    ys = lo[1] + np.arange(shape[1]) * VOX
    zs = lo[2] + np.arange(shape[2]) * VOX

    # ---- torso: hull stack with drape ---------------------------------------------------------------
    torso_ids = [S['torso'], S['neck'], S['thigh_l'], S['thigh_r'], S['calf_l'], S['calf_r']]
    m_t = np.isin(lab, torso_ids)
    # the deltoids belong to the shoulder line of the body piece (above the armpit, near the shoulder joint)
    delt = np.zeros(len(P), dtype=bool)
    for sd in ('l', 'r'):
        sj = B[f'upperarm_{sd}']
        delt |= (lab == S[f'upperarm_{sd}']) & (P[:, 1] > y_armpit) & (np.linalg.norm(P - sj, axis=1) < 0.09 * scale)
    m_t |= delt
    m_t &= ~((lab == S['neck']) & (P[:, 1] > y_collar + 0.07))
    m_t &= ~((lab != S['neck']) & (P[:, 1] > y_neckbase + 0.01 * scale))  # collar band: neck only
    # collar band: a clean tube with the cross-section of the neck base, leaning in a little. Built from the
    # neck base only: higher up the front of the neck belongs to the head (jaw, chin).
    m_ring = (lab == S['neck']) & (P[:, 1] > y_neckbase + 0.005 * scale) & (P[:, 1] < y_neckbase + 0.03 * scale)
    ring = _hull_poly(P[m_ring][:, [0, 2]]) if m_ring.sum() >= 3 else None
    y_tube = y_neckbase + 0.02 * scale
    if ring is not None:
        m_t &= ~((lab == S['neck']) & (P[:, 1] > y_tube))
    Pt = P[m_t]
    Dt = delt[m_t]
    order = np.argsort(Pt[:, 1])
    Pt, Dt = Pt[order], Dt[order]
    occ = np.zeros(shape, dtype=np.float32)
    prev = None
    for j in range(shape[1] - 1, -1, -1):
        y = ys[j]
        i0, i1 = np.searchsorted(Pt[:, 1], [y - VOX, y + VOX])
        pts = Pt[i0:i1][:, [0, 2]]
        if ring is not None and y > y_tube:
            if y > y_collar + 0.07:
                continue
            pts = _grow(ring, -0.10 * (y - y_tube))
        if y < y_armpit and prev is not None:
            carry = prev
            if y < y_hip:
                carry = _grow(prev, p['flare_per_m'] * VOX * scale)
            pts = np.vstack([pts, carry]) if len(pts) else carry
        poly = _hull_poly(pts)
        if poly is None:
            continue
        # what drapes down from the armpit is the chest/back only: the deltoids end at the armhole,
        # otherwise the body piece keeps the full shoulder width down to the waist (batwing)
        core = Pt[i0:i1][~Dt[i0:i1]][:, [0, 2]] if y >= y_armpit else None
        prev = _hull_poly(core) if core is not None and len(core) >= 3 else poly
        if prev is None:
            prev = poly
        if y >= y_armpit:
            ease = p['ease_shoulder'] if y < y_neckbase - 0.01 * scale else p['ease_collar']
            # chest ease fades in over the 8 cm below the shoulder line
            ease = np.interp(y, [y_armpit, shoulder_y + 0.01], [p['ease_chest'], ease])
        else:
            ease = p['ease_chest']
        poly = _grow(poly, ease * scale)
        rr = (poly[:, 0] - lo[0]) / VOX
        cc = (poly[:, 1] - lo[2]) / VOX
        ri, ci = fill_polygon(rr, cc, shape=(shape[0], shape[2]))
        occ[ri, j, ci] = 1.0

    # ---- sleeves (and keep-out around the arms) -------------------------------------------------------
    X, Y, Z = np.meshgrid(xs, ys, zs, indexing='ij')
    sleeve = np.zeros(shape, dtype=bool)
    keepout = np.zeros(shape, dtype=bool)
    sleeve_info = {}
    for s in ('l', 'r'):
        Sj, Ej, Wj = B[f'upperarm_{s}'], B[f'lowerarm_{s}'], B[f'hand_{s}']
        d_fore = (Wj - Ej) / np.linalg.norm(Wj - Ej)
        cuffP = Wj + d_fore * p['sleeve_past_wrist'] * scale
        endP = cuffP + d_fore * 0.03
        # start the sleeve a little inside the shoulder point so cap and body overlap (no tunnel at the seam)
        to_neck = np.array([B['neck_01'][0] - Sj[0], 0.0, B['neck_01'][2] - Sj[2]])
        S_in = Sj + to_neck / max(np.linalg.norm(to_neck), 1e-6) * 0.035 * scale
        chain = np.stack([S_in, Sj, Ej, endP])
        seg_len = np.linalg.norm(np.diff(chain, axis=0), axis=1)
        cum = np.concatenate([[0], np.cumsum(seg_len)])
        L_wrist = cum[2] + np.linalg.norm(Wj - Ej)

        arm_m = np.isin(lab, [S[f'upperarm_{s}'], S[f'forearm_{s}']])
        d, t = _dist_to_polyline(P[arm_m], chain, cum)
        bins = np.arange(0, cum[-1] + 0.02, 0.02)
        rad = np.zeros(len(bins))
        for k, b0 in enumerate(bins):
            m = (t >= b0 - 0.02) & (t < b0 + 0.04)
            # the cap must cover the whole deltoid: take (nearly) the max there, a high percentile further down
            rad[k] = np.percentile(d[m], 92) if m.sum() > 8 else np.nan
        good = ~np.isnan(rad)
        rad = np.interp(bins, bins[good], rad[good])
        rad = np.clip(rad, 0.035 * scale, 0.075 * scale)
        rad = ndimage.uniform_filter1d(ndimage.maximum_filter1d(rad, 3), 3)
        ease = np.interp(bins, [0, cum[1] + 0.10, cum[2], L_wrist],
                         [p['sleeve_cap_ease'], p['sleeve_ease'], p['sleeve_ease'], p['cuff_ease']]) * scale
        r_prof = rad + ease
        # the sleeve narrows only a little toward the cuff (measured from the upper arm, not the cap)
        r_ref = float(np.interp(0.5 * (cum[1] + cum[2]), bins, r_prof))
        r_prof = np.maximum(r_prof, np.interp(bins, [cum[1], L_wrist], [r_ref, r_ref * p['cuff_taper']]))

        bb_lo = chain.min(axis=0) - 0.12
        bb_hi = chain.max(axis=0) + 0.12
        sel = (X >= bb_lo[0]) & (X <= bb_hi[0]) & (Y >= bb_lo[1]) & (Y <= bb_hi[1]) & (Z >= bb_lo[2]) & (Z <= bb_hi[2])
        Q = np.stack([X[sel], Y[sel], Z[sel]], axis=1)
        dq, tq = _dist_to_polyline(Q, chain, cum)
        rq = np.interp(tq, bins, r_prof)
        sleeve[sel] |= dq < rq
        # carve the body away from the arm below the armpit only
        ko = (dq < rq + p['arm_gap'] * scale) & (tq > cum[1] + 0.075 * scale)
        keepout[sel] |= ko
        sleeve_info[s] = {
            'chain': to_world(chain).tolist(),
            'radius_t': bins.tolist(),
            'radius': r_prof.tolist(),
            'wrist_t': float(L_wrist),
            'shoulder_t': float(cum[1]),
            'cuff_point': to_world(cuffP).tolist(),
            'cuff_dir': (d_fore @ R).tolist(),
            'cuff_radius': float(np.interp(L_wrist, bins, r_prof) + 0.03),
        }

    # neck points (where the lapel roll line starts): side of the neck at its base, front half
    m_nb = (lab == S['neck']) & (np.abs(P[:, 1] - (y_neckbase + 0.01 * scale)) < 0.006)
    nb = P[m_nb]
    neck_c = np.array([0.0, y_neckbase, np.median(nb[:, 2]) if len(nb) else B['neck_01'][2]])
    neck_half = np.percentile(np.abs(nb[:, 0]), 85) if len(nb) else 0.06

    # raglan shoulder line: nothing of the sleeve tube may rise above the body's own shoulder line + ease,
    # and that line only falls from the neck outward (no hump over the shoulder point)
    m_sh = np.isin(lab, [S['torso'], S['upperarm_l'], S['upperarm_r']]) & (P[:, 1] > y_armpit)
    xb = np.arange(lo[0], hi[0] + VOX, VOX)
    top = np.full(len(xb), -np.inf)
    ix = np.clip(np.round((P[m_sh, 0] - lo[0]) / VOX).astype(int), 0, len(xb) - 1)
    np.maximum.at(top, ix, P[m_sh, 1])
    ok = np.isfinite(top)
    top = np.interp(xb, xb[ok], top[ok])                     # extend past the last shoulder sample
    top = ndimage.maximum_filter1d(top, 5)
    c0 = int(np.argmin(np.abs(xb)))
    top[c0:] = np.minimum.accumulate(top[c0:])
    top[:c0 + 1] = np.minimum.accumulate(top[:c0 + 1][::-1])[::-1]
    top = ndimage.uniform_filter1d(top, 7) + (p['ease_shoulder'] + 0.004) * scale
    sleeve &= (Y <= np.interp(X, xb, top)) | (Y < y_armpit)

    torso_solid = (occ > 0.5) & ~keepout
    solid = torso_solid | sleeve
    # pad so the surface closes at the grid border (hem / collar run into it), then blur a little
    vol = ndimage.gaussian_filter(np.pad(solid, 3).astype(np.float32), 1.1)
    verts, faces, _n, _v = measure.marching_cubes(vol, level=0.5, spacing=(VOX, VOX, VOX),
                                                  gradient_direction='ascent')
    verts = verts - 3 * VOX + lo
    Vw = to_world(verts)

    cuts = {
        'vox': VOX,
        'origin': origin.tolist(),
        'lat': lat.tolist(),
        'fwd': fwd.tolist(),
        'y_hem': float(y_hem),
        'y_collar': float(y_collar),
        'neck_axis': to_world(B['neck_01']).tolist(),
        'collar_radius': 0.16 * scale,
        'lapel_width': p['lapel_width'] * scale,
        'collar_front_rise': p['collar_front_rise'] * scale,
        'y_neckbase': float(y_neckbase),
        'y_fold': float(y_fold),
        'fold_front_drop': p['fold_front_drop'] * scale,
        'y_belt': float(y_belt),
        'y_break': float(y_break),
        'y_notch': float(y_neckbase - p['notch_below_neck'] * scale),
        'overlap': p['overlap'] * scale,
        'neck_center': to_world(neck_c).tolist(),
        'neck_point_x': float(neck_half + p['ease_collar'] * scale),
        'buttons_y': [float(y_break - 0.01 * scale), float(0.5 * (y_break + y_belt)), float(y_belt + 0.045 * scale)],
        'button_x': 0.62 * p['overlap'] * scale,
        'style': style,
        'belt': bool(p['belt']),
        'collar_gap': p['collar_gap'] * scale,
        'buttons': _buttons(p, scale, y_break, y_belt, y_hip),
        'y_vent': float(y_vent),
        'y_armpit': float(y_armpit),
        'sleeves': sleeve_info,
        'stats': {
            'grid': shape.tolist(),
            'mc_verts': int(len(Vw)),
            'hem_height': float(y_hem),
        },
    }
    np.savez(job_dir / 'coat.npz', verts=Vw.astype(np.float32), faces=faces.astype(np.int32))
    (job_dir / 'coat_cuts.json').write_text(json.dumps(cuts, indent=1), encoding='utf-8')
    return cuts


def _buttons(p, scale, y_break, y_belt, y_hip):
    """Button positions as (x along `lat`, y) pairs."""
    if p['buttons'] == 'single':
        ys = np.linspace(y_break - 0.012 * scale, y_hip + 0.02 * scale, 5)
        return [[0.0, float(y)] for y in ys]
    bx = 0.62 * p['overlap'] * scale
    rows = [y_break - 0.01 * scale, 0.5 * (y_break + y_belt), y_belt + 0.045 * scale]
    return [[float(sx * bx), float(y)] for y in rows for sx in (-1, 1)]


def build_job(job_dir: Path) -> dict:
    meta = json.loads((Path(job_dir) / 'job.json').read_text(encoding='utf-8'))
    garment = meta.get('garment', 'trench_coat')
    if garment != 'trench_coat':
        raise ValueError(f'unknown garment {garment}')
    style = os.environ.get('POSER_COAT_STYLE') or meta.get('style') or DEFAULT_STYLE
    if style not in STYLES:
        raise ValueError(f'unknown coat style {style}')
    return build(Path(job_dir), meta.get('garmentParams'), style)


if __name__ == '__main__':
    import time
    t0 = time.time()
    c = build_job(Path(sys.argv[1]))
    print(json.dumps(c['stats']), f'{time.time() - t0:.1f}s')
