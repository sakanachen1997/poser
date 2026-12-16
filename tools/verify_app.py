"""End-to-end verification: GLB audit, PowerShell server HTTP check, and headless Edge WebGL + DOM self-test."""
import json
import os
import re
import subprocess
import sys
import tempfile
import time
import urllib.request
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
EDGE_EXE = Path(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")
SCRATCH_DIR = Path(tempfile.gettempdir()) / "posestudio_verify"
TEST_PORT = 8092


def wait_for_server(base_url: str, timeout: float = 10.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(base_url, timeout=1.5) as resp:
                if resp.status == 200:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Server did not respond on {base_url} within {timeout}s")


def check_http_assets(base_url: str) -> None:
    paths = [
        "/",
        "/PLAN.md",
        "/css/style.css",
        "/vendor/three/three.module.js",
        "/vendor/three/addons/controls/OrbitControls.js",
        "/vendor/three/addons/controls/TransformControls.js",
        "/vendor/three/addons/loaders/GLTFLoader.js",
        "/vendor/three/addons/utils/BufferGeometryUtils.js",
        "/js/main.js",
        "/js/scene.js",
        "/js/lighting.js",
        "/js/viewcube.js",
        "/js/mannequin.js",
        "/js/joints.js",
        "/js/props.js",
        "/js/presets.js",
        "/js/thumb_baker.js",
        "/js/history.js",
        "/js/ui.js",
        "/js/perspective_guides.js",
        "/js/projects.js",
        "/js/contact.js",
        "/js/photo_pose.js",
        "/js/photo_pose_ui.js",
        "/vendor/mediapipe/vision_bundle.mjs",
        "/vendor/mediapipe/wasm/vision_wasm_internal.js",
        "/vendor/mediapipe/wasm/vision_wasm_internal.wasm",
        "/vendor/mediapipe/pose_landmarker_full.task",
        "/assets/thumbs/atlas_meta.json",
        "/assets/thumbs/poses_atlas.webp",
        "/assets/thumbs/hands_atlas.webp",
        "/assets/thumbs/props_atlas.webp",
        "/assets/props/manifest.json",
        "/assets/models/studio_male.glb",
        "/assets/models/studio_female.glb",
        "/assets/models/studio_male_tee_shorts.glb",
        "/assets/models/studio_male_longsleeve_pants.glb",
        "/assets/models/studio_male_suit.glb",
        "/assets/models/studio_female_tee_shorts.glb",
        "/assets/models/studio_female_longsleeve_pants.glb",
        "/assets/models/studio_female_suit.glb",
        "/assets/models/studio_female_uniform.glb",
        "/assets/models/male.glb",
        "/assets/models/female.glb",
        "/assets/models/male_pro.glb",
        "/assets/models/female_pro.glb",
        "/assets/models/male_anat.glb",
        "/assets/models/female_anat.glb",
        "/assets/models/child_male.glb",
        "/assets/models/child_female.glb",
        "/assets/models/manifest.json",
    ]
    # every prop GLB listed in the props manifest (Kenney + Poly Haven CC0)
    props_manifest = json.loads((ROOT_DIR / "assets" / "props" / "manifest.json").read_text(encoding="utf-8"))
    paths += [f"/assets/props/{info['file']}" for info in props_manifest.values()]
    for p in paths:
        with urllib.request.urlopen(base_url + p.lstrip("/"), timeout=5) as r:
            assert r.status == 200, f"HTTP {r.status} for {p}"
            data = r.read()
            assert len(data) > 0, f"Empty response for {p}"
    print(f"OK HTTP check passed for all {len(paths)} assets on {base_url}")


def run_edge(args: list[str], timeout: int = 35) -> subprocess.CompletedProcess:
    profile_dir = SCRATCH_DIR / "edge_headless_profile"
    profile_dir.mkdir(parents=True, exist_ok=True)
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
        *args,
    ]
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=timeout)


def main() -> int:
    # 1. Run binary GLB audit
    import check_glb
    check_glb.main()
    assert (ROOT_DIR / "PLAN.md").exists() and (ROOT_DIR / "PLAN.md").stat().st_size > 1000

    SCRATCH_DIR.mkdir(parents=True, exist_ok=True)
    base_url = f"http://127.0.0.1:{TEST_PORT}/"

    # 2. Launch PowerShell static server (exact user-facing server.ps1)
    srv = subprocess.Popen(
        [
            "powershell",
            "-NoProfile",
            "-ExecutionPolicy",
            "Bypass",
            "-File",
            str(ROOT_DIR / "server.ps1"),
            "-Port",
            str(TEST_PORT),
        ],
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
    )

    try:
        wait_for_server(base_url)
        check_http_assets(base_url)

        if not EDGE_EXE.exists():
            print("WARN: msedge.exe not found; skipping headless WebGL check")
            return 0

        # 3. Run DOM self-test (tests 59 bones, 17 cyan handles, IK, fist hand, Undo/Redo, 8 models switch, PNG export, stress-pose integrity)
        dom_res = run_edge([
            "--window-size=540,1080",
            "--virtual-time-budget=16000",
            "--dump-dom",
            f"{base_url}?selftest=1",
        ], timeout=150)  # v10.10: the same HEAD measured 45-77 s on one machine depending on load
        m = re.search(r'<div id="selftest-result" data-status="(PASS|FAIL)">(.*?)</div>', dom_res.stdout, re.S)
        if not m:
            print("Edge stdout snippet:", dom_res.stdout[-1200:])
            print("Edge stderr snippet:", dom_res.stderr[-800:])
            raise RuntimeError("Missing #selftest-result in headless Edge DOM output")
        status, payload = m.group(1), m.group(2)
        print(f"Headless Edge selftest: {status} -> {payload}")
        if status != "PASS":
            raise RuntimeError(f"Self-test failed: {payload}")

        # 4. Capture visual screenshots for v7.2 visual thumbnail UI + CC0 furniture + stress-pose
        shots = [
            ("ui_poses_thumbs.png", "1080,1100", "?model=studio_male&pose=supine_rest&open_tab=poses"),
            ("ui_props_thumbs.png", "1080,1100", "?model=studio_female&pose=seated&prop=wooden_chair&view=three_quarter&open_tab=props"),
            ("studio_male_stress_pose.png", "1000,1100", "?model=studio_male&stress_pose=1&hud=0"),
        ]
        for fname, win_sz, query in shots:
            shot_path = SCRATCH_DIR / fname
            run_edge([
                f"--window-size={win_sz}",
                "--virtual-time-budget=7000",
                f"--screenshot={shot_path}",
                f"{base_url}{query}",
            ], timeout=150)  # GTAO post-processing on CPU SwiftShader is slow
            assert shot_path.exists() and shot_path.stat().st_size > 15000, f"Screenshot missing/small: {shot_path}"
            print(f"Screenshot saved: {shot_path} ({shot_path.stat().st_size}B)")
        return 0
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=4)
        except subprocess.TimeoutExpired:
            srv.kill()


if __name__ == "__main__":
    sys.exit(main())
