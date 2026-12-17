"""
把当前提交里网页运行需要的文件发布到 gh-pages 分支（GitHub Pages）。

只发布白名单里的路径：index.html、manifest.webmanifest、sw.js、css/、js/、vendor/、assets/，
外加 .nojekyll（不让 GitHub 用 Jekyll 处理、跳过下划线开头的文件）。

v10.18 离线（PWA）：
  - sw.js 里的 __BUILD__ 换成提交号（内容变了浏览器才会装新版 Service Worker）；
  - 另生成 sw-manifest.json：每个文件的 git blob sha1 和字节数，Service Worker 按它逐个文件判断要不要重新下载。仓库根目录的照片、OBJ、姿势 json、
工具脚本、server.ps1 都不会出现在网站上。

用 git 底层命令在临时索引里拼出树、生成提交，不碰工作区和当前分支：
    python tools/publish_pages.py            # 生成提交并推送到 origin/gh-pages
    python tools/publish_pages.py --dry-run  # 只列出会发布的文件数和大小
    python tools/publish_pages.py --out DIR  # 不推送，把网站文件写到 DIR（本机测试离线用）

新提交的父提交是远端已有的 gh-pages（有的话），所以网站的历史是连续的。
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ALLOW_FILES = {"index.html", "manifest.webmanifest", "sw.js"}
SW_FILES = {"sw.js", "sw-manifest.json"}  # the service worker never caches itself
ALLOW_DIRS = ("css/", "js/", "vendor/", "assets/")
BRANCH = "gh-pages"


def git(*args: str, env: dict | None = None, input_text: str | None = None) -> str:
    # 按字节传输入：Windows 上文本模式会把 \n 写成 \r\n，git 会把带 \r 的路径当成非法路径跳过
    res = subprocess.run(
        ["git", *args],
        cwd=ROOT,
        env=env,
        input=input_text.encode("utf-8") if input_text is not None else None,
        capture_output=True,
    )
    out = res.stdout.decode("utf-8", "replace")
    err = res.stderr.decode("utf-8", "replace")
    if res.returncode != 0 or "Ignoring path" in err:
        raise RuntimeError(f"git {' '.join(args)} failed: {err.strip()}")
    return out


def allowed(path: str) -> bool:
    return path in ALLOW_FILES or path.startswith(ALLOW_DIRS)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--remote", default="origin")
    ap.add_argument("--out", help="write the site to this folder instead of pushing (local offline test)")
    args = ap.parse_args()

    head = git("rev-parse", "HEAD").strip()
    entries = git("ls-tree", "-r", "-l", "-z", head).split("\0")
    keep = []  # (mode, sha, size, path)
    for e in entries:
        if not e:
            continue
        meta, path = e.split("\t", 1)
        mode, _type, sha, size = meta.split()
        if allowed(path):
            keep.append((mode, sha, int(size) if size != "-" else 0, path))
    total = sum(k[2] for k in keep)
    print(f"{len(keep)} files, {total / 1e6:.1f} MB from {head[:7]}")
    if not any(k[3] == "index.html" for k in keep):
        raise RuntimeError("index.html is not in HEAD")
    if args.dry_run:
        return 0

    # v10.18: per-file versions for the service worker, and the build id baked into sw.js
    sw_manifest = json.dumps(
        {"build": head[:12], "files": {path: [sha, size] for _mode, sha, size, path in keep if path not in SW_FILES}},
        ensure_ascii=False, separators=(",", ":"), sort_keys=True,
    )
    extra = {".nojekyll": "", "sw-manifest.json": sw_manifest}
    for i, (mode, sha, size, path) in enumerate(keep):
        if path == "sw.js":
            text = git("cat-file", "blob", sha)
            if "__BUILD__" not in text:
                raise RuntimeError("sw.js has no __BUILD__ placeholder")
            extra["sw.js"] = text.replace("__BUILD__", head[:12])
            keep[i] = None
    keep = [k for k in keep if k]

    if args.out:
        out = Path(args.out)
        for _mode, sha, _size, path in keep:
            dst = out / path
            dst.parent.mkdir(parents=True, exist_ok=True)
            data = subprocess.run(["git", "cat-file", "blob", sha], cwd=ROOT, capture_output=True, check=True).stdout
            dst.write_bytes(data)
        for path, text in extra.items():
            (out / path).write_bytes(text.encode("utf-8"))
        print(f"wrote {len(keep) + len(extra)} files to {out}")
        return 0

    lines = [f"{mode} {sha}\t{path}" for mode, sha, _size, path in keep]
    for path, text in extra.items():
        blob = git("hash-object", "-w", "--stdin", input_text=text).strip()
        lines.append(f"100644 {blob}\t{path}")
    with tempfile.TemporaryDirectory() as tmp:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(tmp) / "index"))
        git("update-index", "--add", "-z", "--index-info", env=env, input_text="\0".join(lines) + "\0")
        tree = git("write-tree", env=env).strip()
    # 发布前核对：树里的文件数必须和白名单一致（v10.12 第一次发布因换行问题推上去一棵空树）
    count = len([x for x in git("ls-tree", "-r", "-z", "--name-only", tree).split("\0") if x])
    if count != len(lines):
        raise RuntimeError(f"built tree has {count} files, expected {len(lines)}")

    parent = []
    remote_head = git("ls-remote", "--heads", args.remote, BRANCH).split()
    if remote_head:
        prev = remote_head[0]
        git("fetch", args.remote, BRANCH)
        if git("rev-parse", f"{prev}^{{tree}}").strip() == tree:
            print("gh-pages already has this content; nothing to publish")
            return 0
        parent = ["-p", prev]
    subject = git("log", "-1", "--format=%s", head).strip()
    msg = f"发布网页：{head[:7]} {subject}\n\n由 tools/publish_pages.py 从 {head} 生成，只含 index.html、manifest.webmanifest、sw.js、sw-manifest.json、css、js、vendor、assets。\n"
    commit = git("commit-tree", tree, *parent, "-m", msg).strip()
    git("push", args.remote, f"{commit}:refs/heads/{BRANCH}")
    print(f"pushed {commit[:7]} to {args.remote}/{BRANCH}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
