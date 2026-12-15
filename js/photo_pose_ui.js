/**
 * 「从照片识别姿势」对话框：选择 / 拖入 / 粘贴照片 → 识别 → 在照片上修正关键点 → 套用到当前人偶。
 */
import { PhotoPoseDetector, applyDetectionToFigure, POSE_EDGES, VIS_MIN } from './photo_pose.js';

// 预览里显示、可拖动的关键点（不画眼睛 / 嘴角，太密）
const EDIT_POINTS = [0, 7, 8, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32];
const POINT_NAMES = {
  0: '鼻尖', 7: '左耳', 8: '右耳', 11: '左肩', 12: '右肩', 13: '左肘', 14: '右肘', 15: '左腕', 16: '右腕',
  17: '左小指根', 18: '右小指根', 19: '左食指根', 20: '右食指根', 23: '左髋', 24: '右髋', 25: '左膝', 26: '右膝',
  27: '左踝', 28: '右踝', 29: '左脚跟', 30: '右脚跟', 31: '左脚尖', 32: '右脚尖',
};
// 拖动腕 / 踝时，同一只手 / 脚上看不清的点跟着平移（遮挡时这些点通常和腕 / 踝一起错）
const COMPANIONS = { 15: [17, 19, 21], 16: [18, 20, 22], 27: [29, 31], 28: [30, 32] };
const MAX_SIDE = 2048; // 超大照片先缩小再识别（模型输入只有 256，缩小不损失精度）

export class PhotoPoseDialog {
  constructor({ mannequinMgr, joints, studioScene, propMgr, onApplied, onPreview, showToast }) {
    this.onPreview = onPreview;
    this.mannequinMgr = mannequinMgr;
    this.joints = joints;
    this.studioScene = studioScene;
    this.propMgr = propMgr;
    this.onApplied = onApplied;
    this.showToast = showToast;
    this.detector = new PhotoPoseDetector();
    this.el = document.getElementById('photo-pose-dialog');
    this.canvas = document.getElementById('pp-canvas');
    this.stage = document.getElementById('pp-stage');
    this.statusEl = document.getElementById('pp-status');
    this.img = null; // 识别用的图（可能已缩小）
    this.det = null; // 原始识别结果
    this.moved = new Map(); // 手动修正过的点 i -> {x, y}（0–1）
    this.ignored = new Set(); // 手动忽略的点
    this._follow = new Set(); // 跟着腕 / 踝一起平移的点（不算手动修正，可见度不提升）
    this.pitch = 0;
    this.last = null; // 最近一次套用：{ figId, det } 供微调条重新计算
    this.adjustEl = document.getElementById('pp-adjust');
    this.hover = -1;
    this.drag = -1;
    this.faceCamera = true;
    this._busy = false;
    this._bind();
  }

  get isOpen() {
    return this.el.classList.contains('show');
  }

  open() {
    this.hideAdjust();
    this.el.classList.add('show');
    document.body.classList.add('modal-open');
    this._layout();
    if (!this.detector.loaded) {
      // 先在后台加载模型，选照片的时间里就加载好了
      this.detector.load().catch(() => {});
    }
  }

  close() {
    this.el.classList.remove('show');
    document.body.classList.remove('modal-open');
    this.drag = -1;
  }

  _bind() {
    const $ = (id) => document.getElementById(id);
    $('pp-close').addEventListener('click', () => this.close());
    this.el.addEventListener('pointerdown', (e) => {
      if (e.target === this.el) this.close(); // 点遮罩关闭
    });
    const file = $('file-photo-pose');
    $('pp-pick').addEventListener('click', () => file.click());
    this.stage.addEventListener('click', () => {
      if (!this.img) file.click();
    });
    file.addEventListener('change', () => {
      if (file.files && file.files[0]) this.loadFile(file.files[0]);
      file.value = '';
    });
    this.stage.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.stage.classList.add('dragover');
    });
    this.stage.addEventListener('dragleave', () => this.stage.classList.remove('dragover'));
    this.stage.addEventListener('drop', (e) => {
      e.preventDefault();
      this.stage.classList.remove('dragover');
      const f = [...(e.dataTransfer?.files || [])].find((x) => x.type.startsWith('image/'));
      if (f) this.loadFile(f);
    });
    window.addEventListener('paste', (e) => {
      if (!this.isOpen) return;
      const item = [...(e.clipboardData?.items || [])].find((x) => x.type.startsWith('image/'));
      if (item) {
        e.preventDefault();
        this.loadFile(item.getAsFile());
      }
    });
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.isOpen) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopImmediatePropagation();
          this.close();
        }
      },
      true
    );
    this.el.querySelectorAll('[data-pp-face]').forEach((b) =>
      b.addEventListener('click', () => {
        this.faceCamera = b.dataset.ppFace === 'camera';
        this.el.querySelectorAll('[data-pp-face]').forEach((x) => x.classList.toggle('active', x === b));
      })
    );
    $('pp-reset-edits').addEventListener('click', () => {
      this.moved.clear();
      this.ignored.clear();
      this._follow.clear();
      this._syncEditInfo();
      this.draw();
    });
    $('pp-apply').addEventListener('click', () => this.apply());
    window.addEventListener('resize', () => {
      if (this.isOpen) this._layout();
    });

    // 关键点拖动 / 双击忽略
    const cv = this.canvas;
    const toNorm = (e) => {
      const r = cv.getBoundingClientRect();
      return { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height, r };
    };
    const pick = (e) => {
      if (!this.det) return -1;
      const { x, y, r } = toNorm(e);
      const img = this._image();
      let best = -1;
      let bestD = 18; // css px
      for (const i of EDIT_POINTS) {
        const d = Math.hypot((img[i].x - x) * r.width, (img[i].y - y) * r.height);
        if (d < bestD) {
          bestD = d;
          best = i;
        }
      }
      return best;
    };
    cv.addEventListener('pointerdown', (e) => {
      const i = pick(e);
      if (i < 0) return;
      e.preventDefault();
      e.stopPropagation();
      this.drag = i;
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener('pointermove', (e) => {
      if (this.drag >= 0) {
        const { x, y } = toNorm(e);
        const i = this.drag;
        const prev = this._image()[i];
        const nx = Math.min(1, Math.max(0, x));
        const ny = Math.min(1, Math.max(0, y));
        for (const j of COMPANIONS[i] || []) {
          if (this.det.vis[j] >= VIS_MIN || this.ignored.has(j) || (this.moved.has(j) && !this._follow.has(j))) continue;
          const pj = this._image()[j];
          this.moved.set(j, { x: pj.x + nx - prev.x, y: pj.y + ny - prev.y });
          this._follow.add(j);
        }
        this.moved.set(i, { x: nx, y: ny });
        this.ignored.delete(i);
        this.draw();
        return;
      }
      const h = pick(e);
      if (h !== this.hover) {
        this.hover = h;
        cv.style.cursor = h >= 0 ? 'grab' : 'default';
        cv.title = h >= 0 ? `${POINT_NAMES[h]}（拖动修正，双击忽略 / 恢复）` : '';
        this.draw();
      }
    });
    const end = () => {
      if (this.drag >= 0) {
        this.drag = -1;
        this._syncEditInfo();
      }
    };
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
    cv.addEventListener('dblclick', (e) => {
      const i = pick(e);
      if (i < 0) return;
      if (this.ignored.has(i)) this.ignored.delete(i);
      else {
        this.ignored.add(i);
        this.moved.delete(i);
        this._follow.delete(i);
      }
      this._syncEditInfo();
      this.draw();
    });
  }

  _status(text, kind = '') {
    this.statusEl.textContent = text;
    this.statusEl.dataset.kind = kind;
  }

  async loadFile(f) {
    if (!f || this._busy) return;
    const url = URL.createObjectURL(f);
    try {
      const im = new Image();
      im.src = url;
      await im.decode();
      await this.loadImage(im);
    } catch (err) {
      this._status(`无法读取这张图片：${err.message || err}`, 'error');
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /** 也供自检 / 脚本调用：im = 已解码的 Image / Canvas */
  async loadImage(im) {
    const w0 = im.naturalWidth || im.width;
    const h0 = im.naturalHeight || im.height;
    const k = Math.min(1, MAX_SIDE / Math.max(w0, h0));
    const c = document.createElement('canvas');
    c.width = Math.round(w0 * k);
    c.height = Math.round(h0 * k);
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    this.img = c;
    this.det = null;
    this.moved.clear();
    this.ignored.clear();
    this._follow.clear();
    this.pitch = 0;
    this.stage.classList.add('has-image');
    this._layout();
    this._busy = true;
    this.el.classList.add('busy');
    try {
      if (!this.detector.loaded) this._status('正在加载识别模型（第一次约 2–5 秒）…');
      await this.detector.load();
      this._status('正在识别…');
      await new Promise((r) => setTimeout(r, 30));
      const det = await this.detector.detectRefined(c);
      if (!det) {
        this._status('没有在照片里找到人物。换一张全身、人物清晰的照片试试。', 'error');
      } else {
        this.det = det;
        const weak = EDIT_POINTS.filter((i) => i >= 11 && det.vis[i] < VIS_MIN).map((i) => POINT_NAMES[i]);
        this._status(
          `识别完成（${(det.ms / 1000).toFixed(1)} 秒）。` +
            (weak.length ? `看不清（虚线，不使用）：${weak.join('、')}。` : '') +
            '有错的点可以直接拖到正确位置。',
          weak.length ? 'warn' : 'ok'
        );
      }
    } catch (err) {
      console.error(err);
      this._status(`识别失败：${err.message || err}`, 'error');
    } finally {
      this._busy = false;
      this.el.classList.remove('busy');
      this._syncEditInfo();
      this.draw();
    }
  }

  /** 应用了手动修正后的关键点（图像坐标） */
  _image() {
    return this.det.image.map((p, i) => this.moved.get(i) || p);
  }

  /** 给重定向用的识别结果：修正过的点可见度记为 1，忽略的点记为 0 */
  effectiveDetection() {
    if (!this.det) return null;
    return {
      ...this.det,
      image: this._image(),
      vis: this.det.vis.map((v, i) => (this.ignored.has(i) ? 0 : this.moved.has(i) && !this._follow.has(i) ? 1 : v)),
      edited: this.moved.size - this._follow.size + this.ignored.size,
    };
  }

  _syncEditInfo() {
    const n = this.moved.size - this._follow.size + this.ignored.size;
    const btn = document.getElementById('pp-reset-edits');
    btn.disabled = n === 0;
    btn.textContent = n ? `撤销全部修正（${n}）` : '撤销全部修正';
    document.getElementById('pp-apply').disabled = !this.det;
  }

  _layout() {
    const cv = this.canvas;
    if (!this.img) {
      cv.style.display = 'none';
      return;
    }
    cv.style.display = 'block';
    const sw = this.stage.clientWidth;
    const sh = this.stage.clientHeight;
    const ar = this.img.width / this.img.height;
    let w = sw;
    let h = sw / ar;
    if (h > sh) {
      h = sh;
      w = sh * ar;
    }
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cv.style.width = `${Math.round(w)}px`;
    cv.style.height = `${Math.round(h)}px`;
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
    this.draw();
  }

  draw() {
    const cv = this.canvas;
    if (!this.img) return;
    const ctx = cv.getContext('2d');
    const W = cv.width;
    const H = cv.height;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.img, 0, 0, W, H);
    if (!this.det) return;
    const det = this.effectiveDetection();
    const img = det.image;
    const lw = Math.max(2, Math.round(W / 260));
    ctx.fillStyle = 'rgba(0,0,0,0.18)';
    ctx.fillRect(0, 0, W, H);
    ctx.lineCap = 'round';
    for (const [a, b] of POSE_EDGES) {
      const ok = det.vis[a] >= VIS_MIN && det.vis[b] >= VIS_MIN;
      const leftSide = a % 2 === 1 && b % 2 === 1 && a > 10;
      const rightSide = a % 2 === 0 && b % 2 === 0 && a > 10;
      ctx.strokeStyle = leftSide ? '#ffa94d' : rightSide ? '#4dabf7' : '#ffffff';
      ctx.globalAlpha = ok ? 0.95 : 0.55;
      ctx.setLineDash(ok ? [] : [lw * 2, lw * 2]);
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(img[a].x * W, img[a].y * H);
      ctx.lineTo(img[b].x * W, img[b].y * H);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    for (const i of EDIT_POINTS) {
      const x = img[i].x * W;
      const y = img[i].y * H;
      const r = lw * (i === this.hover || i === this.drag ? 2.4 : 1.5);
      const ignored = this.ignored.has(i);
      const weak = det.vis[i] < VIS_MIN;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      if (ignored) {
        ctx.strokeStyle = '#ff6b6b';
        ctx.lineWidth = lw * 0.8;
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x - r, y - r);
        ctx.lineTo(x + r, y + r);
        ctx.stroke();
      } else if (weak) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = lw * 0.7;
        ctx.stroke();
      } else {
        ctx.fillStyle = this.moved.has(i) && !this._follow.has(i) ? '#69db7c' : '#fff';
        ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if (this.hover >= 0 || this.drag >= 0) {
      const i = this.drag >= 0 ? this.drag : this.hover;
      const label = POINT_NAMES[i] + (this.ignored.has(i) ? '（已忽略）' : '');
      ctx.font = `${Math.round(12 * (W / cv.clientWidth))}px sans-serif`;
      const tx = Math.min(W - ctx.measureText(label).width - 8, img[i].x * W + lw * 3);
      const ty = Math.max(16, img[i].y * H - lw * 3);
      ctx.fillStyle = 'rgba(0,0,0,0.7)';
      ctx.fillRect(tx - 4, ty - 14 * (W / cv.clientWidth), ctx.measureText(label).width + 8, 18 * (W / cv.clientWidth));
      ctx.fillStyle = '#fff';
      ctx.fillText(label, tx, ty);
    }
  }

  apply() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) {
      this.showToast('请先选择一个人偶');
      return null;
    }
    const det = this.effectiveDetection();
    if (!det) return null;
    const mirror = document.getElementById('pp-mirror').checked;
    const rep = this._run(fig, det, { mirror, faceCamera: this.faceCamera });
    this.last = { figId: fig.id, det, mirror };
    this.onApplied?.(rep);
    const skipped = rep.skipped.length ? `；看不清、保留原姿势：${rep.skipped.join('、')}` : '';
    this.showToast(`已套用照片姿势${skipped}。坐姿像站着时，用上方「俯拍」滑杆调整`, rep.skipped.length ? 5000 : 3600);
    this.close();
    this.showAdjust();
    return rep;
  }

  _run(fig, det, { mirror, faceCamera }) {
    return applyDetectionToFigure(fig, det, {
      mannequinMgr: this.mannequinMgr,
      joints: this.joints,
      camera: this.studioScene.camera,
      controlsTarget: this.studioScene.controls?.target,
      mirror,
      faceCamera,
      cameraPitchDeg: this.pitch,
    });
  }

  /** 微调条：改俯仰 / 镜像后用同一份识别结果重新套用；人偶朝向保持（不跟着镜头转） */
  reapply({ commit = false } = {}) {
    if (!this.last) return null;
    const fig = this.mannequinMgr.getFigure?.(this.last.figId) || this.mannequinMgr.getActiveFigure();
    if (!fig) return null;
    const rep = this._run(fig, this.last.det, { mirror: this.last.mirror, faceCamera: false });
    if (commit) this.onApplied?.(rep);
    else this.onPreview?.(rep);
    return rep;
  }

  showAdjust() {
    if (!this.adjustEl) return;
    const rng = document.getElementById('rng-pp-pitch');
    rng.value = String(this.pitch);
    document.getElementById('val-pp-pitch').textContent = `${this.pitch}°`;
    document.getElementById('chk-pp-mirror').checked = !!this.last?.mirror;
    this.adjustEl.classList.add('show');
    if (this._adjustBound) return;
    this._adjustBound = true;
    let raf = 0;
    rng.addEventListener('input', () => {
      this.pitch = Number(rng.value);
      document.getElementById('val-pp-pitch').textContent = `${this.pitch}°`;
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        this.reapply();
      });
    });
    rng.addEventListener('change', () => this.reapply({ commit: true }));
    document.getElementById('chk-pp-mirror').addEventListener('change', (e) => {
      if (!this.last) return;
      this.last.mirror = e.target.checked;
      document.getElementById('pp-mirror').checked = e.target.checked;
      this.reapply({ commit: true });
    });
    document.getElementById('btn-pp-reedit').addEventListener('click', () => this.open());
    document.getElementById('btn-pp-done').addEventListener('click', () => this.hideAdjust());
  }

  hideAdjust() {
    this.adjustEl?.classList.remove('show');
  }
}
