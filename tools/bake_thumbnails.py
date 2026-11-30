"""Bake PoseStudio WebGL 3D thumbnail sprite atlases (poses, hands, props) via headless Edge."""
import base64
import json
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
OUT_DIR = Path(tempfile.gettempdir()) / "posestudio_thumbs_out"
EDGE_EXE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
PORT = 8093


def wait_for_server(base_url: str, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(base_url, timeout=1.5) as r:
                if r.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Server did not respond on {base_url}")


def decode_data_url(data_url: str) -> bytes:
    header, b64 = data_url.split(",", 1)
    assert "image/webp" in header, f"Expected WebP data URL, got {header}"
    return base64.b64decode(b64)


def main() -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    profile_dir = Path(tempfile.gettempdir()) / "posestudio_verify" / "edge_thumb_profile"
    profile_dir.mkdir(parents=True, exist_ok=True)
    base_url = f"http://127.0.0.1:{PORT}/"

    srv = subprocess.Popen(
        ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", str(ROOT_DIR / "server.ps1"), "-Port", str(PORT)],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )
    try:
        wait_for_server(base_url)
        cmd = [
            str(EDGE_EXE),
            "--headless=new",
            "--disable-gpu-sandbox",
            "--enable-webgl",
            "--ignore-gpu-blocklist",
            "--use-gl=angle",
            "--use-angle=swiftshader",
            f"--user-data-dir={profile_dir}",
            "--no-first-run",
            "--disable-extensions",
            "--window-size=400,400",
            "--virtual-time-budget=35000",
            "--dump-dom",
            f"{base_url}?bake_thumbs=1",
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90)
        m = re.search(r'<script id="baked-thumbs-json" type="application/json">(.*?)</script>', res.stdout, re.S)
        if not m:
            print("Edge stdout tail:", res.stdout[-1000:])
            print("Edge stderr tail:", res.stderr[-1000:])
            raise RuntimeError("Missing #baked-thumbs-json in headless Edge DOM")
        payload = json.loads(m.group(1))
        (OUT_DIR / "atlas_meta.json").write_text(json.dumps(payload["meta"], indent=2), encoding="utf-8")
        (OUT_DIR / "poses_atlas.webp").write_bytes(decode_data_url(payload["posesDataUrl"]))
        (OUT_DIR / "hands_atlas.webp").write_bytes(decode_data_url(payload["handsDataUrl"]))
        (OUT_DIR / "props_atlas.webp").write_bytes(decode_data_url(payload["propsDataUrl"]))
        for name in ("atlas_meta.json", "poses_atlas.webp", "hands_atlas.webp", "props_atlas.webp"):
            p = OUT_DIR / name
            print(f"Baked {name}: {p.stat().st_size} bytes")
        return 0
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=4)
        except subprocess.TimeoutExpired:
            srv.kill()


if __name__ == "__main__":
    sys.exit(main())
