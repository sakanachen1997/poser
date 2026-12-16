/**
 * iPad / touch-screen gestures (v10.13).
 *
 * OrbitControls already maps two fingers to dolly + pan, but only while both fingers land on empty canvas: a
 * finger on the body or on a joint handle starts a joint / figure drag first, which disables the controls, and
 * the pinch was lost. Here every touch pointer is watched at the window (capture phase, ahead of all other
 * listeners). As soon as a second finger lands in the 3D view, whatever the first finger started is cancelled
 * (and undone if it had already changed the pose) and the two fingers drive the camera:
 *   - pinch: zoom (perspective: camera distance; orthographic: camera.zoom), clamped like OrbitControls
 *   - both fingers moving: pan (the scene follows the fingers, at the orbit target's depth)
 *   - two-finger tap: undo; three-finger tap: redo (the Procreate / Clip Studio convention)
 * A single-finger double tap is turned into a dblclick on what was tapped (set orbit pivot, pin a wrist /
 * ankle, reset a floating panel), since iPadOS Safari does not reliably send one.
 * Safari's own page pinch-zoom (gesturestart) is blocked.
 */
import * as THREE from 'three';

const TAP_MS = 280; // a tap: all fingers down and up within this time...
const TAP_SLOP_PX = 10; // ...each moving less than this
const ENGAGE_PX = 4; // two-finger movement before the camera starts to follow (keeps taps from nudging it)
const DOUBLE_TAP_MS = 350;
const DOUBLE_TAP_PX = 30;

/**
 * Stop OrbitControls' damping momentum (a one-finger flick keeps the view spinning): with damping off, update()
 * applies the pending per-frame delta once and zeroes it.
 */
export function stopOrbitInertia(controls) {
  if (!controls.enableDamping) return;
  controls.enableDamping = false;
  controls.update();
  controls.enableDamping = true;
}

/** True when `el` is part of the 3D view (canvas or the joint-handle overlay), not a panel or button. */
function inViewport(el, canvas, overlay) {
  if (!el || !el.closest) return false;
  return el === canvas || (overlay && overlay.contains(el));
}

export class TouchGestures {
  /**
   * @param {object} o
   * @param {import('./scene.js').StudioScene} o.studioScene
   * @param {HTMLElement} o.overlay joint-handle overlay
   * @param {() => object|null} o.transformControls current TransformControls (to end a gizmo drag)
   * @param {{ index: number }} o.history
   * @param {() => void} o.undo
   * @param {() => void} o.redo
   * @param {(msg: string) => void} [o.toast]
   */
  constructor({ studioScene, overlay, transformControls, history, undo, redo, toast }) {
    this.S = studioScene;
    this.canvas = studioScene.canvas;
    this.overlay = overlay;
    this.getTransformControls = transformControls;
    this.history = history;
    this.undo = undo;
    this.redo = redo;
    this.toast = toast || (() => {});
    this.pointers = new Map(); // pointerId -> { x, y, x0, y0, target, t0 }
    this.gesture = null;
    this.lastTap = null;
    this.lastSyntheticDblAt = -1e9;
    this.stats = { pinches: 0, pans: 0, undos: 0, redos: 0, cancelled: 0, doubleTaps: 0 };

    const opts = { capture: true, passive: false };
    window.addEventListener('pointerdown', (e) => this._down(e), opts);
    window.addEventListener('pointermove', (e) => this._move(e), opts);
    window.addEventListener('pointerup', (e) => this._up(e, false), opts);
    window.addEventListener('pointercancel', (e) => this._up(e, true), opts);
    // A native dblclick right after the one made from a double tap would fire the action twice
    window.addEventListener(
      'dblclick',
      (e) => {
        if (e.isTrusted && performance.now() - this.lastSyntheticDblAt < 500) {
          e.stopImmediatePropagation();
          e.preventDefault();
        }
      },
      opts
    );
    // iPadOS Safari zooms the whole page on pinch (it ignores user-scalable=no)
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
      document.addEventListener(type, (e) => e.preventDefault(), opts);
    }
  }

  _isOurs(e) {
    return e.pointerType === 'touch' && !e._fromTouchGestures;
  }

  _down(e) {
    if (!this._isOurs(e)) return;
    if (e.isPrimary) {
      // first finger of a new touch sequence: drop anything left over from a lost pointerup
      this.pointers.clear();
      this.gesture = null;
    }
    const now = performance.now();
    const entry = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, target: e.target, t0: now };
    if (this.gesture) {
      // third (or later) finger during a gesture: count it for the three-finger tap, nobody else sees it
      this.pointers.set(e.pointerId, entry);
      this.gesture.maxFingers = Math.max(this.gesture.maxFingers, this.pointers.size);
      e.stopImmediatePropagation();
      e.preventDefault();
      return;
    }
    if (this.pointers.size === 0) {
      this.historyAtFirstDown = this.history.index;
      this.pointers.set(e.pointerId, entry);
      return; // one finger: let the app handle it (orbit, joint drag, tap select ...)
    }
    if (this.pointers.size === 1) {
      const [firstId, first] = [...this.pointers.entries()][0];
      if (!inViewport(first.target, this.canvas, this.overlay) || !inViewport(e.target, this.canvas, this.overlay)) {
        this.pointers.set(e.pointerId, entry);
        return; // a finger on a panel / slider: not a view gesture
      }
      this.pointers.set(e.pointerId, entry);
      e.stopImmediatePropagation();
      e.preventDefault();
      this._startGesture(firstId, first, now);
    }
  }

  _startGesture(firstId, first, now) {
    // End whatever the first finger started, as if the touch had been cancelled
    const cancel = new PointerEvent('pointercancel', {
      pointerId: firstId,
      pointerType: 'touch',
      isPrimary: true,
      bubbles: true,
      clientX: first.x,
      clientY: first.y,
    });
    cancel._fromTouchGestures = true;
    const targets = new Set([first.target, this.canvas]);
    for (const t of targets) {
      if (t && t.isConnected) t.dispatchEvent(cancel);
    }
    const tc = this.getTransformControls && this.getTransformControls();
    if (tc && tc.dragging) tc.pointerUp({ x: 0, y: 0, button: 0 });
    for (const t of targets) {
      try {
        if (t && t.hasPointerCapture && t.hasPointerCapture(firstId)) t.releasePointerCapture(firstId);
      } catch (_) {
        /* not captured */
      }
    }
    // The first finger may already have moved a joint / the figure (committed on cancel): take it back
    let undone = false;
    while (this.history.index > this.historyAtFirstDown) {
      this.undo();
      undone = true;
    }
    if (undone) this.stats.cancelled++;
    this.S.tweenState = null;
    stopOrbitInertia(this.S.controls);
    const [a, b] = [...this.pointers.values()];
    this.gesture = {
      t0: Math.min(a.t0, b.t0),
      maxFingers: 2,
      engaged: false,
      undoneFirst: undone,
      prevDist: Math.hypot(a.x - b.x, a.y - b.y),
      prevMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      zoomed: false,
      panned: false,
    };
  }

  _move(e) {
    if (!this._isOurs(e)) return;
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    p.x = e.clientX;
    p.y = e.clientY;
    const g = this.gesture;
    if (!g) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (this.pointers.size < 2) return;
    const [a, b] = [...this.pointers.values()];
    const dist = Math.hypot(a.x - b.x, a.y - b.y);
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (!g.engaged) {
      const travel = Math.max(...[...this.pointers.values()].map((q) => Math.hypot(q.x - q.x0, q.y - q.y0)));
      if (travel < ENGAGE_PX) return;
      // from here on the view follows, measured from where the fingers were when the gesture began (fingers
      // report one at a time, so re-basing here would bake one finger's half-step into the zoom)
      g.engaged = true;
    }
    if (g.prevDist > 1 && dist > 1) {
      const factor = g.prevDist / dist; // fingers apart -> factor < 1 -> closer
      if (Math.abs(factor - 1) > 1e-4) {
        this.zoomBy(factor);
        g.zoomed = true;
      }
    }
    const dx = mid.x - g.prevMid.x;
    const dy = mid.y - g.prevMid.y;
    if (dx || dy) {
      this.panPixels(dx, dy);
      g.panned = true;
    }
    g.prevDist = dist;
    g.prevMid = mid;
  }

  _up(e, cancelled) {
    if (!this._isOurs(e)) return;
    const p = this.pointers.get(e.pointerId);
    if (!p) return;
    this.pointers.delete(e.pointerId);
    const g = this.gesture;
    const now = performance.now();
    if (g) {
      e.stopImmediatePropagation();
      e.preventDefault();
      g.maxTravel = Math.max(g.maxTravel || 0, Math.hypot(p.x - p.x0, p.y - p.y0));
      if (this.pointers.size > 0) return;
      // all fingers lifted: was it a tap?
      this.gesture = null;
      if (g.zoomed) this.stats.pinches++;
      if (g.panned) this.stats.pans++;
      const tap = !cancelled && !g.engaged && now - g.t0 < TAP_MS && g.maxTravel < TAP_SLOP_PX && !g.undoneFirst;
      if (tap && g.maxFingers === 2) {
        this.undo();
        this.stats.undos++;
        this.toast('双指轻点：撤销');
      } else if (tap && g.maxFingers >= 3) {
        this.redo();
        this.stats.redos++;
        this.toast('三指轻点：重做');
      }
      this.lastTap = null;
      return;
    }
    if (cancelled) return;
    // single finger: double tap -> dblclick on what was tapped
    const isTap = now - p.t0 < TAP_MS && Math.hypot(p.x - p.x0, p.y - p.y0) < TAP_SLOP_PX;
    if (!isTap) {
      this.lastTap = null;
      return;
    }
    const last = this.lastTap;
    if (last && now - last.t < DOUBLE_TAP_MS && Math.hypot(p.x - last.x, p.y - last.y) < DOUBLE_TAP_PX && last.target === p.target) {
      this.lastTap = null;
      const target = p.target && p.target.isConnected ? p.target : document.elementFromPoint(p.x, p.y);
      if (target) {
        this.lastSyntheticDblAt = now;
        this.stats.doubleTaps++;
        // after this pointerup's own listeners (tap select) have run
        setTimeout(() => {
          target.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, view: window }));
        }, 0);
      }
    } else {
      this.lastTap = { t: now, x: p.x, y: p.y, target: p.target };
    }
  }

  /** Zoom the view: factor < 1 brings the camera closer (perspective) / magnifies (orthographic). */
  zoomBy(factor) {
    const S = this.S;
    const cam = S.camera;
    const c = S.controls;
    if (cam.isOrthographicCamera) {
      cam.zoom = THREE.MathUtils.clamp(cam.zoom / factor, c.minZoom, c.maxZoom);
      cam.updateProjectionMatrix();
    } else {
      const offset = cam.position.clone().sub(c.target);
      const len = THREE.MathUtils.clamp(offset.length() * factor, c.minDistance, c.maxDistance);
      cam.position.copy(c.target).addScaledVector(offset.normalize(), len);
    }
    c.update();
  }

  /** Move the view so the scene follows the fingers by (dx, dy) CSS pixels (measured at the orbit target). */
  panPixels(dx, dy) {
    const S = this.S;
    const cam = S.camera;
    const c = S.controls;
    const h = this.canvas.getBoundingClientRect().height || 1;
    let mpp;
    if (cam.isOrthographicCamera) {
      mpp = (cam.top - cam.bottom) / cam.zoom / h;
    } else {
      const dist = cam.position.distanceTo(c.target);
      mpp = (2 * dist * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / (cam.zoom || 1) / h;
    }
    const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
    const move = right.multiplyScalar(-dx * mpp).addScaledVector(up, dy * mpp);
    cam.position.add(move);
    c.target.add(move);
    c.update();
  }
}
