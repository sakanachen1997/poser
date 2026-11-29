import * as THREE from 'three';
import { LIGHTING_PRESETS } from './lighting.js';
import { StudioScene } from './scene.js';
import { HANDLE_DEFS } from './joints.js';
import { MODEL_CATALOG, modelKeyFor } from './mannequin.js';
import { POSE_PRESETS, HAND_PRESETS, FINGER_LABELS, applyPosePreset, applyHandState } from './presets.js';

export class StudioUI {
  constructor({
    studioScene,
    lighting,
    mannequinMgr,
    joints,
    history,
    captureSnapshot,
    applySnapshot,
  }) {
    this.studioScene = studioScene;
    this.lighting = lighting;
    this.mannequinMgr = mannequinMgr;
    this.joints = joints;
    this.history = history;
    this.captureSnapshot = captureSnapshot;
    this.applySnapshot = applySnapshot;

    this.handTarget = 'both';
    this.fingerCurls = [14, 16, 22, 28, 34];
    this.handSpread = 15;

    this._cacheElements();
    this._buildDynamicPresets();
    this._bindTopHUD();
    this._bindBottomHUD();
    this._bindJointBar();
    this._bindDrawerTabs();
    this._bindModelsTab();
    this._bindPosesTab();
    this._bindHandsTab();
    this._bindLightingTab();
    this._bindMaterialTab();
    this._bindDrawingAids();
    this._bindViewTools();
    this._bindHistory();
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
    this.btnLibrary = document.getElementById('btn-library');
    this.studioDrawer = document.getElementById('studio-drawer');
    this.btnRestoreUi = document.getElementById('btn-restore-ui');
    this.toastEl = document.getElementById('toast');

    this.jointBar = document.getElementById('joint-bar');
    this.jointBarName = document.getElementById('joint-bar-name');
    this.btnPelvisMode = document.getElementById('btn-pelvis-mode');
    this.rngJx = document.getElementById('rng-jx');
    this.rngJy = document.getElementById('rng-jy');
    this.rngJz = document.getElementById('rng-jz');
    this.valJx = document.getElementById('val-jx');
    this.valJy = document.getElementById('val-jy');
    this.valJz = document.getElementById('val-jz');
    this.ikPoleRow = document.getElementById('ik-pole-row');
    this.rngPole = document.getElementById('rng-pole');
    this.valPole = document.getElementById('val-pole');
  }

  showToast(msg) {
    this.toastEl.textContent = msg;
    this.toastEl.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => this.toastEl.classList.remove('show'), 2100);
  }

  _closePopovers(except = null) {
    if (except !== this.menuPopover) this.menuPopover.classList.remove('open');
    if (except !== this.cameraPopover) this.cameraPopover.classList.remove('open');
    if (except !== this.studioDrawer) this.studioDrawer.classList.remove('open');
  }

  _buildDynamicPresets() {
    const poseGrid = document.getElementById('pose-preset-grid');
    poseGrid.innerHTML = '';
    for (const p of POSE_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'card-btn';
      btn.dataset.poseId = p.id;
      btn.innerHTML = `<span>${p.name}</span><span class="card-sub">${p.sub}</span>`;
      btn.addEventListener('click', () => {
        const fig = this.mannequinMgr.getActiveFigure();
        if (!fig) return;
        applyPosePreset(this.mannequinMgr, fig, p.id, this.joints);
        this.joints.deselectJoint();
        this.history.push(this.captureSnapshot());
        this.showToast(`已应用姿势：${p.name}`);
      });
      poseGrid.appendChild(btn);
    }

    const handGrid = document.getElementById('hand-preset-grid');
    handGrid.innerHTML = '';
    for (const h of HAND_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'mini-btn';
      btn.style.padding = '7px 4px';
      btn.textContent = h.name;
      btn.addEventListener('click', () => {
        this.fingerCurls = [...h.fingers];
        this.handSpread = h.spread;
        document.getElementById('rng-hand-curl').value = h.curl;
        document.getElementById('val-hand-curl').textContent = `${h.curl}%`;
        document.getElementById('rng-hand-spread').value = h.spread;
        document.getElementById('val-hand-spread').textContent = `${h.spread}%`;
        this._syncFingerSliders();
        const fig = this.mannequinMgr.getActiveFigure();
        if (fig) {
          applyHandState(fig, this.handTarget, this.fingerCurls, this.handSpread);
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
        if (fig) applyHandState(fig, this.handTarget, this.fingerCurls, this.handSpread);
      });
      rng.addEventListener('change', () => this.history.push(this.captureSnapshot()));
    });

    const lightGrid = document.getElementById('light-preset-grid');
    lightGrid.innerHTML = '';
    for (const lp of LIGHTING_PRESETS) {
      const btn = document.createElement('button');
      btn.className = 'card-btn';
      btn.dataset.lightId = lp.id;
      btn.innerHTML = `<span>${lp.name}</span><span class="card-sub">${lp.sub}</span>`;
      btn.addEventListener('click', () => {
        this.lighting.applyPreset(lp.id);
        this.syncLightingControls();
        this.history.push(this.captureSnapshot());
        this.showToast(`已切换光影：${lp.name}`);
      });
      lightGrid.appendChild(btn);
    }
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
      const willOpen = !this.menuPopover.classList.contains('open');
      this._closePopovers(this.menuPopover);
      this.menuPopover.classList.toggle('open', willOpen);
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

    document.getElementById('btn-snap-ground').addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (fig) {
        this.mannequinMgr.snapFeetToGround(fig);
        this.history.push(this.captureSnapshot());
        this.showToast('已完成双脚贴地校准');
      }
    });

    document.getElementById('btn-reset-pose').addEventListener('click', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (fig) {
        this.mannequinMgr.resetFigurePose(fig);
        this.joints.deselectJoint();
        this.history.push(this.captureSnapshot());
        this.showToast('已恢复初始 A-Pose');
      }
    });

    this.btnOrtho.addEventListener('click', () => {
      const isOrtho = this.studioScene.toggleProjection();
      this.joints.updateCameraReference();
      this.btnOrtho.textContent = isOrtho ? '正交' : '透视';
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
      this.showToast('已叠加参考照片（不会被导出）');
    });
    document.getElementById('btn-ref-clear').addEventListener('click', () => {
      refImg.classList.remove('show');
      if (refImg.dataset.url) URL.revokeObjectURL(refImg.dataset.url);
      refImg.removeAttribute('src');
      delete refImg.dataset.url;
    });
    const rngRef = document.getElementById('rng-ref-opacity');
    rngRef.addEventListener('input', () => {
      const v = Number(rngRef.value);
      refImg.style.opacity = String(v);
      document.getElementById('val-ref-opacity').textContent = `${Math.round(v * 100)}%`;
    });
  }

  _bindBottomHUD() {
    this.btnCamera.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !this.cameraPopover.classList.contains('open');
      this._closePopovers(this.cameraPopover);
      this.cameraPopover.classList.toggle('open', willOpen);
    });

    this.btnLibrary.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !this.studioDrawer.classList.contains('open');
      this._closePopovers(this.studioDrawer);
      this.studioDrawer.classList.toggle('open', willOpen);
    });

    const runExport = (transparent) => {
      this._closePopovers();
      const prevHandles = this.joints.handlesVisible;
      const prevGizmo = this.joints.gizmoVisible;
      const prevLightGizmo = this.lighting.state.gizmoVisible;
      const dataUrl = this.studioScene.capturePNG({
        transparent,
        scale: this.exportScale || 1,
        hideHelpers: () => {
          this.joints.setHandlesVisible(false);
          this.joints.setGizmoVisible(false);
          this.lighting.setGizmoVisible(false);
        },
        restoreHelpers: () => {
          this.joints.setHandlesVisible(prevHandles);
          this.joints.setGizmoVisible(prevGizmo);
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

    document.getElementById('btn-toggle-clean-ui').addEventListener('click', () => {
      this._closePopovers();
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

    // Click outside popovers closes them
    document.addEventListener('pointerdown', (e) => {
      if (
        !this.menuPopover.contains(e.target) &&
        !this.btnMenu.contains(e.target) &&
        !this.cameraPopover.contains(e.target) &&
        !this.btnCamera.contains(e.target) &&
        !this.studioDrawer.contains(e.target) &&
        !this.btnLibrary.contains(e.target)
      ) {
        this._closePopovers();
      }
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

    this.btnPelvisMode.addEventListener('click', () => {
      const isMove = this.joints.togglePelvisMode();
      this.btnPelvisMode.textContent = isMove ? '当前: 平移模式' : '当前: 旋转模式';
      this.btnPelvisMode.classList.toggle('active', isMove);
    });

    this.btnJointPin = document.getElementById('btn-joint-pin');
    this.btnJointPin.addEventListener('click', () => {
      const name = this.joints.selectedBoneName;
      if (!name) return;
      const on = this.joints.togglePin(name);
      this.syncJointBar();
      this.showToast(on ? '已钉住：拖动其他关节时它保持原位' : '已取消钉住');
    });

    document.getElementById('btn-joint-reset').addEventListener('click', () => {
      this.joints.resetSelectedJoint();
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
    });

    document.getElementById('btn-joint-mirror').addEventListener('click', () => {
      if (this.joints.mirrorSelectedToOpposite()) {
        this.history.push(this.captureSnapshot());
        this.showToast('已镜像复制到对侧关节');
      } else {
        this.showToast('中轴关节无需左右镜像');
      }
    });

    document.getElementById('btn-body-flip').addEventListener('click', () => {
      this.joints.flipEntirePose();
      this.syncJointBar();
      this.history.push(this.captureSnapshot());
      this.showToast('已完成全身左右镜像');
    });

    document.getElementById('btn-joint-close').addEventListener('click', () => {
      this.joints.deselectJoint();
    });
  }

  syncJointBar() {
    const boneName = this.joints.selectedBoneName;
    if (!boneName) {
      this.jointBar.classList.remove('open');
      return;
    }
    const def = HANDLE_DEFS.find((d) => d.bone === boneName);
    this.jointBarName.textContent = def ? def.label : boneName;
    this.jointBar.classList.add('open');

    this.btnPelvisMode.style.display = boneName === 'pelvis' ? 'inline-block' : 'none';
    this.btnPelvisMode.textContent = this.joints.pelvisDragMove ? '当前: 平移模式' : '当前: 旋转模式';
    this.btnPelvisMode.classList.toggle('active', this.joints.pelvisDragMove);

    if (this.btnJointPin) {
      const pinnable = !!(def && def.pinnable);
      this.btnJointPin.style.display = pinnable ? 'inline-block' : 'none';
      const pinned = pinnable && !!this.joints.pins[boneName];
      this.btnJointPin.textContent = pinned ? '已钉住 ✓' : '钉住';
      this.btnJointPin.classList.toggle('active', pinned);
    }

    if (def && def.ikChain && this.joints.ikEnabled) {
      this.ikPoleRow.style.display = 'flex';
      const pDeg = this.joints.poleAngles[def.ikChain] || 0;
      this.rngPole.value = pDeg;
      this.valPole.textContent = `${pDeg}°`;
    } else {
      this.ikPoleRow.style.display = 'none';
    }

    const e = this.joints.getSelectedRelativeEulerDeg();
    this.rngJx.value = e.x;
    this.rngJy.value = e.y;
    this.rngJz.value = e.z;
    this.valJx.textContent = `${e.x}°`;
    this.valJy.textContent = `${e.y}°`;
    this.valJz.textContent = `${e.z}°`;
  }

  _bindDrawerTabs() {
    const tabs = document.querySelectorAll('.drawer-tab');
    const panes = document.querySelectorAll('.drawer-pane');
    tabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const key = tab.dataset.tab;
        tabs.forEach((t) => t.classList.toggle('active', t === tab));
        panes.forEach((p) => p.classList.toggle('active', p.dataset.pane === key));
      });
    });
  }

  _bindModelsTab() {
    const modelBtns = document.querySelectorAll('#model-select-grid [data-model]');

    modelBtns.forEach((btn) => {
      btn.addEventListener('click', async () => {
        const key = btn.dataset.model;
        await this.mannequinMgr.switchActiveModel(key);
        this.syncGenderButtons();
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
      const cur = this.mannequinMgr.getActiveFigure();
      const fam = cur && MODEL_CATALOG[cur.modelKey] ? MODEL_CATALOG[cur.modelKey].family : 'studio';
      const oppGender = cur && cur.gender === 'female' ? 'male' : 'female';
      const nextKey = modelKeyFor(oppGender, fam);
      await this.mannequinMgr.addSecondFigure(nextKey);
      this.syncGenderButtons();
      this.joints.deselectJoint();
      this.history.push(this.captureSnapshot());
      this.showToast('已添加第二个人偶，点击人偶即可切换控制对象');
    });

    document.getElementById('btn-remove-second').addEventListener('click', () => {
      if (this.mannequinMgr.removeExtraFigures()) {
        this.syncGenderButtons();
        this.joints.deselectJoint();
        this.history.push(this.captureSnapshot());
        this.showToast('已移除多余人偶');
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
  }

  syncGenderButtons() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;
    document.querySelectorAll('#model-select-grid [data-model]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.model === fig.modelKey);
    });
    const idx = this.mannequinMgr.figures.indexOf(fig) + 1;
    const entry = MODEL_CATALOG[fig.modelKey];
    document.getElementById('active-figure-label').textContent =
      `当前选中：${idx} 号人偶（${(entry && entry.label) || fig.modelKey}）`;
    document.getElementById('rng-muscle').value = fig.muscleTension ?? 1.0;
    document.getElementById('val-muscle').textContent = `${Math.round((fig.muscleTension ?? 1.0) * 100)}%`;
    document.getElementById('rng-scale').value = fig.scale;
    document.getElementById('val-scale').textContent = `${Math.round(fig.scale * 100)}%`;
    document.getElementById('rng-head-scale').value = fig.headScale;
    document.getElementById('val-head-scale').textContent = `${Math.round(fig.headScale * 100)}%`;
  }

  _bindPosesTab() {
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
      if (fig) applyHandState(fig, this.handTarget, this.fingerCurls, this.handSpread);
    });
    rngSpread.addEventListener('change', () => this.history.push(this.captureSnapshot()));
  }

  _bindLightingTab() {
    const az = document.getElementById('rng-light-az');
    const el = document.getElementById('rng-light-el');
    const inten = document.getElementById('rng-light-int');
    const amb = document.getElementById('rng-light-amb');
    const rim = document.getElementById('rng-light-rim');
    const clr = document.getElementById('clr-light-main');
    const shd = document.getElementById('chk-shadows');

    const bindRange = (input, key, fmt) => {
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

    clr.addEventListener('input', () => {
      this.lighting.setState({ color: clr.value }, false);
    });
    clr.addEventListener('change', () => this.history.push(this.captureSnapshot()));

    shd.addEventListener('change', () => {
      this.lighting.setState({ shadows: shd.checked }, true);
    });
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
