"""Discover exact MakeHuman/MPFB2 and Grab3D URLs for realistic male/female models."""
import json
import urllib.request

def fetch_json(url: str):
    req = urllib.request.Request(url, headers={"User-Agent": "PoseStudio-Fetcher/1.0"})
    with urllib.request.urlopen(req, timeout=25) as r:
        return json.loads(r.read().decode("utf-8"))

def main():
    print("=== MPFB2 Tree ===")
    try:
        tree = fetch_json("https://api.github.com/repos/makehumancommunity/mpfb2/git/trees/master?recursive=1")
        for item in tree.get("tree", []):
            p = item["path"]
            if any(k in p for k in ["base.obj", "game_engine", "targets", "assetpacks", "hm08"]):
                print("MPFB2:", p)
    except Exception as e:
        print("MPFB2 tree err:", e)

    print("=== MakeHuman Tree ===")
    try:
        tree = fetch_json("https://api.github.com/repos/makehumancommunity/makehuman/git/trees/master?recursive=1")
        for item in tree.get("tree", []):
            p = item["path"]
            if "macrodetails" in p or "game_engine" in p or "base.obj" in p:
                print("MH:", p)
    except Exception as e:
        print("MH tree err:", e)

    print("=== Grab3D Models ===")
    try:
        models = fetch_json("https://grab3d.com/api/v1/models.json")
        items = models if isinstance(models, list) else models.get("models", [])
        for m in items:
            title = str(m.get("title") or m.get("name") or "")
            slug = str(m.get("slug") or "")
            cat = str(m.get("category") or "")
            if any(k in (title + slug + cat).lower() for k in ["man", "woman", "human", "character", "base", "mannequin"]):
                print("Grab3D:", slug, "|", title, "|", m.get("files"))
    except Exception as e:
        print("Grab3D err:", e)

if __name__ == "__main__":
    main()
