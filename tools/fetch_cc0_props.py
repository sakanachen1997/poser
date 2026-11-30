"""Fetch matching CC0 1.0 .glb props/furniture from github.com/shorepine/kenney."""
import json
import sys
import tempfile
import urllib.parse
import urllib.request
from pathlib import Path

RAW_DIR = Path(tempfile.gettempdir()) / "posestudio_cc0_raw"
TREE_URL = "https://api.github.com/repos/shorepine/kenney/git/trees/main?recursive=1"
RAW_BASE = "https://raw.githubusercontent.com/shorepine/kenney/main/"

HEADERS = {
    "User-Agent": "PoseStudio-CC0-Fetcher/1.0",
    "Accept": "application/vnd.github+json",
}


def http_get(url: str) -> bytes:
    req = urllib.request.Request(url, headers=HEADERS)
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read()


def pick_best(paths: list[str], rules: list[tuple[list[str], list[str]]]) -> str | None:
    """Find first .glb path matching all `must` substrings and none of `deny` substrings."""
    for must, deny in rules:
        for p in paths:
            pl = p.lower()
            if not pl.endswith(".glb"):
                continue
            if all(m in pl for m in must) and not any(d in pl for d in deny):
                return p
    return None


def main() -> int:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    print(f"Querying {TREE_URL} ...")
    tree = json.loads(http_get(TREE_URL).decode("utf-8"))
    all_glb = sorted(item["path"] for item in tree.get("tree", []) if item.get("path", "").lower().endswith(".glb"))
    print(f"Indexed {len(all_glb)} .glb files in shorepine/kenney")

    furn_glbs = [p for p in all_glb if "furniture" in p.lower()]
    print(f"Furniture Kit .glb count: {len(furn_glbs)}")

    targets = {
        "wooden_chair": [
            (["furniture", "/chair.glb"], []),
            (["furniture", "chair"], ["desk", "cushion", "rounded", "modern", "armchair"]),
        ],
        "office_chair": [
            (["furniture", "chairdesk"], []),
            (["furniture", "chairmodern"], []),
            (["furniture", "stool"], []),
        ],
        "lounge_sofa": [
            (["furniture", "loungesofa.glb"], ["corner", "ottoman"]),
            (["furniture", "sofa"], ["corner"]),
            (["furniture", "loungechair.glb"], []),
        ],
        "wooden_table": [
            (["furniture", "/desk.glb"], ["corner"]),
            (["furniture", "/table.glb"], ["coffee", "cloth"]),
            (["furniture", "tablecoffee.glb"], []),
        ],
        "single_bed": [
            (["furniture", "bedsingle.glb"], []),
            (["furniture", "bedbunk.glb"], []),
            (["furniture", "bed"], ["double"]),
        ],
        "bookshelf": [
            (["furniture", "bookcaseopen.glb"], ["low"]),
            (["furniture", "bookcaseclosed.glb"], ["low"]),
            (["furniture", "bookcase"], []),
        ],
        "pistol_handgun": [
            (["blaster", "blaster-b.glb"], []),
            (["blaster", "blaster-a.glb"], []),
            (["blaster", "blaster"], ["bullet", "scope", "target", "crate"]),
            (["pirate", "pistol.glb"], []),
        ],
        "knight_shield": [
            (["shield.glb"], []),
            (["shield-"], []),
        ],
        "recurve_bow": [
            (["weapon", "bow.glb"], ["bowl", "crossbow", "arrow"]),
            (["/bow.glb"], ["bowl", "crossbow"]),
        ],
        "longsword": [
            (["/sword.glb"], ["scimitar"]),
            (["weapon", "sword"], []),
        ],
        "coffee_mug": [
            (["/mug.glb"], []),
            (["cup.glb"], []),
        ],
    }

    manifest = {}
    for key, rules in targets.items():
        pool = furn_glbs if key in {"wooden_chair", "office_chair", "lounge_sofa", "wooden_table", "single_bed", "bookshelf"} else all_glb
        match = pick_best(pool, rules)
        if not match:
            print(f"MISS {key}: no matching CC0 .glb found")
            continue
        encoded = "/".join(urllib.parse.quote(seg) for seg in match.split("/"))
        url = RAW_BASE + encoded
        out_path = RAW_DIR / f"{key}.glb"
        data = http_get(url)
        out_path.write_bytes(data)
        manifest[key] = {
            "source_repo": "https://github.com/shorepine/kenney",
            "license": "CC0 1.0 Universal (Kenney.nl)",
            "repo_path": match,
            "raw_url": url,
            "local_raw": str(out_path),
            "bytes": len(data),
        }
        print(f"OK   {key:16s} <- {match} ({len(data)} bytes)")

    (RAW_DIR / "raw_manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    missing_furn = [k for k in ("wooden_chair", "office_chair", "lounge_sofa", "wooden_table", "single_bed", "bookshelf") if k not in manifest]
    if missing_furn:
        raise RuntimeError(f"Missing required CC0 furniture models: {missing_furn}")
    print(f"Downloaded {len(manifest)} CC0 .glb models to {RAW_DIR}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
