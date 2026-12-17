/**
 * v10.18 我的姿势库：把当前人偶的姿势收藏起来（带缩略图），以后一键套用到任何人偶。
 *
 * 存哪儿：
 *   - 用 start.bat（server.ps1）时：projects\p_my_poses.posestudio.json 一个文件（只写 data、不写 meta，
 *     所以不会出现在主页的工程列表里）；换电脑时连同 projects 文件夹一起拷走即可。
 *   - 网页 / iPad：浏览器 IndexedDB 的独立数据库 posestudio-poses（与工程分开）。
 *   - 两边都能「导出姿势库 / 导入姿势库」(.json) 互相搬。
 *
 * 存什么：每个骨骼相对静止姿势的旋转（与 exportFigurePose 的 deltas 相同，含手指）、骨盆偏移、
 * 离地高度（坐在椅子上、腾空），以及当时的腿长。套用到不同身高 / 儿童时，骨盆偏移和离地高度按腿长比例缩放；
 * 位置、朝向、身高、体型滑杆都不动。
 */
import * as THREE from 'three';
import { _framePointsTight, _transformMeshPoints, _renderTransparent } from './thumb_baker.js';

export const POSE_LIBRARY_FORMAT = 'posestudio-poses';
const FILE_ID = 'p_my_poses';
const IDB_NAME = 'posestudio-poses';

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

class IdbBackend {
  constructor() {
    this.kind = 'indexeddb';
    this._mem = null;
    this._dbP = null;
  }

  _db() {
    if (!this._dbP) {
      this._dbP = new Promise((resolve) => {
        if (!('indexedDB' in window)) return resolve(null);
        let req;
        try {
          req = indexedDB.open(IDB_NAME, 1);
        } catch {
          return resolve(null);
        }
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('poses')) req.result.createObjectStore('poses', { keyPath: 'id' });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
        req.onblocked = () => resolve(null);
      }).then((db) => {
        if (!db) {
          this._mem = new Map();
          this.kind = 'memory';
        }
        return db;
      });
    }
    return this._dbP;
  }

  async all() {
    const db = await this._db();
    if (!db) return [...this._mem.values()];
    return reqP(db.transaction('poses').objectStore('poses').getAll());
  }

  async putMany(items) {
    const db = await this._db();
    if (!db) {
      for (const it of items) this._mem.set(it.id, it);
      return;
    }
    const tx = db.transaction('poses', 'readwrite');
    for (const it of items) tx.objectStore('poses').put(it);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async remove(id) {
    const db = await this._db();
    if (!db) {
      this._mem.delete(id);
      return;
    }
    const tx = db.transaction('poses', 'readwrite');
    tx.objectStore('poses').delete(id);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }
}

/** One JSON file through server.ps1 (whole file rewritten on each change; a few hundred KB at most). */
class FileBackend {
  constructor() {
    this.kind = 'file';
    this._items = null;
  }

  async _load() {
    if (this._items) return this._items;
    const res = await fetch(`./api/projects/${FILE_ID}/data`, { cache: 'no-store' });
    if (res.status === 404) this._items = new Map();
    else if (!res.ok) throw new Error(`读取姿势库失败：HTTP ${res.status}`);
    else {
      const doc = await res.json();
      this._items = new Map((doc.poses || []).filter((p) => p && p.id).map((p) => [p.id, p]));
    }
    return this._items;
  }

  async _save() {
    const doc = { format: POSE_LIBRARY_FORMAT, version: 1, savedAt: Date.now(), poses: [...this._items.values()] };
    const res = await fetch(`./api/projects/${FILE_ID}/data`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(doc),
    });
    if (!res.ok) throw new Error(`保存姿势库失败：HTTP ${res.status}`);
  }

  async all() {
    return [...(await this._load()).values()];
  }

  async putMany(items) {
    const m = await this._load();
    for (const it of items) m.set(it.id, it);
    await this._save();
  }

  async remove(id) {
    const m = await this._load();
    m.delete(id);
    await this._save();
  }
}

export class PoseLibrary {
  /** @param {{kind: string}} projectStore the store createProjectStore() picked: 'file' = server.ps1 */
  constructor(projectStore) {
    this.backend = projectStore && projectStore.kind === 'file' ? new FileBackend() : new IdbBackend();
  }

  get kind() {
    return this.backend.kind;
  }

  async list() {
    const all = await this.backend.all();
    return all.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async add(entry) {
    const item = { ...entry, id: entry.id || `pose_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}` };
    item.createdAt = item.createdAt || Date.now();
    await this.backend.putMany([item]);
    return item;
  }

  async rename(id, name) {
    const item = (await this.backend.all()).find((p) => p.id === id);
    if (!item) return null;
    item.name = name;
    await this.backend.putMany([item]);
    return item;
  }

  remove(id) {
    return this.backend.remove(id);
  }

  async exportDoc() {
    return { format: POSE_LIBRARY_FORMAT, version: 1, exportedAt: Date.now(), poses: await this.list() };
  }

  /**
   * Accepts an exported library, or a single pose file from 「导出姿势 JSON」 (it has `deltas`).
   * Poses whose id is already there are skipped. Returns how many were added.
   */
  async importDoc(doc, fallbackName = '导入的姿势') {
    let poses = [];
    if (doc && doc.format === POSE_LIBRARY_FORMAT && Array.isArray(doc.poses)) poses = doc.poses;
    else if (doc && doc.deltas) poses = [{ name: fallbackName, pose: { deltas: doc.deltas, pelvisOffset: doc.pelvisOffset || [0, 0, 0] } }];
    else throw new Error('不是姿势库文件');
    const have = new Set((await this.backend.all()).map((p) => p.id));
    const add = [];
    for (const p of poses) {
      if (!p || !p.pose || !p.pose.deltas) continue;
      if (p.id && have.has(p.id)) continue;
      add.push({ ...p, id: p.id || `pose_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`, createdAt: p.createdAt || Date.now() });
    }
    if (add.length) await this.backend.putMany(add);
    return add.length;
  }
}

// ---------------------------------------------------------------- capture / apply

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();

/** Thigh + calf length in world units: pose-independent size of a figure. */
export function legLength(fig) {
  fig.rootGroup.updateMatrixWorld(true);
  let sum = 0;
  for (const s of ['l', 'r']) {
    const t = fig.bones[`thigh_${s}`];
    const c = fig.bones[`calf_${s}`];
    const f = fig.bones[`foot_${s}`];
    if (!t || !c || !f) continue;
    t.getWorldPosition(_v1);
    c.getWorldPosition(_v2);
    sum += _v1.distanceTo(_v2);
    f.getWorldPosition(_v1);
    sum += _v1.distanceTo(_v2);
  }
  return sum / 2 || 1;
}

/** Lowest point of the posed body above y = 0 (sitting on a chair, mid-air). */
export function figureLift(mgr, fig) {
  fig.rootGroup.updateMatrixWorld(true);
  const mesh = fig.skinnedMesh;
  const count = mesh.geometry.attributes.position.count;
  let minY = Infinity;
  for (let i = 0; i < count; i += 12) {
    mesh.getVertexPosition(i, _v1);
    _v1.applyMatrix4(mesh.matrixWorld);
    if (_v1.y < minY) minY = _v1.y;
  }
  return Number.isFinite(minY) ? minY : 0;
}

export function captureLibraryPose(mgr, fig) {
  const full = mgr.exportFigurePose(fig);
  const lift = figureLift(mgr, fig);
  return {
    gender: fig.gender,
    child: !!fig.isChild,
    age: fig.isChild ? fig.age : null,
    modelKey: fig.modelKey,
    pose: {
      deltas: full.deltas,
      pelvisOffset: full.pelvisOffset,
      lift: Math.abs(lift) < 0.01 ? 0 : Number(lift.toFixed(4)),
      legLen: Number(legLength(fig).toFixed(4)),
      figScale: fig.scale || 1,
    },
  };
}

/**
 * Put a saved pose on `fig`. w in [0, 1] blends from `base` (exportFigurePose taken before the first apply).
 * Bones the saved pose does not name go back to rest; position / facing / size / proportions stay.
 */
export function applyLibraryPose(mgr, fig, entry, w = 1, base = null) {
  const pose = entry && entry.pose;
  if (!fig || !pose || !pose.deltas) return;
  const t = Math.max(0, Math.min(1, w));
  const baseLift = base && typeof base._lift === 'number' ? base._lift : null;
  // size ratio between the figure the pose was saved on and this one
  const legNow = legLength(fig);
  const ratioWorld = pose.legLen ? legNow / pose.legLen : 1;
  const ratioLocal = ratioWorld * ((pose.figScale || 1) / (fig.scale || 1));

  const target = new THREE.Quaternion();
  const from = new THREE.Quaternion();
  for (const [name, bone] of Object.entries(fig.bones)) {
    if (name === 'Root') continue;
    const rest = fig.restQuats[name];
    if (!rest) continue;
    const d = pose.deltas[name];
    target.copy(rest);
    if (d) target.multiply(_q(d));
    if (t >= 1 || !base || !base.deltas) {
      bone.quaternion.copy(target);
    } else {
      from.copy(rest);
      const bd = base.deltas[name];
      if (bd) from.multiply(_q(bd));
      bone.quaternion.slerpQuaternions(from, target, t);
    }
  }
  fig._clavRhythm = undefined;
  if (fig.bones.pelvis && fig.restPos.pelvis) {
    const off = new THREE.Vector3().fromArray(pose.pelvisOffset || [0, 0, 0]).multiplyScalar(ratioLocal);
    if (t < 1 && base && base.pelvisOffset) off.lerp(new THREE.Vector3().fromArray(base.pelvisOffset), 1 - t);
    fig.bones.pelvis.position.copy(fig.restPos.pelvis).add(off);
  }
  mgr.updateTwistBones(fig);
  fig.rootGroup.updateMatrixWorld(true);
  // keep the saved height above the ground (seated on a chair, jumping), scaled to this figure
  let lift = (pose.lift || 0) * ratioWorld;
  if (t < 1 && baseLift != null) lift = baseLift + (lift - baseLift) * t;
  mgr.snapFeetToGround(fig);
  if (Math.abs(lift) > 0.005) {
    fig.rootGroup.position.y += lift;
    fig.rootGroup.updateMatrixWorld(true);
  }
}

function _q(d) {
  return new THREE.Quaternion(d[0], d[1], d[2], d[3]).normalize();
}

// ---------------------------------------------------------------- thumbnail

/**
 * Render `fig` alone, framed tight from its front three-quarter, onto a 192 px square with the same backdrop
 * as the built-in pose thumbnails. Other figures, props and every helper are hidden for that one frame.
 */
export function makePoseThumbnail({ studioScene, mannequinMgr, propMgr, joints, lighting, contact }, fig, px = 192, { viewLocal = null } = {}) {
  const r = studioScene.renderer;
  const hidden = [];
  const hide = (obj) => {
    if (obj && obj.visible) {
      obj.visible = false;
      hidden.push(obj);
    }
  };
  for (const f of mannequinMgr.figures) if (f !== fig) hide(f.rootGroup);
  for (const p of propMgr?.props || []) if (!(p.figureId === fig.id && p.attachTo)) hide(p.mesh);
  hide(joints.transformControls);
  const prevLight = lighting?.state?.gizmoVisible;
  lighting?.setGizmoVisible(false);
  contact?.setHelpersHidden(true);
  mannequinMgr.setSelectionHighlightSuppressed(true);
  const cam = new THREE.PerspectiveCamera(28, 1, 0.02, 50);
  const prevClear = r.getClearColor(new THREE.Color());
  const prevAlpha = r.getClearAlpha();
  let url = null;
  try {
    const baked = mannequinMgr._bakeFigureMeshCPU(fig);
    const pts = _transformMeshPoints(baked.outPos, fig.skinnedMesh.matrixWorld);
    // three-quarter view from the figure's own front, whichever way it faces in the scene
    const yaw = fig.rootGroup.rotation.y;
    const local = viewLocal ? viewLocal.clone() : new THREE.Vector3(0.36, 0.18, 0.91);
    const view = local.applyAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
    const W = r.domElement.width;
    const H = r.domElement.height;
    cam.aspect = W / H;
    if (cam.aspect < 1) cam.fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(14)) / cam.aspect));
    _framePointsTight(cam, pts, view, cam.aspect < 1 ? 0.88 * cam.aspect : 0.88);
    _renderTransparent(studioScene, cam, { withShadowFloor: true });
    const side = Math.min(W, H);
    const out = document.createElement('canvas');
    out.width = px;
    out.height = px;
    const ctx = out.getContext('2d');
    const g = ctx.createRadialGradient(px * 0.5, px * 0.36, px * 0.08, px * 0.5, px * 0.5, px * 0.76);
    g.addColorStop(0, '#445570');
    g.addColorStop(1, '#202836');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, px, px);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(r.domElement, (W - side) / 2, (H - side) / 2, side, side, 0, 0, px, px);
    url = out.toDataURL('image/webp', 0.8);
    if (!url.startsWith('data:image/webp')) url = out.toDataURL('image/jpeg', 0.82);
  } finally {
    for (const o of hidden) o.visible = true;
    r.setClearColor(prevClear, prevAlpha);
    lighting?.setGizmoVisible(prevLight);
    contact?.setHelpersHidden(false);
    mannequinMgr.setSelectionHighlightSuppressed(false);
    studioScene.render();
  }
  return url;
}
