/**
 * 工程（项目）系统（v10.5）：替代原来的 3 个 localStorage 存档槽。
 *
 * - 一个工程 = 场景快照（全部人偶、姿势、服装、道具、灯光，与撤销历史同一格式）
 *   + 视图状态（镜头、透视辅助线、构图线、画面材质 / 明暗研究）+ 缩略图。
 * - 存在 IndexedDB（不受 localStorage 5 MB 限制）：`meta` 表只放名称、时间、缩略图，主页列表只读它；
 *   `data` 表放快照，打开时才读。
 * - 打开应用（无 URL 参数）先显示主页：全部工程的缩略图卡片，可新建 / 打开 / 重命名 / 复制 / 导出 / 删除，
 *   也可导入工程文件（含旧版 scene-*.json）。
 * - 打开的工程随编辑自动保存（撤销历史变化、镜头停下、切到后台、回主页时）。
 * - 首次运行把旧的自动保存和 3 个存档槽迁移成工程（不删除原 localStorage 数据）。
 */

const DB_NAME = 'posestudio';
const DB_VERSION = 1;
const MIGRATED_KEY = 'posestudio_projects_migrated_v1';
export const PROJECT_FILE_FORMAT = 'posestudio-project';

function reqToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export class ProjectStore {
  constructor() {
    this._dbPromise = null;
    this._memory = null; // IndexedDB 不可用（隐私模式等）时退回内存，界面会提示
  }

  _open() {
    if (this._dbPromise) return this._dbPromise;
    this._dbPromise = new Promise((resolve) => {
      if (!('indexedDB' in window)) {
        resolve(null);
        return;
      }
      let req;
      try {
        req = indexedDB.open(DB_NAME, DB_VERSION);
      } catch {
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('data')) db.createObjectStore('data', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    });
    return this._dbPromise;
  }

  get persistent() {
    return this._memory === null;
  }

  async _db() {
    const db = await this._open();
    if (!db && !this._memory) this._memory = { meta: new Map(), data: new Map() };
    return db;
  }

  async list() {
    const db = await this._db();
    let all;
    if (!db) all = [...this._memory.meta.values()];
    else all = await reqToPromise(db.transaction('meta').objectStore('meta').getAll());
    return all.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  async getMeta(id) {
    const db = await this._db();
    if (!db) return this._memory.meta.get(id) || null;
    return (await reqToPromise(db.transaction('meta').objectStore('meta').get(id))) || null;
  }

  async getData(id) {
    const db = await this._db();
    if (!db) return this._memory.data.get(id) || null;
    return (await reqToPromise(db.transaction('data').objectStore('data').get(id))) || null;
  }

  /** meta 必填；data 省略时只更新 meta（例如重命名）。 */
  async put(meta, data) {
    const db = await this._db();
    if (!db) {
      this._memory.meta.set(meta.id, meta);
      if (data) this._memory.data.set(meta.id, { ...data, id: meta.id });
      return;
    }
    const tx = db.transaction(data ? ['meta', 'data'] : ['meta'], 'readwrite');
    tx.objectStore('meta').put(meta);
    if (data) tx.objectStore('data').put({ ...data, id: meta.id });
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  async delete(id) {
    const db = await this._db();
    if (!db) {
      this._memory.meta.delete(id);
      this._memory.data.delete(id);
      return;
    }
    const tx = db.transaction(['meta', 'data'], 'readwrite');
    tx.objectStore('meta').delete(id);
    tx.objectStore('data').delete(id);
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }
}

export function newProjectId() {
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function defaultProjectName() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `新项目 ${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function figureCountOf(snapshot) {
  return snapshot?.mannequins?.figures?.length || 0;
}

/**
 * 当前打开的工程 + 自动保存。所有场景读写都通过注入的回调，不直接依赖 three.js 对象。
 */
export class ProjectSession {
  constructor({ store, captureSnapshot, applySnapshot, captureView, applyView, makeThumbnail, defaultSnapshot, onChange }) {
    this.store = store;
    this.captureSnapshot = captureSnapshot;
    this.applySnapshot = applySnapshot;
    this.captureView = captureView;
    this.applyView = applyView;
    this.makeThumbnail = makeThumbnail;
    this.defaultSnapshot = defaultSnapshot;
    this.onChange = onChange || (() => {});
    this.current = null; // meta of the open project
    this._saveTimer = null;
    this._saving = Promise.resolve();
    this._dirty = false;
  }

  get isOpen() {
    return !!this.current;
  }

  /** 旧版 localStorage 自动保存 / 3 个存档槽 → 工程（只做一次，不删除原数据）。 */
  async migrateLegacy() {
    try {
      if (localStorage.getItem(MIGRATED_KEY)) return 0;
    } catch {
      return 0;
    }
    const legacy = [];
    const read = (key) => {
      try {
        const raw = localStorage.getItem(key);
        const snap = raw ? JSON.parse(raw) : null;
        return snap && snap.mannequins && Array.isArray(snap.mannequins.figures) && snap.mannequins.figures.length ? snap : null;
      } catch {
        return null;
      }
    };
    const auto = read('posestudio_autosave_v7');
    if (auto) legacy.push({ name: '上次的编辑进度（旧版自动保存）', snapshot: auto });
    for (let slot = 1; slot <= 3; slot++) {
      const s = read(`posestudio_slot_${slot}`);
      if (s) legacy.push({ name: `旧存档 ${slot}`, snapshot: s });
    }
    const now = Date.now();
    for (let i = 0; i < legacy.length; i++) {
      const id = newProjectId();
      // 旧存档没有缩略图：第一次打开并自动保存后补上
      await this.store.put(
        { id, name: legacy[i].name, createdAt: now - i, updatedAt: now - i, thumb: null, figures: figureCountOf(legacy[i].snapshot) },
        { snapshot: legacy[i].snapshot, view: null }
      );
    }
    try {
      localStorage.setItem(MIGRATED_KEY, String(now));
    } catch {
      // ignore
    }
    return legacy.length;
  }

  /** keepView：另存为时沿用当前镜头 / 辅助线；snapshot 省略 = 默认场景。 */
  async create({ name, snapshot, view, thumb, keepView = false } = {}) {
    await this.flush();
    const id = newProjectId();
    const now = Date.now();
    const keptView = keepView ? this.captureView() : null;
    if (snapshot) await this.applySnapshot(snapshot);
    else await this.applySnapshot(this.defaultSnapshot());
    this.applyView(keptView || view || null);
    const meta = {
      id,
      name: name || defaultProjectName(),
      createdAt: now,
      updatedAt: now,
      thumb: thumb || null,
      figures: 0,
    };
    this.current = meta;
    await this.saveNow({ thumb: true });
    this.onChange(this.current);
    return meta;
  }

  async open(id) {
    await this.flush();
    const [meta, data] = await Promise.all([this.store.getMeta(id), this.store.getData(id)]);
    if (!meta || !data) throw new Error('工程不存在或已损坏');
    await this.applySnapshot(data.snapshot);
    this.applyView(data.view || null);
    this.current = { ...meta };
    if (!meta.thumb) await this.saveNow({ thumb: true });
    this.onChange(this.current);
    return this.current;
  }

  close() {
    this.current = null;
    this.onChange(null);
  }

  /** 编辑发生变化：稍后保存（合并连续修改）。 */
  scheduleSave(delay = 900) {
    if (!this.current) return;
    this._dirty = true;
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this.saveNow({ thumb: true }), delay);
  }

  async flush() {
    if (this._dirty && this.current) {
      clearTimeout(this._saveTimer);
      await this.saveNow({ thumb: true });
    }
    await this._saving;
  }

  saveNow({ thumb = false } = {}) {
    if (!this.current) return Promise.resolve();
    clearTimeout(this._saveTimer);
    this._dirty = false;
    const meta = this.current;
    const snapshot = this.captureSnapshot();
    const view = this.captureView();
    if (thumb) {
      try {
        meta.thumb = this.makeThumbnail() || meta.thumb;
      } catch {
        // keep the previous thumbnail
      }
    }
    meta.updatedAt = Date.now();
    meta.figures = figureCountOf(snapshot);
    const record = { ...meta };
    this._saving = this._saving
      .then(() => this.store.put(record, { snapshot, view }))
      .catch((err) => console.warn('[projects] save failed', err));
    return this._saving;
  }

  async rename(id, name) {
    const meta = await this.store.getMeta(id);
    if (!meta) return;
    meta.name = name;
    await this.store.put(meta);
    if (this.current && this.current.id === id) {
      this.current.name = name;
      this.onChange(this.current);
    }
  }

  async duplicate(id) {
    if (this.current && this.current.id === id) await this.flush();
    const [meta, data] = await Promise.all([this.store.getMeta(id), this.store.getData(id)]);
    if (!meta || !data) return null;
    const now = Date.now();
    const copy = { ...meta, id: newProjectId(), name: `${meta.name} 副本`, createdAt: now, updatedAt: now };
    await this.store.put(copy, { snapshot: data.snapshot, view: data.view });
    return copy;
  }

  async remove(id) {
    if (this.current && this.current.id === id) {
      clearTimeout(this._saveTimer);
      this._dirty = false;
      this.current = null;
      this.onChange(null);
    }
    await this.store.delete(id);
  }

  async exportFile(id) {
    if (this.current && this.current.id === id) await this.flush();
    const [meta, data] = await Promise.all([this.store.getMeta(id), this.store.getData(id)]);
    if (!meta || !data) return null;
    return {
      format: PROJECT_FILE_FORMAT,
      version: 1,
      name: meta.name,
      createdAt: meta.createdAt,
      updatedAt: meta.updatedAt,
      thumb: meta.thumb,
      snapshot: data.snapshot,
      view: data.view,
    };
  }

  /**
   * 导入工程文件；也接受旧版场景 JSON（顶层直接是 mannequins / props / lighting / camera，
   * 例如 scene-amakusa-ange.json）。只写入存储，不打开。
   */
  async importFile(obj, fallbackName = '导入的工程') {
    let snapshot;
    let view = null;
    let name = fallbackName;
    let thumb = null;
    if (obj && obj.format === PROJECT_FILE_FORMAT && obj.snapshot) {
      snapshot = obj.snapshot;
      view = obj.view || null;
      name = obj.name || name;
      thumb = obj.thumb || null;
    } else if (obj && obj.mannequins && Array.isArray(obj.mannequins.figures)) {
      snapshot = { mannequins: obj.mannequins, props: obj.props || [], lighting: obj.lighting };
      if (obj.camera) {
        view = {
          camera: {
            pos: obj.camera.pos,
            target: obj.camera.target,
            fov: obj.camera.fov,
            ortho: false,
          },
        };
      }
    } else {
      throw new Error('不是 PoseStudio 工程文件');
    }
    const now = Date.now();
    const meta = { id: newProjectId(), name, createdAt: now, updatedAt: now, thumb, figures: figureCountOf(snapshot) };
    await this.store.put(meta, { snapshot, view });
    return meta;
  }
}

function relativeTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const min = Math.round(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return `${min} 分钟前`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} 小时前`;
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return `${sameYear ? '' : `${d.getFullYear()}-`}${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * 主页：全部工程的缩略图网格。
 */
export class HomeScreen {
  constructor({ session, onOpen, onNew, onError }) {
    this.session = session;
    this.onOpen = onOpen;
    this.onNew = onNew;
    this.onError = onError || ((msg) => alert(msg));
    this.el = document.createElement('div');
    this.el.id = 'home-screen';
    this.el.innerHTML = `
      <div class="home-inner">
        <header class="home-header">
          <div>
            <h1>PoseStudio</h1>
            <p class="home-sub">3D 绘画参考人偶 · 每个工程保存全部人偶、姿势、服装、道具、灯光和镜头</p>
          </div>
          <div class="home-actions">
            <button class="mini-btn btn-pad" id="home-import">导入工程文件</button>
            <button class="mini-btn btn-pad" id="home-back" style="display:none;">返回当前工程</button>
          </div>
        </header>
        <div class="home-note" id="home-note" style="display:none;"></div>
        <div class="home-grid" id="home-grid"></div>
      </div>
      <input type="file" id="home-file" accept=".json,application/json" style="display:none;" />
    `;
    document.body.appendChild(this.el);
    this.grid = this.el.querySelector('#home-grid');
    this.fileInput = this.el.querySelector('#home-file');
    this.el.querySelector('#home-import').addEventListener('click', () => this.fileInput.click());
    this.el.querySelector('#home-back').addEventListener('click', () => this.hide());
    this.fileInput.addEventListener('change', async () => {
      const file = this.fileInput.files && this.fileInput.files[0];
      this.fileInput.value = '';
      if (!file) return;
      try {
        const obj = JSON.parse(await file.text());
        await this.session.importFile(obj, file.name.replace(/\.json$/i, ''));
        await this.refresh();
      } catch (err) {
        this.onError(`导入失败：${err.message}`);
      }
    });
    this._busy = false;
  }

  get visible() {
    return this.el.classList.contains('show');
  }

  async show() {
    // 回主页前把当前工程存好（含新缩略图）
    if (this.session.isOpen) await this.session.flush();
    this.el.querySelector('#home-back').style.display = this.session.isOpen ? '' : 'none';
    await this.refresh();
    this.el.classList.add('show');
    document.body.classList.add('home-open');
  }

  hide() {
    this.el.classList.remove('show');
    document.body.classList.remove('home-open');
  }

  async refresh() {
    const list = await this.session.store.list();
    const note = this.el.querySelector('#home-note');
    if (!this.session.store.persistent) {
      note.style.display = '';
      note.textContent = '当前浏览器不允许本地存储（可能是隐私 / 无痕模式）：工程只保存在本次打开期间，请用「导出工程文件」备份。';
    } else {
      note.style.display = 'none';
    }
    this.grid.innerHTML = '';
    const newCard = document.createElement('button');
    newCard.className = 'home-card home-new';
    newCard.innerHTML = `<div class="home-thumb"><span class="home-plus">＋</span></div><div class="home-meta"><span class="home-name">新建项目</span><span class="home-time">从一个默认人偶开始</span></div>`;
    newCard.addEventListener('click', () => this._run(() => this.onNew()));
    this.grid.appendChild(newCard);

    for (const meta of list) {
      const card = document.createElement('div');
      card.className = 'home-card';
      if (this.session.current && this.session.current.id === meta.id) card.classList.add('current');
      card.tabIndex = 0;
      card.dataset.id = meta.id;
      const thumb = meta.thumb
        ? `<img src="${meta.thumb}" alt="" draggable="false" />`
        : '<span class="home-nothumb">打开后生成预览</span>';
      card.innerHTML = `
        <div class="home-thumb">${thumb}</div>
        <div class="home-meta">
          <span class="home-name" title="${escapeHtml(meta.name)}">${escapeHtml(meta.name)}</span>
          <span class="home-time">${relativeTime(meta.updatedAt)} · ${meta.figures || 1} 个人偶</span>
        </div>
        <div class="home-card-actions">
          <button class="home-act" data-act="rename" title="重命名">重命名</button>
          <button class="home-act" data-act="duplicate" title="复制一份">复制</button>
          <button class="home-act" data-act="export" title="导出为 .json 工程文件（备份 / 换电脑）">导出</button>
          <button class="home-act danger" data-act="delete" title="删除">删除</button>
        </div>`;
      card.addEventListener('click', (e) => {
        const act = e.target.closest('[data-act]');
        if (act) {
          e.stopPropagation();
          this._run(() => this._cardAction(act.dataset.act, meta));
          return;
        }
        this._run(() => this.onOpen(meta.id));
      });
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target === card) this._run(() => this.onOpen(meta.id));
      });
      this.grid.appendChild(card);
    }
  }

  async _run(fn) {
    if (this._busy) return;
    this._busy = true;
    this.el.classList.add('busy');
    try {
      await fn();
    } catch (err) {
      this.onError(err.message || String(err));
    } finally {
      this._busy = false;
      this.el.classList.remove('busy');
    }
  }

  async _cardAction(act, meta) {
    if (act === 'rename') {
      const name = prompt('工程名称', meta.name);
      if (name && name.trim()) {
        await this.session.rename(meta.id, name.trim());
        await this.refresh();
      }
    } else if (act === 'duplicate') {
      await this.session.duplicate(meta.id);
      await this.refresh();
    } else if (act === 'export') {
      const obj = await this.session.exportFile(meta.id);
      if (obj) downloadJSON(obj, meta.name);
    } else if (act === 'delete') {
      if (confirm(`删除工程「${meta.name}」？删除后无法恢复。`)) {
        const wasCurrent = this.session.current && this.session.current.id === meta.id;
        await this.session.remove(meta.id);
        if (wasCurrent) this.el.querySelector('#home-back').style.display = 'none';
        await this.refresh();
      }
    }
  }
}

export function downloadJSON(obj, name) {
  const blob = new Blob([JSON.stringify(obj)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${String(name || 'posestudio').replace(/[\\/:*?"<>|]+/g, '_')}.posestudio.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
