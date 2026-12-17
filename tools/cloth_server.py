"""PoseStudio local server with the cloth-simulation API.

Serves the app like server.ps1 and adds:
  GET  /api/cloth/health              -> {"ok": true, "blender": "..."}
  POST /api/cloth/jobs                -> {"id": "..."}         (body: packed job from js/cloth_sim.js)
  GET  /api/cloth/jobs/<id>           -> {"state", "progress", "message", "stage"}
  GET  /api/cloth/jobs/<id>/result    -> packed {positions, indices, normals}
  POST /api/cloth/jobs/<id>/cancel

Run (Windows): start_cloth.bat. Manually:
  uv run --with numpy --with scipy --with scikit-image python tools/cloth_server.py --open
Blender is looked up in POSER_BLENDER, tools/.cache/blender/*/blender(.exe), then PATH.
POSER_BLENDER_PY=<python with the `bpy` module> runs the simulation script with that interpreter instead.
"""
from __future__ import annotations

import argparse
import glob
import json
import mimetypes
import os
import shutil
import subprocess
import sys
import threading
import time
import traceback
import uuid
import webbrowser
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / 'tools'
sys.path.insert(0, str(TOOLS))

from cloth import jobio  # noqa: E402

JOBS_DIR = Path(os.environ.get('POSER_CLOTH_JOBS', TOOLS / '.cache' / 'cloth_jobs'))
SIM_SCRIPT = TOOLS / 'cloth' / 'blender_cloth_sim.py'
MAX_BODY = 512 * 1024 * 1024
KEEP_JOBS = 6

mimetypes.add_type('text/javascript', '.js')
mimetypes.add_type('text/javascript', '.mjs')
mimetypes.add_type('model/gltf-binary', '.glb')
mimetypes.add_type('image/webp', '.webp')
mimetypes.add_type('image/avif', '.avif')


def find_blender() -> list[str] | None:
    py = os.environ.get('POSER_BLENDER_PY')
    if py:
        return [py, str(SIM_SCRIPT)]
    cands = []
    if os.environ.get('POSER_BLENDER'):
        cands.append(os.environ['POSER_BLENDER'])
    exe = 'blender.exe' if os.name == 'nt' else 'blender'
    cands += sorted(glob.glob(str(TOOLS / '.cache' / 'blender' / '*' / exe)), reverse=True)
    which = shutil.which('blender')
    if which:
        cands.append(which)
    if os.name == 'nt':
        cands += sorted(glob.glob(r'C:\Program Files\Blender Foundation\Blender*\blender.exe'), reverse=True)
    for c in cands:
        if c and Path(c).exists():
            return [c, '--background', '--factory-startup', '--python', str(SIM_SCRIPT), '--']
    return None


class Job:
    def __init__(self, jid: str, path: Path):
        self.id = jid
        self.dir = path
        self.state = 'queued'
        self.stage = 'queued'
        self.progress = 0.0
        self.message = '排队中…'
        self.proc: subprocess.Popen | None = None
        self.cancelled = False
        self.started = time.time()

    def status(self) -> dict:
        prog = self.dir / 'progress.json'
        if self.state == 'running' and prog.exists():
            try:
                p = json.loads(prog.read_text(encoding='utf-8'))
                self.stage = p.get('stage', self.stage)
                self.progress = float(p.get('progress', self.progress))
                self.message = p.get('message', self.message)
            except (OSError, ValueError):
                pass
        return {
            'id': self.id, 'state': self.state, 'stage': self.stage,
            'progress': round(self.progress, 4), 'message': self.message,
            'elapsed': round(time.time() - self.started, 1),
        }


JOBS: dict[str, Job] = {}
RUN_LOCK = threading.Lock()  # one simulation at a time


def _set(job: Job, stage: str, progress: float, message: str) -> None:
    job.stage, job.progress, job.message = stage, progress, message
    (job.dir / 'progress.json').write_text(
        json.dumps({'stage': stage, 'progress': progress, 'message': message}, ensure_ascii=False), encoding='utf-8')


def run_job(job: Job) -> None:
    with RUN_LOCK:
        if job.cancelled:
            job.state = 'cancelled'
            return
        job.state = 'running'
        try:
            from cloth import coat_builder
            _set(job, 'build', 0.03, '按静止姿势生成风衣版型…')
            coat_builder.build_job(job.dir)
            if job.cancelled:
                raise RuntimeError('cancelled')
            cmd = find_blender()
            if not cmd:
                raise RuntimeError('找不到 Blender：请设置 POSER_BLENDER 指向 blender.exe（4.2 或更新）')
            _set(job, 'sim', 0.08, '启动 Blender 布料模拟…')
            log = open(job.dir / 'blender.log', 'w', encoding='utf-8', errors='replace')
            job.proc = subprocess.Popen(cmd + [str(job.dir)], stdout=log, stderr=subprocess.STDOUT, cwd=str(ROOT))
            rc = job.proc.wait()
            log.close()
            if job.cancelled:
                raise RuntimeError('cancelled')
            if rc != 0 or not (job.dir / 'result.npz').exists():
                tail = (job.dir / 'blender.log').read_text(encoding='utf-8', errors='replace')[-1500:]
                raise RuntimeError(f'Blender 退出码 {rc}\n{tail}')
            jobio.write_result(job.dir)
            job.state, job.stage, job.progress, job.message = 'done', 'done', 1.0, '完成'
        except Exception as exc:  # noqa: BLE001
            if job.cancelled:
                job.state, job.message = 'cancelled', '已取消'
            else:
                traceback.print_exc()
                job.state, job.message = 'error', str(exc)[-1800:]
        finally:
            job.proc = None
            _prune()


def _prune() -> None:
    dirs = sorted((d for d in JOBS_DIR.glob('*') if d.is_dir()), key=lambda d: d.stat().st_mtime)
    for d in dirs[:-KEEP_JOBS]:
        if d.name in JOBS and JOBS[d.name].state in ('queued', 'running'):
            continue
        shutil.rmtree(d, ignore_errors=True)
        JOBS.pop(d.name, None)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def log_message(self, fmt, *args):
        if '/api/cloth/jobs/' in (args[0] if args else '') and 'GET' in str(args[0]):
            return  # polling noise
        sys.stderr.write('%s - %s\n' % (self.address_string(), fmt % args))

    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()

    def _json(self, obj, code=200):
        data = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        p = self.path.split('?', 1)[0]
        if p == '/api/cloth/health':
            cmd = find_blender()
            return self._json({'ok': True, 'blender': cmd[0] if cmd else None, 'version': 1})
        if p.startswith('/api/cloth/jobs/'):
            parts = p.split('/')[4:]
            job = JOBS.get(parts[0]) if parts else None
            if not job:
                return self._json({'error': 'no such job'}, 404)
            if len(parts) == 1:
                return self._json(job.status())
            if parts[1] == 'result':
                f = job.dir / 'result.bin'
                if job.state != 'done' or not f.exists():
                    return self._json({'error': 'not ready'}, 409)
                data = f.read_bytes()
                self.send_response(200)
                self.send_header('Content-Type', 'application/octet-stream')
                self.send_header('Content-Length', str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
        return super().do_GET()

    def do_POST(self):
        p = self.path.split('?', 1)[0]
        if p == '/api/cloth/jobs':
            n = int(self.headers.get('Content-Length') or 0)
            if n <= 0 or n > MAX_BODY:
                return self._json({'error': 'bad size'}, 413)
            body = self.rfile.read(n)
            jid = time.strftime('%Y%m%d-%H%M%S-') + uuid.uuid4().hex[:6]
            d = JOBS_DIR / jid
            d.mkdir(parents=True, exist_ok=True)
            try:
                jobio.save_job(body, d)
            except Exception as exc:  # noqa: BLE001
                shutil.rmtree(d, ignore_errors=True)
                return self._json({'error': f'bad job: {exc}'}, 400)
            job = Job(jid, d)
            JOBS[jid] = job
            threading.Thread(target=run_job, args=(job,), daemon=True).start()
            return self._json({'id': jid})
        if p.startswith('/api/cloth/jobs/') and p.endswith('/cancel'):
            job = JOBS.get(p.split('/')[4])
            if not job:
                return self._json({'error': 'no such job'}, 404)
            job.cancelled = True
            if job.proc and job.proc.poll() is None:
                job.proc.terminate()
            return self._json({'ok': True})
        self.send_error(HTTPStatus.NOT_FOUND)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('--port', type=int, default=8080)
    ap.add_argument('--host', default='127.0.0.1')
    ap.add_argument('--open', action='store_true')
    args = ap.parse_args()
    JOBS_DIR.mkdir(parents=True, exist_ok=True)
    srv = None
    for port in range(args.port, args.port + 16):
        try:
            srv = ThreadingHTTPServer((args.host, port), Handler)
            break
        except OSError:
            continue
    if not srv:
        sys.exit('no free port')
    url = f'http://{args.host}:{srv.server_address[1]}/'
    cmd = find_blender()
    print(f'PoseStudio + cloth server: {url}')
    print(f'Blender: {cmd[0] if cmd else "NOT FOUND (set POSER_BLENDER)"}')
    if args.open:
        webbrowser.open(url)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == '__main__':
    main()
