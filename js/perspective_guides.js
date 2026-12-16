import * as THREE from 'three';

/**
 * 透视辅助线（v10.5）：视平线 + 两点 / 三点消失点放射线，叠加在视口上，不参与导出。
 *
 * 全部由当前相机推出（不是手画的参考线），所以转镜头、换焦距时实时跟着变：
 *   - 世界方向 d 的消失点 = P·V·(d, 0) 的齐次坐标。w≈0 时消失点在无穷远，对应方向的线在画面里互相平行
 *     （正交相机下所有方向都是这种情况）。
 *   - 视平线 = 两个水平方向消失点连成的直线（齐次叉积），即使两点都在画面外也能算出来；
 *     相机正俯视 / 正仰视时它在无穷远，不画。
 * 方向参照可以是地面网格（世界 X / Z），也可以是当前人偶的朝向（绕 Y 转 rootGroup.rotation.y）。
 */

const COLORS = {
  horizon: 'rgba(255, 196, 64, 0.95)',
  x: 'rgba(235, 70, 70, 0.62)',
  z: 'rgba(50, 120, 235, 0.62)',
  y: 'rgba(40, 175, 95, 0.62)',
};

export class PerspectiveGuides {
  constructor(container, studioScene, mannequinMgr) {
    this.studioScene = studioScene;
    this.mannequinMgr = mannequinMgr;
    this.state = {
      horizon: false,
      vpMode: 'off', // 'off' | 'two' | 'three'
      reference: 'world', // 'world' | 'figure'
      density: 12,
    };
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'perspective-overlay';
    this.canvas.setAttribute('aria-hidden', 'true');
    container.insertBefore(this.canvas, document.getElementById('joint-overlay'));
    this.ctx = this.canvas.getContext('2d');
    this._v4 = new THREE.Vector4();
    this._m = new THREE.Matrix4();
    this.lastInfo = null;
    window.addEventListener('resize', () => this.draw());
  }

  get enabled() {
    return this.state.horizon || this.state.vpMode !== 'off';
  }

  setState(partial) {
    Object.assign(this.state, partial || {});
    this.draw();
  }

  getState() {
    return { ...this.state };
  }

  /** 世界方向 → NDC 齐次坐标 (x, y, w)。 */
  _clipDir(dir) {
    const cam = this.studioScene.camera;
    this._m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    this._v4.set(dir.x, dir.y, dir.z, 0).applyMatrix4(this._m);
    return [this._v4.x, this._v4.y, this._v4.w];
  }

  _yaw() {
    if (this.state.reference !== 'figure') return 0;
    const fig = this.mannequinMgr.getActiveFigure?.();
    return fig ? fig.rootGroup.rotation.y : 0;
  }

  /**
   * 纯几何部分（不碰 canvas），selftest 直接调用：
   * 返回像素坐标下的视平线两端、各轴消失点（或无穷远时的画面方向）。
   */
  compute(W, H) {
    const cam = this.studioScene.camera;
    cam.updateMatrixWorld();
    const yaw = this._yaw();
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    const axes = {
      x: new THREE.Vector3(c, 0, -s),
      z: new THREE.Vector3(s, 0, c),
      y: new THREE.Vector3(0, 1, 0),
    };
    const toPx = (x, y) => [((x + 1) / 2) * W, ((1 - y) / 2) * H];
    const vps = {};
    for (const k of Object.keys(axes)) {
      const [cx, cy, cw] = this._clipDir(axes[k]);
      const mag = Math.hypot(cx, cy);
      if (Math.abs(cw) > 1e-6 * Math.max(mag, 1e-9) && Math.abs(cw) > 1e-9) {
        vps[k] = { finite: true, p: toPx(cx / cw, cy / cw) };
      } else {
        // 无穷远：画面中方向 (cx, -cy)，按画幅比例缩放
        const dx = cx * W * 0.5;
        const dy = -cy * H * 0.5;
        const L = Math.hypot(dx, dy) || 1;
        vps[k] = { finite: false, dir: [dx / L, dy / L] };
      }
    }
    // 视平线：两个水平方向消失点的齐次叉积 → NDC 直线 a·x + b·y + c = 0
    let horizon = null;
    let horizonSide = null; // 视平线存在但在画面外时：'above' | 'below'
    if (cam.isPerspectiveCamera) {
      const h1 = this._clipDir(axes.x);
      const h2 = this._clipDir(axes.z);
      const a = h1[1] * h2[2] - h1[2] * h2[1];
      const b = h1[2] * h2[0] - h1[0] * h2[2];
      const cc = h1[0] * h2[1] - h1[1] * h2[0];
      const n = Math.hypot(a, b);
      if (n > 1e-9 * Math.max(Math.abs(cc), 1)) {
        // 转成像素空间：x = (X/W)*2-1, y = 1-(Y/H)*2
        const A = (a * 2) / W;
        const B = (-b * 2) / H;
        const C = -a + b + cc;
        horizon = clipLine(A, B, C, W, H);
        if (!horizon && Math.abs(B) > 1e-12) {
          const yMid = -(A * (W / 2) + C) / B;
          horizonSide = yMid < 0 ? 'above' : 'below';
        }
      }
    }
    return { vps, horizon, horizonSide };
  }

  _figureHeightInfo() {
    const fig = this.mannequinMgr.getActiveFigure?.();
    const camY = this.studioScene.camera.position.y;
    if (!fig) return { camY, frac: null };
    const nominal = (fig.gender === 'female' ? 1.66 : 1.78) * (fig.rootGroup.scale.y || 1);
    const footY = fig.rootGroup.position.y;
    return { camY, frac: (camY - footY) / nominal };
  }

  draw() {
    const cvs = this.canvas;
    const show = this.enabled && !this.hiddenForExport;
    cvs.style.display = show ? 'block' : 'none';
    if (!show) {
      this.lastInfo = null;
      return;
    }
    const W = cvs.clientWidth || window.innerWidth;
    const H = cvs.clientHeight || window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cvs.width !== Math.round(W * dpr) || cvs.height !== Math.round(H * dpr)) {
      cvs.width = Math.round(W * dpr);
      cvs.height = Math.round(H * dpr);
    }
    const ctx = this.ctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const { vps, horizon, horizonSide } = this.compute(W, H);
    this.lastInfo = { vps, horizon, horizonSide };

    if (this.state.vpMode !== 'off') {
      const keys = this.state.vpMode === 'three' ? ['x', 'z', 'y'] : ['x', 'z'];
      for (const k of keys) this._drawFan(ctx, vps[k], COLORS[k], W, H);
      ctx.font = '600 12px system-ui, sans-serif';
      for (const k of keys) {
        const vp = vps[k];
        if (!vp.finite) continue;
        const [x, y] = vp.p;
        if (x < -4 || y < -4 || x > W + 4 || y > H + 4) continue;
        ctx.fillStyle = COLORS[k].replace(/0\.62\)$/, '1)');
        ctx.beginPath();
        ctx.arc(x, y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillText(`VP-${k.toUpperCase()}`, x + 8, y - 8);
      }
    }

    if (this.state.horizon) {
      if (horizon) {
        const [[x0, y0], [x1, y1]] = horizon;
        ctx.strokeStyle = COLORS.horizon;
        ctx.lineWidth = 2;
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        const info = this._figureHeightInfo();
        const label =
          `视平线 · 镜头高 ${info.camY.toFixed(2)} m` +
          (info.frac != null ? `（约人偶身高 ${Math.round(info.frac * 100)}%）` : '');
        // 标签放在视平线靠左、但不贴边的位置
        const t = 0.06;
        const lx = x0 + (x1 - x0) * t;
        const ly = y0 + (y1 - y0) * t;
        ctx.font = '600 12px system-ui, sans-serif';
        const w = ctx.measureText(label).width + 12;
        ctx.fillStyle = 'rgba(20, 24, 34, 0.62)';
        ctx.fillRect(lx, ly - 22, w, 18);
        ctx.fillStyle = '#ffd27a';
        ctx.fillText(label, lx + 6, ly - 8.5);
      } else if (horizonSide === 'above') {
        this._hint(ctx, W, 84, `↑ 视平线在画面上方（俯拍）· 镜头高 ${this.studioScene.camera.position.y.toFixed(2)} m`);
      } else if (horizonSide === 'below') {
        this._hint(ctx, W, H - 118, `↓ 视平线在画面下方（仰拍）· 镜头高 ${this.studioScene.camera.position.y.toFixed(2)} m`);
      } else if (this.studioScene.camera.isPerspectiveCamera) {
        this._hint(ctx, W, 84, '视平线在无穷远（镜头正俯 / 正仰）');
      } else {
        this._hint(ctx, W, 84, '正交视图没有视平线和消失点：所有平行线保持平行');
      }
    }
  }

  _hint(ctx, W, y, text) {
    ctx.font = '600 12px system-ui, sans-serif';
    const w = ctx.measureText(text).width + 14;
    ctx.fillStyle = 'rgba(20, 24, 34, 0.62)';
    ctx.fillRect((W - w) / 2, y, w, 20);
    ctx.fillStyle = '#ffd27a';
    ctx.fillText(text, (W - w) / 2 + 7, y + 14);
  }

  _drawFan(ctx, vp, color, W, H) {
    const n = Math.max(4, this.state.density | 0);
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    ctx.beginPath();
    if (!vp.finite) {
      // 平行线：按垂直方向在画面范围内等距排开
      const [ux, uy] = vp.dir;
      const nx = -uy;
      const ny = ux;
      const corners = [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => x * nx + y * ny);
      const lo = Math.min(...corners);
      const hi = Math.max(...corners);
      for (let i = 0; i <= n; i++) {
        const o = lo + ((hi - lo) * (i + 0.5)) / (n + 1);
        const seg = clipPointDir([nx * o, ny * o], [ux, uy], W, H);
        if (seg) {
          ctx.moveTo(seg[0][0], seg[0][1]);
          ctx.lineTo(seg[1][0], seg[1][1]);
        }
      }
      ctx.stroke();
      return;
    }
    const [px, py] = vp.p;
    const inside = px >= 0 && px <= W && py >= 0 && py <= H;
    let a0;
    let a1;
    if (inside) {
      a0 = 0;
      a1 = Math.PI; // 整线穿过消失点，半圈即覆盖全部方向
    } else {
      const base = Math.atan2(H / 2 - py, W / 2 - px);
      const rel = [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => {
        let d = Math.atan2(y - py, x - px) - base;
        while (d > Math.PI) d -= 2 * Math.PI;
        while (d < -Math.PI) d += 2 * Math.PI;
        return d;
      });
      a0 = base + Math.min(...rel);
      a1 = base + Math.max(...rel);
    }
    const count = inside ? n * 2 : n;
    for (let i = 0; i <= count; i++) {
      const a = a0 + ((a1 - a0) * (inside ? i : i + 0.5)) / (inside ? count : count + 1);
      const seg = clipPointDir([px, py], [Math.cos(a), Math.sin(a)], W, H);
      if (seg) {
        ctx.moveTo(seg[0][0], seg[0][1]);
        ctx.lineTo(seg[1][0], seg[1][1]);
      }
    }
    ctx.stroke();
  }
}

/** 直线 A·x + B·y + C = 0 与画面矩形 [0,W]×[0,H] 的交段。 */
function clipLine(A, B, C, W, H) {
  if (Math.abs(B) > Math.abs(A)) {
    const p = [0, -C / B];
    const d = [1, -A / B];
    return clipPointDir(p, d, W, H);
  }
  const p = [-C / A, 0];
  const d = [-B / A, 1];
  return clipPointDir(p, d, W, H);
}

/** 过点 p、方向 d 的整条直线裁到矩形内（Liang–Barsky）。点 p 可以离画面很远。 */
function clipPointDir(p, d, W, H) {
  const L = Math.hypot(d[0], d[1]) || 1;
  const ux = d[0] / L;
  const uy = d[1] / L;
  let t0 = -Infinity;
  let t1 = Infinity;
  const edges = [
    [-ux, p[0]],
    [ux, W - p[0]],
    [-uy, p[1]],
    [uy, H - p[1]],
  ];
  for (const [q, r] of edges) {
    if (Math.abs(q) < 1e-12) {
      if (r < 0) return null;
      continue;
    }
    const t = r / q;
    if (q < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
  }
  if (t0 > t1 || !Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  return [
    [p[0] + ux * t0, p[1] + uy * t0],
    [p[0] + ux * t1, p[1] + uy * t1],
  ];
}
