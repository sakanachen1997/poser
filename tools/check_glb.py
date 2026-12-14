"""Verify binary GLB structure for all 8 models (Blender Studio CC0 and legacy MakeHuman)."""
import json
import math
import struct
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent.parent / "assets" / "models"


def audit_glb(path: Path, expected_morphs: int = 0, min_verts: int = 40000):
    assert path.exists(), f"Missing GLB: {path}"
    data = path.read_bytes()
    magic, version, total_len = struct.unpack_from("<III", data, 0)
    assert magic == 0x46546C67 and version == 2 and total_len == len(data), f"Invalid GLB header: {path}"
    jlen, jtype = struct.unpack_from("<II", data, 12)
    assert jtype == 0x4E4F534A
    gltf = json.loads(data[20:20 + jlen].decode("utf-8"))
    blen, btype = struct.unpack_from("<II", data, 20 + jlen)
    assert btype == 0x004E4942
    bin_off = 20 + jlen + 8

    bvs = gltf["bufferViews"]
    accs = gltf["accessors"]
    pos_count = accs[0]["count"]
    bone_count = accs[7]["count"]
    assert pos_count >= min_verts, f"{path.name}: expected >= {min_verts} verts, got {pos_count}"
    assert bone_count == 59, f"{path.name}: expected 59 biomechanical bones, got {bone_count}"

    prim = gltf["meshes"][0]["primitives"][0]
    targets = prim.get("targets", [])
    assert len(targets) == expected_morphs, f"{path.name}: expected {expected_morphs} morph targets, got {len(targets)}"
    if expected_morphs > 0:
        for t in targets:
            assert "POSITION" in t and "NORMAL" in t
            for key in ("POSITION", "NORMAL"):
                acc = accs[t[key]]
                assert "sparse" in acc and acc["count"] == pos_count

    pos = struct.unpack_from(f"<{pos_count*3}f", data, bin_off + bvs[0]["byteOffset"])
    norms = struct.unpack_from(f"<{pos_count*3}f", data, bin_off + bvs[1]["byteOffset"])
    weights = struct.unpack_from(f"<{pos_count*4}f", data, bin_off + bvs[5]["byteOffset"])
    ibms = struct.unpack_from(f"<{bone_count*16}f", data, bin_off + bvs[7]["byteOffset"])

    ys = pos[1::3]
    min_y, max_y = min(ys), max(ys)
    assert abs(min_y) < 1e-3, f"{path.name} soles not grounded: min_y={min_y}"
    assert not any(math.isnan(v) or math.isinf(v) for v in pos), "NaN/Inf in positions"
    assert not any(math.isnan(v) or math.isinf(v) for v in norms), "NaN/Inf in normals"

    max_w_err = max(abs(sum(weights[i*4:(i+1)*4]) - 1.0) for i in range(pos_count))
    assert max_w_err < 1e-4, f"{path.name} skin weight normalization error: {max_w_err}"

    print(
        f"OK {path.name:20s}: verts={pos_count}, bones={bone_count}, morphs={len(targets)}, "
        f"min_y={min_y:.5f}, max_y={max_y:.4f}, max_weight_err={max_w_err:.2e}"
    )
    return gltf, ibms, bone_count


def main():
    audit_glb(MODELS_DIR / "studio_male.glb", expected_morphs=18)
    audit_glb(MODELS_DIR / "studio_female.glb", expected_morphs=18)
    for key in (
        "studio_male_tee_shorts",
        "studio_male_longsleeve_pants",
        "studio_male_suit",
        "studio_female_tee_shorts",
        "studio_female_longsleeve_pants",
        "studio_female_suit",
        "studio_female_uniform",
    ):
        audit_glb(MODELS_DIR / f"{key}.glb", expected_morphs=0, min_verts=12000)
    audit_glb(MODELS_DIR / "male.glb", expected_morphs=0)
    audit_glb(MODELS_DIR / "female.glb", expected_morphs=0)
    audit_glb(MODELS_DIR / "male_pro.glb", expected_morphs=16)
    audit_glb(MODELS_DIR / "female_pro.glb", expected_morphs=16)
    audit_glb(MODELS_DIR / "male_anat.glb", expected_morphs=18)
    audit_glb(MODELS_DIR / "female_anat.glb", expected_morphs=18)


if __name__ == "__main__":
    main()
