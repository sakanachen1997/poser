"""Verify binary GLB structure, skin weights, ground alignment, and bone rest axes."""
import json
import math
import struct
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent.parent / "assets" / "models"


def audit_glb(path: Path):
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
    pos = struct.unpack_from(f"<{pos_count*3}f", data, bin_off + bvs[0]["byteOffset"])
    norms = struct.unpack_from(f"<{pos_count*3}f", data, bin_off + bvs[1]["byteOffset"])
    weights = struct.unpack_from(f"<{pos_count*4}f", data, bin_off + bvs[5]["byteOffset"])
    ibms = struct.unpack_from(f"<{53*16}f", data, bin_off + bvs[7]["byteOffset"])

    ys = pos[1::3]
    min_y, max_y = min(ys), max(ys)
    assert abs(min_y) < 1e-3, f"{path.name} soles not grounded: min_y={min_y}"
    assert not any(math.isnan(v) or math.isinf(v) for v in pos), "NaN/Inf in positions"
    assert not any(math.isnan(v) or math.isinf(v) for v in norms), "NaN/Inf in normals"

    max_w_err = max(abs(sum(weights[i*4:(i+1)*4]) - 1.0) for i in range(pos_count))
    assert max_w_err < 1e-4, f"Skin weight normalization error: {max_w_err}"

    print(f"OK {path.name}: verts={pos_count}, min_y={min_y:.5f}, max_y={max_y:.4f}, max_weight_err={max_w_err:.2e}")
    return gltf, ibms


def main():
    gltf_m, ibms_m = audit_glb(MODELS_DIR / "male.glb")
    audit_glb(MODELS_DIR / "female.glb")

    watch = {
        "pelvis", "spine_01", "spine_03", "neck_01", "head",
        "clavicle_l", "upperarm_l", "lowerarm_l", "hand_l",
        "index_01_l", "thumb_01_l", "thigh_l", "calf_l", "foot_l", "ball_l",
    }
    print("--- Male rest bone axes (world) ---")
    for i, n in enumerate(gltf_m["nodes"][:53]):
        if n["name"] in watch:
            m = ibms_m[i*16:(i+1)*16]
            x = (round(m[0], 2), round(m[4], 2), round(m[8], 2))
            y = (round(m[1], 2), round(m[5], 2), round(m[9], 2))
            z = (round(m[2], 2), round(m[6], 2), round(m[10], 2))
            print(f"{n['name']:12s} X={x} Y={y} Z={z}")


if __name__ == "__main__":
    main()
