"""Fetch Three.js 0.160.0 ES modules and all transitive addons locally into vendor/three/."""
import os
import posixpath
import re
import urllib.request
from pathlib import Path

BASE_URL = "https://cdn.jsdelivr.net/npm/three@0.160.0/"
ROOT_DIR = Path(__file__).resolve().parent.parent
VENDOR_DIR = ROOT_DIR / "vendor" / "three"

ENTRY_FILES = [
    ("build/three.module.js", "three.module.js"),
    ("examples/jsm/controls/OrbitControls.js", "addons/controls/OrbitControls.js"),
    ("examples/jsm/controls/TransformControls.js", "addons/controls/TransformControls.js"),
    ("examples/jsm/loaders/GLTFLoader.js", "addons/loaders/GLTFLoader.js"),
    ("examples/jsm/utils/BufferGeometryUtils.js", "addons/utils/BufferGeometryUtils.js"),
    # Post-processing (ambient occlusion + output pass) for the sculpt-reading render pipeline
    ("examples/jsm/postprocessing/EffectComposer.js", "addons/postprocessing/EffectComposer.js"),
    ("examples/jsm/postprocessing/RenderPass.js", "addons/postprocessing/RenderPass.js"),
    ("examples/jsm/postprocessing/GTAOPass.js", "addons/postprocessing/GTAOPass.js"),
    ("examples/jsm/postprocessing/OutputPass.js", "addons/postprocessing/OutputPass.js"),
    ("examples/jsm/postprocessing/ShaderPass.js", "addons/postprocessing/ShaderPass.js"),
    ("examples/jsm/environments/RoomEnvironment.js", "addons/environments/RoomEnvironment.js"),
]

IMPORT_RE = re.compile(r"""(?:from|import)\s+['"](\.\.?/[^'"]+)['"]""")


def download_bytes(url: str) -> bytes:
    req = urllib.request.Request(
        url,
        headers={"User-Agent": "PoseStudio-Fetcher/1.0"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def main() -> None:
    VENDOR_DIR.mkdir(parents=True, exist_ok=True)
    queue = list(ENTRY_FILES)
    visited: set[str] = set()

    while queue:
        remote_rel, local_rel = queue.pop(0)
        remote_rel = posixpath.normpath(remote_rel)
        local_rel = posixpath.normpath(local_rel)
        if remote_rel in visited:
            continue
        visited.add(remote_rel)

        url = BASE_URL + remote_rel
        dest = VENDOR_DIR / local_rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        print(f"Downloading {url} -> {dest.relative_to(ROOT_DIR)}")
        data = download_bytes(url)
        text = data.decode("utf-8")
        dest.write_text(text, encoding="utf-8")

        remote_dir = posixpath.dirname(remote_rel)
        local_dir = posixpath.dirname(local_rel)
        for match in IMPORT_RE.finditer(text):
            rel_import = match.group(1)
            next_remote = posixpath.normpath(posixpath.join(remote_dir, rel_import))
            next_local = posixpath.normpath(posixpath.join(local_dir, rel_import))
            # Rewrite build/three.module.js reference if any addon imports it via relative path
            if next_remote.endswith("build/three.module.js"):
                next_local = "three.module.js"
            if next_remote not in visited:
                queue.append((next_remote, next_local))

    print(f"Successfully downloaded {len(visited)} Three.js module files.")


if __name__ == "__main__":
    main()
