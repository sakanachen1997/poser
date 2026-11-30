"""Normalize downloaded CC0 .glb props into single-mesh human-scale .glb files in assets/props/."""
import json
import math
import struct
import tempfile
from pathlib import Path
import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
RAW_DIR = Path(tempfile.gettempdir()) / "posestudio_cc0_raw"
OUT_DIR = Path(tempfile.gettempdir()) / "posestudio_props_norm"


def read_glb(path: Path) -> tuple[dict, bytes]:
    data = path.read_bytes()
    magic, version, _ = struct.unpack("<III", data[:12])
    assert magic == 0x46546C67 and version == 2, f"Invalid GLB: {path}"
    clen = struct.unpack("<I", data[12:16])[0]
    g = json.loads(data[20:20 + clen])
    bin_off = 20 + clen
    blen = struct.unpack("<I", data[bin_off:bin_off + 4])[0]
    return g, data[bin_off + 8:bin_off + 8 + blen]


def acc_arr(g: dict, buf: bytes, idx: int) -> np.ndarray:
    acc = g["accessors"][idx]
    bv = g["bufferViews"][acc["bufferView"]]
    off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride", 0)
    dt = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}[acc["componentType"]]
    cnt = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4}[acc["type"]]
    itemsize = np.dtype(dt).itemsize * cnt
    if stride and stride != itemsize:
        raw = np.frombuffer(buf[off:off + stride * acc["count"]], dtype=np.uint8).reshape(acc["count"], stride)[:, :itemsize]
        arr = raw.view(dt).reshape(acc["count"], cnt).copy()
    else:
        arr = np.frombuffer(buf[off:off + acc["count"] * itemsize], dtype=dt).reshape(-1, cnt).copy()
    return arr[:, 0] if cnt == 1 else arr


def node_matrix(n: dict) -> np.ndarray:
    if "matrix" in n:
        return np.array(n["matrix"], dtype=np.float64).reshape(4, 4).T
    t = np.array(n.get("translation", [0, 0, 0]), dtype=np.float64)
    q = np.array(n.get("rotation", [0, 0, 0, 1]), dtype=np.float64)
    s = np.array(n.get("scale", [1, 1, 1]), dtype=np.float64)
    x, y, z, w = q
    R = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0],
        [0, 0, 0, 1],
    ], dtype=np.float64)
    T = np.eye(4)
    T[:3, 3] = t
    return T @ R @ np.diag([s[0], s[1], s[2], 1.0])


def rot_matrix(rx_deg: float = 0, ry_deg: float = 0, rz_deg: float = 0) -> np.ndarray:
    rx, ry, rz = map(math.radians, (rx_deg, ry_deg, rz_deg))
    cx, sx = math.cos(rx), math.sin(rx)
    cy, sy = math.cos(ry), math.sin(ry)
    cz, sz = math.cos(rz), math.sin(rz)
    Rx = np.array([[1, 0, 0], [0, cx, -sx], [0, sx, cx]])
    Ry = np.array([[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]])
    Rz = np.array([[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]])
    return Rz @ Ry @ Rx


def extract_combined_mesh(path: Path) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    g, buf = read_glb(path)
    pos_parts, norm_parts, idx_parts = [], [], []
    v_offset = 0

    def walk(ni: int, parent_m: np.ndarray):
        nonlocal v_offset
        n = g["nodes"][ni]
        m = parent_m @ node_matrix(n)
        if "mesh" in n:
            lin = m[:3, :3]
            nmat = np.linalg.inv(lin).T if abs(np.linalg.det(lin)) > 1e-12 else lin
            for p in g["meshes"][n["mesh"]]["primitives"]:
                attrs = p["attributes"]
                v = acc_arr(g, buf, attrs["POSITION"]).astype(np.float64)
                vw = (np.hstack([v, np.ones((len(v), 1))]) @ m.T)[:, :3]
                if "NORMAL" in attrs:
                    nm = acc_arr(g, buf, attrs["NORMAL"]).astype(np.float64)
                    nw = nm @ nmat.T
                    nlen = np.linalg.norm(nw, axis=1, keepdims=True)
                    nw = np.divide(nw, np.maximum(nlen, 1e-8))
                else:
                    nw = np.tile(np.array([0.0, 1.0, 0.0]), (len(v), 1))
                if "indices" in p:
                    ix = acc_arr(g, buf, p["indices"]).astype(np.uint32)
                else:
                    ix = np.arange(len(v), dtype=np.uint32)
                pos_parts.append(vw)
                norm_parts.append(nw)
                idx_parts.append(ix + v_offset)
                v_offset += len(v)
        for c in n.get("children", []):
            walk(c, m)

    scene = g["scenes"][g.get("scene", 0)]
    for ni in scene.get("nodes", []):
        walk(ni, np.eye(4))
    return np.vstack(pos_parts), np.vstack(norm_parts), np.concatenate(idx_parts)


def write_single_mesh_glb(out_path: Path, pos: np.ndarray, norm: np.ndarray, indices: np.ndarray, name: str) -> None:
    pos_f32 = pos.astype(np.float32)
    norm_f32 = norm.astype(np.float32)
    use_u16 = int(pos_f32.shape[0]) < 65535
    idx_arr = indices.astype(np.uint16 if use_u16 else np.uint32)
    idx_ctype = 5123 if use_u16 else 5125

    pos_bytes = pos_f32.tobytes()
    norm_bytes = norm_f32.tobytes()
    idx_bytes = idx_arr.tobytes()
    pad = (-len(idx_bytes)) % 4
    bin_blob = pos_bytes + norm_bytes + idx_bytes + (b"\x00" * pad)

    mn = [float(x) for x in pos_f32.min(axis=0)]
    mx = [float(x) for x in pos_f32.max(axis=0)]

    gltf = {
        "asset": {"version": "2.0", "generator": "PoseStudio-CC0-Normalizer"},
        "scene": 0,
        "scenes": [{"nodes": [0]}],
        "nodes": [{"name": name, "mesh": 0}],
        "meshes": [{
            "name": name,
            "primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1}, "indices": 2, "mode": 4}],
        }],
        "buffers": [{"byteLength": len(bin_blob)}],
        "bufferViews": [
            {"buffer": 0, "byteOffset": 0, "byteLength": len(pos_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": len(pos_bytes), "byteLength": len(norm_bytes), "target": 34962},
            {"buffer": 0, "byteOffset": len(pos_bytes) + len(norm_bytes), "byteLength": len(idx_bytes), "target": 34963},
        ],
        "accessors": [
            {"bufferView": 0, "componentType": 5126, "count": int(len(pos_f32)), "type": "VEC3", "min": mn, "max": mx},
            {"bufferView": 1, "componentType": 5126, "count": int(len(norm_f32)), "type": "VEC3"},
            {"bufferView": 2, "componentType": idx_ctype, "count": int(len(idx_arr)), "type": "SCALAR"},
        ],
    }
    json_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    j_pad = (-len(json_bytes)) % 4
    json_bytes += b" " * j_pad

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    out = bytearray()
    out += struct.pack("<III", 0x46546C67, 2, total_len)
    out += struct.pack("<II", len(json_bytes), 0x4E4F534A) + json_bytes
    out += struct.pack("<II", len(bin_blob), 0x004E4942) + bin_blob
    out_path.write_bytes(bytes(out))


SPECS = {
    "wooden_chair": {"rot": (0, 0, 0), "dim_axis": 1, "target_m": 0.94, "anchor": "floor_center"},
    "office_chair": {"rot": (0, 0, 0), "dim_axis": 1, "target_m": 0.90, "anchor": "floor_center"},
    "lounge_sofa": {"rot": (0, 0, 0), "dim_axis": 0, "target_m": 1.62, "anchor": "floor_center"},
    "wooden_table": {"rot": (0, 0, 0), "dim_axis": 1, "target_m": 0.75, "anchor": "floor_center"},
    "single_bed": {"rot": (0, 0, 0), "dim_axis": 2, "target_m": 2.00, "anchor": "floor_center"},
    "bookshelf": {"rot": (0, 0, 0), "dim_axis": 1, "target_m": 1.72, "anchor": "floor_center"},
    "pistol_handgun": {"rot": (0, -90, 0), "dim_axis": 0, "target_m": 0.25, "anchor": "grip_pistol"},
    "knight_shield": {"rot": (90, 0, 0), "dim_axis": 1, "target_m": 0.58, "anchor": "center"},
    "recurve_bow": {"rot": (0, 90, 0), "dim_axis": 1, "target_m": 1.12, "anchor": "center"},
    "coffee_mug": {"rot": (0, 0, 0), "dim_axis": 1, "target_m": 0.105, "anchor": "center"},
}


def main() -> int:
    raw_manifest = json.loads((RAW_DIR / "raw_manifest.json").read_text(encoding="utf-8"))
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    out_manifest = {}

    for key, spec in SPECS.items():
        if key not in raw_manifest:
            raise RuntimeError(f"Missing raw asset {key} in {RAW_DIR}")
        raw_path = Path(raw_manifest[key]["local_raw"])
        pos, norm, idx = extract_combined_mesh(raw_path)

        R = rot_matrix(*spec["rot"])
        pos = pos @ R.T
        norm = norm @ R.T
        if np.linalg.det(R) < 0:
            idx = idx.reshape(-1, 3)[:, ::-1].reshape(-1)

        mn, mx = pos.min(axis=0), pos.max(axis=0)
        span = float(mx[spec["dim_axis"]] - mn[spec["dim_axis"]])
        scale = spec["target_m"] / max(span, 1e-5)
        pos *= scale

        mn, mx = pos.min(axis=0), pos.max(axis=0)
        sz = mx - mn
        if spec["anchor"] == "floor_center":
            pos[:, 0] -= (mn[0] + mx[0]) * 0.5
            pos[:, 1] -= mn[1]
            pos[:, 2] -= (mn[2] + mx[2]) * 0.5
        elif spec["anchor"] == "grip_pistol":
            # Place grip near origin so barrel extends forward along +X and slightly above wrist (+Y)
            pos[:, 0] -= mn[0] + 0.28 * sz[0]
            pos[:, 1] -= mn[1] + 0.34 * sz[1]
            pos[:, 2] -= (mn[2] + mx[2]) * 0.5
        else:
            pos -= (mn + mx) * 0.5

        out_glb = OUT_DIR / f"{key}.glb"
        write_single_mesh_glb(out_glb, pos, norm, idx, key)
        mn2, mx2 = pos.min(axis=0), pos.max(axis=0)
        out_manifest[key] = {
            "file": f"{key}.glb",
            "verts": int(len(pos)),
            "tris": int(len(idx) // 3),
            "sizeMeters": [round(float(v), 4) for v in (mx2 - mn2)],
            "sourceRepo": raw_manifest[key]["source_repo"],
            "sourcePath": raw_manifest[key]["repo_path"],
            "license": raw_manifest[key]["license"],
        }
        print(f"OK {key:15s}: verts={len(pos):4d} tris={len(idx)//3:4d} size={out_manifest[key]['sizeMeters']}")

    (OUT_DIR / "manifest.json").write_text(json.dumps(out_manifest, indent=2), encoding="utf-8")
    license_md = [
        "# PoseStudio Web CC0 3D Prop & Furniture Assets",
        "",
        "All `.glb` prop assets in this directory are normalized single-mesh binary glTF 2.0 exports derived from public-domain **CC0 1.0 Universal** models created by **Kenney (Kenney.nl)** via [shorepine/kenney](https://github.com/shorepine/kenney).",
        "",
        "| Asset Key | Normalized Size (m) | Source Path | License |",
        "| --- | --- | --- | --- |",
    ]
    for k, info in out_manifest.items():
        license_md.append(f"| `{k}` | `{info['sizeMeters']}` | `{info['sourcePath']}` | {info['license']} |")
    (OUT_DIR / "LICENSE_CC0.md").write_text("\n".join(license_md) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
