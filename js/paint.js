import * as THREE from 'three';
import { skinVerticesWorld } from './contact.js';
import { SKINNING_UNIFORMS } from './mannequin.js';

/**
 * v10.15 画笔：在人偶身体表面画线，笔画贴在皮肤 / 衣服上，之后改姿势、转镜头都跟着肌肉动。
 *
 * - 锚定：每个笔画点存「三角形编号 + 重心坐标」(模型网格上的位置)，渲染时用与屏幕一致的 CPU DQS 蒙皮
 *   (contact.skinVerticesWorld) 算出三个顶点的当前位置再插值，所以笔画跟着姿势、形变、身高比例走。
 * - 拾取：落笔时把这个人偶的全部顶点蒙皮、投影到屏幕，三角形按 8 px 格子分桶；之后每个采样点只查一个格子，
 *   取最近的三角形（透视校正重心坐标）。姿势 / 镜头不变时复用。
 * - 换衣服 / 换模型：每个点另存「静止姿势下相对骨盆的位置」(按身高归一化)，换到别的网格时投到最近的三角形上；
 *   原来的锚点一直保留，换回来就回到原处。
 * - 显示：每个人偶一条沿表面铺开的带状网格（宽度 = 笔刷粗细，Apple Pencil 按压力变粗细），比皮肤高一点点，
 *   不投影、不参与射线检测。
 * - 撤销 / 工程：笔画是普通 JSON，放在场景快照的 paint 字段里。
 */

export const PAINT_COLORS = ['#e5484d', '#f59e0b', '#22c55e', '#3b82f6', '#a855f7', '#1f2937', '#ffffff'];
const CELL_PX = 8;
const SAMPLE_PX = 2.5;
const ROUND = (x, k) => Math.round(x * k) / k;

let _uid = 0;
const newStrokeId = () => `s${Date.now().toString(36)}${(_uid++).toString(36)}`;

const _v = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _tri = new THREE.Triangle();

export class Painter {
  constructor({ studioScene, mannequinMgr, joints, onCommit, toast }) {
    this.studioScene = studioScene;
    this.mannequinMgr = mannequinMgr;
    this.joints = joints;
    this.onCommit = onCommit || (() => {});
    this.toast = toast || (() => {});
    this.canvas = studioScene.renderer.domElement;

    this.strokes = []; // { id, fig, m, c, w, f:[face], b:[u,v per point], r:[x,y,z per point], p:[pressure]|null }
    this.version = 0;
    this.active = false;
    this.mode = 'draw';
    this.color = PAINT_COLORS[0];
    this.width = 0.006;
    this.visible = true;
    this.penOnly = false; // after an Apple Pencil touches down: fingers orbit, only the pen draws
    this.dirty = false;
    this.stats = { strokes: 0, gridMs: 0, syncMs: 0, erased: 0 };

    this._fs = new Map(); // figId -> per-figure render / pick state
    this._rests = new Map(); // modelKey -> rest-space data (+ lazy triangle grid)
    this._alt = new Map(); // `${strokeId}|${modelKey}` -> remapped { f, b }
    this._live = null;
    this._erase = null;

    this.material = new THREE.MeshBasicMaterial({
      vertexColors: true,
      side: THREE.DoubleSide,
      toneMapped: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -6,
    });
    // Depth precision falls off with distance: from a full-body view the ribbon (lifted < 1 mm off the skin)
    // z-fights and looks dashed. Pull it toward the eye along the view ray by 0.15 % of its depth (perspective:
    // screen position unchanged; 5 mm at 3.5 m, 0.5 mm at 35 cm).
    this.material.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace(
        '#include <project_vertex>',
        `#include <project_vertex>
        if (isOrthographic) mvPosition.z += 0.003;
        else mvPosition.xyz *= 0.9985;
        gl_Position = projectionMatrix * mvPosition;`
      );
    };
    this.liveMesh = this._makeMesh();
    this.studioScene.scene.add(this.liveMesh);

    this._installRenderHook();
    const opts = { capture: true, passive: false };
    window.addEventListener('pointerdown', (e) => this._down(e), opts);
    window.addEventListener('pointermove', (e) => this._move(e), opts);
    window.addEventListener('pointerup', (e) => this._up(e, false), opts);
    window.addEventListener('pointercancel', (e) => this._up(e, true), opts);
    window.addEventListener(
      'dblclick',
      (e) => {
        if (this.active && e.target === this.canvas) {
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      },
      opts
    );
  }

  // ------------------------------------------------------------------ public API
  setActive(on) {
    on = !!on;
    if (on === this.active) return;
    this._abortLive();
    this.active = on;
    document.body.classList.toggle('paint-mode', on);
    if (on) {
      this.joints.clearSelection?.();
      if (!this.visible) this.setVisible(true);
    }
    this._syncUI();
    this.dirty = true;
  }

  toggle() {
    this.setActive(!this.active);
    if (this.active && !this._hinted) {
      this._hinted = true;
      const touch = matchMedia('(pointer: coarse)').matches;
      this.toast(
        touch
          ? '画笔：在人偶身上拖动画线，空白处拖动转镜头；双指缩放平移，双指轻点撤销'
          : '画笔：在人偶身上拖动画线，空白处拖动转镜头；B 键或「完成」退出'
      );
    }
  }

  setMode(mode) {
    this.mode = mode === 'erase' ? 'erase' : 'draw';
    this._syncUI();
  }

  setColor(hex) {
    this.color = `#${new THREE.Color(hex).getHexString()}`;
    this.setMode('draw');
  }

  setWidthMm(mm) {
    this.width = THREE.MathUtils.clamp(mm, 0.5, 30) / 1000;
    this._syncUI();
  }

  setVisible(on) {
    this.visible = !!on;
    this.dirty = true;
    this._syncUI();
  }

  /** Remove the strokes of one figure (or all); returns how many were removed. Commits. */
  clear(figId = null) {
    const before = this.strokes.length;
    this.strokes = figId ? this.strokes.filter((s) => s.fig !== figId) : [];
    const n = before - this.strokes.length;
    if (n) {
      this._changed();
      this.onCommit();
    }
    return n;
  }

  strokesOf(figId) {
    return this.strokes.filter((s) => s.fig === figId);
  }

  /** Copy the strokes of a figure onto its duplicate (same model, same anchors). No commit. */
  copyFigure(srcId, dstId) {
    const add = this.strokes.filter((s) => s.fig === srcId).map((s) => ({ ...s, id: newStrokeId(), fig: dstId }));
    if (!add.length) return;
    this.strokes = this.strokes.concat(add);
    this._changed();
  }

  exportSnapshot() {
    const ids = new Set(this.mannequinMgr.figures.map((f) => f.id));
    this.strokes = this.strokes.filter((s) => ids.has(s.fig));
    return { strokes: this.strokes.slice() };
  }

  applySnapshot(paint) {
    const list = paint && Array.isArray(paint.strokes) ? paint.strokes : [];
    this.strokes = list.filter((s) => s && Array.isArray(s.f) && Array.isArray(s.b) && s.f.length > 0 && s.b.length === s.f.length * 2);
    this._abortLive();
    this._changed();
  }

  /** Called every animation frame: returns whether the strokes changed; also pre-builds pick grids. */
  takeDirty() {
    const d = this.dirty;
    this.dirty = false;
    this._prewarm();
    return d;
  }

  /**
   * Building a figure's pick grid costs ~25-75 ms (all vertices skinned and projected). In paint mode, once the
   * camera and the poses have been still for 0.3 s, build the missing grids one figure per frame so the first
   * touch of a stroke does not stall.
   */
  _prewarm() {
    if (!this.active || this._live || this._erase) return;
    const cam = this.studioScene.camera;
    const a = cam.matrixWorld.elements;
    const b = cam.projectionMatrix.elements;
    let sig = this.canvas.clientWidth * 7 + this.canvas.clientHeight * 13;
    for (let i = 0; i < 16; i++) sig += a[i] * (i + 1) + b[i] * (i + 17);
    const figs = this.mannequinMgr.figures.filter((f) => f.visible !== false && f.skinnedMesh);
    for (const fig of figs) {
      const st = this._state(fig);
      fig.rootGroup.updateMatrixWorld();
      this._checkPose(fig, st);
      sig += st.poseVer * 1e-3 + figs.indexOf(fig);
    }
    const now = performance.now();
    if (sig !== this._pwSig) {
      this._pwSig = sig;
      this._pwAt = now;
      this._pwDone = false;
      return;
    }
    if (this._pwDone || now - this._pwAt < 300) return;
    for (const fig of figs) {
      const st = this._state(fig);
      const before = st.grid;
      this._grid(fig);
      if (st.grid !== before) return; // built one this frame
    }
    this._pwDone = true;
  }

  // ------------------------------------------------------------------ UI
  bindUI() {
    const $ = (id) => document.getElementById(id);
    this.ui = {
      btn: $('btn-paint'),
      bar: $('paint-bar'),
      swatches: $('paint-swatches'),
      custom: $('paint-color'),
      erase: $('paint-erase'),
      width: $('paint-width'),
      widthVal: $('paint-width-val'),
      visible: $('paint-visible'),
      penOnly: $('paint-pen-only'),
      clear: $('paint-clear'),
      done: $('paint-done'),
    };
    const u = this.ui;
    if (!u.btn || !u.bar) return;
    u.btn.addEventListener('click', () => this.toggle());
    u.done.addEventListener('click', () => this.setActive(false));
    for (const c of PAINT_COLORS) {
      const b = document.createElement('button');
      b.className = 'paint-swatch';
      b.dataset.color = c;
      b.style.setProperty('--sw', c);
      b.title = c;
      b.setAttribute('aria-label', `颜色 ${c}`);
      b.addEventListener('click', () => this.setColor(c));
      u.swatches.appendChild(b);
    }
    u.custom.addEventListener('input', () => this.setColor(u.custom.value));
    u.erase.addEventListener('click', () => this.setMode(this.mode === 'erase' ? 'draw' : 'erase'));
    u.width.addEventListener('input', () => this.setWidthMm(Number(u.width.value)));
    u.visible.addEventListener('click', () => this.setVisible(!this.visible));
    u.penOnly.addEventListener('click', () => {
      this.penOnly = !this.penOnly;
      this._syncUI();
    });
    u.clear.addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      const mine = fig ? this.strokesOf(fig.id).length : 0;
      if (!this.strokes.length) return this.toast('还没有笔画');
      const all = this.mannequinMgr.figures.length > 1 && !mine;
      const n = this.clear(all || !fig ? null : fig.id);
      this.toast(`已清除 ${n} 条笔画（可撤销）`);
    });
    this._syncUI();
  }

  _syncUI() {
    const u = this.ui;
    if (!u || !u.btn) return;
    u.btn.classList.toggle('active', this.active);
    u.btn.setAttribute('aria-pressed', String(this.active));
    u.bar.hidden = !this.active;
    for (const b of u.swatches.children) b.classList.toggle('active', this.mode === 'draw' && b.dataset.color === this.color);
    u.custom.value = this.color;
    u.erase.classList.toggle('active', this.mode === 'erase');
    const mm = Math.round(this.width * 10000) / 10;
    u.width.value = String(mm);
    u.widthVal.textContent = `${mm} mm`;
    u.visible.classList.toggle('active', !this.visible);
    u.visible.textContent = this.visible ? '隐藏笔画' : '显示笔画';
    u.penOnly.hidden = !this._penSeen;
    u.penOnly.classList.toggle('active', this.penOnly);
    this.canvas.classList.toggle('paint-erase', this.active && this.mode === 'erase');
  }

  // ------------------------------------------------------------------ pointer input
  _canvasXY(e) {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  _down(e) {
    if (!this.active || e._fromTouchGestures) return;
    if (e.target !== this.canvas) return;
    if (e.button !== 0 || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (this._live || this._erase) return;
    if (e.pointerType === 'pen' && !this._penSeen) {
      this._penSeen = true;
      this.penOnly = true;
      this._syncUI();
      this.toast('检测到触控笔：现在只用笔画，手指用来转镜头（画笔栏可改）');
    }
    if (e.pointerType === 'touch' && this.penOnly) return;
    const [x, y] = this._canvasXY(e);
    const hit = this._pickAny(x, y);
    if (!hit) return; // empty space: the camera orbits as usual
    e.stopImmediatePropagation();
    e.preventDefault();
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch (_) {
      /* synthetic events have no active pointer */
    }
    if (this.mode === 'erase') {
      this._erase = { pointerId: e.pointerId, x, y, changed: 0 };
      this._eraseAt(x, y);
      return;
    }
    const pen = e.pointerType === 'pen';
    this._live = { pointerId: e.pointerId, fig: hit.fig, segs: [[]], sx: x, sy: y, lx: x, ly: y, pen, color: this.color, width: this.width };
    this._addPoint(hit, pen ? e.pressure : null);
    this._rebuildLive();
  }

  _move(e) {
    const L = this._live;
    const E = this._erase;
    if ((!L || e.pointerId !== L.pointerId) && (!E || e.pointerId !== E.pointerId)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    const evs = list.length ? list : [e];
    if (E) {
      for (const ev of evs) {
        const [x, y] = this._canvasXY(ev);
        this._eraseAlong(E, x, y);
      }
      return;
    }
    for (const ev of evs) {
      const [rx, ry] = this._canvasXY(ev);
      // light smoothing against hand jitter
      L.sx += (rx - L.sx) * 0.6;
      L.sy += (ry - L.sy) * 0.6;
      const dx = L.sx - L.lx;
      const dy = L.sy - L.ly;
      const d = Math.hypot(dx, dy);
      const steps = Math.floor(d / SAMPLE_PX);
      for (let k = 1; k <= steps; k++) {
        const x = L.lx + (dx * k) / Math.max(steps, 1);
        const y = L.ly + (dy * k) / Math.max(steps, 1);
        this._sample(x, y, L.pen ? ev.pressure : null);
      }
      if (steps > 0) {
        L.lx = L.sx;
        L.ly = L.sy;
      }
    }
    this._rebuildLive();
  }

  _up(e, cancelled) {
    const L = this._live;
    const E = this._erase;
    if ((!L || e.pointerId !== L.pointerId) && (!E || e.pointerId !== E.pointerId)) return;
    // the pointer was ours from pointerdown on, nobody else saw it: keep its up / cancel (also the one
    // TouchGestures sends when a second finger lands) away from the orbit / joint controls
    e.stopImmediatePropagation();
    e.preventDefault();
    try {
      this.canvas.releasePointerCapture(e.pointerId);
    } catch (_) {
      /* not captured */
    }
    if (E) {
      this._erase = null;
      if (E.changed && !cancelled) this.onCommit();
      return;
    }
    this._live = null;
    this._clearLiveMesh();
    if (cancelled) return;
    const segs = L.segs.filter((s) => s.length >= 2);
    if (!segs.length && L.segs.length === 1 && L.segs[0].length === 1) segs.push(L.segs[0]); // a tap = a dot
    if (!segs.length) return;
    const fig = L.fig;
    const rest = this._rest(fig);
    const add = segs.map((pts) => this._strokeFromPoints(fig, rest, pts, L));
    this.strokes = this.strokes.concat(add);
    this.stats.strokes += add.length;
    this._changed();
    this.onCommit();
  }

  _abortLive() {
    if (this._live) {
      this._live = null;
      this._clearLiveMesh();
    }
    if (this._erase) {
      const changed = this._erase.changed;
      this._erase = null;
      if (changed) this.onCommit();
    }
  }

  _sample(x, y, pressure) {
    const L = this._live;
    const hit = this._pick(L.fig, x, y);
    const seg = L.segs[L.segs.length - 1];
    if (!hit) {
      if (seg.length) L.segs.push([]);
      return;
    }
    if (seg.length) {
      const last = seg[seg.length - 1];
      const d = last.P.distanceTo(hit.point);
      if (d < Math.max(0.0012, L.width * 0.3)) return;
      // a jump in depth (e.g. from an arm in front onto the torso behind): start a new segment
      if (d > this._worldPerPx(hit.point) * SAMPLE_PX * 6 + 0.006) L.segs.push([]);
    }
    this._addPoint(hit, pressure);
  }

  _addPoint(hit, pressure) {
    const L = this._live;
    const pm = pressure == null ? null : THREE.MathUtils.clamp(0.25 + 1.1 * pressure, 0.3, 1.35);
    L.segs[L.segs.length - 1].push({ f: hit.face, b: hit.bary, P: hit.point, N: hit.normal, pm });
  }

  _strokeFromPoints(fig, rest, pts, L) {
    const f = [];
    const b = [];
    const r = [];
    const idx = fig.skinnedMesh.geometry.index.array;
    for (const q of pts) {
      f.push(q.f);
      b.push(ROUND(q.b[0], 1e5), ROUND(q.b[1], 1e5));
      const w = [q.b[0], q.b[1], 1 - q.b[0] - q.b[1]];
      for (let ax = 0; ax < 3; ax++) {
        let s = 0;
        for (let k = 0; k < 3; k++) s += w[k] * rest.rel[idx[q.f * 3 + k] * 3 + ax];
        r.push(ROUND(s, 1e5));
      }
    }
    const p = L.pen ? pts.map((q) => ROUND(q.pm ?? 1, 100)) : null;
    return { id: newStrokeId(), fig: fig.id, m: fig.modelKey, c: L.color, w: ROUND(L.width, 1e5), f, b, r, p };
  }

  // ------------------------------------------------------------------ eraser
  _eraseAlong(E, x, y) {
    const dx = x - E.x;
    const dy = y - E.y;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 4));
    for (let k = 1; k <= steps; k++) this._eraseAt(E.x + (dx * k) / steps, E.y + (dy * k) / steps);
    E.x = x;
    E.y = y;
  }

  /** Remove stroke points within the eraser radius that are on the visible (front) surface; split strokes. */
  _eraseAt(x, y) {
    const cam = this.studioScene.camera;
    const rect = this.canvas.getBoundingClientRect();
    const R = Math.max(10, this.width / this._worldPerPx(this.studioScene.controls.target) * 0.75);
    const camPos = cam.getWorldPosition(new THREE.Vector3());
    let changed = 0;
    const next = [];
    for (const s of this.strokes) {
      const fig = this.mannequinMgr.getFigure(s.fig);
      const st = this._fs.get(s.fig);
      const W = st && st.world.get(s.id);
      if (!fig || fig.visible === false || !W) {
        next.push(s);
        continue;
      }
      let kill = null;
      const n = s.f.length;
      for (let i = 0; i < n; i++) {
        _v.set(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]).project(cam);
        const px = (_v.x * 0.5 + 0.5) * rect.width;
        const py = (0.5 - _v.y * 0.5) * rect.height;
        if (Math.hypot(px - x, py - y) > R) continue;
        const front = this._pick(fig, px, py);
        if (front) {
          const dp = camPos.distanceTo(_v.set(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]));
          if (dp > camPos.distanceTo(front.point) + 0.012) continue; // behind the body: keep
        }
        (kill || (kill = new Uint8Array(n)))[i] = 1;
      }
      if (!kill) {
        next.push(s);
        continue;
      }
      changed++;
      let i = 0;
      while (i < n) {
        if (kill[i]) {
          i++;
          continue;
        }
        let j = i;
        while (j < n && !kill[j]) j++;
        if (j - i >= 2) next.push(this._slice(s, i, j));
        i = j;
      }
    }
    if (changed) {
      this.strokes = next;
      this.stats.erased += changed;
      if (this._erase) this._erase.changed += changed;
      this._changed();
      this.sync(); // keep world positions current for the next eraser sample
    }
    return changed;
  }

  _slice(s, i, j) {
    return {
      ...s,
      id: newStrokeId(),
      f: s.f.slice(i, j),
      b: s.b.slice(i * 2, j * 2),
      r: s.r ? s.r.slice(i * 3, j * 3) : s.r,
      p: s.p ? s.p.slice(i, j) : null,
    };
  }

  // ------------------------------------------------------------------ picking
  _state(fig) {
    let st = this._fs.get(fig.id);
    if (!st) {
      st = { mesh: null, ver: -1, poseVer: 0, poseBuf: null, buf: null, stamp: null, stampN: 0, world: new Map(), grid: null, modelKey: fig.modelKey };
      this._fs.set(fig.id, st);
    }
    if (st.modelKey !== fig.modelKey || (st.buf && st.buf.length !== fig.skinnedMesh.geometry.attributes.position.count * 3)) {
      st.modelKey = fig.modelKey;
      st.buf = null;
      st.stamp = null;
      st.grid = null;
      st.poseBuf = null;
      st.ver = -1;
    }
    return st;
  }

  /** Bumps st.poseVer when any bone, the root, the correctives or the skinning blend changed. */
  _checkPose(fig, st) {
    const mesh = fig.skinnedMesh;
    const bones = mesh.skeleton.bones;
    const infl = mesh.morphTargetInfluences || [];
    const len = bones.length * 16 + 16 + infl.length + 1;
    if (!st.poseBuf || st.poseBuf.length !== len) {
      st.poseBuf = new Float64Array(len);
      st.poseBuf[0] = NaN;
    }
    const P = st.poseBuf;
    let changed = false;
    let i = 0;
    const put = (x) => {
      if (P[i] !== x) {
        P[i] = x;
        changed = true;
      }
      i++;
    };
    for (const b of bones) {
      const e = b.matrixWorld.elements;
      for (let k = 0; k < 16; k++) put(e[k]);
    }
    const me = mesh.matrixWorld.elements;
    for (let k = 0; k < 16; k++) put(me[k]);
    for (const x of infl) put(x);
    put(this._dqsBlend());
    if (changed) st.poseVer++;
    return changed;
  }

  _dqsBlend() {
    return SKINNING_UNIFORMS.uDQSBlend.value;
  }

  _camKey(cam, rect) {
    const a = cam.matrixWorld.elements;
    const b = cam.projectionMatrix.elements;
    let s = `${rect.width}x${rect.height}`;
    for (let k = 0; k < 16; k++) s += `,${a[k]},${b[k]}`;
    return s;
  }

  /** Screen-space triangle bins of one figure for the current pose and camera (cached). */
  _grid(fig) {
    const st = this._state(fig);
    const cam = this.studioScene.camera;
    cam.updateMatrixWorld();
    fig.rootGroup.updateMatrixWorld(true);
    this._checkPose(fig, st);
    const rect = this.canvas.getBoundingClientRect();
    const camKey = this._camKey(cam, rect);
    if (st.grid && st.grid.poseVer === st.poseVer && st.grid.camKey === camKey) return st.grid;
    const t0 = performance.now();
    const mesh = fig.skinnedMesh;
    const geom = mesh.geometry;
    const n = geom.attributes.position.count;
    const W = st.grid && st.grid.W.length === n * 3 ? st.grid.W : new Float32Array(n * 3);
    skinVerticesWorld(mesh, W);
    const PV = _m.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse).elements;
    const SX = new Float32Array(n);
    const SY = new Float32Array(n);
    const SZ = new Float32Array(n);
    const SW = new Float32Array(n);
    const w = rect.width;
    const h = rect.height;
    for (let i = 0; i < n; i++) {
      const x = W[i * 3];
      const y = W[i * 3 + 1];
      const z = W[i * 3 + 2];
      const cw = PV[3] * x + PV[7] * y + PV[11] * z + PV[15];
      SW[i] = cw;
      if (cw <= 1e-6) continue;
      SX[i] = ((PV[0] * x + PV[4] * y + PV[8] * z + PV[12]) / cw * 0.5 + 0.5) * w;
      SY[i] = (0.5 - (PV[1] * x + PV[5] * y + PV[9] * z + PV[13]) / cw * 0.5) * h;
      SZ[i] = (PV[2] * x + PV[6] * y + PV[10] * z + PV[14]) / cw;
    }
    const idx = geom.index.array;
    const nt = idx.length / 3;
    const gw = Math.max(1, Math.ceil(w / CELL_PX));
    const gh = Math.max(1, Math.ceil(h / CELL_PX));
    const count = new Int32Array(gw * gh + 1);
    const box = new Int32Array(nt * 4);
    for (let t = 0; t < nt; t++) {
      const a = idx[t * 3];
      const b = idx[t * 3 + 1];
      const c = idx[t * 3 + 2];
      box[t * 4] = -1;
      if (SW[a] <= 1e-6 || SW[b] <= 1e-6 || SW[c] <= 1e-6) continue;
      const x0 = Math.max(0, Math.floor(Math.min(SX[a], SX[b], SX[c]) / CELL_PX));
      const x1 = Math.min(gw - 1, Math.floor(Math.max(SX[a], SX[b], SX[c]) / CELL_PX));
      const y0 = Math.max(0, Math.floor(Math.min(SY[a], SY[b], SY[c]) / CELL_PX));
      const y1 = Math.min(gh - 1, Math.floor(Math.max(SY[a], SY[b], SY[c]) / CELL_PX));
      if (x0 > x1 || y0 > y1) continue;
      box[t * 4] = x0;
      box[t * 4 + 1] = x1;
      box[t * 4 + 2] = y0;
      box[t * 4 + 3] = y1;
      for (let gy = y0; gy <= y1; gy++) for (let gx = x0; gx <= x1; gx++) count[gy * gw + gx + 1]++;
    }
    for (let k = 1; k < count.length; k++) count[k] += count[k - 1];
    const fill = count.slice(0, gw * gh);
    const list = new Int32Array(count[gw * gh]);
    for (let t = 0; t < nt; t++) {
      if (box[t * 4] < 0) continue;
      for (let gy = box[t * 4 + 2]; gy <= box[t * 4 + 3]; gy++) {
        for (let gx = box[t * 4]; gx <= box[t * 4 + 1]; gx++) list[fill[gy * gw + gx]++] = t;
      }
    }
    st.grid = { poseVer: st.poseVer, camKey, W, SX, SY, SZ, SW, gw, gh, start: count, list, idx };
    this.stats.gridMs = Math.round((performance.now() - t0) * 10) / 10;
    return st.grid;
  }

  /** Front-most triangle of `fig` under canvas point (x, y): { fig, face, bary, point, normal, z } or null. */
  _pick(fig, x, y) {
    const G = this._grid(fig);
    const gx = Math.floor(x / CELL_PX);
    const gy = Math.floor(y / CELL_PX);
    if (gx < 0 || gy < 0 || gx >= G.gw || gy >= G.gh) return null;
    const cell = gy * G.gw + gx;
    const { SX, SY, SZ, SW, idx, list } = G;
    let best = null;
    let bestZ = Infinity;
    const eps = 1e-6;
    for (let k = G.start[cell]; k < G.start[cell + 1]; k++) {
      const t = list[k];
      const a = idx[t * 3];
      const b = idx[t * 3 + 1];
      const c = idx[t * 3 + 2];
      const d = (SY[b] - SY[c]) * (SX[a] - SX[c]) + (SX[c] - SX[b]) * (SY[a] - SY[c]);
      if (Math.abs(d) < 1e-9) continue;
      const l1 = ((SY[b] - SY[c]) * (x - SX[c]) + (SX[c] - SX[b]) * (y - SY[c])) / d;
      const l2 = ((SY[c] - SY[a]) * (x - SX[c]) + (SX[a] - SX[c]) * (y - SY[c])) / d;
      const l3 = 1 - l1 - l2;
      if (l1 < -eps || l2 < -eps || l3 < -eps) continue;
      const z = l1 * SZ[a] + l2 * SZ[b] + l3 * SZ[c];
      if (z < -1 || z >= bestZ) continue;
      bestZ = z;
      best = [t, l1, l2, l3];
    }
    if (!best) return null;
    const [t, l1, l2, l3] = best;
    const a = idx[t * 3];
    const b = idx[t * 3 + 1];
    const c = idx[t * 3 + 2];
    // perspective-correct barycentrics
    let u = l1 / G.SW[a];
    let v = l2 / G.SW[b];
    let q = l3 / G.SW[c];
    const s = u + v + q;
    u /= s;
    v /= s;
    q /= s;
    const W = G.W;
    _a.fromArray(W, a * 3);
    _b.fromArray(W, b * 3);
    _c.fromArray(W, c * 3);
    const point = new THREE.Vector3().addScaledVector(_a, u).addScaledVector(_b, v).addScaledVector(_c, q);
    const normal = new THREE.Vector3().subVectors(_b, _a).cross(_v.subVectors(_c, _a)).normalize();
    return { fig, face: t, bary: [u, v, q], point, normal, z: bestZ };
  }

  /** Front-most hit over all visible figures (cheap screen bounding box of the bones first). */
  _pickAny(x, y) {
    const cam = this.studioScene.camera;
    const rect = this.canvas.getBoundingClientRect();
    let best = null;
    for (const fig of this.mannequinMgr.figures) {
      if (fig.visible === false || !fig.skinnedMesh) continue;
      fig.rootGroup.updateMatrixWorld(true);
      let x0 = Infinity;
      let x1 = -Infinity;
      let y0 = Infinity;
      let y1 = -Infinity;
      let behind = false;
      for (const b of Object.values(fig.bones)) {
        b.getWorldPosition(_v);
        _v.project(cam);
        if (_v.z > 1) behind = true;
        const px = (_v.x * 0.5 + 0.5) * rect.width;
        const py = (0.5 - _v.y * 0.5) * rect.height;
        x0 = Math.min(x0, px);
        x1 = Math.max(x1, px);
        y0 = Math.min(y0, py);
        y1 = Math.max(y1, py);
      }
      const pad = 0.18 * Math.max(x1 - x0, y1 - y0) + 24;
      if (!behind && (x < x0 - pad || x > x1 + pad || y < y0 - pad || y > y1 + pad)) continue;
      const hit = this._pick(fig, x, y);
      if (hit && (!best || hit.z < best.z)) best = hit;
    }
    return best;
  }

  _worldPerPx(point) {
    const cam = this.studioScene.camera;
    const h = this.canvas.getBoundingClientRect().height || 1;
    if (cam.isOrthographicCamera) return (cam.top - cam.bottom) / (cam.zoom || 1) / h;
    const d = cam.getWorldPosition(_v).distanceTo(point);
    return (2 * d * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / (cam.zoom || 1) / h;
  }

  // ------------------------------------------------------------------ rest space (re-anchoring across models)
  _rest(fig) {
    const key = fig.modelKey;
    let R = this._rests.get(key);
    if (R) return R;
    const mesh = fig.skinnedMesh;
    const sk = mesh.skeleton;
    const bindPos = (bone) => {
      const i = sk.bones.indexOf(bone);
      return i < 0 ? null : new THREE.Vector3().setFromMatrixPosition(_m.copy(sk.boneInverses[i]).invert());
    };
    const pelvis = bindPos(fig.bones.pelvis) || new THREE.Vector3();
    const head = bindPos(fig.bones.head);
    const foot = bindPos(fig.bones.foot_l);
    const H = head && foot ? Math.max(0.3, head.y - foot.y) : 1.5;
    const pos = mesh.geometry.attributes.position;
    const n = pos.count;
    const rel = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      _v.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix).sub(pelvis).divideScalar(H);
      rel[i * 3] = _v.x;
      rel[i * 3 + 1] = _v.y;
      rel[i * 3 + 2] = _v.z;
    }
    R = { key, rel, idx: mesh.geometry.index.array, grid: null };
    this._rests.set(key, R);
    return R;
  }

  _restGrid(R) {
    if (R.grid) return R.grid;
    const cell = 0.015;
    const map = new Map();
    const { rel, idx } = R;
    const nt = idx.length / 3;
    const key = (x, y, z) => (x + 512) * 1048576 + (y + 512) * 1024 + (z + 512);
    for (let t = 0; t < nt; t++) {
      let mnx = Infinity;
      let mny = Infinity;
      let mnz = Infinity;
      let mxx = -Infinity;
      let mxy = -Infinity;
      let mxz = -Infinity;
      for (let k = 0; k < 3; k++) {
        const o = idx[t * 3 + k] * 3;
        mnx = Math.min(mnx, rel[o]);
        mxx = Math.max(mxx, rel[o]);
        mny = Math.min(mny, rel[o + 1]);
        mxy = Math.max(mxy, rel[o + 1]);
        mnz = Math.min(mnz, rel[o + 2]);
        mxz = Math.max(mxz, rel[o + 2]);
      }
      for (let x = Math.floor(mnx / cell); x <= Math.floor(mxx / cell); x++) {
        for (let y = Math.floor(mny / cell); y <= Math.floor(mxy / cell); y++) {
          for (let z = Math.floor(mnz / cell); z <= Math.floor(mxz / cell); z++) {
            const k = key(x, y, z);
            let a = map.get(k);
            if (!a) map.set(k, (a = []));
            a.push(t);
          }
        }
      }
    }
    R.grid = { cell, map, key };
    return R.grid;
  }

  /** Closest triangle of model R to a rest-space point: { f, b:[u,v], dist }. */
  _closestRest(R, x, y, z) {
    const G = this._restGrid(R);
    const p = _v.set(x, y, z);
    const cx = Math.floor(x / G.cell);
    const cy = Math.floor(y / G.cell);
    const cz = Math.floor(z / G.cell);
    let best = null;
    let bestD = Infinity;
    const seen = new Set();
    const q = new THREE.Vector3();
    for (let r = 0; r <= 8; r++) {
      if (best && bestD < (r - 1) * G.cell) break;
      for (let ix = -r; ix <= r; ix++) {
        for (let iy = -r; iy <= r; iy++) {
          for (let iz = -r; iz <= r; iz++) {
            if (Math.max(Math.abs(ix), Math.abs(iy), Math.abs(iz)) !== r) continue;
            const list = G.map.get(G.key(cx + ix, cy + iy, cz + iz));
            if (!list) continue;
            for (const t of list) {
              if (seen.has(t)) continue;
              seen.add(t);
              _tri.a.fromArray(R.rel, R.idx[t * 3] * 3);
              _tri.b.fromArray(R.rel, R.idx[t * 3 + 1] * 3);
              _tri.c.fromArray(R.rel, R.idx[t * 3 + 2] * 3);
              _tri.closestPointToPoint(p, q);
              const d = q.distanceTo(p);
              if (d < bestD) {
                bestD = d;
                const bc = _tri.getBarycoord(q, new THREE.Vector3());
                best = { f: t, b: [bc.x, bc.y], dist: d };
              }
            }
          }
        }
      }
    }
    return best;
  }

  /** The stroke's anchor on this figure's current mesh (remapped through rest space for another model). */
  _anchor(s, fig) {
    if (s.m === fig.modelKey) return s;
    const key = `${s.id}|${fig.modelKey}`;
    let A = this._alt.get(key);
    if (A !== undefined) return A;
    A = null;
    if (Array.isArray(s.r) && s.r.length === s.f.length * 3) {
      const R = this._rest(fig);
      const f = [];
      const b = [];
      for (let i = 0; i < s.f.length; i++) {
        const hit = this._closestRest(R, s.r[i * 3], s.r[i * 3 + 1], s.r[i * 3 + 2]);
        if (!hit) continue;
        f.push(hit.f);
        b.push(hit.b[0], hit.b[1]);
      }
      if (f.length) A = { f, b };
    }
    this._alt.set(key, A);
    return A;
  }

  // ------------------------------------------------------------------ rendering
  _makeMesh() {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.material);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.raycast = () => {};
    mesh.renderOrder = 2;
    mesh.visible = false;
    mesh.userData.paintStrokes = true;
    return mesh;
  }

  _changed() {
    this.version++;
    this.dirty = true;
  }

  _installRenderHook() {
    const r = this.studioScene.renderer;
    const render = r.render.bind(r);
    let depth = 0;
    r.render = (scene, camera) => {
      if (depth === 0 && scene === this.studioScene.scene) {
        try {
          this.sync();
        } catch (err) {
          console.error('[paint] sync failed', err);
        }
      }
      depth++;
      try {
        return render(scene, camera);
      } finally {
        depth--;
      }
    };
  }

  /** Bring every figure's stroke mesh up to date with the current pose / strokes. Cheap when nothing changed. */
  sync() {
    const t0 = performance.now();
    let did = false;
    const figs = this.mannequinMgr.figures;
    const alive = new Set();
    for (const fig of figs) {
      if (!fig.skinnedMesh) continue;
      alive.add(fig.id);
      const st = this._state(fig);
      const strokes = this.strokes.filter((s) => s.fig === fig.id);
      if (!st.mesh) {
        st.mesh = this._makeMesh();
        this.studioScene.scene.add(st.mesh);
      }
      const show = this.visible && fig.visible !== false && strokes.length > 0;
      st.mesh.visible = show;
      if (!strokes.length) {
        if (st.ver !== this.version) {
          st.ver = this.version;
          st.world.clear();
        }
        continue;
      }
      fig.rootGroup.updateMatrixWorld();
      const poseChanged = this._checkPose(fig, st);
      if (!poseChanged && st.ver === this.version && st.builtPose === st.poseVer) continue;
      this._buildFigure(fig, st, strokes);
      st.ver = this.version;
      st.builtPose = st.poseVer;
      did = true;
    }
    for (const [id, st] of this._fs) {
      if (alive.has(id)) continue;
      if (st.mesh) {
        this.studioScene.scene.remove(st.mesh);
        st.mesh.geometry.dispose();
      }
      this._fs.delete(id);
    }
    if (did) this.stats.syncMs = Math.round((performance.now() - t0) * 100) / 100;
  }

  _buildFigure(fig, st, strokes) {
    const mesh = fig.skinnedMesh;
    const geom = mesh.geometry;
    const n = geom.attributes.position.count;
    const idx = geom.index.array;
    if (!st.buf) {
      st.buf = new Float32Array(n * 3);
      st.stamp = new Uint32Array(n);
    }
    st.stampN++;
    const need = [];
    const anchors = strokes.map((s) => this._anchor(s, fig));
    for (const A of anchors) {
      if (!A) continue;
      for (const f of A.f) {
        for (let k = 0; k < 3; k++) {
          const vi = idx[f * 3 + k];
          if (st.stamp[vi] !== st.stampN) {
            st.stamp[vi] = st.stampN;
            need.push(vi);
          }
        }
      }
    }
    skinVerticesWorld(mesh, st.buf, need);
    const items = [];
    st.world.clear();
    for (let i = 0; i < strokes.length; i++) {
      const A = anchors[i];
      if (!A) continue;
      const s = strokes[i];
      const m = A.f.length;
      const P = new Float32Array(m * 3);
      const Nn = new Float32Array(m * 3);
      for (let j = 0; j < m; j++) this._evalPoint(st.buf, idx, A.f[j], A.b[j * 2], A.b[j * 2 + 1], P, Nn, j);
      st.world.set(s.id, P);
      items.push({ P, N: Nn, n: m, w: s.w, pm: s.p && s.p.length === m ? s.p : null, color: s.c });
    }
    this._writeRibbons(st.mesh, items);
  }

  _evalPoint(W, idx, f, u, v, P, Nn, j) {
    const a = idx[f * 3] * 3;
    const b = idx[f * 3 + 1] * 3;
    const c = idx[f * 3 + 2] * 3;
    const q = 1 - u - v;
    for (let ax = 0; ax < 3; ax++) P[j * 3 + ax] = W[a + ax] * u + W[b + ax] * v + W[c + ax] * q;
    _a.fromArray(W, a);
    _b.fromArray(W, b).sub(_a);
    _c.fromArray(W, c).sub(_a);
    _b.cross(_c).normalize();
    Nn[j * 3] = _b.x;
    Nn[j * 3 + 1] = _b.y;
    Nn[j * 3 + 2] = _b.z;
  }

  _rebuildLive() {
    const L = this._live;
    if (!L) return;
    const items = [];
    for (const seg of L.segs) {
      if (!seg.length) continue;
      const m = seg.length;
      const P = new Float32Array(m * 3);
      const Nn = new Float32Array(m * 3);
      for (let j = 0; j < m; j++) {
        seg[j].P.toArray(P, j * 3);
        seg[j].N.toArray(Nn, j * 3);
      }
      items.push({ P, N: Nn, n: m, w: L.width, pm: L.pen ? seg.map((q) => q.pm ?? 1) : null, color: L.color });
    }
    this._writeRibbons(this.liveMesh, items);
    this.liveMesh.visible = items.length > 0;
    this.dirty = true;
  }

  _clearLiveMesh() {
    this.liveMesh.visible = false;
    this.dirty = true;
  }

  /** Surface ribbons: 2 vertices per point (dots: an octagon), lifted a little off the skin along the normal. */
  _writeRibbons(mesh, items) {
    let nv = 0;
    let ni = 0;
    for (const it of items) {
      if (it.n === 1) {
        nv += 9;
        ni += 24;
      } else {
        nv += it.n * 2;
        ni += (it.n - 1) * 6;
      }
    }
    let geo = mesh.geometry;
    const pos = geo.attributes.position;
    if (!pos || pos.count !== nv || !geo.index || geo.index.count !== ni) {
      geo.dispose();
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(nv * 3), 3));
      geo.setIndex(new THREE.BufferAttribute(nv > 65535 ? new Uint32Array(ni) : new Uint16Array(ni), 1));
      mesh.geometry = geo;
    }
    const PO = geo.attributes.position.array;
    const CO = geo.attributes.color.array;
    const IX = geo.index.array;
    const col = new THREE.Color();
    const T = new THREE.Vector3();
    const N = new THREE.Vector3();
    const S = new THREE.Vector3();
    const P = new THREE.Vector3();
    let vo = 0;
    let io = 0;
    for (const it of items) {
      col.set(it.color);
      const n = it.n;
      const lift = 0.0005 + 0.06 * it.w;
      const nrm = (j, out) => {
        // smoothed normal (neighbours) so the ribbon does not flicker across small triangles
        out.set(0, 0, 0);
        for (let d = -1; d <= 1; d++) {
          const k = THREE.MathUtils.clamp(j + d, 0, n - 1);
          out.x += it.N[k * 3] * (d === 0 ? 2 : 1);
          out.y += it.N[k * 3 + 1] * (d === 0 ? 2 : 1);
          out.z += it.N[k * 3 + 2] * (d === 0 ? 2 : 1);
        }
        return out.normalize();
      };
      const base = vo;
      if (n === 1) {
        P.fromArray(it.P, 0);
        nrm(0, N);
        T.set(1, 0, 0);
        if (Math.abs(N.x) > 0.9) T.set(0, 1, 0);
        S.crossVectors(N, T).normalize();
        T.crossVectors(S, N).normalize();
        const r = it.w * 0.5 * (it.pm ? it.pm[0] : 1);
        P.addScaledVector(N, lift);
        P.toArray(PO, vo * 3);
        col.toArray(CO, vo * 3);
        vo++;
        for (let k = 0; k < 8; k++) {
          const ang = (k / 8) * Math.PI * 2;
          _v.copy(P).addScaledVector(T, Math.cos(ang) * r).addScaledVector(S, Math.sin(ang) * r);
          _v.toArray(PO, vo * 3);
          col.toArray(CO, vo * 3);
          vo++;
          IX[io++] = base;
          IX[io++] = base + 1 + k;
          IX[io++] = base + 1 + ((k + 1) % 8);
        }
        continue;
      }
      for (let j = 0; j < n; j++) {
        const j0 = Math.max(0, j - 1);
        const j1 = Math.min(n - 1, j + 1);
        T.set(it.P[j1 * 3] - it.P[j0 * 3], it.P[j1 * 3 + 1] - it.P[j0 * 3 + 1], it.P[j1 * 3 + 2] - it.P[j0 * 3 + 2]);
        nrm(j, N);
        S.crossVectors(N, T);
        if (S.lengthSq() < 1e-14) S.set(0, 1, 0).cross(N);
        S.normalize();
        // taper the first / last 2 mm so the ends look drawn, not cut
        let half = it.w * 0.5 * (it.pm ? it.pm[j] : 1);
        const endT = Math.min(j, n - 1 - j);
        if (endT === 0) half *= 0.55;
        else if (endT === 1) half *= 0.85;
        P.fromArray(it.P, j * 3).addScaledVector(N, lift);
        _v.copy(P).addScaledVector(S, half).toArray(PO, vo * 3);
        col.toArray(CO, vo * 3);
        vo++;
        _v.copy(P).addScaledVector(S, -half).toArray(PO, vo * 3);
        col.toArray(CO, vo * 3);
        vo++;
        if (j < n - 1) {
          const a = base + j * 2;
          IX[io++] = a;
          IX[io++] = a + 1;
          IX[io++] = a + 2;
          IX[io++] = a + 1;
          IX[io++] = a + 3;
          IX[io++] = a + 2;
        }
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    geo.index.needsUpdate = true;
    geo.setDrawRange(0, ni);
    this.dirty = true;
  }
}
