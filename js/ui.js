import * as THREE from 'three';
import { EXTRA_LIGHT_TYPES, MAX_EXTRA_LIGHTS } from './lighting.js';
import { StudioScene } from './scene.js';
import { HANDLE_DEFS, FINGER_HANDLE_DEFS, decomposeSwingTwistY, composeSwingTwistY } from './joints.js';
import { MODEL_CATALOG, modelKeyFor, PROPORTION_KEYS, defaultProportions, CHILD_DEFAULT_AGE } from './mannequin.js';
import { PROP_CATALOG, PROP_COLORS, PROP_GROUPS } from './props.js';
import {
  POSE_CATEGORIES,
  POSE_PRESETS,
  HAND_PRESETS,
  FINGER_LABELS,
  applyPosePreset,
  blendPosePreset,
  applyHandState,
  captureHandBaseQuats,
  blendHandState,
} from './presets.js';
import { applyLibraryPose, captureLibraryPose, figureLift } from './pose_library.js';
import { settleOnGround } from './settle.js';

export class StudioUI {
  constructor({
    studioScene,
    lighting,
    mannequinMgr,
    propMgr,
    joints,
    history,
    captureSnapshot,
    applySnapshot,
    guides = null,
    contact = null,
  }) {
    this.guides = guides;
    this.contact = contact;
    this.studioScene = studioScene;
    this.lighting = lighting;
    this.mannequinMgr = mannequinMgr;
    this.propMgr = propMgr;
    this.joints = joints;
    this.history = history;
    this.captureSnapshot = captureSnapshot;
    this.applySnapshot = applySnapshot;

    this.handTarget = 'both';
    this.fingerCurls = [14, 16, 22, 28, 34];
    this.handSpread = 15;
    this.activePoseCategory = 'all';
    this.activePropGroup = 'all';
    this._activePoseId = null;
    this._poseBlendBase = null;
    this._activeHandPreset = null;
    this._handBlendBase = null;

    this._cacheElements();
    this._buildDynamicPresets();
    this._bindTopHUD();
    this._bindBottomHUD();
    this._bindJointBar();
    this._bindDrawerTabs();
    this._bindDrawerFrame();
    this._bindModelsTab();
    this._bindPosesTab();
    this._bindHandsTab();
    this._bindPropsTab();
    this._bindLightingTab();
    this._bindMaterialTab();
    this._bindDrawingAids();
    this._bindViewTools();
    this._bindHistory();
  }

  // 透视辅助线（v10.5）：视平线 + 消失点放射线（js/perspective_guides.js）
  _bindPerspectiveGuides() {
    if (!this.guides) return;
    const g = this.guides;
    document.getElementById('chk-horizon').addEventListener('change', (e) => g.setState({ horizon: e.target.checked }));
    document.querySelectorAll('#vp-mode-grid [data-vp]').forEach((btn) =>
      btn.addEventListener('click', () => g.setState({ vpMode: btn.dataset.vp }) || this.syncPerspectiveGuides())
    );
    document.querySelectorAll('#vp-ref-grid [data-vpref]').forEach((btn) =>
      btn.addEventListener('click', () => g.setState({ reference: btn.dataset.vpref }) || this.syncPerspectiveGuides())
    );
    const rng = document.getElementById('rng-vp-density');
    rng.addEventListener('input', () => {
      g.setState({ density: Number(rng.value) });
      this.syncPerspectiveGuides();
    });
    this.syncPerspectiveGuides();
  }

  syncPerspectiveGuides() {
    if (!this.guides) return;
    const st = this.guides.getState();
    document.getElementById('chk-horizon').checked = !!st.horizon;
    document.querySelectorAll('#vp-mode-grid [data-vp]').forEach((b) => b.classList.toggle('active', b.dataset.vp === st.vpMode));
    document.querySelectorAll('#vp-ref-grid [data-vpref]').forEach((b) => b.classList.toggle('active', b.dataset.vpref === st.reference));
    const rng = document.getElementById('rng-vp-density');
    rng.value = st.density;
    document.getElementById('val-vp-density').textContent = String(st.density);
    const off = st.vpMode === 'off';
    document.getElementById('vp-ref-grid').style.opacity = off ? '0.45' : '';
    document.getElementById('vp-density-row').style.opacity = off ? '0.45' : '';
  }

  _cacheElements() {
    this.hudLayer = document.getElementById('hud-layer');
    this.btnMenu = document.getElementById('btn-menu');
    this.menuPopover = document.getElementById('menu-popover');
    this.btnUndo = document.getElementById('btn-undo');
    this.btnRedo = document.getElementById('btn-redo');
    this.btnOrtho = document.getElementById('btn-ortho-toggle');
    this.btnCamera = document.getElementById('btn-camera');
    this.cameraPopover = document.getElementById('camera-popover');
    this.btnFiles = document.getElementById('btn-files');
    this.filesPopover = document.getElementById('files-popover');
    this.btnLens = document.getElementById('btn-lens');
    this.lensPopover = document.getElementById('lens-popover');
    this.studioDrawer = document.getElementById('studio-drawer');
    this.drawerTitle = document.getElementById('drawer-title');
    this.railBtns = [...document.querySelectorAll('#tool-rail .rail-btn')];
    this.btnRestoreUi = document.getElementById('btn-restore-ui');
    this.toastEl = document.getElementById('toast');

    this.jointBar = document.getElementById('joint-bar');
    this.jointBarName = document.getElementById('joint-bar-name');
    this.jointSlidersEl = document.getElementById('joint-sliders');
    this.btnBackFromHand = document.getElementById('btn-back-from-hand');
    this.btnJointGizmo = document.getElementById('btn-joint-gizmo');
    this.btnJointHandFocus = document.getElementById('btn-joint-hand-focus');
    this.btnJointHandProps = document.getElementById('btn-joint-hand-props');
    this.btnPelvisMode = document.getElementById('btn-pelvis-mode');
    this.btnJointPin = document.getElementById('btn-joint-pin');
    this.btnJointReset = document.getElementById('btn-joint-reset');
    this.btnJointMirror = document.getElementById('btn-joint-mirror');
    this.btnBodyFlip = document.getElementById('btn-body-flip');
    this.btnObjMove = document.getElementById('btn-obj-move');
    this.btnObjRotate = document.getElementById('btn-obj-rotate');
    this.btnObjScale = document.getElementById('btn-obj-scale');
    this.btnObjGround = document.getElementById('btn-obj-ground');
    this.btnObjVis = document.getElementById('btn-obj-vis');
    this.btnObjDelete = document.getElementById('btn-obj-delete');
    this.btnObjDup = document.getElementById('btn-obj-dup');
    this.btnFigResetPose = document.getElementById('btn-fig-reset-pose');
    this.rngJx = document.getElementById('rng-jx');
    this.rngJy = document.getElementById('rng-jy');
    this.rngJz = document.getElementById('rng-jz');
    this.valJx = document.getElementById('val-jx');
    this.valJy = document.getElementById('val-jy');
    this.valJz = document.getElementById('val-jz');
    this.ikPoleRow = document.getElementById('ik-pole-row');
    this.rngPole = document.getElementById('rng-pole');
    this.valPole = document.getElementById('val-pole');
    this.toeRow = document.getElementById('toe-row');
    this.rngToe = document.getElementById('rng-toe');
    this.valToe = document.getElementById('val-toe');
    this.figYRotRow = document.getElementById('figure-yrot-row');
    this.rngFigRotY = document.getElementById('rng-fig-roty');
    this.valFigRotY = document.getElementById('val-fig-roty');
  }

  showToast(msg, ms = 2100) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.toastEl.classList.remove('show'), ms);
  }

  /** Light-dismiss popovers (settings, export, save, lens) and the button that opened each. */
  _popoverPairs() {
    return [
      [this.menuPopover, this.btnMenu],
      [this.cameraPopover, this.btnCamera],
      [this.filesPopover, this.btnFiles],
      [this.lensPopover, this.btnLens],
    ];
  }

  /**
   * Close the small popovers. The side panel is a docked panel and stays open while the user works in
   * the viewport (dragging the light arrow, posing joints); it closes only via its rail button, its ×,
   * Esc, or when `includePanel` is passed.
   */
  _closePopovers(except = null, { includePanel = false } = {}) {
    for (const [pop, btn] of this._popoverPairs()) {
      if (!pop || pop === except) continue;
      pop.classList.remove('open');
      btn?.classList.remove('open');
      btn?.setAttribute('aria-expanded', 'false');
    }
    if (includePanel && except !== this.studioDrawer) this.closePanel();
  }

  _togglePopover(pop, btn) {
    const willOpen = !pop.classList.contains('open');
    this._closePopovers(pop);
    pop.classList.toggle('open', willOpen);
    btn.classList.toggle('open', willOpen);
    btn.setAttribute('aria-expanded', String(willOpen));
  }

  /** Esc: close a popover first, then the side panel; returns false when there was nothing to close. */
  dismissTopmost() {
    if (this.contact?.touchActive) {
      this.contact.cancelTouch();
      return true;
    }
    const openPop = this._popoverPairs().find(([pop]) => pop?.classList.contains('open'));
    if (openPop) {
      this._closePopovers();
      return true;
    }
    if (this.studioDrawer.classList.contains('open')) {
      this.closePanel();
      return true;
    }
    return false;
  }

  _applyAtlasSprite(el, sheetUrl, idx, cols, rows) {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const xPct = cols > 1 ? (col / (cols - 1)) * 100 : 0;
    const yPct = rows > 1 ? (row / (rows - 1)) * 100 : 0;
    el.style.backgroundImage = `url('${sheetUrl}')`;
    el.style.backgroundSize = `${cols * 100}% ${rows * 100}%`;
    el.style.backgroundPosition = `${xPct.toFixed(4)}% ${yPct.toFixed(4)}%`;
  }

  _renderPosePresets() {
    const poseGrid = document.getElementById('pose-preset-grid');
    const mineTools = document.getElementById('my-pose-tools');
    if (mineTools) mineTools.style.display = this.activePoseCategory === 'mine' ? '' : 'none';
    poseGrid.classList.toggle('mine', this.activePoseCategory === 'mine');
    if (this.activePoseCategory === 'mine') {
      this._renderMyPoses();
      return;
    }
    poseGrid.innerHTML = '';
    const list =
      this.activePoseCategory === 'all'
        ? POSE_PRESETS
        : POSE_PRESETS.filter((p) => p.category === this.activePoseCategory);
    for (const p of list) {
      const btn = document.createElement('button');
      btn.className = 'thumb-card';
      if (this._activePoseId === p.id) btn.classList.add('active');
      btn.dataset.poseId = p.id;
      btn.title = p.name;
      btn.setAttribute('aria-label', p.name);
      this._applyAtlasSprite(btn, './assets/thumbs/poses_atlas.webp', POSE_PRESETS.indexOf(p), 8, Math.ceil(POSE_PRESETS.length / 8));
      btn.innerHTML = `<span class="thumb-label">${p.name}</span>`;
      btn.addEventListener('click', () => {
        const fig = this.mannequinMgr.getActiveFigure();
        if (!fig) return;
        this._poseBlendBase = this.mannequinMgr.exportFigurePose(fig);
        this._activePoseId = p.id;
        const rngBlend = document.getElementById('rng-pose-blend');
        rngBlend.value = '100';
        document.getElementById('val-pose-blend').textContent = '100%';
        blendPosePreset(this.mannequinMgr, fig, p.id, 1.0, this._poseBlendBase, this.joints);
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
        this.joints.deselectJoint();
        this._renderPosePresets();
        this._syncBlendRows();
        this.history.push(this.captureSnapshot());
        this.showToast(`已应用姿势：${p.name}`);
      });
      poseGrid.appendChild(btn);
    }
  }

  // ------------------------------------------------------------ v10.18 我的姿势库
  async _renderMyPoses() {
    const grid = document.getElementById('pose-preset-grid');
    const lib = this.poseLibrary;
    const token = (this._myPoseRenderToken = (this._myPoseRenderToken || 0) + 1);
    let items = [];
    let err = null;
    try {
      items = lib ? await lib.list() : [];
    } catch (e) {
      err = e;
    }
    if (token !== this._myPoseRenderToken || this.activePoseCategory !== 'mine') return;
    grid.innerHTML = '';
    const add = document.createElement('button');
    add.className = 'thumb-card my-pose-add';
    add.id = 'btn-my-pose-add';
    add.innerHTML = `<svg viewBox="0 0 24 24" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9z"/></svg><span>收藏当前姿势</span>`;
    add.title = '把当前人偶的姿势（含手指）存进「我的姿势」';
    add.addEventListener('click', () => this.saveCurrentPoseToLibrary());
    grid.appendChild(add);
    for (const it of items) {
      const card = document.createElement('div');
      card.className = 'thumb-card my-pose-card';
      card.setAttribute('role', 'button');
      card.tabIndex = 0;
      card.dataset.libId = it.id;
      if (this._activePoseId === `lib:${it.id}`) card.classList.add('active');
      card.title = it.name;
      if (it.thumb) {
        card.style.backgroundImage = `url('${it.thumb}')`;
        card.style.backgroundSize = 'cover';
        card.style.backgroundPosition = 'center';
      }
      const label = document.createElement('span');
      label.className = 'thumb-label';
      label.textContent = it.name || '未命名';
      card.appendChild(label);
      const more = document.createElement('button');
      more.className = 'thumb-more';
      more.title = '重命名 / 删除';
      more.setAttribute('aria-label', '更多操作');
      more.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true"><circle cx="5.5" cy="12" r="1.9"/><circle cx="12" cy="12" r="1.9"/><circle cx="18.5" cy="12" r="1.9"/></svg>';
      more.addEventListener('click', (e) => {
        e.stopPropagation();
        this._openMyPoseMenu(card, it);
      });
      card.appendChild(more);
      const apply = () => this.applyLibraryEntry(it);
      card.addEventListener('click', apply);
      card.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          apply();
        }
      });
      grid.appendChild(card);
    }
    const hint = document.getElementById('my-pose-hint');
    if (hint) {
      const where = lib && lib.kind === 'file' ? '存在 projects 文件夹的 p_my_poses.posestudio.json' : '存在这个浏览器里（换设备请导出 / 导入姿势库）';
      hint.textContent = err
        ? `读取姿势库失败：${err.message}`
        : items.length
          ? `共 ${items.length} 个姿势，${where}。点卡片套用到当前人偶，右上角「⋯」重命名 / 删除。`
          : `还没有收藏的姿势：摆好姿势后点「收藏当前姿势」。${where}。`;
    }
  }

  _openMyPoseMenu(card, it) {
    document.querySelectorAll('.my-pose-menu').forEach((m) => m.remove());
    const menu = document.createElement('div');
    menu.className = 'my-pose-menu';
    menu.innerHTML = '<button data-act="rename">重命名</button><button data-act="delete" class="danger">删除</button>';
    menu.addEventListener('click', async (e) => {
      e.stopPropagation();
      const act = e.target.closest('button')?.dataset.act;
      menu.remove();
      if (act === 'rename') {
        const name = window.prompt('姿势名称', it.name || '');
        if (name && name.trim()) {
          await this.poseLibrary.rename(it.id, name.trim().slice(0, 40));
          this._renderMyPoses();
        }
      } else if (act === 'delete') {
        if (window.confirm(`删除「${it.name}」？`)) {
          await this.poseLibrary.remove(it.id);
          if (this._activePoseId === `lib:${it.id}`) {
            this._activePoseId = null;
            this._syncBlendRows();
          }
          this._renderMyPoses();
          this.showToast('已删除');
        }
      }
    });
    card.appendChild(menu);
    const close = (e) => {
      if (!menu.contains(e.target)) {
        menu.remove();
        document.removeEventListener('pointerdown', close, true);
      }
    };
    setTimeout(() => document.addEventListener('pointerdown', close, true), 0);
  }

  /** Save the active figure's pose (with a thumbnail) to the library. Returns the stored entry. */
  async saveCurrentPoseToLibrary({ name = null, ask = true } = {}) {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || !this.poseLibrary) return null;
    const n = ((await this.poseLibrary.list()).length || 0) + 1;
    let nm = name || `我的姿势 ${n}`;
    if (ask) {
      const typed = window.prompt('给这个姿势起个名字', nm);
      if (typed == null) return null;
      nm = typed.trim() || nm;
    }
    const entry = captureLibraryPose(this.mannequinMgr, fig);
    entry.name = nm.slice(0, 40);
    try {
      entry.thumb = this.makePoseThumb ? this.makePoseThumb(fig) : null;
    } catch (e) {
      console.warn('[poses] thumbnail failed', e);
    }
    try {
      const saved = await this.poseLibrary.add(entry);
      if (this.activePoseCategory === 'mine') await this._renderMyPoses();
      this.showToast(`已收藏「${saved.name}」到我的姿势`);
      return saved;
    } catch (e) {
      this.showToast(`收藏失败：${e.message}`, 4000);
      return null;
    }
  }

  applyLibraryEntry(it) {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;
    this._poseBlendBase = this.mannequinMgr.exportFigurePose(fig);
    this._poseBlendBase._lift = figureLift(this.mannequinMgr, fig);
    this._activePoseId = `lib:${it.id}`;
    this._activeLibEntry = it;
    const rngBlend = document.getElementById('rng-pose-blend');
    rngBlend.value = '100';
    document.getElementById('val-pose-blend').textContent = '100%';
    applyLibraryPose(this.mannequinMgr, fig, it, 1, this._poseBlendBase);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
    this.joints.deselectJoint();
    document.querySelectorAll('#pose-preset-grid .thumb-card').forEach((c) => c.classList.toggle('active', c.dataset.libId === it.id));
    this._syncBlendRows();
    this.history.push(this.captureSnapshot());
    this.showToast(`已应用姿势：${it.name}`);
  }

  _bindMyPoseTools() {
    document.getElementById('btn-my-pose-export')?.addEventListener('click', async () => {
      if (!this.poseLibrary) return;
      const doc = await this.poseLibrary.exportDoc();
      if (!doc.poses.length) {
        this.showToast('姿势库是空的');
        return;
      }
      const blob = new Blob([JSON.stringify(doc)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `我的姿势库-${doc.poses.length}个.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      this.showToast(`已导出 ${doc.poses.length} 个姿势`);
    });
    const input = document.getElementById('file-my-poses');
    document.getElementById('btn-my-pose-import')?.addEventListener('click', () => input?.click());
    input?.addEventListener('change', async () => {
      const file = input.files[0];
      input.value = '';
      if (!file || !this.poseLibrary) return;
      try {
        const n = await this.poseLibrary.importDoc(JSON.parse(await file.text()), file.name.replace(/\.json$/i, ''));
        this.showToast(n ? `已导入 ${n} 个姿势` : '没有新姿势（都已在库里）');
        this._renderMyPoses();
      } catch (e) {
        this.showToast(`导入失败：${e.message}`, 4000);
      }
    });
  }

  _renderPropCatalog() {
    const grid = document.getElementById('prop-catalog-grid');
    if (!grid) return;
    grid.innerHTML = '';
    const allKeys = Object.keys(PROP_CATALOG);
    const list =
      this.activePropGroup === 'all'
        ? Object.values(PROP_CATALOG)
        : Object.values(PROP_CATALOG).filter((s) => s.group === this.activePropGroup);
    for (const spec of list) {
      const btn = document.createElement('button');
      btn.className = 'thumb-card';
      btn.dataset.propType = spec.key;
      btn.title = spec.name;
      btn.setAttribute('aria-label', spec.name);
      this._applyAtlasSprite(btn, './assets/thumbs/props_atlas.webp', allKeys.indexOf(spec.key), 6, Math.ceil(allKeys.length / 6));
      btn.innerHTML = `<span class="thumb-label">${spec.name}</span>`;
      btn.addEventListener('click', () => {
        if (!this.propMgr) return;
        const prop = this.propMgr.addProp(spec.key);
        if (!prop) return;
        if (spec.category === 'scene') {
          this.propMgr.snapPropToGround(prop.id);
        } else {
          const fig = this.mannequinMgr.getActiveFigure();
          if (fig) {
            const selBone = this.joints.selectedBoneName || '';
            let prefSide = 'r';
            if (selBone.endsWith('_l') || this.joints.handFocusSide === 'l') {
              prefSide = 'l';
            } else if (selBone.endsWith('_r') || this.joints.handFocusSide === 'r') {
              prefSide = 'r';
            } else {
              const hasRight = this.propMgr.props.some(
                (p) => p.id !== prop.id && p.figureId === fig.id && p.attachTo === 'hand_r'
              );
              const hasLeft = this.propMgr.props.some(
                (p) => p.id !== prop.id && p.figureId === fig.id && p.attachTo === 'hand_l'
              );
              if (hasRight && !hasLeft) prefSide = 'l';
            }
            this.propMgr.attachPropToHand(prop.id, fig, prefSide);
            if (spec.recommendedHand) {
              const hp = HAND_PRESETS.find((x) => x.id === spec.recommendedHand);
              if (hp) applyHandState(fig, prefSide === 'l' ? 'left' : 'right', hp.fingers, hp.spread);
            }
            this.propMgr.updateAttachedProps(this.mannequinMgr);
          }
        }
        this.joints.selectProp(prop.id);
        this.syncPropsPanel();
        // the inspector for the new prop sits above the catalogue: bring it into view
        document.getElementById('prop-inspector')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        this.history.push(this.captureSnapshot());
        this.showToast(`已添加道具：${spec.name}`);
      });
      grid.appendChild(btn);
    }
  }

  // 工程（v10.5）：存档弹窗里的当前工程操作；主页本身在 js/projects.js
  _bindProjectControls() {
    const goHome = async () => {
      this._closePopovers?.();
      if (this.homeScreen) await this.homeScreen.show();
    };
    document.getElementById('btn-home')?.addEventListener('click', goHome);
    document.getElementById('btn-go-home')?.addEventListener('click', goHome);
    document.getElementById('btn-project-rename')?.addEventListener('click', async () => {
      const s = this.projectSession;
      if (!s?.current) return;
      const name = prompt('工程名称', s.current.name);
      if (name && name.trim()) await s.rename(s.current.id, name.trim());
    });
    document.getElementById('btn-project-saveas')?.addEventListener('click', async () => {
      const s = this.projectSession;
      if (!s) return;
      const base = s.current ? `${s.current.name} 副本` : '';
      const name = prompt('新工程名称', base);
      if (name === null) return;
      await s.create({ name: name.trim() || undefined, snapshot: this.captureSnapshot(), view: null, keepView: true });
      this.showToast(`已另存为新工程：${s.current.name}`);
    });
    document.getElementById('btn-project-export')?.addEventListener('click', async () => {
      const s = this.projectSession;
      if (!s?.current) {
        this.showToast('还没有打开工程：先回主页新建或打开一个');
        return;
      }
      const obj = await s.exportFile(s.current.id);
      if (obj) {
        const { downloadJSON } = await import('./projects.js');
        downloadJSON(obj, s.current.name);
        this.showToast('已导出工程文件');
      }
    });
    const fileInput = document.getElementById('file-project-json');
    document.getElementById('btn-project-import')?.addEventListener('click', () => fileInput?.click());
    fileInput?.addEventListener('change', async () => {
      const file = fileInput.files && fileInput.files[0];
      fileInput.value = '';
      if (!file || !this.projectSession) return;
      try {
        const meta = await this.projectSession.importFile(JSON.parse(await file.text()), file.name.replace(/\.json$/i, ''));
        await this.projectSession.open(meta.id);
        this._closePopovers?.();
        this.showToast(`已导入并打开：${meta.name}`);
      } catch (err) {
        this.showToast(`导入失败：${err.message}`);
      }
    });
    this.syncProjectInfo(null);
  }

  syncProjectInfo(meta) {
    const el = document.getElementById('project-name');
    if (el) el.textContent = meta ? meta.name : '未打开工程（调试模式不自动保存）';
    const rn = document.getElementById('btn-project-rename');
    if (rn) rn.disabled = !meta;
    const ex = document.getElementById('btn-project-export');
    if (ex) ex.disabled = !meta;
  }

  // 接触与放置（v10.5，js/contact.js）
  _bindContactTools() {
    const c = this.contact;
    if (!c) return;
    const sit = () => {
      const prop = this.propMgr?.getSelectedProp();
      const fig = this.mannequinMgr.getActiveFigure();
      if (!prop || !fig) return;
      const r = c.sitOnProp(fig, prop);
      this.showToast(r.message);
      if (r.ok) {
        this.history.push(this.captureSnapshot());
        this.joints.selectWholeFigure(fig.id);
        this.syncJointBar();
      }
    };
    document.getElementById('btn-obj-sit')?.addEventListener('click', sit);
    document.getElementById('btn-prop-sit')?.addEventListener('click', sit);

    // 手的触碰方式（v10.10）：掌根 / 掌心 / 指尖，记在浏览器里；已锁定的手点这里 = 在原接触点换方式重新贴合
    this.touchMode = (() => {
      try {
        const m = localStorage.getItem('posestudio.touchMode');
        return ['heel', 'palm', 'tips'].includes(m) ? m : 'palm';
      } catch (_) {
        return 'palm';
      }
    })();
    document.querySelectorAll('#touch-mode-seg [data-touch-mode]').forEach((b) => {
      b.addEventListener('click', () => {
        const mode = b.dataset.touchMode;
        this.touchMode = mode;
        try {
          localStorage.setItem('posestudio.touchMode', mode);
        } catch (_) {}
        if (c.touch) c.touch.mode = mode;
        const fig = this.mannequinMgr.getActiveFigure();
        const bone = this.joints.selectedBoneName;
        if (fig && bone && bone.startsWith('hand') && c.isLocked(fig, bone) && !c.touchActive) {
          const r = c.changeTouchMode(fig, bone, mode);
          if (r) {
            this.showToast(r.message);
            if (r.ok) this.history.push(this.captureSnapshot());
          }
        }
        this.syncJointBar();
      });
    });

    const btnTouch = document.getElementById('btn-joint-touch');
    btnTouch?.addEventListener('click', () => {
      if (c.touchActive) {
        c.cancelTouch();
        return;
      }
      const fig = this.mannequinMgr.getActiveFigure();
      const bone = this.joints.selectedBoneName;
      const ok = c.startTouch(fig, bone, (r) => {
        btnTouch.classList.remove('active');
        if (!r) {
          this.showToast('已取消触碰');
          return;
        }
        this.showToast(r.message);
        if (r.ok) {
          this.history.push(this.captureSnapshot());
          this.syncJointBar();
        }
      }, bone && bone.startsWith('hand') ? this.touchMode : null);
      if (ok) {
        btnTouch.classList.add('active');
        const what = bone.startsWith('hand') ? { heel: '掌根', palm: '掌心', tips: '指尖' }[this.touchMode] : '脚底';
        this.showToast(`点击要让${what}贴上去的位置（人偶身体 / 道具 / 地面）· Esc 取消`);
      }
    });

    // 重心与支撑面：设置菜单、姿势面板「接触与放置」、视口右上角按钮三处开关同步（v10.9）
    const chkCom = document.getElementById('chk-com');
    const chkComPose = document.getElementById('chk-com-pose');
    const btnComView = document.getElementById('btn-com-view');
    const setCom = (on) => {
      c.setComVisible(on);
      if (chkCom) chkCom.checked = on;
      if (chkComPose) chkComPose.checked = on;
      if (btnComView) {
        btnComView.classList.toggle('active', on);
        btnComView.setAttribute('aria-pressed', on ? 'true' : 'false');
      }
    };
    this.setComVisible = setCom;
    chkCom?.addEventListener('change', () => setCom(chkCom.checked));
    chkComPose?.addEventListener('change', () => setCom(chkComPose.checked));
    btnComView?.addEventListener('click', () => setCom(!c.comVisible));

    // 接触锁定（v10.9）
    document.getElementById('btn-joint-unlock')?.addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      const bone = this.joints.selectedBoneName;
      if (c.unlockContact(fig, bone)) {
        this.history.push(this.captureSnapshot());
        this.showToast('已解除接触锁定');
      }
    });
    document.getElementById('btn-contact-clear')?.addEventListener('click', () => {
      const n = c.unlockAll();
      if (n) {
        this.history.push(this.captureSnapshot());
        this.showToast(`已解除 ${n} 个接触`);
      }
    });
    this.syncContactList(true);
  }

  /** 姿势面板「接触与放置」里的接触列表。force = 接触增删时重建；否则只在状态（够不到 / 暂停）变化时重建。 */
  syncContactList(force = false) {
    const box = document.getElementById('contact-list');
    if (!box || !this.contact) return;
    const items = this.contact.listContacts();
    const sig = items
      .map((it) => `${it.contact.id}|${it.ownerLabel}|${it.targetLabel}|${it.state?.miss ? 1 : 0}${it.state?.suspended ? 1 : 0}`)
      .join(';');
    if (!force && sig === this._contactSig) return;
    this._contactSig = sig;
    box.innerHTML = '';
    for (const it of items) {
      const row = document.createElement('div');
      row.className = 'contact-item';
      if (it.state?.miss) row.classList.add('miss');
      if (it.state?.suspended) row.classList.add('suspended');
      const text = document.createElement('span');
      text.className = 'ci-text';
      text.textContent = `${it.ownerLabel} → ${it.targetLabel}`;
      row.appendChild(text);
      if (it.state?.miss || it.state?.suspended) {
        const st = document.createElement('span');
        st.className = 'ci-state';
        st.textContent = it.state.suspended ? '目标已隐藏' : `够不到 ${Math.round(it.state.posMm / 10)} cm`;
        row.appendChild(st);
      }
      row.title = '点击选中这只手 / 脚';
      row.addEventListener('click', () => {
        this.mannequinMgr.setActiveFigure(it.fig.id);
        this.joints.selectJoint(it.contact.bone);
        this.syncGenderButtons();
        this.syncJointBar();
      });
      const x = document.createElement('button');
      x.className = 'ci-x';
      x.textContent = '✕';
      x.title = '解除这个接触';
      x.addEventListener('click', (e) => {
        e.stopPropagation();
        if (this.contact.unlockContact(it.fig, it.contact.bone)) {
          this.history.push(this.captureSnapshot());
          this.showToast('已解除接触锁定');
        }
      });
      row.appendChild(x);
      box.appendChild(row);
    }
    const empty = document.getElementById('contact-empty');
    if (empty) empty.style.display = items.length ? 'none' : '';
    const clr = document.getElementById('btn-contact-clear');
    if (clr) clr.style.display = items.length ? '' : 'none';
  }

  _buildSceneSlots() {
    const box = document.getElementById('scene-slots-grid');
    if (!box) return;
    box.innerHTML = '';
    for (let slot = 1; slot <= 3; slot++) {
      const key = `posestudio_slot_${slot}`;
      const hasData = !!localStorage.getItem(key);
      const card = document.createElement('div');
      card.className = 'card-btn';
      card.style.padding = '7px 6px';
      card.innerHTML = `
        <span>存档 ${slot}</span>
        <span class="card-sub">${hasData ? '已保存' : '空槽位'}</span>
        <div style="display:flex; gap:4px; width:100%; margin-top:2px;">
          <button class="mini-btn" data-save="${slot}" style="flex:1;">存</button>
          <button class="mini-btn" data-load="${slot}" style="flex:1;" ${hasData ? '' : 'disabled'}>读</button>
        </div>
      `;
      card.querySelector(`[data-save="${slot}"]`).addEventListener('click', (e) => {
        e.stopPropagation();
        try {
          localStorage.setItem(key, JSON.stringify(this.captureSnapshot()));
          this._buildSceneSlots();
          this.showToast(`已保存至存档 ${slot}`);
        } catch {
          this.showToast('本地存储空间不足');
        }
      });
      card.querySelector(`[data-load="${slot}"]`).addEventListener('click', async (e) => {
        e.stopPropagation();
        try {
          const raw = localStorage.getItem(key);
          if (!raw) return;
          await this.applySnapshot(JSON.parse(raw));
          this.history.push(this.captureSnapshot());
          this.showToast(`已读取存档 ${slot}`);
        } catch {
          this.showToast('存档读取失败');
        }
      });
      box.appendChild(card);
    }
  }

  _buildDynamicPresets() {
    const catBox = document.getElementById('pose-category-tabs');
    if (catBox) {
      catBox.innerHTML = '';
      // v10.18: 「我的」= personal pose library, right after 「全部」
      const cats = [...POSE_CATEGORIES];
      cats.splice(1, 0, { id: 'mine', name: '★ 我的' });
      for (const c of cats) {
        const b = document.createElement('button');
        b.className = `pill-filter-btn${c.id === this.activePoseCategory ? ' active' : ''}`;
        if (c.id === 'mine') b.classList.add('mine-tab');
        b.textContent = c.name;
        b.addEventListener('click', () => {
          this.activePoseCategory = c.id;
          catBox.querySelectorAll('.pill-filter-btn').forEach((x) => x.classList.toggle('active', x === b));
          this._renderPosePresets();
        });
        catBox.appendChild(b);
      }
    }
    this._renderPosePresets();
    this._buildSceneSlots();

    const handGrid = document.getElementById('hand-preset-grid');
    handGrid.innerHTML = '';
    for (let hIdx = 0; hIdx < HAND_PRESETS.length; hIdx++) {
      const h = HAND_PRESETS[hIdx];
      const btn = document.createElement('button');
      btn.className = 'thumb-card';
      btn.dataset.handId = h.id;
      btn.title = h.name;
      btn.setAttribute('aria-label', h.name);
      this._applyAtlasSprite(btn, './assets/thumbs/hands_atlas.webp', hIdx, 5, 4);
      btn.innerHTML = `<span class="thumb-label">${h.name}</span>`;
      btn.addEventListener('click', () => {
        const fig = this.mannequinMgr.getActiveFigure();
        if (fig) {
          this._handBlendBase = captureHandBaseQuats(fig, this.handTarget);
        }
        this._activeHandPreset = h;
        handGrid.querySelectorAll('.thumb-card').forEach((c) => c.classList.toggle('active', c === btn));
        this._syncBlendRows();
        document.getElementById('rng-hand-blend').value = '100';
        document.getElementById('val-hand-blend').textContent = '100%';
        this.fingerCurls = [...h.fingers];
        this.handSpread = h.spread;
        document.getElementById('rng-hand-curl').value = h.curl;
        document.getElementById('val-hand-curl').textContent = `${h.curl}%`;
        document.getElementById('rng-hand-spread').value = h.spread;
        document.getElementById('val-hand-spread').textContent = `${h.spread}%`;
        this._syncFingerSliders();
        if (fig) {
          applyHandState(fig, this.handTarget, this.fingerCurls, this.handSpread);
          this.propMgr?.updateAttachedProps(this.mannequinMgr);
          this.history.push(this.captureSnapshot());
        }
      });
      handGrid.appendChild(btn);
    }

    const fingerBox = document.getElementById('per-finger-sliders');
    fingerBox.innerHTML = '';
    this.fingerRangeEls = [];
    FINGER_LABELS.forEach((fl, idx) => {
      const row = document.createElement('div');
      row.className = 'slider-row';
      row.innerHTML = `
        <div class="slider-head"><span>${fl.name}</span><span id="val-finger-${idx}">${this.fingerCurls[idx]}%</span></div>
        <input type="range" id="rng-finger-${idx}" min="0" max="100" step="1" value="${this.fingerCurls[idx]}" />
      `;
      fingerBox.appendChild(row);
      const rng = row.querySelector('input');
      const val = row.querySelector(`#val-finger-${idx}`);
      this.fingerRangeEls.push({ rng, val });
      rng.addEventListener('input', () => {
        this.fingerCurls[idx] = Number(rng.value);
        val.textContent = `${rng.value}%`;
        const fig = this.mannequinMgr.getActiveFigure();
        if (fig) {
          applyHandState(fig, this.handTarget, this.fingerCurls, this.handSpread);
          this.propMgr?.updateAttachedProps(this.mannequinMgr);
        }
      });
      rng.addEventListener('change', () => this.history.push(this.captureSnapshot()));
    });

    const propCatBox = document.getElementById('prop-category-tabs');
    if (propCatBox) {
      propCatBox.innerHTML = '';
      for (const g of PROP_GROUPS) {
        const b = document.createElement('button');
        b.className = `pill-filter-btn${g.id === this.activePropGroup ? ' active' : ''}`;
        b.textContent = g.name;
        b.addEventListener('click', () => {
          this.activePropGroup = g.id;
          propCatBox.querySelectorAll('.pill-filter-btn').forEach((x) => x.classList.toggle('active', x === b));
          this._renderPropCatalog();
        });
        propCatBox.appendChild(b);
      }
    }
    this._renderPropCatalog();

    const propColorGrid = document.getElementById('prop-color-grid');
    if (propColorGrid) {
      propColorGrid.innerHTML = '';
      for (const [ck, cs] of Object.entries(PROP_COLORS)) {
        const b = document.createElement('button');
        b.className = 'mini-btn';
        b.dataset.propColor = ck;
        b.textContent = cs.label;
        b.addEventListener('click', () => {
          const prop = this.propMgr?.getSelectedProp();
          if (!prop) return;
          this.propMgr.setPropColor(prop.id, ck);
          this.syncPropsPanel();
          this.history.push(this.captureSnapshot());
        });
        propColorGrid.appendChild(b);
      }
    }
  }

  /** The blend sliders only do something after a preset was picked: show them from then on. */
  _syncBlendRows() {
    const poseRow = document.getElementById('pose-blend-row');
    if (poseRow) poseRow.style.display = this._activePoseId ? '' : 'none';
    const handRow = document.getElementById('hand-blend-row');
    if (handRow) handRow.style.display = this._activeHandPreset ? '' : 'none';
  }

  _syncFingerSliders() {
    this.fingerRangeEls.forEach(({ rng, val }, idx) => {
      rng.value = this.fingerCurls[idx];
      val.textContent = `${this.fingerCurls[idx]}%`;
    });
  }

  _bindTopHUD() {
    this.btnMenu.addEventListener('click', (e) => {
      e.stopPropagation();
      this._togglePopover(this.menuPopover, this.btnMenu);
    });
    this.btnLens.addEventListener('click', (e) => {
      e.stopPropagation();
      this._togglePopover(this.lensPopover, this.btnLens);
    });

    document.getElementById('chk-joints').addEventListener('change', (e) => {
      this.joints.setHandlesVisible(e.target.checked);
    });
    document.getElementById('chk-detail-joints').addEventListener('change', (e) => {
      this.joints.setDetailVisible(e.target.checked);
    });
    document.getElementById('chk-gizmo').addEventListener('change', (e) => {
      this.joints.setGizmoVisible(e.target.checked);
    });
    document.getElementById('chk-light-gizmo').addEventListener('change', (e) => {
      this.lighting.setGizmoVisible(e.target.checked);
    });
    document.getElementById('btn-light-gizmo-reset')?.addEventListener('click', () => {
      this.lighting.setGizmoPosition(null);
      this.showToast('金色箭头已放回默认位置');
    });
    document.getElementById('chk-grid').addEventListener('change', (e) => {
      this.studioScene.setGridVisible(e.target.checked);
    });
    document.getElementById('chk-ik').addEventListener('change', (e) => {
      this.joints.ikEnabled = e.target.checked;
    });
    document.getElementById('chk-limits').addEventListener('change', (e) => {
      this.joints.limitsEnabled = e.target.checked;
    });
    document.getElementById('chk-head-neck').addEventListener('change', (e) => {
      this.joints.headNeckCoupling = e.target.checked;
    });

    const rngFov = document.getElementById('rng-fov');
    this.rngFov = rngFov;
    rngFov.addEventListener('input', () => this.setLensFov(Number(rngFov.value)));
    document.querySelectorAll('#lens-presets [data-lens]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.setLensFov(StudioScene.mmToFov(Number(btn.dataset.lens)));
        this.showToast(`镜头 ${btn.dataset.lens}mm（已推拉镜头保持人偶大小）`);
      });
    });
    this._syncLensLabel();

    document.getElementById('chk-thirds').addEventListener('change', (e) => {
      document.getElementById('thirds-overlay').classList.toggle('show', e.target.checked);
    });
    this._bindPerspectiveGuides();
    this._bindProjectControls();
    this._bindContactTools();

    // Whole-pose actions (姿势 panel; reset is also in the whole-figure context bar)
    document.getElementById('btn-snap-ground').addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (fig) {
        this.mannequinMgr.snapFeetToGround(fig);
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
        this.history.push(this.captureSnapshot());
        this.showToast('已完成双脚贴地校准');
      }
    });
    // v10.20 按重力放稳：从最低点开始往重心一侧倒，直到重心落在着地点围成的范围里
    document.getElementById('btn-settle-ground')?.addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig) return;
      const res = settleOnGround(this.mannequinMgr, fig);
      this.propMgr?.updateAttachedProps(this.mannequinMgr);
      if (res && res.applied) {
        this.history.push(this.captureSnapshot());
        this.showToast(`已放稳：整体转了 ${(res.angle * 180 / Math.PI).toFixed(1)}°`);
      } else if (res && res.supported) {
        this.showToast('已经是稳的，不用动');
      } else {
        this.mannequinMgr.snapFeetToGround(fig);
        this.history.push(this.captureSnapshot());
        this.showToast('转到 35° 还放不稳（像是靠椅子、墙撑着的姿势），只做了贴地');
      }
    });

    const resetPose = () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (fig) {
        this.mannequinMgr.resetFigurePose(fig);
        this.joints.deselectJoint();
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
        this._activePoseId = null;
        this._renderPosePresets();
        this._syncBlendRows();
        this.history.push(this.captureSnapshot());
        this.showToast('已恢复初始 A-Pose');
      }
    };
    document.getElementById('btn-reset-pose').addEventListener('click', resetPose);
    document.getElementById('btn-fig-reset-pose')?.addEventListener('click', resetPose);

    document.getElementById('btn-pose-flip')?.addEventListener('click', () => {
      if (!this.mannequinMgr.getActiveFigure()) return;
      this.joints.flipEntirePose();
      this.propMgr?.updateAttachedProps(this.mannequinMgr);
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
      this.showToast('已完成全身左右镜像');
    });

    this.btnOrtho.addEventListener('click', () => {
      const isOrtho = this.studioScene.toggleProjection();
      this.joints.updateCameraReference();
      this.btnOrtho.textContent = isOrtho ? '正交' : '透视';
      this.btnOrtho.classList.toggle('active', isOrtho);
      this.showToast(isOrtho ? '已切换至正交投影' : '已切换至透视投影');
    });
  }

  setLensFov(fov) {
    this.studioScene.setFov(fov, { keepFraming: true });
    this._syncLensLabel();
  }

  _syncLensLabel() {
    const fov = this.studioScene.perspCamera.fov;
    const mm = Math.round(StudioScene.fovToMm(fov));
    document.getElementById('val-fov').textContent = `${Math.round(fov)}° · ${mm}mm`;
    if (this.btnLens) this.btnLens.textContent = `${mm}mm`;
    if (this.rngFov) this.rngFov.value = String(Math.round(fov));
    document.querySelectorAll('#lens-presets [data-lens]').forEach((b) => {
      b.classList.toggle('active', Math.abs(Number(b.dataset.lens) - mm) <= 1);
    });
  }

  /** Centre the active figure and fit it to the view (F). */
  frameActiveFigure() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;
    fig.rootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(fig.skinnedMesh, true);
    this.studioScene.frameBox(box);
  }

  setPanMode(enabled) {
    this.studioScene.setPanMode(enabled);
    document.getElementById('btn-pan-mode').classList.toggle('active', this.studioScene.panMode);
  }

  _bindViewTools() {
    document.getElementById('btn-pan-mode').addEventListener('click', () => {
      this.setPanMode(!this.studioScene.panMode);
      this.showToast(this.studioScene.panMode ? '平移模式：单指 / 左键拖动平移镜头' : '已恢复：单指 / 左键拖动旋转镜头');
    });
    document.getElementById('btn-frame').addEventListener('click', () => this.frameActiveFigure());
    document.getElementById('btn-home-view').addEventListener('click', () => this.studioScene.resetView());
  }

  _bindDrawingAids() {
    const studyBtns = document.querySelectorAll('#study-mode-grid [data-study]');
    studyBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const steps = Number(btn.dataset.study);
        studyBtns.forEach((b) => b.classList.toggle('active', b === btn));
        this.mannequinMgr.setStudyMode(steps);
        // AO would add grey gradients back into a flat value study
        this.studioScene.setAOEnabled(steps === 0 && document.getElementById('chk-ao').checked);
        this._syncDependentRows();
      });
    });
    const rngThr = document.getElementById('rng-study-threshold');
    rngThr.addEventListener('input', () => {
      const v = Number(rngThr.value);
      document.getElementById('val-study-threshold').textContent = v.toFixed(2);
      this.mannequinMgr.setStudyThreshold(v);
    });

    document.getElementById('chk-outline').addEventListener('change', (e) => {
      this.mannequinMgr.setOutlineVisible(e.target.checked);
      this._syncDependentRows();
    });
    const rngOw = document.getElementById('rng-outline-width');
    rngOw.addEventListener('input', () => {
      const v = Number(rngOw.value);
      document.getElementById('val-outline-width').textContent = `${v.toFixed(1)}×`;
      this.mannequinMgr.setOutlineWidth(0.0022 * v);
    });

    const qualityBtns = document.querySelectorAll('#quality-grid [data-quality]');
    qualityBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.studioScene.setQuality(btn.dataset.quality);
        qualityBtns.forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    const rngDetail = document.getElementById('rng-detail');
    rngDetail.addEventListener('input', () => {
      const v = Number(rngDetail.value);
      document.getElementById('val-detail').textContent = `${Math.round(v * 100)}%`;
      this.mannequinMgr.setDetailStrength(v);
    });
    document.getElementById('chk-ao').addEventListener('change', (e) => {
      const studyActive = document.querySelector('#study-mode-grid .active')?.dataset.study !== '0';
      this.studioScene.setAOEnabled(e.target.checked && !studyActive);
      this._syncDependentRows();
    });
    const rngAo = document.getElementById('rng-ao');
    rngAo.addEventListener('input', () => {
      const v = Number(rngAo.value);
      document.getElementById('val-ao').textContent = `${Math.round(v * 100)}%`;
      this.studioScene.setAOIntensity(v);
    });

    // Export resolution
    this.exportScale = 1;
    const scaleBtns = document.querySelectorAll('#export-scale [data-scale]');
    scaleBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.exportScale = Number(btn.dataset.scale);
        scaleBtns.forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    // Reference photo overlay
    const refImg = document.getElementById('ref-overlay');
    const fileRef = document.getElementById('file-ref-image');
    document.getElementById('btn-ref-load').addEventListener('click', () => fileRef.click());
    fileRef.addEventListener('change', () => {
      const file = fileRef.files && fileRef.files[0];
      if (!file) return;
      if (refImg.dataset.url) URL.revokeObjectURL(refImg.dataset.url);
      const url = URL.createObjectURL(file);
      refImg.dataset.url = url;
      refImg.src = url;
      refImg.classList.add('show');
      fileRef.value = '';
      this._syncDependentRows();
      this.showToast('已叠加参考照片（不会被导出）');
    });
    document.getElementById('btn-ref-clear').addEventListener('click', () => {
      refImg.classList.remove('show');
      if (refImg.dataset.url) URL.revokeObjectURL(refImg.dataset.url);
      refImg.removeAttribute('src');
      delete refImg.dataset.url;
      this._syncDependentRows();
    });
    const rngRef = document.getElementById('rng-ref-opacity');
    rngRef.addEventListener('input', () => {
      const v = Number(rngRef.value);
      refImg.style.opacity = String(v);
      document.getElementById('val-ref-opacity').textContent = `${Math.round(v * 100)}%`;
    });
    this._syncDependentRows();
  }

  /** Grey out controls that have no effect in the current state (they stay usable). */
  _syncDependentRows() {
    const dim = (id, off) => {
      const el = document.getElementById(id);
      if (el) el.style.opacity = off ? '0.45' : '';
    };
    const study = Number(document.querySelector('#study-mode-grid .active')?.dataset.study ?? 0);
    dim('study-threshold-row', !(study === 2 || study === 3));
    dim('outline-width-row', !document.getElementById('chk-outline')?.checked);
    dim('ao-strength-row', !document.getElementById('chk-ao')?.checked || study !== 0);
    const hasRef = document.getElementById('ref-overlay')?.classList.contains('show');
    dim('ref-opacity-row', !hasRef);
    const clr = document.getElementById('btn-ref-clear');
    if (clr) clr.disabled = !hasRef;
  }

  _bindBottomHUD() {
    this.btnCamera.addEventListener('click', (e) => {
      e.stopPropagation();
      this._togglePopover(this.cameraPopover, this.btnCamera);
    });
    this.btnFiles.addEventListener('click', (e) => {
      e.stopPropagation();
      this._buildSceneSlots();
      this._togglePopover(this.filesPopover, this.btnFiles);
    });

    const runExport = (transparent) => {
      this._closePopovers();
      const prevHandles = this.joints.handlesVisible;
      const prevGizmo = this.joints.gizmoVisible;
      const prevLightGizmo = this.lighting.state.gizmoVisible;
      const prevTC = this.joints.transformControls.visible;
      const includeSky = document.getElementById('chk-export-sky')?.checked ?? true;
      const includeGround = document.getElementById('chk-export-ground')?.checked ?? true;
      const shadowCatcher = document.getElementById('chk-export-shadow')?.checked ?? true;
      const dataUrl = this.studioScene.capturePNG({
        transparent,
        includeSky,
        includeGround,
        shadowCatcher,
        scale: this.exportScale || 1,
        hideHelpers: () => {
          this.joints.setHandlesVisible(false);
          this.joints.setGizmoVisible(false);
          this.joints.transformControls.visible = false;
          this.mannequinMgr.setSelectionHighlightSuppressed(true);
          this.lighting.setGizmoVisible(false);
          this.contact?.setHelpersHidden(true);
          if (this.guides) {
            this.guides.hiddenForExport = true;
          }
        },
        restoreHelpers: () => {
          this.contact?.setHelpersHidden(false);
          if (this.guides) {
            this.guides.hiddenForExport = false;
          }
          this.joints.setHandlesVisible(prevHandles);
          this.joints.setGizmoVisible(prevGizmo);
          this.joints.transformControls.visible = prevTC;
          this.mannequinMgr.setSelectionHighlightSuppressed(false);
          this.lighting.setGizmoVisible(prevLightGizmo);
        },
      });

      const a = document.createElement('a');
      a.href = dataUrl;
      a.download = transparent ? 'posestudio-transparent.png' : 'posestudio-reference.png';
      a.click();
      this.showToast(transparent ? '已导出透明底参考图' : '已导出影棚参考图');
    };

    document.getElementById('btn-export-studio').addEventListener('click', () => runExport(false));
    document.getElementById('btn-export-transparent').addEventListener('click', () => runExport(true));

    document.getElementById('btn-export-obj')?.addEventListener('click', () => {
      this._closePopovers();
      const objText = this.mannequinMgr.exportSceneToOBJ(this.propMgr);
      const blob = new Blob([objText], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'posestudio-scene.obj';
      a.click();
      URL.revokeObjectURL(url);
      this.showToast('已导出 3D 模型 (.OBJ)');
    });

    document.getElementById('btn-toggle-clean-ui').addEventListener('click', () => {
      this._closePopovers(null, { includePanel: true });
      this.hudLayer.classList.add('ui-hidden');
      this.joints.setHandlesVisible(false);
      this.joints.setGizmoVisible(false);
      this.lighting.setGizmoVisible(false);
    });

    this.btnRestoreUi.addEventListener('click', () => {
      this.hudLayer.classList.remove('ui-hidden');
      this.joints.setHandlesVisible(document.getElementById('chk-joints').checked);
      this.joints.setGizmoVisible(document.getElementById('chk-gizmo').checked);
      this.lighting.setGizmoVisible(document.getElementById('chk-light-gizmo').checked);
    });

    // Click outside a popover closes it (the docked side panel is not affected)
    document.addEventListener('pointerdown', (e) => {
      const insideSome = this._popoverPairs().some(([pop, btn]) => pop?.contains(e.target) || btn?.contains(e.target));
      if (!insideSome) this._closePopovers();
    });
  }

  _bindJointBar() {
    const onSliderInput = () => {
      this.valJx.textContent = `${this.rngJx.value}°`;
      this.valJy.textContent = `${this.rngJy.value}°`;
      this.valJz.textContent = `${this.rngJz.value}°`;
      this.joints.setSelectedRelativeEulerDeg(
        Number(this.rngJx.value),
        Number(this.rngJy.value),
        Number(this.rngJz.value)
      );
    };

    for (const rng of [this.rngJx, this.rngJy, this.rngJz]) {
      rng.addEventListener('input', onSliderInput);
      rng.addEventListener('change', () => this.history.push(this.captureSnapshot()));
    }

    this.rngPole.addEventListener('input', () => {
      const def = HANDLE_DEFS.find((d) => d.bone === this.joints.selectedBoneName);
      if (!def || !def.ikChain) return;
      const deg = Number(this.rngPole.value);
      this.valPole.textContent = `${deg}°`;
      this.joints.poleAngles[def.ikChain] = deg;
      const fig = this.mannequinMgr.getActiveFigure();
      const bone = fig && fig.bones[def.bone];
      if (fig && bone) {
        const pos = bone.getWorldPosition(new (this.studioScene.camera.position.constructor)());
        this.joints.solveTwoBoneIK(fig, def.ikChain, pos);
      }
    });
    this.rngPole.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    this.btnBackFromHand.addEventListener('click', () => {
      this.joints.exitHandFocus();
      this.syncJointBar();
    });

    this.btnJointGizmo.addEventListener('click', () => {
      const next = !this.joints.gizmoVisible;
      this.joints.setGizmoVisible(next);
      const chk = document.getElementById('chk-gizmo');
      if (chk) chk.checked = next;
      this.syncJointBar();
    });

    this.btnJointHandFocus.addEventListener('click', () => {
      const b = this.joints.selectedBoneName;
      const side = b === 'hand_r' ? 'r' : 'l';
      this.joints.enterHandFocus(side);
      this.syncJointBar();
      this.showToast('已聚焦手部：可拖拽或点击 15 个指节青点');
    });

    this.btnJointHandProps.addEventListener('click', () => this.openPanel('props'));

    this.rngToe.addEventListener('input', () => {
      const b = this.joints.selectedBoneName;
      if (b !== 'foot_l' && b !== 'foot_r') return;
      const side = b.endsWith('_r') ? 'r' : 'l';
      const fig = this.mannequinMgr.getActiveFigure();
      const ball = fig && fig.bones[`ball_${side}`];
      const restQ = fig && fig.restQuats[`ball_${side}`];
      if (!ball || !restQ) return;
      const deg = Number(this.rngToe.value);
      this.valToe.textContent = `${deg}°`;
      ball.quaternion.copy(restQ).multiply(composeSwingTwistY(deg, 0, 0)).normalize();
      fig.rootGroup.updateMatrixWorld(true);
    });
    this.rngToe.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    this.rngFigRotY.addEventListener('input', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig) return;
      const deg = Number(this.rngFigRotY.value);
      this.valFigRotY.textContent = `${deg}°`;
      this.mannequinMgr.setFigureRotationY(fig, deg);
      this.propMgr?.updateAttachedProps(this.mannequinMgr);
    });
    this.rngFigRotY.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    this._bindMultiActions();
    this.btnObjMove.addEventListener('click', () => {
      if (this.joints.selectionMode === 'figure') this.joints.setWholeTransformMode('translate');
      else if (this.joints.selectionMode === 'prop') this.joints.setPropTransformMode('translate');
      this.syncJointBar();
    });
    this.btnObjRotate.addEventListener('click', () => {
      if (this.joints.selectionMode === 'figure') this.joints.setWholeTransformMode('rotate');
      else if (this.joints.selectionMode === 'prop') this.joints.setPropTransformMode('rotate');
      this.syncJointBar();
    });
    this.btnObjScale.addEventListener('click', () => {
      if (this.joints.selectionMode === 'prop') this.joints.setPropTransformMode('scale');
      this.syncJointBar();
    });
    this.btnObjGround.addEventListener('click', () => {
      if (this.joints.selectionMode === 'figure') {
        const fig = this.mannequinMgr.getActiveFigure();
        if (fig) this.mannequinMgr.snapFeetToGround(fig);
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
      } else if (this.joints.selectionMode === 'prop' && this.propMgr?.selectedPropId) {
        this.propMgr.snapPropToGround(this.propMgr.selectedPropId);
      }
      this.history.push(this.captureSnapshot());
      this.showToast('已完成贴地校准');
    });
    this.btnObjVis?.addEventListener('click', () => {
      if (this.joints.selectionMode === 'figure') {
        const fig = this.mannequinMgr.getActiveFigure();
        if (fig) this._toggleFigureVisibility(fig.id);
      } else if (this.joints.selectionMode === 'prop' && this.propMgr?.selectedPropId) {
        this._togglePropVisibility(this.propMgr.selectedPropId);
      }
    });
    this.btnObjDelete.addEventListener('click', () => {
      if (this.joints.selectionMode === 'prop' && this.propMgr?.selectedPropId) {
        this.propMgr.removeProp(this.propMgr.selectedPropId);
        this.joints.clearSelection();
        this.syncPropsPanel();
        this.history.push(this.captureSnapshot());
      } else if (this.joints.selectionMode === 'figure' && this.mannequinMgr.figures.length > 1) {
        this.mannequinMgr.removeFigure();
        this.joints.clearSelection();
        this.syncGenderButtons();
        this.history.push(this.captureSnapshot());
      }
    });

    this.btnPelvisMode.addEventListener('click', () => {
      const isMove = this.joints.togglePelvisMode();
      this.btnPelvisMode.textContent = isMove ? '拖动：移动重心' : '拖动：旋转';
      this.btnPelvisMode.classList.toggle('active', isMove);
    });

    this.btnJointPin.addEventListener('click', () => {
      const name = this.joints.selectedBoneName;
      if (!name) return;
      const on = this.joints.togglePin(name);
      this.syncJointBar();
      this.showToast(on ? '已钉住：拖动其他关节时它保持原位' : '已取消钉住');
    });

    this.btnJointReset.addEventListener('click', () => {
      this.joints.resetSelectedJoint();
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
    });

    this.btnJointMirror.addEventListener('click', () => {
      if (this.joints.mirrorSelectedToOpposite()) {
        this.history.push(this.captureSnapshot());
        this.showToast('已镜像复制到对侧关节');
      } else {
        this.showToast('中轴关节无需左右镜像');
      }
    });

    this.btnBodyFlip.addEventListener('click', () => {
      this.joints.flipEntirePose();
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
      this.showToast('已完成全身左右镜像');
    });

    document.getElementById('btn-icon-done')?.addEventListener('click', () => document.getElementById('btn-joint-close').click());
    document.getElementById('btn-joint-close').addEventListener('click', () => {
      if (this.joints.handFocusSide && !this.joints.selectedBoneName) {
        this.joints.exitHandFocus();
      } else {
        this.joints.clearSelection();
      }
      this.syncJointBar();
    });
  }

  syncJointBar() {
    if (this.joints.handlesVisible) this.joints._updateFigureBadges?.();
    const mode = this.joints.selectionMode;
    const boneName = this.joints.selectedBoneName;
    const inHandFocus = !!this.joints.handFocusSide;

    const hideAllOptional = () => {
      this.jointSlidersEl.style.display = 'none';
      this.ikPoleRow.style.display = 'none';
      this.toeRow.style.display = 'none';
      this.figYRotRow.style.display = 'none';
      this.btnBackFromHand.style.display = 'none';
      this.btnJointGizmo.style.display = 'none';
      this.btnJointHandFocus.style.display = 'none';
      this.btnJointHandProps.style.display = 'none';
      this.btnPelvisMode.style.display = 'none';
      this.btnJointPin.style.display = 'none';
      const bt = document.getElementById('btn-joint-touch');
      if (bt) bt.style.display = 'none';
      const tms = document.getElementById('touch-mode-seg');
      if (tms) tms.style.display = 'none';
      const bu = document.getElementById('btn-joint-unlock');
      if (bu) bu.style.display = 'none';
      const bs = document.getElementById('btn-obj-sit');
      if (bs) bs.style.display = 'none';
      this.btnJointReset.style.display = 'none';
      this.btnJointMirror.style.display = 'none';
      this.btnBodyFlip.style.display = 'none';
      this.btnObjMove.style.display = 'none';
      this.btnObjRotate.style.display = 'none';
      this.btnObjScale.style.display = 'none';
      this.btnObjGround.style.display = 'none';
      if (this.btnObjVis) this.btnObjVis.style.display = 'none';
      if (this.btnObjDup) this.btnObjDup.style.display = 'none';
      this.btnFigResetPose.style.display = 'none';
      this.btnObjDelete.style.display = 'none';
      for (const id of ['btn-obj-multi', 'btn-obj-selectall', 'btn-obj-selgroup', 'btn-obj-group', 'btn-obj-ungroup']) {
        const b = document.getElementById(id);
        if (b) {
          b.style.display = 'none';
          b.classList.remove('active');
        }
      }
    };
    const showBtn = (id, on = true) => {
      const b = document.getElementById(id);
      if (b) b.style.display = on ? 'inline-block' : 'none';
      return b;
    };

    hideAllOptional();
    const finish = () => this._syncToolGroups();
    // v10.17: whole figure / prop selected -> a bare row of icon buttons (no panel, no title row)
    const iconMode = mode === 'figure' || mode === 'multi' || (mode === 'prop' && !!this.propMgr?.getSelectedProp());
    this.jointBar.classList.toggle('icon-mode', iconMode);
    const chipText = document.getElementById('icon-bar-chip-text');
    const setVis = (hidden) => {
      if (!this.btnObjVis) return;
      const lbl = this.btnObjVis.querySelector('.lbl');
      if (lbl) lbl.textContent = hidden ? '显示' : '隐藏';
      else this.btnObjVis.textContent = hidden ? '显示' : '隐藏';
      this.btnObjVis.dataset.tip = hidden ? '显示' : '隐藏';
      this.btnObjVis.setAttribute('aria-label', hidden ? '显示' : '隐藏');
      this.btnObjVis.classList.toggle('is-off', !!hidden);
    };

    if (mode === 'multi') {
      const objs = this.joints.multiObjects();
      const nFig = objs.filter((o) => o.kind === 'figure').length;
      const grp = this.joints.multi && this.joints.multi.group;
      const picking = !!(this.joints.multi && this.joints.multi.picking);
      this.jointBarName.textContent = `${grp ? '组' : '多选'} · ${objs.length} 个`;
      if (chipText) chipText.textContent = grp ? `组 · ${objs.length}` : `已选 ${objs.length}`;
      const chip = document.getElementById('icon-bar-chip');
      if (chip) {
        chip.dataset.tip = grp ? `已选中整组（${objs.length} 个）：再点其中一个 = 只调整它` : `已选 ${objs.length} 个：点别的人偶 / 道具加入或移出`;
        chip.classList.add('is-prop');
      }
      this.jointBar.classList.add('open');
      showBtn('btn-obj-multi')?.classList.toggle('active', picking);
      showBtn('btn-obj-selectall');
      this.btnObjMove.style.display = 'inline-block';
      this.btnObjRotate.style.display = 'inline-block';
      this.btnObjMove.classList.toggle('active', this.joints.wholeTransformMode === 'translate');
      this.btnObjRotate.classList.toggle('active', this.joints.wholeTransformMode === 'rotate');
      if (nFig) {
        this.btnBodyFlip.style.display = 'inline-block';
        this.btnFigResetPose.style.display = 'inline-block';
      }
      this.btnObjGround.style.display = 'inline-block';
      if (this.btnObjDup) this.btnObjDup.style.display = 'inline-block';
      const allHidden = objs.every((o) => this.joints._thing(o.kind, o.id)?.visible === false);
      if (this.btnObjVis) {
        this.btnObjVis.style.display = 'inline-block';
        setVis(allHidden);
        this.btnObjVis.classList.toggle('active', allHidden);
      }
      this.btnObjDelete.style.display = 'inline-block';
      showBtn('btn-obj-group', !grp && objs.length >= 2);
      showBtn('btn-obj-ungroup', !!grp);
      return finish();
    }

    if (mode === 'figure') {
      const fig = this.mannequinMgr.getActiveFigure();
      const idx = fig ? this.mannequinMgr.figures.indexOf(fig) + 1 : 1;
      const figHidden = fig && fig.visible === false;
      this.jointBarName.textContent = `全身选中 · ${idx} 号人偶${figHidden ? '（已隐藏）' : ''}`;
      if (chipText) chipText.textContent = String(idx);
      const chip = document.getElementById('icon-bar-chip');
      if (chip) {
        chip.dataset.tip = `${idx} 号人偶${figHidden ? '（已隐藏）' : ''}`;
        chip.classList.remove('is-prop');
      }
      this.jointBar.classList.add('open');
      this.btnObjMove.style.display = 'inline-block';
      this.btnObjRotate.style.display = 'inline-block';
      this.btnObjMove.classList.toggle('active', this.joints.wholeTransformMode === 'translate');
      this.btnObjRotate.classList.toggle('active', this.joints.wholeTransformMode === 'rotate');
      this.btnObjGround.style.display = 'inline-block';
      if (this.btnObjVis) {
        this.btnObjVis.style.display = 'inline-block';
        setVis(figHidden);
        this.btnObjVis.classList.toggle('active', !!figHidden);
      }
      this.btnBodyFlip.style.display = 'inline-block';
      if (this.mannequinMgr.figures.length > 1) this.btnObjDelete.style.display = 'inline-block';
      if (this.btnObjDup) this.btnObjDup.style.display = 'inline-block';
      this.btnFigResetPose.style.display = 'inline-block';
      showBtn('btn-obj-multi');
      showBtn('btn-obj-selgroup', !!(fig && fig.groupId));
      // icon row: the facing slider only comes up in rotate mode (the viewport ring rotates too)
      this.figYRotRow.style.display = this.joints.wholeTransformMode === 'rotate' ? 'flex' : 'none';
      const deg = fig ? Math.round(THREE.MathUtils.radToDeg(fig.rootGroup.rotation.y)) : 0;
      this.rngFigRotY.value = String(deg);
      this.valFigRotY.textContent = `${deg}°`;
      return finish();
    }

    if (mode === 'prop') {
      const prop = this.propMgr?.getSelectedProp();
      if (!prop) {
        this.jointBar.classList.remove('open');
        return;
      }
      const propHidden = !prop.visible;
      this.jointBarName.textContent = `道具 · ${prop.label}${prop.attachTo ? '（已绑定手掌）' : ''}${propHidden ? '（已隐藏）' : ''}`;
      if (chipText) chipText.textContent = prop.label;
      const chip = document.getElementById('icon-bar-chip');
      if (chip) {
        chip.dataset.tip = this.jointBarName.textContent;
        chip.classList.add('is-prop');
      }
      this.jointBar.classList.add('open');
      if (!prop.attachTo) {
        this.btnObjMove.style.display = 'inline-block';
        this.btnObjRotate.style.display = 'inline-block';
        this.btnObjScale.style.display = 'inline-block';
        this.btnObjMove.classList.toggle('active', this.joints.propTransformMode === 'translate');
        this.btnObjRotate.classList.toggle('active', this.joints.propTransformMode === 'rotate');
        this.btnObjScale.classList.toggle('active', this.joints.propTransformMode === 'scale');
        this.btnObjGround.style.display = 'inline-block';
        const bs = document.getElementById('btn-obj-sit');
        if (bs && this.contact?.isSittable(prop)) bs.style.display = 'inline-block';
      }
      if (this.btnObjVis) {
        this.btnObjVis.style.display = 'inline-block';
        setVis(propHidden);
        this.btnObjVis.classList.toggle('active', propHidden);
      }
      this.btnObjDelete.style.display = 'inline-block';
      if (!prop.attachTo) showBtn('btn-obj-multi');
      showBtn('btn-obj-selgroup', !!prop.groupId);
      this.syncPropsPanel();
      return finish();
    }

    if (!boneName) {
      if (inHandFocus) {
        const sLabel = this.joints.handFocusSide === 'r' ? '右手' : '左手';
        this.jointBarName.textContent = `${sLabel}精细操控（拖动 15 个指节青点）`;
        this.jointBar.classList.add('open');
        this.btnBackFromHand.style.display = 'inline-block';
        this.btnJointGizmo.style.display = 'inline-block';
        this.btnJointGizmo.classList.toggle('active', this.joints.gizmoVisible);
      } else {
        this.jointBar.classList.remove('open');
      }
      return finish();
    }

    const def =
      HANDLE_DEFS.find((d) => d.bone === boneName) ||
      FINGER_HANDLE_DEFS.find((d) => d.bone === boneName);
    this.jointBarName.textContent = def ? def.label : boneName;
    this.jointBar.classList.add('open');
    this.jointSlidersEl.style.display = 'grid';

    if (inHandFocus) this.btnBackFromHand.style.display = 'inline-block';
    this.btnJointGizmo.style.display = 'inline-block';
    this.btnJointGizmo.classList.toggle('active', this.joints.gizmoVisible);
    this.btnJointReset.style.display = 'inline-block';
    this.btnJointMirror.style.display = 'inline-block';
    this.btnBodyFlip.style.display = 'inline-block';

    if (boneName === 'hand_l' || boneName === 'hand_r') {
      if (!inHandFocus) this.btnJointHandFocus.style.display = 'inline-block';
      this.btnJointHandProps.style.display = 'inline-block';
    }

    if (boneName === 'foot_l' || boneName === 'foot_r') {
      const fig = this.mannequinMgr.getActiveFigure();
      const s = boneName.endsWith('_r') ? 'r' : 'l';
      const ball = fig && fig.bones[`ball_${s}`];
      const restQ = fig && fig.restQuats[`ball_${s}`];
      if (ball && restQ) {
        const st = decomposeSwingTwistY(restQ.clone().invert().multiply(ball.quaternion).normalize());
        const tDeg = Math.round(st.tx);
        this.toeRow.style.display = 'flex';
        this.rngToe.value = String(tDeg);
        this.valToe.textContent = `${tDeg}°`;
      }
    }

    this.btnPelvisMode.style.display = boneName === 'pelvis' ? 'inline-block' : 'none';
    this.btnPelvisMode.textContent = this.joints.pelvisDragMove ? '拖动：移动重心' : '拖动：旋转';
    this.btnPelvisMode.classList.toggle('active', this.joints.pelvisDragMove);

    const pinnable = !!(def && def.pinnable);
    this.btnJointPin.style.display = pinnable ? 'inline-block' : 'none';
    const btnTouch = document.getElementById('btn-joint-touch');
    if (btnTouch) {
      btnTouch.style.display = this.contact && /^(hand|foot)_[lr]$/.test(boneName || '') ? 'inline-block' : 'none';
      btnTouch.classList.toggle('active', !!this.contact?.touchActive);
    }
    const tmSeg = document.getElementById('touch-mode-seg');
    if (tmSeg) {
      const isHand = !!this.contact && /^hand_[lr]$/.test(boneName || '');
      tmSeg.style.display = isHand ? 'inline-flex' : 'none';
      if (isHand) {
        const lc = this.contact.getContact(this.mannequinMgr.getActiveFigure(), boneName);
        const cur = lc && !this.contact.touchActive ? lc.mode || null : this.touchMode;
        tmSeg.querySelectorAll('[data-touch-mode]').forEach((b) => b.classList.toggle('active', b.dataset.touchMode === cur));
      }
    }
    const btnUnlock = document.getElementById('btn-joint-unlock');
    if (btnUnlock) {
      const fig = this.mannequinMgr.getActiveFigure();
      btnUnlock.style.display = this.contact && boneName && this.contact.isLocked(fig, boneName) ? 'inline-block' : 'none';
    }
    const pinned = pinnable && !!this.joints.pins[boneName];
    this.btnJointPin.textContent = pinned ? '已钉住 ✓' : '钉住';
    this.btnJointPin.classList.toggle('active', pinned);

    if (def && def.ikChain && this.joints.ikEnabled) {
      this.ikPoleRow.style.display = 'flex';
      const pDeg = this.joints.poleAngles[def.ikChain] || 0;
      this.rngPole.value = pDeg;
      this.valPole.textContent = `${pDeg}°`;
    }

    const e = this.joints.getSelectedRelativeEulerDeg();
    this.rngJx.value = e.x;
    this.rngJy.value = e.y;
    this.rngJz.value = e.z;
    this.valJx.textContent = `${e.x}°`;
    this.valJy.textContent = `${e.y}°`;
    this.valJz.textContent = `${e.z}°`;
    finish();
  }

  /** Hide context-bar groups with no visible button, so the gap between groups stays even. */
  _syncToolGroups() {
    this.jointBar.querySelectorAll('.tool-group').forEach((g) => {
      g.classList.toggle('empty', ![...g.children].some((b) => b.style.display !== 'none'));
    });
  }

  /** Show one panel of the side drawer (does not open it). Kept for ?open_tab= and older callers. */
  switchDrawerTab(tabKey) {
    const panes = document.querySelectorAll('.drawer-pane');
    if (![...panes].some((p) => p.dataset.pane === tabKey)) return;
    panes.forEach((p) => p.classList.toggle('active', p.dataset.pane === tabKey));
    this.activePanel = tabKey;
    const btn = this.railBtns.find((b) => b.dataset.tab === tabKey);
    if (this.drawerTitle && btn) this.drawerTitle.textContent = btn.querySelector('span')?.textContent || '';
    this._syncRail();
  }

  /**
   * 右侧面板（v10.10）：拖标题栏移动、拖左下角调大小、双击标题栏复位；底色透明度三档切换。
   * 位置 / 大小 / 透明度记在浏览器里；窗口变小时自动收回到可见范围。
   */
  _bindDrawerFrame() {
    const d = this.studioDrawer;
    const header = d?.querySelector('.drawer-header');
    if (!d || !header) return;
    this._bindFloatingFrame(d, {
      handle: header,
      rectKey: 'posestudio.drawerRect',
      alphaKey: 'posestudio.drawerAlpha',
      alphaVar: '--drawer-alpha',
      alphaBtn: document.getElementById('btn-drawer-opacity'),
      corner: 'bl',
      minW: 260,
      minH: 180,
      name: '面板',
    });
    // v10.11 底部关节菜单：同样可以拖标题行移动、拖右下角调大小、双击复位、底色半透明
    const bar = this.jointBar || document.getElementById('joint-bar');
    const barHeader = bar?.querySelector('.joint-bar-header');
    if (bar && barHeader) {
      this._bindFloatingFrame(bar, {
        handle: barHeader,
        rectKey: 'posestudio.jointBarRect',
        alphaKey: 'posestudio.jointBarAlpha',
        alphaVar: '--bar-alpha',
        alphaBtn: document.getElementById('btn-bar-opacity'),
        corner: 'br',
        minW: 300,
        minH: 90,
        autoHeight: true,
        name: '关节菜单',
      });
    }
  }

  /**
   * 浮动面板（v10.10 右侧面板，v10.11 起底部关节菜单也用）：拖 handle 移动，拖角上的把手调大小，
   * 双击 handle 复位，透明度按钮三档循环。位置 / 大小 / 透明度存在 localStorage，窗口变化时夹回可见范围。
   * autoHeight：只移动、没调过高度时高度随内容（关节菜单的按钮随选中对象变化）。
   */
  _bindFloatingFrame(el, { handle, rectKey, alphaKey, alphaVar, alphaBtn, corner = 'bl', minW = 260, minH = 120, autoHeight = false, name = '面板' }) {
    const load = (k) => {
      try {
        return JSON.parse(localStorage.getItem(k) || 'null');
      } catch (_) {
        return null;
      }
    };
    const save = (k, v) => {
      try {
        if (v === null) localStorage.removeItem(k);
        else localStorage.setItem(k, JSON.stringify(v));
      } catch (_) {}
    };
    const grip = document.createElement('div');
    grip.className = `frame-resize frame-resize-${corner}`;
    grip.title = `拖动调整${name}大小（双击标题栏复位）`;
    el.appendChild(grip);

    const host = () => {
      const p = el.offsetParent || el.parentElement;
      const r = p ? p.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
      return { left: r.left, top: r.top, width: r.width || window.innerWidth, height: r.height || window.innerHeight };
    };
    let rect = null;
    const apply = (r) => {
      if (!r) {
        for (const k of ['left', 'top', 'width', 'height', 'right', 'bottom', 'transform']) el.style[k] = '';
        el.classList.remove('custom-rect');
        rect = null;
        return null;
      }
      const H = host();
      const w = Math.max(minW, Math.min(r.width, H.width - 16));
      const h = r.height == null ? null : Math.max(minH, Math.min(r.height, H.height - 16));
      Object.assign(el.style, { width: `${w}px`, height: h == null ? '' : `${h}px`, right: 'auto', bottom: 'auto', transform: 'none' });
      const effH = h == null ? el.offsetHeight : h; // 隐藏时为 0：显示后 ResizeObserver 再夹一次
      const l = Math.max(8, Math.min(r.left, H.width - w - 8));
      const t = Math.max(8, Math.min(r.top, H.height - effH - 8));
      Object.assign(el.style, { left: `${l}px`, top: `${t}px` });
      el.classList.add('custom-rect');
      rect = { left: l, top: t, width: w, height: h };
      return rect;
    };
    const current = () => {
      const H = host();
      const b = el.getBoundingClientRect();
      const keepAuto = autoHeight && !(rect && rect.height != null);
      return { left: b.left - H.left, top: b.top - H.top, width: b.width, height: keepAuto ? null : b.height };
    };
    apply(load(rectKey));
    window.addEventListener('resize', () => {
      if (rect) apply(rect);
    });
    // 内容变高（关节菜单换了选中对象）时保持在窗口内
    if (autoHeight && typeof ResizeObserver !== 'undefined') {
      new ResizeObserver(() => {
        if (rect && !el.classList.contains('frame-dragging')) apply(rect);
      }).observe(el);
    }

    const startDrag = (e, onMove) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const r0 = current();
      const x0 = e.clientX;
      const y0 = e.clientY;
      const target = e.currentTarget;
      try {
        target.setPointerCapture(e.pointerId);
      } catch (_) {}
      el.classList.add('frame-dragging');
      const move = (ev) => apply(onMove(r0, ev.clientX - x0, ev.clientY - y0));
      const up = () => {
        target.removeEventListener('pointermove', move);
        target.removeEventListener('pointerup', up);
        target.removeEventListener('pointercancel', up);
        el.classList.remove('frame-dragging');
        if (rect) save(rectKey, rect);
      };
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', up);
      target.addEventListener('pointercancel', up);
    };
    handle.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      startDrag(e, (r0, dx, dy) => ({ ...r0, left: r0.left + dx, top: r0.top + dy }));
    });
    handle.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      apply(null);
      save(rectKey, null);
      this.showToast(`${name}已复位`);
    });
    // 左下角：往左拖变宽（右边缘不动）；右下角：往右拖变宽（左边缘不动）。往下拖都是变高
    grip.addEventListener('pointerdown', (e) =>
      startDrag(e, (r0, dx, dy) => {
        const h0 = r0.height == null ? el.getBoundingClientRect().height : r0.height;
        const height = Math.max(minH, h0 + dy);
        if (corner === 'br') return { left: r0.left, top: r0.top, width: Math.max(minW, r0.width + dx), height };
        const w = Math.max(minW, r0.width - dx);
        return { left: r0.left + r0.width - w, top: r0.top, width: w, height };
      })
    );

    const LEVELS = [0.85, 0.65, 0.45];
    let alpha = LEVELS.includes(load(alphaKey)) ? load(alphaKey) : 0.65;
    const setAlpha = (a) => {
      alpha = a;
      el.style.setProperty(alphaVar, String(a));
      if (alphaBtn) alphaBtn.textContent = `${Math.round(a * 100)}%`;
    };
    setAlpha(alpha);
    alphaBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      setAlpha(LEVELS[(LEVELS.indexOf(alpha) + 1) % LEVELS.length]);
      save(alphaKey, alpha);
    });
  }

  openPanel(tabKey) {
    this.switchDrawerTab(tabKey);
    this.studioDrawer.classList.add('open');
    this.hudLayer.classList.add('panel-open');
    this.studioDrawer.querySelector('.drawer-body').scrollTop = 0;
    if (tabKey === 'props') this.syncPropsPanel();
    if (tabKey === 'lighting') this.syncLightingControls();
    this._syncRail();
  }

  closePanel() {
    this.studioDrawer.classList.remove('open');
    this.hudLayer.classList.remove('panel-open');
    this._syncRail();
  }

  _syncRail() {
    const open = this.studioDrawer.classList.contains('open');
    for (const b of this.railBtns) {
      const on = open && b.dataset.tab === this.activePanel;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', String(on));
    }
  }

  _bindDrawerTabs() {
    this.activePanel = 'models';
    for (const btn of this.railBtns) {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = this.studioDrawer.classList.contains('open');
        if (isOpen && this.activePanel === btn.dataset.tab) this.closePanel();
        else this.openPanel(btn.dataset.tab);
      });
    }
    document.getElementById('btn-drawer-close')?.addEventListener('click', () => this.closePanel());
  }

  _bindModelsTab() {
    const modelBtns = document.querySelectorAll('#model-select-grid [data-model]');

    modelBtns.forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.model;
        await this.mannequinMgr.switchActiveModel(key);
        this.syncGenderButtons();
        this.syncOutfitButtons();
        this.joints.deselectJoint();
        this.history.push(this.captureSnapshot());
        const label = btn.querySelector('span')?.textContent || key;
        this.showToast(`已切换至：${label}`);
      });
    });

    const rngMuscle = document.getElementById('rng-muscle');
    const valMuscle = document.getElementById('val-muscle');
    rngMuscle.addEventListener('input', () => {
      const m = Number(rngMuscle.value);
      valMuscle.textContent = `${Math.round(m * 100)}%`;
      this.mannequinMgr.setMuscleTension(this.mannequinMgr.getActiveFigure(), m);
    });
    rngMuscle.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    const rngDqs = document.getElementById('rng-dqs');
    const valDqs = document.getElementById('val-dqs');
    rngDqs.addEventListener('input', () => {
      const v = Number(rngDqs.value);
      valDqs.textContent = `${Math.round(v * 100)}%`;
      this.mannequinMgr.setSkinningBlend(v);
    });

    document.getElementById('btn-add-second').addEventListener('click', async () => {
      await this.mannequinMgr.addFigure();
      this.syncGenderButtons();
      this.joints.selectWholeFigure(this.mannequinMgr.activeFigureId, 'translate');
      this.history.push(this.captureSnapshot());
      this.showToast('已添加新人偶，可在视口直接拖动平移或旋转');
      this._hintManyFigures();
    });

    document.getElementById('btn-dup-figure')?.addEventListener('click', () => this.duplicateActiveFigure());
    this.btnObjDup?.addEventListener('click', () => this.duplicateActiveFigure());

    document.getElementById('btn-remove-second').addEventListener('click', () => {
      if (this.mannequinMgr.removeFigure()) {
        this.syncGenderButtons();
        this.joints.clearSelection();
        this.history.push(this.captureSnapshot());
        this.showToast('已移除当前人偶');
      } else {
        this.showToast('至少保留 1 个人偶');
      }
    });

    const rngScale = document.getElementById('rng-scale');
    const valScale = document.getElementById('val-scale');
    rngScale.addEventListener('input', () => {
      const s = Number(rngScale.value);
      valScale.textContent = `${Math.round(s * 100)}%`;
      this.mannequinMgr.setFigureScale(this.mannequinMgr.getActiveFigure(), s);
    });
    rngScale.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    const rngHead = document.getElementById('rng-head-scale');
    const valHead = document.getElementById('val-head-scale');
    rngHead.addEventListener('input', () => {
      const s = Number(rngHead.value);
      valHead.textContent = `${Math.round(s * 100)}%`;
      this.mannequinMgr.setHeadScale(this.mannequinMgr.getActiveFigure(), s);
    });
    rngHead.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    // v10.16 child age: rebuilds the figure (rest pose depends on age), so it applies on release
    const rngAge = document.getElementById('rng-age');
    rngAge?.addEventListener('input', () => {
      document.getElementById('val-age').textContent = this._ageLabel(this.mannequinMgr.getActiveFigure(), Number(rngAge.value));
    });
    rngAge?.addEventListener('change', async () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig || !fig.isChild) return;
      const grounded = Math.abs(this._figureMinY(fig)) < 0.01;
      const next = await this.mannequinMgr.setFigureAge(fig, Number(rngAge.value));
      if (grounded && next) this.mannequinMgr.snapFeetToGround(next);
      this.joints.deselectJoint();
      this.syncGenderButtons();
      this.history.push(this.captureSnapshot());
    });
    this._initProportionSliders();
  }

  _ageLabel(fig, age) {
    const h = fig?.skinnedMesh?.userData?.ageRig?.ages?.[String(age)]?.height;
    return h ? `${age} 岁 · 身高 ${h.toFixed(2)} m` : `${age} 岁`;
  }

  /** v10.8 bone lengths: one slider per PROPORTION_KEYS entry (rest pose is rebaked, see setFigureProportions). */
  _initProportionSliders() {
    const host = document.getElementById('prop-sliders');
    if (!host) return;
    this._propInputs = {};
    for (const [key, def] of Object.entries(PROPORTION_KEYS)) {
      const row = document.createElement('div');
      row.className = 'slider-row';
      row.innerHTML = `<div class="slider-head"><span>${def.label}</span><span id="val-prop-${key}">100%</span></div>
        <input type="range" id="rng-prop-${key}" min="${def.range[0]}" max="${def.range[1]}" step="0.01" value="1" />`;
      host.appendChild(row);
      const rng = row.querySelector('input');
      const val = row.querySelector(`#val-prop-${key}`);
      this._propInputs[key] = { rng, val };
      rng.addEventListener('input', () => {
        val.textContent = `${Math.round(Number(rng.value) * 100)}%`;
        this._queueProportions();
      });
      rng.addEventListener('change', () => this.history.push(this.captureSnapshot()));
    }
    document.getElementById('btn-prop-reset').addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig) return;
      this._applyProportions(fig, defaultProportions());
      this.syncGenderButtons();
      this.history.push(this.captureSnapshot());
    });
  }

  _queueProportions() {
    if (this._propRaf) return;
    this._propRaf = requestAnimationFrame(() => {
      this._propRaf = 0;
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig) return;
      const p = {};
      for (const [k, { rng }] of Object.entries(this._propInputs)) p[k] = Number(rng.value);
      this._applyProportions(fig, p);
    });
  }

  /** Pelvis stays put; a figure that stood on the floor keeps standing on it. */
  _applyProportions(fig, p) {
    const mgr = this.mannequinMgr;
    const grounded = Math.abs(this._figureMinY(fig)) < 0.01;
    if (!mgr.setFigureProportions(fig, p)) return;
    if (grounded) mgr.snapFeetToGround(fig);
  }

  _figureMinY(fig) {
    fig.rootGroup.updateMatrixWorld(true);
    const mesh = fig.skinnedMesh;
    const count = mesh.geometry.attributes.position.count;
    const step = count > 30000 ? 24 : 8;
    const t = new THREE.Vector3();
    let minY = Infinity;
    for (let i = 0; i < count; i += step) {
      mesh.getVertexPosition(i, t);
      t.applyMatrix4(mesh.matrixWorld);
      if (t.y < minY) minY = t.y;
    }
    return minY;
  }

  _eyeIconSvg(visible) {
    return visible
      ? '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z"/><circle cx="12" cy="12" r="3"/></svg>'
      : '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-7 0-11-7-11-7a21.77 21.77 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 7 11 7a21.8 21.8 0 0 1-3.16 4.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';
  }

  /** v10.14: no figure cap any more; past 6 figures say once that the view will get slower. */
  _hintManyFigures() {
    const n = this.mannequinMgr.figures.length;
    if (n > 6 && !this._manyFiguresHinted) {
      this._manyFiguresHinted = true;
      this.showToast(`已有 ${n} 个人偶：人偶越多越卡，不需要的可以隐藏或删除`);
    }
  }

  /** Copy the active figure (outfit, pose, facing, scales, muscle tension) plus the props held in its hands. */
  // ------------------------------------------------------------ v10.18 多选 / 成组的按键
  _bindMultiActions() {
    const J = this.joints;
    const on = (id, fn) => document.getElementById(id)?.addEventListener('click', fn);
    on('btn-obj-multi', () => {
      if (J.selectionMode === 'multi' && J.multi) {
        J.multi.picking = !J.multi.picking;
        this.syncJointBar();
        if (J.multi.picking) this.showToast('多选：点别的人偶 / 道具加入或移出选择');
        return;
      }
      if (J.startMultiPick()) this.showToast('多选：点别的人偶 / 道具加入选择（桌面也可 Shift + 点击）', 3200);
    });
    on('btn-obj-selectall', () => J.selectAllForMulti());
    on('btn-obj-selgroup', () => {
      const cur = J._currentItems()[0];
      const gid = cur && J.groupOf(cur.kind, cur.id);
      if (gid) J.selectGroup(gid);
    });
    on('btn-obj-group', () => {
      if (J.selectionMode !== 'multi' || !J.multi) return;
      const gid = `g${Date.now().toString(36)}`;
      for (const o of J.multiObjects()) {
        const t = J._thing(o.kind, o.id);
        if (t) t.groupId = gid;
      }
      J.multi.group = gid;
      J.multi.picking = false;
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
      this.showToast('已成组：以后点其中任何一个就选中整组；整组选中时再点一个 = 单独调整它', 4200);
    });
    on('btn-obj-ungroup', () => {
      if (J.selectionMode !== 'multi' || !J.multi || !J.multi.group) return;
      const gid = J.multi.group;
      for (const f of this.mannequinMgr.figures) if (f.groupId === gid) f.groupId = null;
      for (const p of this.propMgr?.props || []) if (p.groupId === gid) p.groupId = null;
      J.multi.group = null;
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
      this.showToast('已取消成组（仍保持多选）');
    });
    // the shared bar buttons act on the whole selection in multi mode (capture: runs before their own handler)
    const intercept = (el, act) => {
      el?.addEventListener(
        'click',
        (e) => {
          if (J.selectionMode !== 'multi') return;
          e.stopImmediatePropagation();
          this._multiAction(act);
        },
        true
      );
    };
    intercept(this.btnObjGround, 'ground');
    intercept(this.btnObjVis, 'vis');
    intercept(this.btnObjDelete, 'delete');
    intercept(this.btnObjDup, 'dup');
    intercept(this.btnBodyFlip, 'flip');
    intercept(this.btnFigResetPose, 'reset');
  }

  async _multiAction(act) {
    const J = this.joints;
    const M = this.mannequinMgr;
    const objs = J.multiObjects();
    if (!objs.length) return;
    const figs = objs.filter((o) => o.kind === 'figure').map((o) => M.getFigure(o.id)).filter(Boolean);
    const props = objs.filter((o) => o.kind === 'prop').map((o) => this.propMgr?.getProp(o.id)).filter(Boolean);
    if (act === 'ground') {
      for (const f of figs) M.snapFeetToGround(f);
      for (const p of props) this.propMgr.snapPropToGround(p.id);
      this.propMgr?.updateAttachedProps(M);
      J.refreshMulti();
      this.history.push(this.captureSnapshot());
      this.showToast(`已贴地（${objs.length} 个）`);
    } else if (act === 'flip' || act === 'reset') {
      const keepActive = M.activeFigureId;
      for (const f of figs) {
        if (act === 'flip') {
          M.setActiveFigure(f.id);
          J.flipEntirePose();
        } else {
          M.resetFigurePose(f);
          M.snapFeetToGround(f);
        }
      }
      M.setActiveFigure(keepActive);
      this.propMgr?.updateAttachedProps(M);
      J.refreshMulti();
      this.history.push(this.captureSnapshot());
      this.showToast(act === 'flip' ? `已镜像 ${figs.length} 个人偶的姿势` : `已重置 ${figs.length} 个人偶的姿势`);
    } else if (act === 'vis') {
      const anyVisible = objs.some((o) => J._thing(o.kind, o.id)?.visible !== false);
      for (const f of figs) M.setFigureVisible(f, !anyVisible);
      for (const p of props) this.propMgr.setPropVisible(p.id, !anyVisible);
      this.syncGenderButtons();
      this.syncPropsPanel();
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
      this.showToast(anyVisible ? `已隐藏 ${objs.length} 个` : `已显示 ${objs.length} 个`);
    } else if (act === 'delete') {
      let kept = 0;
      const toRemove = figs.slice();
      if (toRemove.length >= M.figures.length) {
        toRemove.pop(); // at least one figure stays in the scene
        kept = 1;
      }
      for (const p of props) this.propMgr.removeProp(p.id);
      for (const f of toRemove) {
        for (const hp of (this.propMgr?.props || []).filter((x) => x.attachTo && x.figureId === f.id)) this.propMgr.removeProp(hp.id);
        M.removeFigure(f.id);
      }
      J.clearSelection();
      this.syncGenderButtons();
      this.syncPropsPanel();
      this.history.push(this.captureSnapshot());
      this.showToast(kept ? '已删除（至少保留 1 个人偶）' : `已删除 ${objs.length} 个`);
    } else if (act === 'dup') {
      await this._duplicateMulti(figs, props, J.multi && J.multi.group);
    }
  }

  /** Copy the whole selection side by side (arrangement kept); a copied group becomes a new group. */
  async _duplicateMulti(figs, props, gid) {
    if (this._duplicating) return;
    this._duplicating = true;
    const J = this.joints;
    const M = this.mannequinMgr;
    try {
      const box = new THREE.Box3();
      for (const f of figs) box.expandByObject(f.skinnedMesh);
      for (const p of props) box.expandByObject(p.mesh);
      const offset = new THREE.Vector3(box.isEmpty() ? 1 : box.max.x - box.min.x + 0.4, 0, 0);
      const newGid = gid ? `g${Date.now().toString(36)}` : null;
      const items = [];
      for (const src of figs) {
        const fig = await M.duplicateFigure(src.id);
        if (!fig) continue;
        fig.rootGroup.position.copy(src.rootGroup.position).add(offset);
        fig.rootGroup.updateMatrixWorld(true);
        fig.groupId = newGid;
        for (const hp of (this.propMgr?.props || []).filter((x) => x.attachTo && x.figureId === src.id)) {
          this.propMgr.addProp(hp.typeKey, { colorKey: hp.colorKey, scale: hp.mesh.scale.toArray(), attachTo: hp.attachTo, figureId: fig.id, visible: hp.visible });
        }
        items.push({ kind: 'figure', id: fig.id });
      }
      for (const src of props) {
        const np = this.propMgr.addProp(src.typeKey, {
          colorKey: src.colorKey,
          position: src.mesh.position.clone().add(offset).toArray(),
          rotation: [src.mesh.rotation.x, src.mesh.rotation.y, src.mesh.rotation.z],
          scale: src.mesh.scale.toArray(),
          visible: src.visible,
          groupId: newGid,
        });
        if (np) items.push({ kind: 'prop', id: np.id });
      }
      this.propMgr?.selectProp(null);
      this.propMgr?.updateAttachedProps(M);
      this.syncGenderButtons();
      this.syncPropsPanel();
      J.selectMulti(items, { group: newGid });
      this.history.push(this.captureSnapshot());
      this.showToast(`已复制 ${items.length} 个，排在右边`);
    } finally {
      this._duplicating = false;
    }
  }

  async duplicateActiveFigure() {
    if (this._duplicating) return;
    const src = this.mannequinMgr.getActiveFigure();
    if (!src) return;
    this._duplicating = true;
    try {
      const fig = await this.mannequinMgr.duplicateFigure(src.id);
      if (!fig) return;
      if (this.propMgr) {
        const held = this.propMgr.props.filter((p) => p.attachTo && p.figureId === src.id);
        for (const p of held) {
          this.propMgr.addProp(p.typeKey, {
            colorKey: p.colorKey,
            scale: p.mesh.scale.toArray(),
            attachTo: p.attachTo,
            figureId: fig.id,
            visible: p.visible,
          });
        }
        this.propMgr.selectProp(null);
        this.propMgr.updateAttachedProps(this.mannequinMgr);
        this.syncPropsPanel();
      }
      this.syncGenderButtons();
      this.syncOutfitButtons?.();
      this.syncVisibilityList?.();
      this.joints.selectWholeFigure(fig.id, 'translate');
      this.history.push(this.captureSnapshot());
      this.showToast('已复制人偶（服装、姿势、手持道具都已保留），可直接拖动摆放');
      this._hintManyFigures();
    } finally {
      this._duplicating = false;
    }
  }

  _toggleFigureVisibility(figId) {
    const fig = this.mannequinMgr.getFigure(figId);
    if (!fig) return;
    const idx = this.mannequinMgr.figures.indexOf(fig) + 1;
    const nowVis = this.mannequinMgr.toggleFigureVisible(figId);
    this.joints.syncVisibilityState();
    this.syncGenderButtons();
    this.syncJointBar();
    this.history.push(this.captureSnapshot());
    this.showToast(nowVis ? `已显示 ${idx} 号人偶` : `已隐藏 ${idx} 号人偶`);
  }

  _togglePropVisibility(propId) {
    const prop = this.propMgr?.getProp(propId);
    if (!prop) return;
    const nowVis = this.propMgr.togglePropVisible(propId);
    this.joints.syncVisibilityState();
    this.syncPropsPanel();
    this.syncJointBar();
    this.history.push(this.captureSnapshot());
    this.showToast(nowVis ? `已显示道具：${prop.label}` : `已隐藏道具：${prop.label}`);
  }

  /**
   * Per-object show / hide now lives next to each object list (人偶 panel, 道具 panel) and in the
   * context bar; the duplicate all-objects list in the settings menu was removed. Kept as a no-op
   * because main.js calls it after undo / redo.
   */
  syncVisibilityList() {}

  syncGenderButtons() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;
    this.syncContactList?.(); // 人偶增删后列表里的「人偶 n」编号跟着变
    document.querySelectorAll('#model-select-grid [data-model]').forEach((btn) => {
      btn.classList.toggle('active', !fig.clothed && btn.dataset.model === fig.modelKey);
    });
    const idx = this.mannequinMgr.figures.indexOf(fig) + 1;
    const entry = MODEL_CATALOG[fig.modelKey];
    document.getElementById('active-figure-label').textContent =
      `当前选中：${idx} 号人偶（${(entry && entry.label) || fig.modelKey}${fig.visible === false ? ' · 已隐藏' : ''}）`;
    document.getElementById('rng-muscle').value = fig.muscleTension ?? 1.0;
    document.getElementById('val-muscle').textContent = `${Math.round((fig.muscleTension ?? 1.0) * 100)}%`;
    document.getElementById('rng-scale').value = fig.scale;
    document.getElementById('val-scale').textContent = `${Math.round(fig.scale * 100)}%`;
    document.getElementById('rng-head-scale').value = fig.headScale;
    document.getElementById('val-head-scale').textContent = `${Math.round(fig.headScale * 100)}%`;
    const ageRow = document.getElementById('age-row');
    if (ageRow) {
      ageRow.style.display = fig.isChild ? '' : 'none';
      if (fig.isChild) {
        const a = fig.age ?? CHILD_DEFAULT_AGE;
        document.getElementById('rng-age').value = a;
        document.getElementById('val-age').textContent = this._ageLabel(fig, a);
      }
    }
    const childNote = document.getElementById('outfit-child-note');
    if (childNote) childNote.style.display = fig.isChild ? '' : 'none';
    if (this._propInputs) {
      const pr = fig.proportions || defaultProportions();
      for (const [k, { rng, val }] of Object.entries(this._propInputs)) {
        rng.value = pr[k] ?? 1;
        val.textContent = `${Math.round((pr[k] ?? 1) * 100)}%`;
        // v10.16: the bust slider is for adult figures only
        if (PROPORTION_KEYS[k].adultOnly) rng.closest('.slider-row').style.display = fig.isChild ? 'none' : '';
      }
    }

    const figList = document.getElementById('figure-list-grid');
    if (figList) {
      figList.innerHTML = '';
      this.mannequinMgr.figures.forEach((f, i) => {
        const vis = f.visible !== false;
        const row = document.createElement('div');
        row.className = `item-vis-row${vis ? '' : ' is-hidden-item'}`;
        const b = document.createElement('button');
        b.className = `mini-btn item-main-btn${f.id === fig.id ? ' active' : ''}`;
        const mLabel = MODEL_CATALOG[f.modelKey]?.label || f.modelKey;
        b.textContent = `${i + 1}号 · ${mLabel.replace('Blender ', '')}`;
        b.addEventListener('click', () => {
          this.joints.selectWholeFigure(f.id, this.joints.wholeTransformMode);
          this.syncGenderButtons();
          this.syncOutfitButtons();
        });
        const eye = document.createElement('button');
        eye.className = `vis-eye-btn${vis ? '' : ' is-hidden'}`;
        eye.title = vis ? '隐藏此人偶' : '显示此人偶';
        eye.setAttribute('aria-label', eye.title);
        eye.dataset.visFigure = f.id;
        eye.innerHTML = this._eyeIconSvg(vis);
        eye.addEventListener('click', (e) => {
          e.stopPropagation();
          this._toggleFigureVisibility(f.id);
        });
        row.append(b, eye);
        figList.appendChild(row);
      });
    }
    const n = this.mannequinMgr.figures.length;
    const addBtn = document.getElementById('btn-add-second');
    const dupBtn = document.getElementById('btn-dup-figure');
    const rmBtn = document.getElementById('btn-remove-second');
    if (addBtn) addBtn.disabled = false; // v10.14: no figure cap
    if (dupBtn) dupBtn.disabled = n < 1;
    if (rmBtn) rmBtn.disabled = n <= 1;
    this.syncVisibilityList();
  }

  _bindPosesTab() {
    this._bindMyPoseTools();
    const rngBlend = document.getElementById('rng-pose-blend');
    const valBlend = document.getElementById('val-pose-blend');
    if (rngBlend) {
      rngBlend.addEventListener('input', () => {
        const pct = Number(rngBlend.value);
        valBlend.textContent = `${pct}%`;
        const fig = this.mannequinMgr.getActiveFigure();
        if (!fig || !this._activePoseId) return;
        if (this._activePoseId.startsWith('lib:')) {
          if (this._activeLibEntry) applyLibraryPose(this.mannequinMgr, fig, this._activeLibEntry, Math.min(1, pct / 100), this._poseBlendBase);
        } else {
          blendPosePreset(this.mannequinMgr, fig, this._activePoseId, pct / 100, this._poseBlendBase, this.joints);
        }
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
      });
      rngBlend.addEventListener('change', () => {
        if (this._activePoseId) this.history.push(this.captureSnapshot());
      });
    }

    document.getElementById('btn-save-pose-json').addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig) return;
      const data = this.mannequinMgr.exportFigurePose(fig);
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `pose-${fig.gender}.json`;
      a.click();
      URL.revokeObjectURL(url);
      this.showToast('已导出姿势 JSON');
    });

    const fileInput = document.getElementById('file-pose-json');
    document.getElementById('btn-load-pose-json').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async () => {
      const file = fileInput.files[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const fig = this.mannequinMgr.getActiveFigure();
        if (fig) {
          this.mannequinMgr.applyFigurePose(fig, parsed, { ignoreGender: true });
          this.history.push(this.captureSnapshot());
          this.showToast('已导入姿势 JSON');
        }
      } catch {
        this.showToast('JSON 姿势文件格式无效');
      }
      fileInput.value = '';
    });
  }

  _bindHandsTab() {
    const targetBtns = document.querySelectorAll('[data-hand-target]');
    targetBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        this.handTarget = btn.dataset.handTarget;
        targetBtns.forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    const rngCurl = document.getElementById('rng-hand-curl');
    const valCurl = document.getElementById('val-hand-curl');
    rngCurl.addEventListener('input', () => {
      const c = Number(rngCurl.value);
      valCurl.textContent = `${c}%`;
      this.fingerCurls = [Math.round(c * 0.8), c, c, c, c];
      this._syncFingerSliders();
      const fig = this.mannequinMgr.getActiveFigure();
      if (fig) applyHandState(fig, this.handTarget, this.fingerCurls, this.handSpread);
    });
    rngCurl.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    const rngSpread = document.getElementById('rng-hand-spread');
    const valSpread = document.getElementById('val-hand-spread');
    rngSpread.addEventListener('input', () => {
      this.handSpread = Number(rngSpread.value);
      valSpread.textContent = `${this.handSpread}%`;
      const fig = this.mannequinMgr.getActiveFigure();
      if (fig) {
        applyHandState(fig, this.handTarget, this.fingerCurls, this.handSpread);
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
      }
    });
    rngSpread.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    const rngHandBlend = document.getElementById('rng-hand-blend');
    const valHandBlend = document.getElementById('val-hand-blend');
    if (rngHandBlend) {
      rngHandBlend.addEventListener('input', () => {
        const pct = Number(rngHandBlend.value);
        valHandBlend.textContent = `${pct}%`;
        const fig = this.mannequinMgr.getActiveFigure();
        if (!fig || !this._activeHandPreset) return;
        blendHandState(
          fig,
          this.handTarget,
          this._activeHandPreset.fingers,
          this._activeHandPreset.spread,
          pct / 100,
          this._handBlendBase
        );
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
      });
      rngHandBlend.addEventListener('change', () => {
        if (this._activeHandPreset) this.history.push(this.captureSnapshot());
      });
    }

    document.getElementById('btn-focus-hand-l')?.addEventListener('click', () => {
      this._closePopovers();
      this.joints.enterHandFocus('l');
      this.syncJointBar();
    });
    document.getElementById('btn-focus-hand-r')?.addEventListener('click', () => {
      this._closePopovers();
      this.joints.enterHandFocus('r');
      this.syncJointBar();
    });
  }

  _bindPropsTab() {
    document.getElementById('btn-prop-free')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      if (!prop) return;
      this.propMgr.attachPropToHand(prop.id, null, null);
      this.joints.selectProp(prop.id);
      this.syncPropsPanel();
      this.history.push(this.captureSnapshot());
    });
    document.getElementById('btn-prop-bind-l')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      const fig = this.mannequinMgr.getActiveFigure();
      if (!prop || !fig) return;
      this.propMgr.attachPropToHand(prop.id, fig, 'l');
      this.joints.selectProp(prop.id);
      this.syncPropsPanel();
      this.history.push(this.captureSnapshot());
    });
    document.getElementById('btn-prop-bind-r')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      const fig = this.mannequinMgr.getActiveFigure();
      if (!prop || !fig) return;
      this.propMgr.attachPropToHand(prop.id, fig, 'r');
      this.joints.selectProp(prop.id);
      this.syncPropsPanel();
      this.history.push(this.captureSnapshot());
    });
    document.getElementById('btn-prop-match-hand')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      const fig = this.mannequinMgr.getActiveFigure();
      if (!prop || !fig) return;
      const spec = PROP_CATALOG[prop.typeKey];
      const hid = (spec && spec.recommendedHand) || 'grip';
      const hp = HAND_PRESETS.find((x) => x.id === hid) || HAND_PRESETS[0];
      const targetSide = prop.attachTo === 'hand_l' ? 'left' : prop.attachTo === 'hand_r' ? 'right' : this.handTarget;
      applyHandState(fig, targetSide, hp.fingers, hp.spread);
      this.propMgr.updateAttachedProps(this.mannequinMgr);
      this.history.push(this.captureSnapshot());
      this.showToast(`已匹配手势：${hp.name}`);
    });
    document.getElementById('btn-prop-move')?.addEventListener('click', () => {
      this.joints.setPropTransformMode('translate');
      this.syncPropsPanel();
      this.syncJointBar();
    });
    document.getElementById('btn-prop-rotate')?.addEventListener('click', () => {
      this.joints.setPropTransformMode('rotate');
      this.syncPropsPanel();
      this.syncJointBar();
    });
    document.getElementById('btn-prop-scale')?.addEventListener('click', () => {
      this.joints.setPropTransformMode('scale');
      this.syncPropsPanel();
      this.syncJointBar();
    });
    document.getElementById('btn-prop-ground')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      if (!prop) return;
      this.propMgr.snapPropToGround(prop.id);
      this.history.push(this.captureSnapshot());
    });
    this._bindPropSizeControls();
    document.getElementById('btn-prop-vis')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      if (!prop) return;
      this._togglePropVisibility(prop.id);
    });
    document.getElementById('btn-prop-delete')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      if (!prop) return;
      this.propMgr.removeProp(prop.id);
      this.joints.clearSelection();
      this.syncPropsPanel();
      this.history.push(this.captureSnapshot());
    });
  }

  // v10.21 道具长宽高：滑杆是 log2(比例)（1/10 – 10 倍），数字框是厘米（可输入更大 / 更小，限 2% – 50 倍）
  _bindPropSizeControls() {
    const root = document.getElementById('prop-size');
    if (!root) return;
    const lock = document.getElementById('chk-prop-size-lock');
    const AX = ['x', 'y', 'z'];

    // Set one axis to `scale`; with 等比 on, the other two follow by the same factor.
    const applyAxis = (axis, scale) => {
      const prop = this.propMgr?.getSelectedProp();
      if (!prop || !(scale > 0)) return false;
      const cur = prop.mesh.scale;
      const next = { x: cur.x, y: cur.y, z: cur.z };
      if (lock?.checked) {
        const k = scale / (cur[axis] || 1);
        for (const a of AX) next[a] = cur[a] * k;
      } else {
        next[axis] = scale;
      }
      this.propMgr.setPropScale(prop.id, next.x, next.y, next.z);
      if (prop.attachTo) this.propMgr.updateAttachedProps(this.mannequinMgr);
      this.syncPropSizeControls();
      return true;
    };

    // row.dataset.axis is re-pointed per prop type by syncPropSizeControls, so read it at event time
    for (const row of root.querySelectorAll('.prop-size-row')) {
      const rng = row.querySelector('.prop-size-rng');
      const num = row.querySelector('.prop-size-num');
      rng.addEventListener('input', () => applyAxis(row.dataset.axis, 2 ** Number(rng.value)));
      rng.addEventListener('change', () => this.history.push(this.captureSnapshot()));
      // numbers apply on Enter / blur so that typing "1", "12", "120" does not jump the prop around
      num.addEventListener('change', () => {
        const prop = this.propMgr?.getSelectedProp();
        const cm = Number(num.value);
        if (!prop || !(cm > 0)) {
          this.syncPropSizeControls();
          return;
        }
        const axis = row.dataset.axis;
        const base = this.propMgr.getPropBaseSize(prop.typeKey)[axis] * 100;
        if (applyAxis(axis, cm / Math.max(base, 1e-4))) this.history.push(this.captureSnapshot());
      });
      num.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') num.blur();
      });
    }
    document.getElementById('btn-prop-size-reset')?.addEventListener('click', () => {
      const prop = this.propMgr?.getSelectedProp();
      if (!prop) return;
      this.propMgr.setPropScale(prop.id, 1, 1, 1);
      if (prop.attachTo) this.propMgr.updateAttachedProps(this.mannequinMgr);
      this.syncPropSizeControls();
      this.history.push(this.captureSnapshot());
    });
  }

  syncPropSizeControls() {
    const root = document.getElementById('prop-size');
    const prop = this.propMgr?.getSelectedProp();
    if (!root || !prop) return;
    const base = this.propMgr.getPropBaseSize(prop.typeKey);
    const s = prop.mesh.scale;
    // 高 = the prop's own up axis (Y); 长 / 宽 = its longer / shorter horizontal axis in the catalogue
    // size (a sofa's 长 runs left-right, a chair's front-back, a sword's along the blade). Decided
    // from the catalogue size, not the current one, so rows never swap while dragging.
    const longAxis = base.x > base.z ? 'x' : 'z';
    const dimAxis = { long: longAxis, wide: longAxis === 'x' ? 'z' : 'x', high: 'y' };
    for (const row of root.querySelectorAll('.prop-size-row')) {
      const axis = dimAxis[row.dataset.dim];
      row.dataset.axis = axis;
      const k = Math.abs(s[axis]);
      const rng = row.querySelector('.prop-size-rng');
      const num = row.querySelector('.prop-size-num');
      rng.value = String(Math.log2(k));
      if (document.activeElement !== num) {
        const cm = base[axis] * k * 100;
        num.value = cm >= 100 ? cm.toFixed(0) : cm >= 10 ? cm.toFixed(1) : cm.toFixed(2);
      }
    }
    const pct = (a) => `${Math.round(Math.abs(s[a]) * 100)}%`;
    const pctEl = document.getElementById('prop-size-pct');
    if (pctEl) pctEl.textContent = `长 ${pct(dimAxis.long)} · 宽 ${pct(dimAxis.wide)} · 高 ${pct('y')}`;
  }

  syncPropsPanel() {
    const listEl = document.getElementById('active-props-list');
    const inspEl = document.getElementById('prop-inspector');
    if (!listEl || !inspEl || !this.propMgr) return;
    const sel = this.propMgr.getSelectedProp();
    listEl.innerHTML = '';
    if (!this.propMgr.props.length) {
      listEl.innerHTML = '<div class="card-sub" style="grid-column:1/-1;">暂无场景道具，可点击上方添加</div>';
    } else {
      for (const p of this.propMgr.props) {
        const vis = p.visible !== false;
        const row = document.createElement('div');
        row.className = `item-vis-row${vis ? '' : ' is-hidden-item'}`;
        const b = document.createElement('button');
        b.className = `mini-btn item-main-btn${sel && sel.id === p.id ? ' active' : ''}`;
        const tag = p.attachTo === 'hand_l' ? ' · 左手' : p.attachTo === 'hand_r' ? ' · 右手' : '';
        b.textContent = `${p.label}${tag}`;
        b.addEventListener('click', () => {
          this.joints.selectProp(p.id);
          this.syncPropsPanel();
        });
        const eye = document.createElement('button');
        eye.className = `vis-eye-btn${vis ? '' : ' is-hidden'}`;
        eye.title = vis ? '隐藏此道具' : '显示此道具';
        eye.setAttribute('aria-label', eye.title);
        eye.dataset.visProp = p.id;
        eye.innerHTML = this._eyeIconSvg(vis);
        eye.addEventListener('click', (e) => {
          e.stopPropagation();
          this._togglePropVisibility(p.id);
        });
        row.append(b, eye);
        listEl.appendChild(row);
      }
    }
    this.syncVisibilityList();
    if (!sel) {
      inspEl.style.display = 'none';
      return;
    }
    inspEl.style.display = 'flex';
    document.getElementById('prop-selected-name').textContent = `${sel.label}${sel.visible ? '' : '（已隐藏）'}`;
    document.getElementById('prop-attach-status').textContent =
      sel.attachTo === 'hand_l' ? '已绑至左手' : sel.attachTo === 'hand_r' ? '已绑至右手' : '自由放置';
    const btnPropVis = document.getElementById('btn-prop-vis');
    if (btnPropVis) {
      const lbl = btnPropVis.querySelector('.lbl') || btnPropVis;
      lbl.textContent = sel.visible ? '隐藏道具' : '显示道具';
      btnPropVis.classList.toggle('active', !sel.visible);
      btnPropVis.classList.toggle('is-off', !sel.visible);
    }
    document.getElementById('btn-prop-free').classList.toggle('active', !sel.attachTo);
    document.getElementById('btn-prop-bind-l').classList.toggle('active', sel.attachTo === 'hand_l');
    document.getElementById('btn-prop-bind-r').classList.toggle('active', sel.attachTo === 'hand_r');
    // furniture cannot be held: hide the bind-to-hand buttons for scene props
    const holdable = PROP_CATALOG[sel.typeKey]?.category !== 'scene';
    for (const bid of ['btn-prop-bind-l', 'btn-prop-bind-r', 'btn-prop-match-hand']) {
      const b = document.getElementById(bid);
      if (b) b.style.display = holdable || sel.attachTo ? '' : 'none';
    }
    const btnSit = document.getElementById('btn-prop-sit');
    if (btnSit) btnSit.style.display = this.contact?.isSittable(sel) && !sel.attachTo ? '' : 'none';
    document.getElementById('btn-prop-move').classList.toggle('active', this.joints.propTransformMode === 'translate');
    document.getElementById('btn-prop-rotate').classList.toggle('active', this.joints.propTransformMode === 'rotate');
    document.getElementById('btn-prop-scale').classList.toggle('active', this.joints.propTransformMode === 'scale');
    document.querySelectorAll('#prop-color-grid [data-prop-color]').forEach((b) => {
      b.classList.toggle('active', b.dataset.propColor === sel.colorKey);
    });
    this.syncPropSizeControls();
  }

  _bindLightingTab() {
    const az = document.getElementById('rng-light-az');
    const el = document.getElementById('rng-light-el');
    const inten = document.getElementById('rng-light-int');
    const amb = document.getElementById('rng-light-amb');
    const rim = document.getElementById('rng-light-rim');
    const clr = document.getElementById('clr-light-main');
    const shd = document.getElementById('chk-shadows');
    const rimClr = document.getElementById('clr-light-rim');
    const rimFollow = document.getElementById('chk-rim-follow');
    const rimAz = document.getElementById('rng-rim-az');
    const rimEl = document.getElementById('rng-rim-el');
    const rimPoint = document.getElementById('chk-rim-point');

    const bindRange = (input, key) => {
      if (!input) return;
      input.addEventListener('input', () => {
        const v = Number(input.value);
        this.lighting.setState({ [key]: v }, false);
        this.syncLightingControls();
      });
      input.addEventListener('change', () => this.history.push(this.captureSnapshot()));
    };

    bindRange(az, 'azimuth');
    bindRange(el, 'elevation');
    bindRange(inten, 'intensity');
    bindRange(amb, 'ambient');
    bindRange(rim, 'rim');
    bindRange(rimAz, 'rimAzimuth');
    bindRange(rimEl, 'rimElevation');

    clr.addEventListener('input', () => {
      this.lighting.setState({ color: clr.value }, false);
    });
    clr.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    rimClr?.addEventListener('input', () => {
      this.lighting.setState({ rimColor: rimClr.value }, false);
    });
    rimClr?.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    rimFollow?.addEventListener('change', () => {
      this.lighting.setState({ rimFollow: rimFollow.checked }, true);
      this.syncLightingControls();
    });

    rimPoint?.addEventListener('change', () => {
      this.lighting.setState({ rimPointMode: rimPoint.checked }, true);
      this.syncLightingControls();
    });

    shd.addEventListener('change', () => {
      this.lighting.setState({ shadows: shd.checked }, true);
    });

    const keyOn = document.getElementById('chk-key-light');
    keyOn?.addEventListener('change', () => {
      this.lighting.setState({ keyEnabled: keyOn.checked }, true);
      this.syncLightingControls();
    });

    this._bindExtraLights();
  }

  /** Point / spot lights placed in the scene (v10.4): add, select, edit, aim, delete. */
  _bindExtraLights() {
    const L = this.lighting;
    const $ = (id) => document.getElementById(id);
    const figCenter = () => {
      const fig = this.mannequinMgr.getActiveFigure();
      const b = fig && (fig.bones.spine_03 || fig.bones.spine_02 || fig.bones.pelvis);
      if (!b) return [0, 1.2, 0];
      return b.getWorldPosition(new THREE.Vector3()).toArray();
    };
    const add = (type) => {
      if ((L.state.lights || []).length >= MAX_EXTRA_LIGHTS) {
        this.showToast(`附加光源最多 ${MAX_EXTRA_LIGHTS} 个`);
        return;
      }
      L.addExtraLight(type, figCenter(), true);
      this.syncExtraLights();
      this.showToast(`已添加${EXTRA_LIGHT_TYPES[type].name}，可在视口拖动灯泡移动`);
    };
    $('btn-add-point-light')?.addEventListener('click', () => add('point'));
    $('btn-add-spot-light')?.addEventListener('click', () => add('spot'));
    L.onExtraSelect = () => this.syncExtraLights();

    const sel = () => L.getExtraLight(L.selectedLightId);
    const live = (input, key, fmt = Number) => {
      input?.addEventListener('input', () => {
        const l = sel();
        if (!l) return;
        L.updateExtraLight(l.id, { [key]: fmt(input.type === 'checkbox' ? input.checked : input.value) }, false);
        this.syncExtraLights();
      });
      input?.addEventListener('change', () => {
        if (sel()) this.history.push(this.captureSnapshot());
      });
    };
    live($('rng-xl-int'), 'intensity');
    live($('rng-xl-range'), 'range');
    live($('rng-xl-angle'), 'angle');
    live($('rng-xl-pen'), 'penumbra');
    live($('clr-xl'), 'color', String);
    live($('chk-xl-enabled'), 'enabled', Boolean);
    live($('chk-xl-shadow'), 'shadows', Boolean);

    $('btn-xl-delete')?.addEventListener('click', () => {
      const l = sel();
      if (!l) return;
      L.removeExtraLight(l.id, true);
      this.syncExtraLights();
    });
    $('btn-xl-aim')?.addEventListener('click', () => {
      const l = sel();
      if (!l) return;
      const c = figCenter().map((v) => +v.toFixed(3));
      if (l.type === 'spot') {
        L.updateExtraLight(l.id, { target: c }, true);
      } else {
        // point light: keep its side of the figure, put it 1.2 m out and 0.5 m above the chest
        const dx = l.pos[0] - c[0];
        const dz = l.pos[2] - c[2];
        const h = Math.hypot(dx, dz) || 1;
        L.updateExtraLight(l.id, { pos: [c[0] + (1.2 * dx) / h, c[1] + 0.5, c[2] + (1.2 * dz) / h].map((v) => +v.toFixed(3)), target: c }, true);
      }
      this.syncExtraLights();
    });
    this.syncExtraLights();
  }

  syncExtraLights() {
    const L = this.lighting;
    const lights = L.state.lights || [];
    const list = document.getElementById('extra-light-list');
    if (!list) return;
    list.innerHTML = '';
    lights.forEach((l, i) => {
      const b = document.createElement('button');
      b.className = 'mini-btn';
      b.style.padding = '8px';
      b.classList.toggle('active', l.id === L.selectedLightId);
      const dot = document.createElement('span');
      dot.style.cssText = `display:inline-block;width:10px;height:10px;border-radius:50%;margin-right:6px;vertical-align:-1px;background:${l.enabled === false ? '#555a66' : l.color}`;
      b.append(dot, `${i + 1}. ${EXTRA_LIGHT_TYPES[l.type]?.name || l.type}${l.enabled === false ? '（关）' : ''}`);
      b.addEventListener('click', () => L.selectExtraLight(l.id === L.selectedLightId ? null : l.id));
      list.appendChild(b);
    });
    const full = lights.length >= MAX_EXTRA_LIGHTS;
    for (const id of ['btn-add-point-light', 'btn-add-spot-light']) {
      const b = document.getElementById(id);
      if (b) b.disabled = full;
    }
    const hint = document.getElementById('extra-light-hint');
    if (hint) hint.style.display = lights.length ? '' : 'none';
    const insp = document.getElementById('extra-light-insp');
    const l = L.getExtraLight(L.selectedLightId);
    if (!insp) return;
    insp.style.display = l ? 'flex' : 'none';
    if (!l) return;
    const idx = lights.indexOf(l) + 1;
    document.getElementById('extra-light-title').textContent = `${idx}. ${EXTRA_LIGHT_TYPES[l.type]?.name || l.type} · 开启`;
    document.getElementById('chk-xl-enabled').checked = l.enabled !== false;
    document.getElementById('clr-xl').value = l.color || '#ffffff';
    document.getElementById('rng-xl-int').value = l.intensity;
    document.getElementById('val-xl-int').textContent = Number(l.intensity).toFixed(1);
    document.getElementById('rng-xl-range').value = l.range || 0;
    document.getElementById('val-xl-range').textContent = l.range > 0 ? `${Number(l.range).toFixed(1)} m` : '不限';
    const isSpot = l.type === 'spot';
    document.getElementById('xl-spot-box').style.display = isSpot ? 'flex' : 'none';
    if (isSpot) {
      document.getElementById('rng-xl-angle').value = l.angle;
      document.getElementById('val-xl-angle').textContent = `${Math.round(l.angle)}°`;
      document.getElementById('rng-xl-pen').value = l.penumbra;
      document.getElementById('val-xl-pen').textContent = Number(l.penumbra).toFixed(2);
    }
    document.getElementById('chk-xl-shadow').checked = !!l.shadows;
  }

  syncLightingControls() {
    const s = this.lighting.getState();
    document.getElementById('rng-light-az').value = s.azimuth;
    document.getElementById('val-light-az').textContent = `${s.azimuth}°`;
    document.getElementById('rng-light-el').value = s.elevation;
    document.getElementById('val-light-el').textContent = `${s.elevation}°`;
    document.getElementById('rng-light-int').value = s.intensity;
    document.getElementById('val-light-int').textContent = s.intensity.toFixed(2);
    document.getElementById('rng-light-amb').value = s.ambient;
    document.getElementById('val-light-amb').textContent = s.ambient.toFixed(2);
    document.getElementById('rng-light-rim').value = s.rim;
    document.getElementById('val-light-rim').textContent = s.rim.toFixed(2);
    document.getElementById('clr-light-main').value = s.color;
    document.getElementById('chk-shadows').checked = s.shadows;
    const keyOn = document.getElementById('chk-key-light');
    if (keyOn) keyOn.checked = s.keyEnabled !== false;
    // main-light sliders stay usable but read as inactive while it is off
    for (const id of ['rng-light-az', 'rng-light-el', 'rng-light-int', 'clr-light-main']) {
      const row = document.getElementById(id)?.closest('.slider-row, .color-row');
      if (row) row.style.opacity = s.keyEnabled === false ? '0.45' : '';
    }

    const rimClr = document.getElementById('clr-light-rim');
    if (rimClr) rimClr.value = s.rimColor || '#aad2ff';
    const rimFollow = document.getElementById('chk-rim-follow');
    if (rimFollow) rimFollow.checked = s.rimFollow !== false;
    const rimBox = document.getElementById('rim-manual-box');
    if (rimBox) rimBox.style.display = s.rimFollow === false ? 'flex' : 'none';
    const rimAz = document.getElementById('rng-rim-az');
    if (rimAz) {
      rimAz.value = s.rimAzimuth ?? -102;
      document.getElementById('val-rim-az').textContent = `${s.rimAzimuth ?? -102}°`;
    }
    const rimEl = document.getElementById('rng-rim-el');
    if (rimEl) {
      rimEl.value = s.rimElevation ?? 24;
      document.getElementById('val-rim-el').textContent = `${s.rimElevation ?? 24}°`;
    }
    const rimPoint = document.getElementById('chk-rim-point');
    if (rimPoint) rimPoint.checked = !!s.rimPointMode;
    this.syncExtraLights?.();
  }

  _bindMaterialTab() {
    const btns = document.querySelectorAll('#material-preset-grid .card-btn');
    btns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mat;
        this.mannequinMgr.setMaterialMode(mode);
        btns.forEach((b) => b.classList.toggle('active', b === btn));
      });
    });

    document.getElementById('chk-wireframe').addEventListener('change', (e) => {
      this.mannequinMgr.setWireframe(e.target.checked);
    });

    document.querySelectorAll('#outfit-grid .card-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        await this.mannequinMgr.setOutfit(btn.dataset.outfit);
        this.joints.deselectJoint();
        this.syncGenderButtons();
        this.syncOutfitButtons();
        this.history.push(this.captureSnapshot());
      });
    });
  }

  /** Highlight the outfit button of the outfit currently worn (js/garments.js OUTFITS). */
  syncOutfitButtons() {
    const fig = this.mannequinMgr.getActiveFigure();
    let key = 'none';
    if (fig && fig.clothed) {
      key = this.mannequinMgr.outfitKey === 'formal' ? 'formal' : (fig.outfitKey || this.mannequinMgr.outfitKey || 'none');
    }
    document.querySelectorAll('#outfit-grid .card-btn').forEach((b) => b.classList.toggle('active', b.dataset.outfit === key));
  }

  _bindHistory() {
    this.history.onChange(({ canUndo, canRedo }) => {
      this.btnUndo.disabled = !canUndo;
      this.btnRedo.disabled = !canRedo;
    });

    this.btnUndo.addEventListener('click', () => {
      const snap = this.history.undo();
      if (snap) this.applySnapshot(snap);
    });

    this.btnRedo.addEventListener('click', () => {
      const snap = this.history.redo();
      if (snap) this.applySnapshot(snap);
    });
  }
}
