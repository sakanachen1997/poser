"""Download MPFB2 CC0 base mesh, rig, weights, and lean muscle/facial macro targets into tools/.cache/."""
import urllib.request
from pathlib import Path

RAW_BASE = "https://raw.githubusercontent.com/makehumancommunity/mpfb2/master/"
CACHE_DIR = Path(__file__).resolve().parent / ".cache"

FILES = [
    "src/mpfb/data/3dobjs/base.obj",
    "src/mpfb/data/mesh_metadata/hm08_config.json",
    "src/mpfb/data/rigs/standard/rig.game_engine.json",
    "src/mpfb/data/rigs/standard/weights.game_engine.json",
    "src/mpfb/data/targets/macrodetails/universal-male-young-averagemuscle-averageweight.target.gz",
    "src/mpfb/data/targets/macrodetails/universal-male-young-maxmuscle-averageweight.target.gz",
    "src/mpfb/data/targets/macrodetails/universal-male-young-maxmuscle-minweight.target.gz",
    "src/mpfb/data/targets/macrodetails/universal-female-young-averagemuscle-averageweight.target.gz",
    "src/mpfb/data/targets/macrodetails/universal-female-young-averagemuscle-minweight.target.gz",
    "src/mpfb/data/targets/macrodetails/universal-female-young-maxmuscle-minweight.target.gz",
    "src/mpfb/data/targets/macrodetails/caucasian-male-young.target.gz",
    "src/mpfb/data/targets/macrodetails/asian-male-young.target.gz",
    "src/mpfb/data/targets/macrodetails/caucasian-female-young.target.gz",
    "src/mpfb/data/targets/macrodetails/asian-female-young.target.gz",
    "src/mpfb/data/targets/breast/female-young-averagemuscle-averageweight-averagecup-maxfirmness.target.gz",
    "src/mpfb/data/targets/breast/female-young-averagemuscle-averageweight-maxcup-averagefirmness.target.gz",
    "src/mpfb/data/targets/macrodetails/proportions/female-young-averagemuscle-averageweight-idealproportions.target.gz",
    "src/mpfb/data/targets/macrodetails/proportions/male-young-averagemuscle-averageweight-idealproportions.target.gz",
    "src/mpfb/data/targets/macrodetails/height/female-young-averagemuscle-averageweight-minheight.target.gz",
    "src/mpfb/data/targets/macrodetails/height/female-young-averagemuscle-averageweight-maxheight.target.gz",
    "src/mpfb/data/targets/macrodetails/height/male-young-averagemuscle-averageweight-maxheight.target.gz",
    "src/mpfb/data/targets/torso/torso-muscle-pectoral-incr.target.gz",
    "src/mpfb/data/targets/torso/torso-muscle-dorsi-incr.target.gz",
    "src/mpfb/data/targets/torso/torso-vshape-incr.target.gz",
    "src/mpfb/data/targets/stomach/stomach-tone-incr.target.gz",
    "src/mpfb/data/targets/pelvis/pelvis-tone-incr.target.gz",
    "src/mpfb/data/targets/buttocks/buttocks-volume-incr.target.gz",
    "src/mpfb/data/targets/hip/hip-waist-down.target.gz",
    "src/mpfb/data/targets/arms/l-upperarm-muscle-incr.target.gz",
    "src/mpfb/data/targets/arms/r-upperarm-muscle-incr.target.gz",
    "src/mpfb/data/targets/arms/l-upperarm-shoulder-muscle-incr.target.gz",
    "src/mpfb/data/targets/arms/r-upperarm-shoulder-muscle-incr.target.gz",
    "src/mpfb/data/targets/arms/l-lowerarm-muscle-incr.target.gz",
    "src/mpfb/data/targets/arms/r-lowerarm-muscle-incr.target.gz",
    "src/mpfb/data/targets/legs/l-upperleg-muscle-incr.target.gz",
    "src/mpfb/data/targets/legs/r-upperleg-muscle-incr.target.gz",
    "src/mpfb/data/targets/legs/l-lowerleg-muscle-incr.target.gz",
    "src/mpfb/data/targets/legs/r-lowerleg-muscle-incr.target.gz",
    "src/mpfb/data/targets/head/head-fat-decr.target.gz",
    "src/mpfb/data/targets/chin/chin-bones-incr.target.gz",
    "src/mpfb/data/targets/chin/chin-prominent-incr.target.gz",
    # v10.16 child models (tools/build_child_mannequins.py): age basis shapes, CC0
    "src/mpfb/data/targets/macrodetails/caucasian-male-baby.target.gz",
    "src/mpfb/data/targets/macrodetails/caucasian-male-child.target.gz",
    "src/mpfb/data/targets/macrodetails/asian-male-baby.target.gz",
    "src/mpfb/data/targets/macrodetails/asian-male-child.target.gz",
    "src/mpfb/data/targets/macrodetails/caucasian-female-baby.target.gz",
    "src/mpfb/data/targets/macrodetails/caucasian-female-child.target.gz",
    "src/mpfb/data/targets/macrodetails/asian-female-baby.target.gz",
    "src/mpfb/data/targets/macrodetails/asian-female-child.target.gz",
]


def download_file(rel_path: str) -> None:
    dest = CACHE_DIR / Path(rel_path).name
    if dest.exists() and dest.stat().st_size > 0:
        print(f"Cached: {dest.name}")
        return
    url = RAW_BASE + rel_path
    print(f"Fetching {url} -> {dest.name}")
    req = urllib.request.Request(url, headers={"User-Agent": "PoseStudio-Fetcher/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            dest.write_bytes(resp.read())
    except Exception as exc:
        print(f"WARN: failed {rel_path}: {exc}")


def main() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    for rel in FILES:
        download_file(rel)


if __name__ == "__main__":
    main()
