"""Download CC0 prop / furniture models from Poly Haven (https://polyhaven.com, all assets CC0 1.0).

Only the glTF scene (.gltf + .bin geometry) is fetched: the app renders props with its own sketch materials,
so textures are skipped. Files go to tools/.cache/polyhaven/<asset_id>/ and are verified by md5.
The asset list lives in tools/polyhaven_props.json (shared with build_polyhaven_props.py).

Usage:  python tools/fetch_polyhaven_props.py            (all assets in the spec)
        python tools/fetch_polyhaven_props.py Sofa_01     (only the listed asset ids)
"""
import hashlib
import json
import sys
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
SPEC_PATH = ROOT_DIR / "tools" / "polyhaven_props.json"
CACHE_DIR = ROOT_DIR / "tools" / ".cache" / "polyhaven"
API = "https://api.polyhaven.com"
HEADERS = {"User-Agent": "PoseStudio-asset-fetcher/1.0"}


def http_get(url: str) -> bytes:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=60) as r:
        return r.read()


def fetch_asset(asset_id: str) -> Path:
    out = CACHE_DIR / asset_id
    out.mkdir(parents=True, exist_ok=True)
    files = json.loads(http_get(f"{API}/files/{asset_id}"))
    entry = files["gltf"]["1k"]["gltf"]
    wanted = [(Path(entry["url"]).name, entry)]
    for rel, inc in entry.get("include", {}).items():
        if rel.lower().endswith(".bin"):
            wanted.append((rel, inc))
    for rel, meta in wanted:
        dst = out / rel
        if dst.exists() and hashlib.md5(dst.read_bytes()).hexdigest() == meta["md5"]:
            continue
        data = http_get(meta["url"])
        if hashlib.md5(data).hexdigest() != meta["md5"]:
            raise RuntimeError(f"md5 mismatch for {asset_id}/{rel}")
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_bytes(data)
    info = json.loads(http_get(f"{API}/info/{asset_id}"))
    (out / "info.json").write_text(json.dumps({
        "id": asset_id,
        "name": info.get("name"),
        "authors": list(info.get("authors", {}).keys()),
        "license": "CC0 1.0 Universal (Poly Haven)",
        "url": f"https://polyhaven.com/a/{asset_id}",
        "gltf": Path(entry["url"]).name,
    }, indent=2), encoding="utf-8")
    return out


def main() -> int:
    spec = json.loads(SPEC_PATH.read_text(encoding="utf-8"))
    ids = sorted({p["source"] for p in spec["props"].values()})
    if len(sys.argv) > 1:
        ids = [i for i in ids if i in sys.argv[1:]]
    for asset_id in ids:
        try:
            out = fetch_asset(asset_id)
            size = sum(f.stat().st_size for f in out.rglob("*") if f.is_file())
            print(f"OK   {asset_id:32s} {size / 1e6:6.2f} MB")
        except Exception as err:  # keep going; the build step reports what is missing
            print(f"FAIL {asset_id:32s} {err}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
