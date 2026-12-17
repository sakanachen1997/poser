import * as THREE from 'three';
import { StudioScene } from './scene.js';
import { StudioLighting } from './lighting.js';
import { ViewCube } from './viewcube.js';
import { MannequinManager, DEFAULT_MODEL, modelKeyFor, MODEL_CATALOG, patchShaderForDQS, SKIN_OPTIONS } from './mannequin.js';
import { JointController, composeSwingTwistY, decomposeSwingTwistY, hipJCSFromST } from './joints.js';
import { PropManager, PROP_CATALOG } from './props.js';
import { HistoryManager } from './history.js';
import { TouchGestures, stopOrbitInertia } from './touch.js';
import { Painter } from './paint.js';
import { StudioUI } from './ui.js';
import { POSE_PRESETS, HAND_PRESETS, applyPosePreset, blendPosePreset, applyHandState } from './presets.js';
import { bakeAllThumbnailAtlases } from './thumb_baker.js';
import { PerspectiveGuides } from './perspective_guides.js';
import { createProjectStore, migrateBrowserProjectsToFiles, ProjectSession, HomeScreen } from './projects.js';
import { ContactTools, skinnedVertexWorld, skinVerticesWorld } from './contact.js';
import { PhotoPoseDialog } from './photo_pose_ui.js';
import { PwaManager } from './pwa.js';
import { PoseLibrary, makePoseThumbnail, captureLibraryPose, applyLibraryPose } from './pose_library.js';
import { ClothSimManager } from './cloth_sim.js';

function applyStressTestPose(mannequinMgr, fig, joints) {
  mannequinMgr.resetFigurePose(fig);
  const rotPose = {
    pelvis: [6, 8, -10],
    spine_01: [4, -4, 10],
    spine_02: [4, -4, 10],
    spine_03: [4, -4, 10],
    neck_01: [-4, 0, -6],
    head: [-6, 0, -6],
    thigh_r: [-88, 34, 48],
    calf_r: [122, 0, 0],
    foot_r: [18, 0, 0],
    thigh_l: [-24, -8, -10],
    calf_l: [36, 0, 0],
    foot_l: [-12, 0, 0],
  };
  for (const [bname, deg] of Object.entries(rotPose)) {
    if (!fig.bones[bname] || !fig.restQuats[bname]) continue;
    fig.bones[bname].quaternion.copy(fig.restQuats[bname]).multiply(composeSwingTwistY(deg[0], deg[1], deg[2])).normalize();
    if (joints.limitsEnabled) joints.clampBoneSwingTwist(fig, bname);
  }
  fig.rootGroup.updateMatrixWorld(true);
  joints.solveTwoBoneIK(fig, 'arm_l', new THREE.Vector3(0.22, 1.72, 0.28));
  joints.solveTwoBoneIK(fig, 'arm_r', new THREE.Vector3(-0.34, 1.22, 0.28));
  mannequinMgr.updateTwistBones(fig);
  mannequinMgr.snapFeetToGround(fig);
  fig.rootGroup.updateMatrixWorld(true);
}

function applyHandupRefPose(mannequinMgr, fig, joints) {
  mannequinMgr.resetFigurePose(fig);
  fig._clavRhythm = undefined;
  fig.rootGroup.updateMatrixWorld(true);
  const posAttr = fig.skinnedMesh.geometry.attributes.position;
  let minY = Infinity, maxY = -Infinity;
  for (let i = 0; i < posAttr.count; i += 4) {
    const y = posAttr.getY(i);
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  const restH = Number.isFinite(minY) && maxY > minY ? maxY - minY : (fig.gender === 'female' ? 1.66 : 1.78);
  const hScale = (restH * (fig.scale || 1)) / 1.78;
  const target = new THREE.Vector3(0.030 * hScale, 1.865 * hScale, 0.235 * hScale);
  target.applyMatrix4(fig.rootGroup.matrixWorld);
  for (let i = 0; i < 4; i++) joints.solveTwoBoneIK(fig, 'arm_l', target);
  if (fig.bones.lowerarm_twist_l && fig.restQuats.lowerarm_twist_l) {
    fig.bones.lowerarm_twist_l.quaternion
      .copy(fig.restQuats.lowerarm_twist_l)
      .multiply(composeSwingTwistY(0, -30, 0))
      .normalize();
  }
  applyHandState(fig, 'l', [6, 8, 10, 12, 14], 15);
  mannequinMgr.updateTwistBones(fig);
  mannequinMgr.snapFeetToGround(fig);
  fig.rootGroup.updateMatrixWorld(true);
  return target;
}

function applyElbowRefPose(mannequinMgr, fig, joints) {
  applyHandupRefPose(mannequinMgr, fig, joints);
  const restE = (fig.restPoseMeta && fig.restPoseMeta.elbowDeg && fig.restPoseMeta.elbowDeg.r) || 24;
  const flexDelta = Math.max(20, 108 - restE);
  if (fig.bones.upperarm_r && fig.restQuats.upperarm_r) {
    fig.bones.upperarm_r.quaternion
      .copy(fig.restQuats.upperarm_r)
      .multiply(composeSwingTwistY(8, 15, 22))
      .normalize();
    if (joints.limitsEnabled) joints.clampBoneSwingTwist(fig, 'upperarm_r');
  }
  if (fig.bones.lowerarm_r && fig.restQuats.lowerarm_r) {
    fig.bones.lowerarm_r.quaternion
      .copy(fig.restQuats.lowerarm_r)
      .multiply(composeSwingTwistY(flexDelta, 0, 0))
      .normalize();
    if (joints.limitsEnabled) joints.clampBoneSwingTwist(fig, 'lowerarm_r');
  }
  applyHandState(fig, 'r', [24, 30, 34, 38, 42], 18);
  mannequinMgr.updateTwistBones(fig);
  mannequinMgr.snapFeetToGround(fig);
  fig.rootGroup.updateMatrixWorld(true);
}

async function loadReferenceObj(studioScene, fig, url, { offsetX = 0.9, rotY = 0 } = {}) {
  const text = await (await fetch(url)).text();
  const pos = [];
  const idx = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('v ')) {
      const p = line.trim().split(/\s+/);
      pos.push(Number(p[1]), Number(p[2]), Number(p[3]));
    } else if (line.startsWith('f ')) {
      const p = line.trim().split(/\s+/).slice(1).map((s) => parseInt(s, 10) - 1);
      for (let k = 1; k + 1 < p.length; k++) idx.push(p[0], p[k], p[k + 1]);
    }
  }
  const n = pos.length / 3;
  let minY = Infinity;
  for (let i = 0; i < n; i++) minY = Math.min(minY, pos[i * 3 + 1]);
  // Feet centre (lowest 3 % of the bounding height) and head top (ignoring a raised hand, which sits
  // in front of the face in the reference exports) define placement and scale.
  let maxY = -Infinity;
  for (let i = 0; i < n; i++) maxY = Math.max(maxY, pos[i * 3 + 1]);
  let fx = 0, fz = 0, fn = 0;
  for (let i = 0; i < n; i++) {
    if (pos[i * 3 + 1] < minY + 0.03 * (maxY - minY)) { fx += pos[i * 3]; fz += pos[i * 3 + 2]; fn++; }
  }
  fx /= fn; fz /= fn;
  let headTop = -Infinity;
  for (let i = 0; i < n; i++) {
    const x = pos[i * 3] - fx, z = pos[i * 3 + 2] - fz;
    if (Math.abs(x) < 0.08 * (maxY - minY) && z < 0.045 * (maxY - minY)) headTop = Math.max(headTop, pos[i * 3 + 1]);
  }
  fig.rootGroup.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(fig.skinnedMesh, true);
  const restPos = fig.skinnedMesh.geometry.attributes.position;
  let rMin = Infinity, rMax = -Infinity;
  for (let i = 0; i < restPos.count; i += 3) {
    rMin = Math.min(rMin, restPos.getY(i));
    rMax = Math.max(rMax, restPos.getY(i));
  }
  const figH = (rMax - rMin) * (fig.scale || 1);
  const s = figH / (headTop - minY);
  // Hip band (49-55 % of height): its centroid is the placement origin and its principal xz axis
  // (the hip line) cancels any yaw of the exported figure, so torsos line up for comparison.
  const H0 = headTop - minY;
  let hx = 0, hz = 0, hn = 0;
  for (let i = 0; i < n; i++) {
    const ry = (pos[i * 3 + 1] - minY) / H0;
    if (ry > 0.49 && ry < 0.55 && Math.abs(pos[i * 3] - fx) < 0.11 * H0) { hx += pos[i * 3]; hz += pos[i * 3 + 2]; hn++; }
  }
  if (hn > 20) { fx = hx / hn; fz = hz / hn; }
  let cxx = 0, cxz = 0, czz = 0;
  for (let i = 0; i < n; i++) {
    const ry = (pos[i * 3 + 1] - minY) / H0;
    const dx = pos[i * 3] - fx, dz = pos[i * 3 + 2] - fz;
    if (ry > 0.49 && ry < 0.55 && Math.abs(dx) < 0.11 * H0) {
      cxx += dx * dx; cxz += dx * dz; czz += dz * dz;
    }
  }
  const yaw = hn > 20 ? 0.5 * Math.atan2(2 * cxz, cxx - czz) : 0;
  const cy = Math.cos(-yaw), sy = Math.sin(-yaw);
  for (let i = 0; i < n; i++) {
    const dx = pos[i * 3] - fx, dz = pos[i * 3 + 2] - fz;
    pos[i * 3] = (dx * cy - dz * sy) * s;
    pos[i * 3 + 1] = (pos[i * 3 + 1] - minY) * s;
    pos[i * 3 + 2] = (dx * sy + dz * cy) * s;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ color: 0xd9d4cc, roughness: 0.62, metalness: 0 });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'reference-obj';
  mesh.userData.alignYawDeg = THREE.MathUtils.radToDeg(yaw);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.rotation.y = THREE.MathUtils.degToRad(rotY);
  mesh.position.set(fig.rootGroup.position.x + offsetX, box.min.y, fig.rootGroup.position.z);
  studioScene.scene.add(mesh);
  return mesh;
}

async function bootstrap() {
  const canvas = document.getElementById('webgl-canvas');
  const overlayEl = document.getElementById('joint-overlay');
  const viewcubeCanvas = document.getElementById('viewcube-canvas');
  const loadingEl = document.getElementById('loading-screen');
  const loadingText = document.getElementById('loading-text');

  const runtimeErrors = [];
  window.addEventListener('error', (e) => runtimeErrors.push(e.message || 'WindowError'));
  window.addEventListener('unhandledrejection', (e) =>
    runtimeErrors.push(String(e.reason || 'UnhandledRejection'))
  );

  const studioScene = new StudioScene(canvas);
  // AO normal/depth pre-pass must deform with the same DQS skinning as the visible figure
  studioScene.gtaoPass.normalMaterial.onBeforeCompile = (shader) => patchShaderForDQS(shader);
  const viewCube = new ViewCube(viewcubeCanvas, studioScene);
  const mannequinMgr = new MannequinManager(studioScene);
  const propMgr = new PropManager(studioScene);
  const history = new HistoryManager(60);
  const guides = new PerspectiveGuides(document.getElementById('app'), studioScene, mannequinMgr);

  let ui = null;
  let lighting = null;
  let joints = null;
  let contact = null;
  let painter = null;

  const captureSnapshot = () => {
    // 先把接触锁定求解到位，撤销历史 / 工程里存的是贴合后的姿势（v10.9）
    contact?.enforceLocks();
    return captureSnapshotRaw();
  };
  const captureSnapshotRaw = () => ({
    mannequins: mannequinMgr.exportAllSnapshot(),
    props: propMgr.exportSnapshot(),
    lighting: lighting.getState(),
    paint: painter ? painter.exportSnapshot() : undefined,
  });

  const applySnapshot = async (snap) => {
    if (!snap) return;
    // 恢复过程中（人偶增删 / 换模型要 await）接触锁定暂停，全部恢复后再求解
    if (contact) contact._suspend++;
    try {
      await applySnapshotInner(snap);
    } finally {
      if (contact) {
        contact._suspend--;
        contact.enforceLocks({ force: true });
        ui?.syncContactList?.();
      }
    }
  };
  const applySnapshotInner = async (snap) => {
    if (snap.lighting) {
      lighting.setState(snap.lighting, false);
      if (ui) ui.syncLightingControls();
    }
    if (snap.mannequins) {
      const targetFigs = snap.mannequins.figures || [];
      // Reconcile figure count and gender if undo crossed a gender/model switch or add/remove
      while (mannequinMgr.figures.length > targetFigs.length && mannequinMgr.figures.length > 1) {
        const last = mannequinMgr.figures[mannequinMgr.figures.length - 1];
        mannequinMgr.removeFigure(last.id);
      }
      for (let i = 0; i < targetFigs.length; i++) {
        const targetModel = targetFigs[i].pose.modelKey || (targetFigs[i].pose.gender === 'female' ? 'studio_female' : 'studio_male');
        const targetAge = targetFigs[i].pose.age ?? null; // v10.16 children
        if (i >= mannequinMgr.figures.length) {
          await mannequinMgr.addFigure(targetModel, { id: targetFigs[i].id, age: targetAge });
        } else if (mannequinMgr.figures[i].modelKey !== targetModel) {
          mannequinMgr.setActiveFigure(mannequinMgr.figures[i].id);
          await mannequinMgr.switchActiveModel(targetModel, { age: targetAge });
        } else if (mannequinMgr.figures[i].isChild && targetAge != null && mannequinMgr.figures[i].age !== targetAge) {
          await mannequinMgr.setFigureAge(mannequinMgr.figures[i], targetAge);
        }
      }
      mannequinMgr.applyAllSnapshot(snap.mannequins);
      joints.deselectJoint();
      if (ui) {
        ui.syncGenderButtons();
        ui.syncOutfitButtons?.();
        ui.syncJointBar();
        ui.syncVisibilityList?.();
      }
    }
    // v10.15 笔画：快照里没有 paint（旧工程 / 新建工程）= 没有笔画
    if (painter) painter.applySnapshot(snap.paint);
    if (Array.isArray(snap.props)) {
      propMgr.applySnapshot(snap.props, mannequinMgr);
      if (ui) {
        ui.syncPropsPanel();
        ui.syncVisibilityList?.();
      }
    }
  };

  // ---- 工程的视图状态（镜头 / 透视辅助线 / 构图线 / 画面），不进撤销历史 ----
  let defaultSceneSnapshot = null;
  let pwa = null;
  let defaultView = null;
  const captureView = () => {
    const cam = studioScene.camera;
    return {
      camera: {
        pos: cam.position.toArray(),
        target: studioScene.controls.target.toArray(),
        fov: studioScene.perspCamera.fov,
        ortho: !!studioScene.isOrtho,
        zoom: cam.zoom || 1,
      },
      guides: guides.getState(),
      thirds: !!document.getElementById('chk-thirds')?.checked,
      display: {
        mat: document.querySelector('#material-preset-grid .card-btn.active')?.dataset.mat || null,
        study: document.querySelector('#study-mode-grid .active')?.dataset.study ?? null,
      },
    };
  };
  const setOrtho = (on) => {
    if (!!studioScene.isOrtho === on) return;
    const isO = studioScene.toggleProjection();
    joints.updateCameraReference();
    ui.btnOrtho.textContent = isO ? '正交' : '透视';
    ui.btnOrtho.classList.toggle('active', isO);
  };
  const applyView = (view) => {
    const v = view || defaultView;
    if (!v) return;
    const c = v.camera;
    if (c && Array.isArray(c.pos) && Array.isArray(c.target)) {
      setOrtho(false); // 先回到透视，按透视镜头设置位置
      studioScene.tweenState = null;
      if (typeof c.fov === 'number') {
        studioScene.perspCamera.fov = c.fov;
        studioScene.perspCamera.updateProjectionMatrix();
      }
      studioScene.camera.position.fromArray(c.pos);
      studioScene.controls.target.fromArray(c.target);
      studioScene.controls.update();
      if (c.ortho) {
        setOrtho(true);
        if (typeof c.zoom === 'number') {
          studioScene.camera.zoom = c.zoom;
          studioScene.camera.updateProjectionMatrix();
        }
      }
      ui._syncLensLabel?.();
    }
    guides.setState(v.guides || { horizon: false, vpMode: 'off', reference: 'world', density: 12 });
    ui.syncPerspectiveGuides?.();
    const thirds = document.getElementById('chk-thirds');
    if (thirds && thirds.checked !== !!v.thirds) {
      thirds.checked = !!v.thirds;
      thirds.dispatchEvent(new Event('change'));
    }
    const d = v.display || {};
    if (d.mat) {
      const b = document.querySelector(`#material-preset-grid .card-btn[data-mat="${d.mat}"]`);
      if (b && !b.classList.contains('active')) b.click();
    }
    if (d.study != null) {
      const b = document.querySelector(`#study-mode-grid [data-study="${d.study}"]`);
      if (b && !b.classList.contains('active')) b.click();
    }
  };
  /** 工程缩略图：隐藏辅助手柄渲染一帧高质量画面，按 16:10 居中裁切到 480×300 WebP。 */
  const makeProjectThumbnail = () => {
    const prevTC = joints.transformControls.visible;
    const prevLightGizmo = lighting.state.gizmoVisible;
    joints.transformControls.visible = false;
    mannequinMgr.setSelectionHighlightSuppressed(true);
    lighting.setGizmoVisible(false);
    contact.setHelpersHidden(true);
    let url = null;
    try {
      studioScene.render();
      const src = studioScene.canvas;
      const W = 480;
      const H = 300;
      const sw0 = src.width;
      const sh0 = src.height;
      let sw = sw0;
      let sh = (sw0 * H) / W;
      if (sh > sh0) {
        sh = sh0;
        sw = (sh0 * W) / H;
      }
      const out = document.createElement('canvas');
      out.width = W;
      out.height = H;
      out.getContext('2d').drawImage(src, (sw0 - sw) / 2, (sh0 - sh) / 2, sw, sh, 0, 0, W, H);
      url = out.toDataURL('image/webp', 0.82);
      if (!url.startsWith('data:image/webp')) url = out.toDataURL('image/jpeg', 0.85);
    } finally {
      joints.transformControls.visible = prevTC;
      mannequinMgr.setSelectionHighlightSuppressed(false);
      lighting.setGizmoVisible(prevLightGizmo);
      contact.setHelpersHidden(false);
      studioScene.render();
    }
    return url;
  };

  lighting = new StudioLighting(studioScene, (state, commit) => {
    if (ui) ui.syncLightingControls();
    if (commit) history.push(captureSnapshot());
  });

  joints = new JointController(studioScene, mannequinMgr, overlayEl, {
    propMgr,
    lighting,
    onSelect: () => {
      if (ui) {
        ui.syncGenderButtons();
        ui.syncPropsPanel();
        ui.syncJointBar();
      }
    },
    onTransform: (what) => {
      if (ui) {
        ui.syncJointBar();
        if (what === '__prop__') ui.syncPropSizeControls();
      }
    },
    onCommit: () => {
      history.push(captureSnapshot());
    },
  });

  contact = new ContactTools({
    studioScene,
    mannequinMgr,
    propMgr,
    joints,
    requestRender: () => markInput(),
    applySeatedPose: (fig) => applyPosePreset(mannequinMgr, fig, 'seated', joints),
    // 两条大腿都已前屈到接近水平（与向下方向夹角 > 55°）就算坐姿，不再套预设
    isSeatedPose: (fig) =>
      ['l', 'r'].every((s) => {
        const t = fig.bones[`thigh_${s}`];
        const c = fig.bones[`calf_${s}`];
        if (!t || !c) return false;
        const d = c.getWorldPosition(new THREE.Vector3()).sub(t.getWorldPosition(new THREE.Vector3())).normalize();
        return d.dot(new THREE.Vector3(0, -1, 0)) < Math.cos(THREE.MathUtils.degToRad(55));
      }),
  });

  ui = new StudioUI({
    studioScene,
    lighting,
    mannequinMgr,
    propMgr,
    joints,
    history,
    captureSnapshot,
    applySnapshot,
    guides,
    contact,
  });
  // 接触锁定（v10.9）：拖动 / 旋转被锁定的手脚时由 contact 接管；接触增删时刷新列表与浮动条
  joints.contactLocks = contact;
  contact.onContactsChanged = (message) => {
    ui.syncContactList?.(true);
    ui.syncJointBar();
    if (message) ui.showToast(message, 4000);
  };

  const params = new URLSearchParams(window.location.search);
  // ?legacyskin=1 -> pre-v10.20 CPU skinning (A/B check of the quaternion fix, see PLAN 61.3)
  if (params.get('legacyskin') === '1') {
    SKIN_OPTIONS.exactCPU = false;
    console.info('[PoseStudio] legacy CPU skinning (?legacyskin=1)');
  }
  const initModelParam = params.get('model');
  const initGenderParam = params.get('gender');
  const initModel = initModelParam || (initGenderParam === 'female' ? 'studio_female' : DEFAULT_MODEL);
  const initPose = params.get('pose');
  const initHand = params.get('hand');
  const dualAction = params.get('dual_action') === '1' || params.get('dual_sprint') === '1';

  try {
    await Promise.all([mannequinMgr.spawnPrimary(initModel, { age: params.get('age') }), propMgr.preload()]);
    loadingEl.classList.add('hidden');
    // 「新建项目」的起点：刚加载完、尚未套用任何 URL 参数 / 存档时的场景与镜头
    defaultSceneSnapshot = JSON.parse(JSON.stringify(captureSnapshot()));
    defaultView = captureView();
    // v10.17: build the next "添加人偶" figure's caches in idle time (kept off for scripted runs)
    if (!params.has('selftest') && !params.has('bake_thumbs') && !params.has('perf')) {
      mannequinMgr.prewarmEnabled = true;
      mannequinMgr.schedulePrewarm(2500);
    }
    // v10.18: offline / home-screen support (HTTPS only; see js/pwa.js)
    pwa = new PwaManager(ui);
    pwa.init().catch((err) => console.warn('[pwa]', err));
  } catch (err) {
    loadingText.textContent = `模型加载失败：${err.message}`;
    runtimeErrors.push(err.message);
    return;
  }

  if (params.get('bake_thumbs') === '1') {
    ui.hudLayer.style.display = 'none';
    const baked = await bakeAllThumbnailAtlases({ studioScene, lighting, mannequinMgr, propMgr, joints });
    const el = document.createElement('script');
    el.id = 'baked-thumbs-json';
    el.type = 'application/json';
    el.textContent = JSON.stringify(baked);
    document.body.appendChild(el);
    return;
  }

  // Apply requested pose FIRST (resetFigurePose clears all bones), then apply hand preset
  if (initPose) {
    applyPosePreset(mannequinMgr, mannequinMgr.getActiveFigure(), initPose, joints);
  }
  const handPreset = initHand ? HAND_PRESETS.find((h) => h.id === initHand) : null;
  if (handPreset) {
    applyHandState(mannequinMgr.getActiveFigure(), 'both', handPreset.fingers, handPreset.spread);
  } else {
    applyHandState(mannequinMgr.getActiveFigure(), 'both', [14, 16, 22, 28, 34], 15);
  }
  // ?outfit=<key> (js/garments.js OUTFITS): swap to the dedicated clothed mannequin GLB while preserving pose
  if (params.get('outfit')) {
    await mannequinMgr.setOutfit(params.get('outfit'));
    ui.syncOutfitButtons?.();
  }
  if (params.get('prop')) {
    const pSpec = params.get('prop');
    const p = propMgr.addProp(pSpec);
    if (p) {
      if (p.category === 'scene') propMgr.snapPropToGround(p.id);
      else propMgr.attachPropToHand(p.id, mannequinMgr.getActiveFigure(), 'r');
      propMgr.selectProp(null);
      ui.syncPropsPanel();
    }
  }
  if (dualAction) {
    applyPosePreset(mannequinMgr, mannequinMgr.getActiveFigure(), 'combat_guard', joints);
    applyHandState(mannequinMgr.getActiveFigure(), 'both', [78, 94, 96, 96, 94], -6);
    const fig2 = await mannequinMgr.addSecondFigure();
    applyPosePreset(mannequinMgr, fig2, 'sprint', joints);
    applyHandState(fig2, 'both', [45, 50, 55, 60, 62], 12);
    mannequinMgr.setActiveFigure(mannequinMgr.figures[0].id);
  }
  // ?view=front|side|back|left|three_quarter|back_left|back_right|three_quarter_r  &hud=0 (used for screenshots / automation)
  const viewParam = params.get('view');
  const VIEW_DIRS = {
    front: [0, 0.05, 1],
    back: [0, 0.05, -1],
    side: [1, 0.05, 0],
    left: [-1, 0.05, 0],
    three_quarter: [0.75, 0.12, 1],
    back_left: [0.8, 0.12, -1],
    back_right: [-0.8, 0.12, -1],
    three_quarter_r: [-0.75, 0.12, 1],
    low_angle: [0.25, -0.58, 0.92],
  };
  if (params.get('ty')) studioScene.controls.target.y = Number(params.get('ty'));
  if (params.get('tx')) studioScene.controls.target.x = Number(params.get('tx'));
  if (params.get('tz')) studioScene.controls.target.z = Number(params.get('tz'));
  if (viewParam && VIEW_DIRS[viewParam]) {
    const t = studioScene.controls.target;
    const dist = Number(params.get('dist')) || studioScene.camera.position.distanceTo(t);
    const dir = new THREE.Vector3(...VIEW_DIRS[viewParam]).normalize();
    studioScene.camera.position.copy(t).addScaledVector(dir, dist);
    studioScene.controls.update();
  }
  // Render tuning overrides (debug/automation): ?tm=aces|agx&exp=1.1&amb=0.5&kint=2.4&az=66&el=36&ao=0
  if (params.get('tm')) {
    const TM = { agx: THREE.AgXToneMapping, aces: THREE.ACESFilmicToneMapping, none: THREE.NoToneMapping };
    studioScene.renderer.toneMapping = TM[params.get('tm')] ?? studioScene.renderer.toneMapping;
  }
  if (params.get('exp')) studioScene.renderer.toneMappingExposure = Number(params.get('exp'));
  if (params.get('ao') === '0') studioScene.setAOEnabled(false);
  {
    const lp = {};
    if (params.get('amb')) lp.ambient = Number(params.get('amb'));
    if (params.get('kint')) lp.intensity = Number(params.get('kint'));
    if (params.get('az')) lp.azimuth = Number(params.get('az'));
    if (params.get('el')) lp.elevation = Number(params.get('el'));
    if (params.get('rim')) lp.rim = Number(params.get('rim'));
    if (Object.keys(lp).length) lighting.setState(lp, false);
  }
  if (params.get('detail')) mannequinMgr.setDetailStrength(Number(params.get('detail')));
  // ?dqs=0 -> plain LBS skinning (TROUBLESHOOTING.md 1.3: rule DQS in or out of an artefact)
  if (params.has('dqs')) mannequinMgr.setSkinningBlend(Number(params.get('dqs')));
  // ?bone=head:35,0,0;neck_01:10,0,0  -> swing-twist degrees relative to rest (debug / screenshots)
  if (params.get('bone')) {
    const fig = mannequinMgr.getActiveFigure();
    for (const spec of params.get('bone').split(';')) {
      const [name, angles] = spec.split(':');
      const [tx, ty, tz] = (angles || '0,0,0').split(',').map(Number);
      if (fig.bones[name]) fig.bones[name].quaternion.copy(fig.restQuats[name]).multiply(composeSwingTwistY(tx, ty, tz));
    }
    mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
  }
  if (params.get('hn') === '0') joints.headNeckCoupling = false;
  // ?headturn=38  -> nod the head like an interactive drag (exercises head-neck coupling)
  if (params.get('headturn')) {
    const fig = mannequinMgr.getActiveFigure();
    const deg = Number(params.get('headturn'));
    const right = new THREE.Vector3(1, 0, 0);
    for (let k = 0; k < 20; k++) {
      const dq = new THREE.Quaternion().setFromAxisAngle(right, THREE.MathUtils.degToRad(deg / 20));
      if (joints.headNeckCoupling) joints._rotateHeadWithNeck(fig, dq);
      else joints._applyWorldDeltaToBone(fig, 'head', dq, { preserveTwist: true });
    }
    fig.rootGroup.updateMatrixWorld(true);
  }
  if (params.get('study')) mannequinMgr.setStudyMode(Number(params.get('study')));
  if (params.get('stress_pose') === '1') {
    applyStressTestPose(mannequinMgr, mannequinMgr.getActiveFigure(), joints);
  }
  if (params.get('handup_pose') === '1') {
    applyHandupRefPose(mannequinMgr, mannequinMgr.getActiveFigure(), joints);
  }
  if (params.get('elbow_pose') === '1') {
    applyElbowRefPose(mannequinMgr, mannequinMgr.getActiveFigure(), joints);
  }
  // ?posefile=pose-male%20(2).json -> apply an exported pose JSON (same as the UI's pose import)
  if (params.get('posefile')) {
    try {
      const pd = await (await fetch(params.get('posefile'))).json();
      mannequinMgr.applyFigurePose(mannequinMgr.getActiveFigure(), pd);
    } catch (err) {
      runtimeErrors.push(`posefile: ${err.message}`);
    }
  }
  // ?scenefile=scene-amakusa-ange.json -> restore a multi-figure scene snapshot (figures, poses, props, lighting, camera)
  if (params.get('scenefile')) {
    try {
      const sc = await (await fetch(params.get('scenefile'))).json();
      await applySnapshot(sc);
      if (sc.outfit && typeof sc.outfit === 'string') {
        await mannequinMgr.setOutfit(sc.outfit);
        ui.syncOutfitButtons?.();
      }
      if (Array.isArray(sc.props)) {
        propMgr.updateAttachedProps(mannequinMgr);
      }
      if (sc.camera) {
        if (Array.isArray(sc.camera.pos)) studioScene.camera.position.fromArray(sc.camera.pos);
        if (Array.isArray(sc.camera.target)) studioScene.controls.target.fromArray(sc.camera.target);
        if (typeof sc.camera.fov === 'number' && studioScene.camera.isPerspectiveCamera) {
          studioScene.camera.fov = sc.camera.fov;
          studioScene.camera.updateProjectionMatrix();
        }
        studioScene.controls.update();
      }
      ui.syncGenderButtons();
      ui.syncPropsPanel();
      ui.syncLightingControls();
    } catch (err) {
      runtimeErrors.push(`scenefile: ${err.message}`);
    }
  }
  // Optional explicit camera override: ?cam=x,y,z&target=x,y,z&fov=38
  if (params.get('cam')) {
    const c = params.get('cam').split(',').map(Number);
    if (c.length === 3 && c.every(Number.isFinite)) studioScene.camera.position.set(c[0], c[1], c[2]);
  }
  if (params.get('target')) {
    const t = params.get('target').split(',').map(Number);
    if (t.length === 3 && t.every(Number.isFinite)) studioScene.controls.target.set(t[0], t[1], t[2]);
  }
  if (params.get('fov') && studioScene.camera.isPerspectiveCamera) {
    studioScene.camera.fov = Number(params.get('fov'));
    studioScene.camera.updateProjectionMatrix();
  }
  if (params.get('cam') || params.get('target') || params.get('fov')) {
    studioScene.controls.update();
  }
  // ?refobj=Untitled%20(1).obj&refx=0.9&refry=0 -> load a Magic Poser OBJ export beside the figure
  // (height-normalised to the active figure, feet on the ground) for side-by-side visual comparison.
  if (params.get('refobj')) {
    try {
      await loadReferenceObj(studioScene, mannequinMgr.getActiveFigure(), params.get('refobj'), {
        offsetX: params.has('refx') ? Number(params.get('refx')) : 0.9,
        rotY: Number(params.get('refry') || 0),
      });
    } catch (err) {
      runtimeErrors.push(`refobj: ${err.message}`);
    }
  }
  if (params.get('outline') === '1') mannequinMgr.setOutlineVisible(true);
  if (params.get('hud') === '0') {
    ui.hudLayer.classList.add('ui-hidden');
    joints.setHandlesVisible(false);
    joints.setGizmoVisible(false);
    lighting.setGizmoVisible(false);
  }
  if (params.get('open_tab')) ui.openPanel(params.get('open_tab'));

  // 工程系统（v10.5，js/projects.js）：无 URL 参数时先显示主页；打开的工程随编辑自动保存。
  // 带调试参数（?selftest=1、?posefile= 等）时不显示主页、不写入任何工程；?home=1 可强制显示主页。
  const projectStore = await createProjectStore();
  // v10.18 我的姿势库：与工程用同一种存储（start.bat = projects 文件夹里的一个文件，网页 = IndexedDB）
  const poseLibrary = new PoseLibrary(projectStore);
  ui.poseLibrary = poseLibrary;
  ui.makePoseThumb = (fig) => makePoseThumbnail({ studioScene, mannequinMgr, propMgr, joints, lighting, contact }, fig);
  const projectSession = new ProjectSession({
    store: projectStore,
    captureSnapshot,
    applySnapshot: async (snap) => {
      await applySnapshot(snap);
      propMgr.updateAttachedProps(mannequinMgr);
      ui.syncPropsPanel();
      ui.syncLightingControls();
      history.reset(captureSnapshot());
    },
    captureView,
    applyView,
    makeThumbnail: makeProjectThumbnail,
    defaultSnapshot: () => JSON.parse(JSON.stringify(defaultSceneSnapshot)),
    onChange: (meta) => {
      document.title = meta ? `${meta.name} · PoseStudio` : 'PoseStudio · 3D 绘画参考人偶';
      ui.syncProjectInfo?.(meta);
    },
    onSaveError: (err) => {
      ui.showToast(
        projectStore.kind === 'file'
          ? '⚠ 保存失败：本地服务没有响应（start.bat 的窗口是否被关闭？）。重新运行 start.bat 后，下一次修改会自动补存'
          : `⚠ 保存失败：${err.message || err}`,
        7000
      );
    },
  });
  const homeScreen = new HomeScreen({
    session: projectSession,
    onOpen: async (id) => {
      await projectSession.open(id);
      homeScreen.hide();
      ui.showToast(`已打开：${projectSession.current.name}`);
    },
    onNew: async () => {
      await projectSession.create();
      homeScreen.hide();
      ui.showToast('已新建项目（自动保存）');
    },
    onError: (msg) => ui.showToast(msg),
  });
  ui.projectSession = projectSession;
  ui.homeScreen = homeScreen;
  if (!window.location.search || params.get('home') === '1') {
    try {
      const migrated = await projectSession.migrateLegacy();
      if (migrated) ui.showToast(`已把旧版存档迁移为 ${migrated} 个工程`);
      if (projectStore.kind === 'file') {
        const moved = await migrateBrowserProjectsToFiles(projectStore);
        if (moved) ui.showToast(`已把浏览器里的 ${moved} 个工程转存为本机文件`);
      }
    } catch (err) {
      runtimeErrors.push(`project migration: ${err.message}`);
    }
    await homeScreen.show();
  }

  history.reset(captureSnapshot());
  history.onChange(() => projectSession.scheduleSave());
  // 镜头停下来、透视辅助线等视图设置改变时也保存（视图状态不进撤销历史）
  studioScene.controls.addEventListener('end', () => projectSession.scheduleSave(1500));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') projectSession.flush();
  });
  window.addEventListener('pagehide', () => projectSession.flush());

  // Debug/automation handle (used by tools/verify_app.py and manual console inspection)
  // 从照片识别姿势（v10.7）：识别模块第一次打开对话框时才加载
  const photoPose = new PhotoPoseDialog({
    mannequinMgr,
    joints,
    studioScene,
    propMgr,
    showToast: (msg, ms) => ui.showToast(msg, ms),
    onApplied: () => {
      joints.deselectJoint?.();
      propMgr.updateAttachedProps(mannequinMgr);
      ui.syncJointBar?.();
      history.push(captureSnapshot());
      markInput();
    },
    onPreview: () => {
      propMgr.updateAttachedProps(mannequinMgr);
      markInput();
    },
  });
  document.getElementById('btn-photo-pose')?.addEventListener('click', () => {
    if (!mannequinMgr.getActiveFigure()) {
      ui.showToast('请先添加或选择一个人偶');
      return;
    }
    photoPose.open();
  });

  const clothSim = new ClothSimManager(studioScene, mannequinMgr, propMgr);
  bindClothSim(clothSim, mannequinMgr, history, studioScene);
  window.__poseStudio = { THREE, studioScene, mannequinMgr, propMgr, joints, history, ui, lighting, guides, projectSession, homeScreen, contact, photoPose, pwa, poseLibrary, clothSim };
  // ?probe=area_heatmap|weights|worst_edges -> dev diagnostics from tools/probes/ (see TROUBLESHOOTING.md);
  // the module's return value is written to <pre id="debug-out"> for headless --dump-dom runs.
  if (params.get('probe') && /^[a-z0-9_]+$/.test(params.get('probe'))) {
    const pre = document.createElement('pre');
    pre.id = 'debug-out';
    try {
      const mod = await import(`../tools/probes/${params.get('probe')}.js`);
      pre.textContent = JSON.stringify(await mod.default(window.__poseStudio, params), null, 1);
    } catch (err) {
      pre.textContent = `PROBE ERROR ${err.message}`;
    }
    document.body.appendChild(pre);
  }
  ui.syncLightingControls();
  ui.syncGenderButtons();
  ui.syncPropsPanel();

  // Keyboard shortcuts
  // v10.13 iPad / 触屏手势：双指缩放平移（手指落在人偶或关节点上也行）、双指轻点撤销、三指轻点重做、双击
  const touchGestures = new TouchGestures({
    studioScene,
    overlay: overlayEl,
    transformControls: () => joints.transformControls,
    history,
    undo: () => {
      const s = history.undo();
      if (s) applySnapshot(s);
    },
    redo: () => {
      const s = history.redo();
      if (s) applySnapshot(s);
    },
    toast: (msg) => ui.showToast(msg),
  });

  // v10.15 画笔：在人偶表面画线（须在 TouchGestures 之后注册，双指手势才能先截走第二根手指并取消笔画）
  painter = new Painter({
    studioScene,
    mannequinMgr,
    joints,
    onCommit: () => history.push(captureSnapshot()),
    toast: (msg) => ui.showToast(msg),
  });
  painter.bindUI();
  mannequinMgr.onFigureDuplicated = (src, dst) => painter.copyFigure(src.id, dst.id);
  window.__poseStudio.painter = painter;

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    if (document.body.classList.contains('home-open')) return; // 主页打开时不响应编辑快捷键
    if (document.body.classList.contains('modal-open')) return; // 照片识别对话框打开时同理
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      const s = history.undo();
      if (s) applySnapshot(s);
    } else if ((e.ctrlKey || e.metaKey) && (key === 'y' || (key === 'z' && e.shiftKey))) {
      e.preventDefault();
      const s = history.redo();
      if (s) applySnapshot(s);
    } else if ((e.ctrlKey || e.metaKey) && key === 'd' && !e.shiftKey) {
      // duplicate the figure being worked on (whole-figure or joint selection, or simply the active one)
      e.preventDefault();
      if (joints.selectionMode !== 'prop') ui.duplicateActiveFigure();
    } else if (key === 'h') {
      const chk = document.getElementById('chk-joints');
      chk.checked = !chk.checked;
      joints.setHandlesVisible(chk.checked);
    } else if (key === 'l') {
      const chk = document.getElementById('chk-light-gizmo');
      chk.checked = !chk.checked;
      lighting.setGizmoVisible(chk.checked);
    } else if (key === 'r') {
      const next = !joints.gizmoVisible;
      joints.setGizmoVisible(next);
      const chk = document.getElementById('chk-gizmo');
      if (chk) chk.checked = next;
      ui.syncJointBar();
    } else if (key === 'w') {
      if (joints.selectionMode === 'figure') {
        joints.setWholeTransformMode('translate');
        ui.syncJointBar();
      } else if (joints.selectionMode === 'prop') {
        joints.setPropTransformMode('translate');
        ui.syncJointBar();
        ui.syncPropsPanel();
      }
    } else if (key === 'e') {
      if (joints.selectionMode === 'figure') {
        joints.setWholeTransformMode('rotate');
        ui.syncJointBar();
      } else if (joints.selectionMode === 'prop') {
        joints.setPropTransformMode('rotate');
        ui.syncJointBar();
        ui.syncPropsPanel();
      }
    } else if (key === 'g') {
      const chk = document.getElementById('chk-grid');
      chk.checked = !chk.checked;
      studioScene.setGridVisible(chk.checked);
    } else if (key === 'i') {
      const chk = document.getElementById('chk-ik');
      chk.checked = !chk.checked;
      joints.ikEnabled = chk.checked;
    } else if (key === 'u') {
      const hidden = ui.hudLayer.classList.toggle('ui-hidden');
      joints.setHandlesVisible(!hidden && document.getElementById('chk-joints').checked);
      joints.setGizmoVisible(!hidden && document.getElementById('chk-gizmo').checked);
      lighting.setGizmoVisible(!hidden && document.getElementById('chk-light-gizmo').checked);
    } else if (key === 'escape') {
      // close the topmost popover / side panel first; only then drop the selection
      if (ui.dismissTopmost()) return;
      if (painter.active) return painter.setActive(false);
      if (joints.handFocusSide && !joints.selectedBoneName) {
        joints.exitHandFocus();
      } else {
        joints.clearSelection();
      }
      ui.syncJointBar();
    } else if (key === 'f' && !e.ctrlKey && !e.metaKey) {
      ui.frameActiveFigure();
    } else if (key === 'p' && !e.ctrlKey && !e.metaKey) {
      ui.setPanMode(!studioScene.panMode);
    } else if (key === 'b' && !e.ctrlKey && !e.metaKey) {
      painter.toggle();

    } else if (key === '0' || key === 'home') {
      studioScene.resetView();
    } else if (key.startsWith('arrow')) {
      e.preventDefault();
      const step = e.shiftKey ? 0.15 : 0.05;
      const d = { arrowleft: [-step, 0], arrowright: [step, 0], arrowup: [0, step], arrowdown: [0, -step] }[key];
      if (d) studioScene.panBy(d[0], d[1]);
    }
  });

  // Double-click on a figure: orbit around that point from now on (pivot follows the click)
  canvas.addEventListener('dblclick', (e) => {
    const rect = canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    const ray = new THREE.Raycaster();
    ray.setFromCamera(ndc, studioScene.camera);
    const hits = ray.intersectObjects(
      mannequinMgr.figures.filter((f) => f.visible !== false).map((f) => f.skinnedMesh),
      false
    );
    if (hits.length) {
      studioScene.focusOn(hits[0].point);
      ui.showToast('已将旋转中心设到该点（F 聚焦全身 / 0 复位）');
    }
  });

  // ---------------------------------------------------------------------------
  // On-demand rendering. Nothing is drawn while the view is static. While the camera, a pose,
  // the light or the UI is changing, frames use the fast single-pass path; ~0.2 s after things
  // settle, one full-quality frame (with ambient occlusion) replaces it.
  // ---------------------------------------------------------------------------
  let lastInputAt = performance.now();
  let lastActiveAt = performance.now();
  let qualityPending = true;
  // v10.11 阴影贴图（2048² PCF）重画一次的显卡开销和整帧画面差不多：拖动时最多每 SHADOW_LIVE_MS 重画一次，
  // 停下来后的高质量帧一定重画，所以静止画面的阴影和以前完全一样
  const SHADOW_LIVE_MS = 100;
  let lastShadowAt = 0;
  const markInput = () => {
    lastInputAt = performance.now();
  };
  studioScene.requestRender = markInput;
  for (const type of ['pointerdown', 'pointerup', 'wheel', 'keydown', 'keyup', 'input', 'change', 'click', 'resize']) {
    window.addEventListener(type, markInput, { capture: true, passive: true });
  }
  // Hover only matters while the rotation-ring gizmo is attached (its axes highlight on hover)
  window.addEventListener(
    'pointermove',
    (e) => {
      if (e.buttons !== 0 || e.pointerType === 'touch' || joints.selectedBoneName) markInput();
    },
    { capture: true, passive: true }
  );

  // Cheap change detection: camera matrices + every bone transform + root rotation + outline + props + dual lights
  let sigPrev = new Float32Array(0);
  let sigCur = new Float32Array(0);
  const sceneSignature = () => {
    if (propMgr.props.length > 0) propMgr.updateAttachedProps(mannequinMgr);
    const cam = studioScene.camera;
    const extraLights = lighting.state.lights || [];
    let n = 32 + 14 + 1 + propMgr.props.length * 18 + 3 + extraLights.length * 16;
    for (const f of mannequinMgr.figures) n += 12 + Object.keys(f.bones).length * 7;
    if (sigCur.length !== n) sigCur = new Float32Array(n);
    let i = 0;
    const me = cam.matrixWorld.elements;
    const pe = cam.projectionMatrix.elements;
    for (let k = 0; k < 16; k++) sigCur[i++] = me[k];
    for (let k = 0; k < 16; k++) sigCur[i++] = pe[k];
    const L = lighting.keyLight;
    const R = lighting.rimLight;
    sigCur[i++] = L.position.x;
    sigCur[i++] = L.position.y;
    sigCur[i++] = L.position.z;
    sigCur[i++] = L.intensity;
    sigCur[i++] = L.color.getHex();
    sigCur[i++] = (L.castShadow ? 1 : 0) + (L.visible ? 2 : 0);
    sigCur[i++] = R.position.x;
    sigCur[i++] = R.position.y;
    sigCur[i++] = R.position.z;
    sigCur[i++] = R.intensity;
    sigCur[i++] = R.color.getHex();
    sigCur[i++] = lighting.hemiLight.intensity;
    sigCur[i++] = mannequinMgr.figures.length;
    sigCur[i++] = propMgr.props.length;
    sigCur[i++] = joints.selectionMode.length;
    for (const f of mannequinMgr.figures) {
      const rp = f.rootGroup.position;
      sigCur[i++] = f.skinnedMesh.id;
      sigCur[i++] = f.visible !== false ? 1 : 0;
      sigCur[i++] = rp.x;
      sigCur[i++] = rp.y;
      sigCur[i++] = rp.z;
      sigCur[i++] = f.rootGroup.rotation.y;
      sigCur[i++] = f.rootGroup.scale.x;
      sigCur[i++] = f.headScale;
      sigCur[i++] = f.outline && f.outline.visible ? 1 : 0;
      sigCur[i++] = f.outline && f.outline.material ? f.outline.material.color.getHex() : 0;
      sigCur[i++] = f.muscleTension ?? 1;
      sigCur[i++] = f._propVersion || 0;
      for (const name in f.bones) {
        const b = f.bones[name];
        sigCur[i++] = b.quaternion.x;
        sigCur[i++] = b.quaternion.y;
        sigCur[i++] = b.quaternion.z;
        sigCur[i++] = b.quaternion.w;
        sigCur[i++] = b.position.x;
        sigCur[i++] = b.position.y;
        sigCur[i++] = b.position.z;
      }
    }
    // extra point / spot lights (v10.4) + their handles (selection, visibility)
    sigCur[i++] = extraLights.length;
    sigCur[i++] = lighting.state.gizmoVisible ? 1 : 0;
    sigCur[i++] = extraLights.findIndex((l) => l.id === lighting.selectedLightId);
    for (const l of extraLights) {
      sigCur[i++] = l.type === 'spot' ? 1 : 0;
      sigCur[i++] = l.enabled !== false ? 1 : 0;
      sigCur[i++] = l.pos[0];
      sigCur[i++] = l.pos[1];
      sigCur[i++] = l.pos[2];
      sigCur[i++] = l.target ? l.target[0] : 0;
      sigCur[i++] = l.target ? l.target[1] : 0;
      sigCur[i++] = l.target ? l.target[2] : 0;
      sigCur[i++] = Number(l.intensity) || 0;
      sigCur[i++] = parseInt(String(l.color || '#ffffff').slice(1), 16) || 0;
      sigCur[i++] = Number(l.range) || 0;
      sigCur[i++] = Number(l.angle) || 0;
      sigCur[i++] = Number(l.penumbra) || 0;
      sigCur[i++] = l.shadows ? 1 : 0;
      sigCur[i++] = lighting.state.shadows ? 1 : 0;
      sigCur[i++] = 0;
    }
    for (const p of propMgr.props) {
      sigCur[i++] = p.visible ? 1 : 0;
      sigCur[i++] = p.mesh.material.color.getHex();
      const pm = p.mesh.matrixWorld.elements;
      for (let k = 0; k < 16; k++) sigCur[i++] = pm[k];
    }
    // [0,32) camera matrices, [32, n) light + figures
    let camChanged = sigPrev.length !== sigCur.length;
    let sceneChanged = camChanged;
    if (!camChanged) {
      for (let k = 0; k < 32; k++) if (sigCur[k] !== sigPrev[k]) { camChanged = true; break; }
      for (let k = 32; k < sigCur.length; k++) if (sigCur[k] !== sigPrev[k]) { sceneChanged = true; break; }
    }
    const t = sigPrev;
    sigPrev = sigCur;
    sigCur = t;
    return { camChanged, sceneChanged };
  };

  // Adaptive resolution: if continuous interaction runs below ~35 fps, drop the live pixel ratio
  // one step (quality frame / exports are unaffected). One-way per session, never below 1x.
  // The baseline is the rAF interval while idle (nothing rendered): browsers/displays may already
  // cap rAF at 30 Hz (power saving, background windows), which must not count as "slow".
  let prevFrameAt = 0;
  let idleInterval = 16.7;
  const slowFrames = [];
  const watchIdleRate = (now) => {
    const dt = now - prevFrameAt;
    prevFrameAt = now;
    if (dt > 0 && dt < 200) idleInterval = idleInterval * 0.9 + dt * 0.1;
  };
  const watchFrameRate = (now) => {
    const dt = now - prevFrameAt;
    prevFrameAt = now;
    if (dt > 200) return; // first frame of a new interaction burst
    slowFrames.push(dt);
    if (slowFrames.length < 45) return;
    const sorted = [...slowFrames].sort((a, b) => a - b);
    slowFrames.length = 0;
    const median = sorted[Math.floor(sorted.length / 2)];
    if (median > Math.max(28, idleInterval * 1.5) && studioScene.degradeResolution()) {
      ui.showToast(`画面较卡，拖动时改用较低分辨率（${studioScene.interactivePixelRatio().toFixed(2)}×），停下后恢复清晰`);
    }
  };

  function animate() {
    requestAnimationFrame(animate);
    studioScene.update();
    const now = performance.now();
    // 接触锁定：任何操作改了姿势 / 位置后，锁定的手脚在这一帧渲染前回到目标上（没有接触时立即返回）
    if (contact.enforceLocks()) ui.syncContactList?.();
    const { camChanged, sceneChanged } = sceneSignature();
    if (sceneChanged) {
      studioScene.shadowDirty = true;
      if (contact.comVisible) contact.updateCom();
    }
    const paintChanged = painter.takeDirty();
    const active = camChanged || sceneChanged || paintChanged || now - lastInputAt < 150;
    if (studioScene.shadowDirty && (!active || now - lastShadowAt >= SHADOW_LIVE_MS)) {
      studioScene.renderer.shadowMap.needsUpdate = true;
      studioScene.shadowDirty = false;
      lastShadowAt = now;
    }
    if (active) {
      watchFrameRate(now);
      studioScene.renderFast();
      viewCube.render();
      joints.updateOverlay();
      if (guides.enabled) guides.draw();
      lastActiveAt = now;
      qualityPending = true;
    } else if (qualityPending && now - lastActiveAt > 200) {
      qualityPending = false;
      contact.flushCom();
      studioScene.render();
      prevFrameAt = 0;
    } else {
      watchIdleRate(now);
    }
  }
  animate();

  // Frame-cost probe (?perf=1): ms per fast frame vs full-quality (AO) frame, GPU-synchronised
  if (params.get('perf') === '1') {
    const gl = studioScene.renderer.getContext();
    const px = new Uint8Array(4);
    const time = (fn, n) => {
      fn();
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let k = 0; k < n; k++) {
        studioScene.renderer.shadowMap.needsUpdate = true;
        fn();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      }
      return (performance.now() - t0) / n;
    };
    const fast = time(() => studioScene.renderFast(), 5);
    const quality = time(() => studioScene.render(), 5);
    const el = document.createElement('div');
    el.id = 'perf-result';
    el.textContent = JSON.stringify({ fastMs: +fast.toFixed(1), qualityMs: +quality.toFixed(1) });
    document.body.appendChild(el);
  }

  // Automated Self-Test Hook (?selftest=1)
  if (params.get('selftest') === '1') {
    await runSelfTest({
      studioScene,
      lighting,
      mannequinMgr,
      propMgr,
      joints,
      history,
      ui,
      captureSnapshot,
      applySnapshot,
      runtimeErrors,
      guides,
      contact,
      projectSession,
      captureView,
      applyView,
      touchGestures,
      painter,
    });
  }
}

async function runSelfTest(ctx) {
  const resultEl = document.createElement('div');
  resultEl.id = 'selftest-result';
  try {
    const figMale = ctx.mannequinMgr.getActiveFigure();
    if (!figMale || figMale.modelKey !== 'studio_male' || Object.keys(figMale.bones).length !== 59) {
      throw new Error(`Expected studio_male with 59 bones, got ${figMale ? figMale.modelKey : 'null'}`);
    }
    const morphDict = figMale.skinnedMesh.morphTargetDictionary || {};
    // 18 baked correctives + 2 procedural deltoid + 2 procedural trapezius + 10 load-time Delta-Mush overhead
    const extraTargets = ['deltoid_l', 'deltoid_r', 'trapezius_l', 'trapezius_r', 'abduct90_l', 'abduct90_r', 'overhead_l', 'overhead_r', 'overflex_l', 'overflex_r', 'overcross_l', 'overcross_r', 'overreach_l', 'overreach_r'];
    if (Object.keys(morphDict).length !== 32 || extraTargets.some((t) => morphDict[t] === undefined)) {
      throw new Error(`Expected 32 pose-space corrective/muscle targets (incl. ${extraTargets.join('/')}), got ${Object.keys(morphDict).length}`);
    }

    // Verify pose-space correctives activate on combat_guard pose
    applyPosePreset(ctx.mannequinMgr, figMale, 'combat_guard', ctx.joints);
    const inf = figMale.skinnedMesh.morphTargetInfluences;
    const bicepL = inf[morphDict.elbow_flex_l];
    const quadL = inf[morphDict.knee_flex_l];
    if (!(bicepL > 0.35 && quadL > 0.15)) {
      throw new Error(`Correctives failed to activate: elbow_flex_l=${bicepL}, knee_flex_l=${quadL}`);
    }

    // Exercise hand fist preset on studio_male
    const fist = HAND_PRESETS.find((h) => h.id === 'fist');
    applyHandState(figMale, 'both', fist.fingers, fist.spread);
    ctx.mannequinMgr.resetFigurePose(figMale);

    // Linked drag: pulling the pelvis down must squat with both (pinned) feet staying planted
    const footL0 = figMale.bones.foot_l.getWorldPosition(new THREE.Vector3());
    const pelvis0 = figMale.bones.pelvis.getWorldPosition(new THREE.Vector3());
    ctx.joints.beginHandleDrag(figMale, 'pelvis');
    const pStart = ctx.joints.handleWorldPosition(figMale, 'pelvis').clone();
    for (let i = 1; i <= 20; i++) {
      ctx.joints.dragHandleTo(figMale, 'pelvis', pStart.clone().add(new THREE.Vector3(0, -0.012 * i, 0)));
    }
    ctx.joints._drag = null;
    const footDrift = figMale.bones.foot_l.getWorldPosition(new THREE.Vector3()).distanceTo(footL0);
    const pelvisDrop = pelvis0.y - figMale.bones.pelvis.getWorldPosition(new THREE.Vector3()).y;
    if (!(pelvisDrop > 0.15 && footDrift < 0.01)) {
      throw new Error(`Linked pelvis drag failed: drop=${pelvisDrop.toFixed(3)} footDrift=${footDrift.toFixed(4)}`);
    }
    ctx.mannequinMgr.resetFigurePose(figMale);

    // Rotation ring continuity: a full 360deg ring drag on the hip must never teleport the knee
    {
      const thigh = figMale.bones.thigh_l;
      const start = thigh.quaternion.clone();
      ctx.joints._gizmoPrevQ = null;
      ctx.joints._gizmoRawQ = null;
      let prev = figMale.bones.calf_l.getWorldPosition(new THREE.Vector3());
      let maxStep = 0;
      for (let d = 0; d <= 360; d += 3) {
        const raw = start.clone().multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(d)));
        ctx.joints.gizmoStep(figMale, 'thigh_l', raw);
        figMale.rootGroup.updateMatrixWorld(true);
        const p = figMale.bones.calf_l.getWorldPosition(new THREE.Vector3());
        maxStep = Math.max(maxStep, p.distanceTo(prev));
        prev = p;
      }
      ctx.joints._gizmoPrevQ = null;
      ctx.joints._gizmoRawQ = null;
      if (maxStep > 0.05) throw new Error(`Hip rotation ring jumped ${maxStep.toFixed(3)}m`);
      ctx.mannequinMgr.resetFigurePose(figMale);
    }

    ctx.studioScene.update();
    ctx.studioScene.render();
    ctx.joints.updateOverlay();

    const visibleHandles = [...ctx.joints.handleMap.values()].filter(
      (item) => item.el.style.display === 'block'
    );
    if (visibleHandles.length !== 19) {
      throw new Error(`Expected 19 visible primary cyan handles (17 + 2 clavicles), got ${visibleHandles.length}`);
    }

    // Exercise 2-bone wrist IK
    const handBefore = new THREE.Vector3();
    figMale.bones.hand_l.getWorldPosition(handBefore);
    const ikTarget = handBefore.clone().add(new THREE.Vector3(-0.12, 0.35, 0.22));
    ctx.joints.solveTwoBoneIK(figMale, 'arm_l', ikTarget);
    const handAfter = new THREE.Vector3();
    figMale.bones.hand_l.getWorldPosition(handAfter);
    if (handAfter.distanceTo(handBefore) < 0.15) {
      throw new Error('2-bone wrist IK failed to move hand_l');
    }
    ctx.history.push(ctx.captureSnapshot());

    // Exercise Undo / Redo
    const undoSnap = ctx.history.undo();
    if (!undoSnap) throw new Error('Undo returned null');
    await ctx.applySnapshot(undoSnap);
    const handUndone = new THREE.Vector3();
    ctx.mannequinMgr.getActiveFigure().bones.hand_l.getWorldPosition(handUndone);
    if (handUndone.distanceTo(handBefore) > 0.02) {
      throw new Error('Undo did not restore hand_l position');
    }

    const redoSnap = ctx.history.redo();
    await ctx.applySnapshot(redoSnap);

    // Camera: arrow-key pan moves pivot + camera together; lens change keeps the subject framed
    {
      const sc = ctx.studioScene;
      const t0 = sc.controls.target.clone();
      const off0 = sc.camera.position.clone().sub(t0);
      sc.panBy(0.1, 0.05);
      const moved = sc.controls.target.distanceTo(t0);
      const offErr = sc.camera.position.clone().sub(sc.controls.target).distanceTo(off0);
      if (!(moved > 0.05 && offErr < 1e-6)) throw new Error(`panBy failed: moved=${moved} offErr=${offErr}`);
      sc.controls.target.copy(t0);
      sc.camera.position.copy(t0).add(off0);
      const fov0 = sc.perspCamera.fov;
      const halfH0 = off0.length() * Math.tan(THREE.MathUtils.degToRad(fov0) / 2);
      sc.setFov(16);
      const halfH1 = sc.camera.position.distanceTo(sc.controls.target) * Math.tan(THREE.MathUtils.degToRad(16) / 2);
      sc.setFov(fov0);
      if (Math.abs(halfH1 - halfH0) > 0.01) throw new Error(`Lens dolly did not keep framing: ${halfH0} vs ${halfH1}`);
      const detailOk = !!figMale.material.normalMap && figMale.material.normalScale.y < 0;
      if (!detailOk) throw new Error('Sculpt detail map not bound to studio_male');
      if (!figMale.outline) throw new Error('Contour outline mesh missing');
    }

    // Rigid skull: nodding 40 deg must not change the crown <-> occiput distance (bone cannot stretch)
    let skullStretchMm = 0;
    {
      const mesh = figMale.skinnedMesh;
      const n = mesh.geometry.attributes.position.count;
      const p = new THREE.Vector3();
      let crown = -1, occ = -1, crownY = -Infinity, occZ = Infinity;
      const pivot = new THREE.Vector3().fromArray(mesh.userData.headRig.pivot);
      for (let i = 0; i < n; i++) {
        mesh.getVertexPosition(i, p);
        if (p.y > crownY) { crownY = p.y; crown = i; }
        if (Math.abs(p.x) < 0.01 && p.y > pivot.y + 0.04 && p.z < occZ) { occZ = p.z; occ = i; }
      }
      const a0 = new THREE.Vector3(), b0 = new THREE.Vector3();
      mesh.getVertexPosition(crown, a0);
      mesh.getVertexPosition(occ, b0);
      const d0 = a0.distanceTo(b0);
      ctx.joints._rotateHeadWithNeck(figMale, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), THREE.MathUtils.degToRad(40)));
      figMale.rootGroup.updateMatrixWorld(true);
      mesh.skeleton.update();
      mesh.getVertexPosition(crown, a0);
      mesh.getVertexPosition(occ, b0);
      skullStretchMm = Math.abs(a0.distanceTo(b0) - d0) * 1000;
      ctx.mannequinMgr.resetFigurePose(figMale);
      if (skullStretchMm > 0.5) throw new Error(`Skull deformed by ${skullStretchMm.toFixed(2)} mm when nodding`);
    }

    // Verify switching across all 10 models (Blender Studio v5 + legacy v1-v4 + v10.16 children)
    const switchOrder = [
      'studio_female',
      'male_anat',
      'female_anat',
      'male_pro',
      'female_pro',
      'male',
      'female',
      'child_male',
      'child_female',
    ];
    for (const key of switchOrder) {
      await ctx.mannequinMgr.switchActiveModel(key);
      const active = ctx.mannequinMgr.getActiveFigure();
      if (!active || active.modelKey !== key || Object.keys(active.bones).length !== 59) {
        throw new Error(`Failed to switch cleanly to ${key}`);
      }
    }

    // Apply dynamic preset + light rotation + PNG export check
    const figLast = ctx.mannequinMgr.getActiveFigure();
    applyPosePreset(ctx.mannequinMgr, figLast, 'hero_hips', ctx.joints);
    ctx.lighting.setState({ azimuth: -35, elevation: 55 }, true);
    const pngData = ctx.studioScene.capturePNG({ transparent: false });
    if (!pngData.startsWith('data:image/png;base64,')) {
      throw new Error('PNG capture failed');
    }

    // Restore clean default A-Pose
    await ctx.mannequinMgr.switchActiveModel('studio_male');
    let figClean = ctx.mannequinMgr.getActiveFigure();
    const v86 = {};
    ctx.mannequinMgr.resetFigurePose(figClean);
    ctx.lighting.applyPreset('studio_blue');
    ctx.studioScene.update();
    ctx.studioScene.render();
    ctx.joints.updateOverlay();

    // v7 Check 1: 74 pose presets (48 hand-made + 26 motion capture), 20 hand presets, 47 props, and 50% pose blending interpolation
    if (POSE_PRESETS.length !== 74 || HAND_PRESETS.length !== 20 || Object.keys(PROP_CATALOG).length !== 47) {
      throw new Error(
        `Expected 74 poses, 20 hands & 47 props, got ${POSE_PRESETS.length}, ${HAND_PRESETS.length}, ${Object.keys(PROP_CATALOG).length}`
      );
    }
    const baseSnap = ctx.mannequinMgr.exportFigurePose(figClean);
    blendPosePreset(ctx.mannequinMgr, figClean, 'combat_guard', 0.5, baseSnap, ctx.joints);
    const halfElbowDeg = ctx.joints.getSelectedRelativeEulerDeg ? (() => {
      ctx.joints.selectJoint('lowerarm_l');
      const d = ctx.joints.getSelectedRelativeEulerDeg().x;
      ctx.joints.clearSelection();
      return d;
    })() : 0;
    if (!(halfElbowDeg > 15 && halfElbowDeg < 55)) {
      throw new Error(`Pose blend 50% elbow out of expected mid range: ${halfElbowDeg}`);
    }
    ctx.mannequinMgr.resetFigurePose(figClean);

    // v7 Check 2: Hand focus mode exposes 15 finger handles and exits back to 19 body handles
    ctx.joints.enterHandFocus('l');
    const visibleFingerHandles = [...ctx.joints.fingerHandleMap.values()].filter(
      (item) => item.el.style.display === 'block'
    ).length;
    ctx.joints.exitHandFocus();
    ctx.studioScene.tweenState = null;
    ctx.studioScene.resetView();
    ctx.studioScene.tweenState = null;
    ctx.joints.updateOverlay();
    const restoredPrimaryHandles = [...ctx.joints.handleMap.values()].filter(
      (item) => item.el.style.display === 'block'
    ).length;
    if (visibleFingerHandles !== 15 || restoredPrimaryHandles !== 19) {
      throw new Error(`Hand focus handle count mismatch: finger=${visibleFingerHandles}, primary=${restoredPrimaryHandles}`);
    }

    // v7 Check 3: Procedural 3D prop + hand attachment follows IK arm motion
    const sword = ctx.propMgr.addProp('longsword');
    ctx.propMgr.attachPropToHand(sword.id, figClean, 'r');
    const swordPos0 = sword.mesh.position.clone();
    const handR0 = figClean.bones.hand_r.getWorldPosition(new THREE.Vector3());
    ctx.joints.solveTwoBoneIK(figClean, 'arm_r', handR0.clone().add(new THREE.Vector3(0.14, 0.36, 0.24)));
    const swordMoved = sword.mesh.position.distanceTo(swordPos0);
    if (swordMoved < 0.15) {
      throw new Error(`Attached sword failed to follow hand_r IK: moved=${swordMoved.toFixed(3)}`);
    }

    // v7 Check 4: Shadow-Catcher transparent PNG + Baked DQS 3D .OBJ export
    const shadowPng = ctx.studioScene.capturePNG({ transparent: true, shadowCatcher: true });
    if (!shadowPng.startsWith('data:image/png;base64,')) {
      throw new Error('Shadow-catcher transparent PNG capture failed');
    }
    const objText = ctx.mannequinMgr.exportSceneToOBJ(ctx.propMgr);
    if (!objText.includes('\nv ') || !objText.includes('\nvn ') || !objText.includes('\nf ') || objText.includes('NaN')) {
      throw new Error('Baked 3D OBJ export invalid or contained NaN');
    }
    ctx.propMgr.clearAll();
    ctx.mannequinMgr.resetFigurePose(figClean);

    // v7.1 Check 1: Anti-chicken-wing elbow orientation on forward/chest-height arm reach
    const handLA0 = figClean.bones.hand_l.getWorldPosition(new THREE.Vector3());
    ctx.joints.solveTwoBoneIK(figClean, 'arm_l', handLA0.clone().add(new THREE.Vector3(-0.10, 0.34, 0.28)));
    const elbowL = figClean.bones.lowerarm_l.getWorldPosition(new THREE.Vector3());
    const handLAfter = figClean.bones.hand_l.getWorldPosition(new THREE.Vector3());
    if (!(elbowL.y < handLAfter.y - 0.05)) {
      throw new Error(`Chicken-wing elbow flip detected: elbowY=${elbowL.y.toFixed(3)} handY=${handLAfter.y.toFixed(3)}`);
    }

    // v7.4 Check: hand overhead and toward the head -- the shoulder adducts (upper arm leans in beside
    // the head, elbow forward) instead of being forced out into abduction, and the hand gets there
    {
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
      figClean.rootGroup.updateMatrixWorld(true);
      const sh = figClean.bones.upperarm_l.getWorldPosition(new THREE.Vector3());
      const tgt = sh.clone().add(new THREE.Vector3(-0.17, 0.5, 0.08));
      for (let i = 0; i < 3; i++) ctx.joints.solveTwoBoneIK(figClean, 'arm_l', tgt);
      const sh2 = figClean.bones.upperarm_l.getWorldPosition(new THREE.Vector3());
      const el = figClean.bones.lowerarm_l.getWorldPosition(new THREE.Vector3());
      const miss = figClean.bones.hand_l.getWorldPosition(new THREE.Vector3()).distanceTo(tgt);
      if (miss > 0.015 || el.x - sh2.x > -0.03) {
        throw new Error(`Overhead adduction failed: hand miss=${(miss * 100).toFixed(1)} cm, elbow lateral offset=${((el.x - sh2.x) * 100).toFixed(1)} cm`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v7.5/7.6 Check: load-time Delta-Mush overhead correctives (one per key arm direction) are bounded;
    // driven by arm direction they are off at rest and fully on at their key pose. Reaching straight up,
    // the wrist IK gets there (wide external humeral twist) and the shoulder girdle shrugs.
    {
      const dict = figClean.skinnedMesh.morphTargetDictionary;
      const g = figClean.skinnedMesh.geometry;
      const keyNames = ['abduct90', 'overhead', 'overflex', 'overcross', 'overreach'];
      for (const kn of keyNames) {
        for (const s of ['l', 'r']) {
          const arr = g.morphAttributes.position[dict[`${kn}_${s}`]].array;
          let mx = 0;
          for (let j = 0; j < arr.length; j += 3) {
            const l = Math.hypot(arr[j], arr[j + 1], arr[j + 2]);
            if (!Number.isFinite(l)) throw new Error(`${kn}_${s} corrective contains NaN`);
            if (l > mx) mx = l;
          }
          if (mx < 0.002 || mx > 0.08) throw new Error(`${kn}_${s} corrective magnitude out of range: ${(mx * 100).toFixed(2)} cm`);
        }
      }
      const inf = figClean.skinnedMesh.morphTargetInfluences;
      const sumOver = (s) => keyNames.reduce((acc, kn) => acc + inf[dict[`${kn}_${s}`]], 0);
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
      ctx.mannequinMgr.updateTwistBones(figClean);
      if (sumOver('l') > 1e-3 || sumOver('r') > 1e-3) throw new Error('overhead correctives active at rest');
      if (inf[dict.trapezius_l] > 1e-3 || inf[dict.trapezius_r] > 1e-3) throw new Error('trapezius bunching active at rest');
      figClean.rootGroup.updateMatrixWorld(true);
      for (const s of ['l', 'r']) {
        const k = s === 'l' ? 1 : -1;
        const sh = figClean.bones[`upperarm_${s}`].getWorldPosition(new THREE.Vector3());
        const tgt = sh.clone().add(new THREE.Vector3(0.03 * k, 0.56, 0.03));
        for (let i = 0; i < 5; i++) ctx.joints.solveTwoBoneIK(figClean, `arm_${s}`, tgt);
        const miss = figClean.bones[`hand_${s}`].getWorldPosition(new THREE.Vector3()).distanceTo(tgt);
        const rise = figClean.bones[`upperarm_${s}`].getWorldPosition(new THREE.Vector3()).y - sh.y;
        if (miss > 0.02 || rise < 0.06) {
          throw new Error(`Straight-up reach (${s}): hand miss=${(miss * 100).toFixed(1)} cm, shoulder rise=${(rise * 100).toFixed(1)} cm`);
        }
      }
      ctx.mannequinMgr.updateTwistBones(figClean);
      for (const s of ['l', 'r']) {
        const w = inf[dict[`overhead_${s}`]];
        if (w < 0.9 || sumOver(s) > 1.001) throw new Error(`overhead correctives not driven (${s}): overhead=${w.toFixed(2)} sum=${sumOver(s).toFixed(2)}`);
        if (inf[dict[`trapezius_${s}`]] < 0.9) throw new Error(`trapezius bunching not driven overhead (${s}): ${inf[dict[`trapezius_${s}`]].toFixed(2)}`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v7.8 Check: Magic Poser handup.obj Ground-Truth Calibration
    {
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
      ctx.mannequinMgr.updateTwistBones(figClean);
      figClean.rootGroup.updateMatrixWorld(true);
      const shRest = figClean.bones.upperarm_l.getWorldPosition(new THREE.Vector3());
      const restBaked = ctx.mannequinMgr._bakeFigureMeshCPU(figClean).outPos;
      const neckVerts = [];
      for (let i = 0; i < restBaked.length; i += 3) {
        const rx = restBaked[i], ry = restBaked[i + 1], rz = restBaked[i + 2];
        if (rx >= 0.065 && rx <= 0.090 && ry >= 1.44 && ry <= 1.56 && Math.abs(rz) < 0.06) {
          neckVerts.push([i, ry]);
        }
      }
      const refTarget = applyHandupRefPose(ctx.mannequinMgr, figClean, ctx.joints);
      const wristPos = figClean.bones.hand_l.getWorldPosition(new THREE.Vector3());
      const shAfter = figClean.bones.upperarm_l.getWorldPosition(new THREE.Vector3());
      const elAfter = figClean.bones.lowerarm_l.getWorldPosition(new THREE.Vector3());
      const wristErr = wristPos.distanceTo(refTarget);
      const shDx = shAfter.x - shRest.x;
      const shDy = shAfter.y - shRest.y;
      const shDz = shAfter.z - shRest.z;
      // v8.0: forward travel is now a band. Overhead the girdle retracts rather than protracts; the old
      // "> 3.5 cm forward" floor encoded the over-protraction that put the raised shoulder 7-10 cm in
      // front of Untitled (1).obj and made the back look wrong.
      if (wristErr > 0.015 || shDy <= 0.055 || shDx >= -0.012 || shDz <= 0.01 || shDz >= 0.045) {
        throw new Error(
          `handup.obj shoulder/wrist calibration failed: wristErr=${(wristErr * 100).toFixed(2)}cm shDelta=(${(shDx * 100).toFixed(2)}, ${(shDy * 100).toFixed(2)}, ${(shDz * 100).toFixed(2)})cm`
        );
      }
      if (elAfter.x > shAfter.x + 0.005 || elAfter.z <= shAfter.z + 0.12) {
        throw new Error(
          `handup.obj elbow alignment failed: el=(${elAfter.x.toFixed(3)},${elAfter.z.toFixed(3)}) vs sh=(${shAfter.x.toFixed(3)},${shAfter.z.toFixed(3)})`
        );
      }
      const handupStretch = ctx.mannequinMgr.measureMaxEdgeStretch(figClean);
      if (handupStretch.hasNaN || handupStretch.maxStretchMeters >= 0.055) {
        throw new Error(`handup.obj stretch too high: ${(handupStretch.maxStretchMeters * 100).toFixed(2)} cm`);
      }
      const posedBaked = ctx.mannequinMgr._bakeFigureMeshCPU(figClean).outPos;
      let maxNeckDy = -Infinity;
      for (const [idx3, ry] of neckVerts) {
        const dy = posedBaked[idx3 + 1] - ry;
        if (dy > maxNeckDy) maxNeckDy = dy;
      }
      if (neckVerts.length === 0 || maxNeckDy >= 0.022) {
        throw new Error(`handup.obj neck-side horn check failed: n=${neckVerts.length} maxNeckDy=${(maxNeckDy * 100).toFixed(2)} cm`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v7.9 Check: Magic Poser Untitled (1).obj Elbow, Cubital Fossa & Forearm Twist Calibration
    {
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
      figClean.rootGroup.updateMatrixWorld(true);
      const nj = figClean.bones.upperarm_l.getWorldPosition(new THREE.Vector3());
      const ne = figClean.bones.lowerarm_l.getWorldPosition(new THREE.Vector3());
      const w0 = figClean.bones.hand_l.getWorldPosition(new THREE.Vector3());
      const L1 = nj.distanceTo(ne);
      const L2 = ne.distanceTo(w0);
      const lRatio = L1 / (L1 + L2);
      if (!(lRatio >= 0.48 && lRatio <= 0.56)) {
        throw new Error(`Elbow hinge segment ratio out of range: L1=${L1.toFixed(4)} L2=${L2.toFixed(4)} ratio=${lRatio.toFixed(3)}`);
      }

      const m = figClean.skinnedMesh;
      const sk = m.skeleton;
      const gEl = m.geometry;
      const twIdx = sk.bones.indexOf(figClean.bones.lowerarm_twist_l);
      const jiEl = gEl.attributes.skinIndex;
      const wiEl = gEl.attributes.skinWeight;
      const posEl = gEl.attributes.position;
      const emL = m.userData.elbowRigMeta && m.userData.elbowRigMeta.l;
      const uAxL = new THREE.Vector3().fromArray(emL.uAx).normalize();
      const fYL = new THREE.Vector3().fromArray(emL.fY).normalize();
      const bisL = uAxL.clone().add(fYL).normalize();
      const zNL = new THREE.Vector3().fromArray(emL.zN).normalize();
      const antL = zNL.clone().addScaledVector(bisL, -zNL.dot(bisL)).normalize();
      const wpEl = new THREE.Vector3();
      const relEl = new THREE.Vector3();
      let twSum = 0, twCnt = 0;
      for (let i = 0; i < posEl.count; i++) {
        wpEl.fromBufferAttribute(posEl, i).applyMatrix4(m.bindMatrix);
        relEl.copy(wpEl).sub(ne);
        if (Math.abs(relEl.dot(bisL)) < 0.025 && relEl.length() < 0.09) {
          for (let k = 0; k < 4; k++) if (jiEl.getComponent(i, k) === twIdx) twSum += wiEl.getComponent(i, k);
          twCnt++;
        }
      }
      const meanTwistAtElbow = twCnt ? twSum / twCnt : 1;
      if (!twCnt || meanTwistAtElbow >= 0.03) {
        throw new Error(`Forearm twist bleeding into cubital fossa: mean=${meanTwistAtElbow.toFixed(4)} (${twCnt}v)`);
      }

      const efAttr = gEl.morphAttributes.position[morphDict.elbow_flex_l];
      let maxEf = 0, fosAntSum = 0, fosCnt = 0;
      for (let i = 0; i < posEl.count; i++) {
        const dx = efAttr.getX(i), dy = efAttr.getY(i), dz = efAttr.getZ(i);
        const l = Math.hypot(dx, dy, dz);
        if (!Number.isFinite(l)) throw new Error('elbow_flex_l corrective contains NaN');
        if (l > maxEf) maxEf = l;
        wpEl.fromBufferAttribute(posEl, i).applyMatrix4(m.bindMatrix).sub(ne);
        if (Math.abs(wpEl.dot(bisL)) < 0.025 && wpEl.length() < 0.09 && wpEl.dot(antL) > 0.008) {
          fosAntSum += dx * antL.x + dy * antL.y + dz * antL.z;
          fosCnt++;
        }
      }
      const meanFossaAnt = fosCnt ? fosAntSum / fosCnt : 1;
      if (maxEf < 0.004 || maxEf > 0.025 || !fosCnt || meanFossaAnt >= 0.002) {
        throw new Error(`elbow_flex_l validation failed: max=${(maxEf * 100).toFixed(2)}cm fossaAnt=${(meanFossaAnt * 100).toFixed(3)}cm`);
      }

      const restER = (figClean.restPoseMeta && figClean.restPoseMeta.elbowDeg && figClean.restPoseMeta.elbowDeg.r) || 24;
      const restEL = (figClean.restPoseMeta && figClean.restPoseMeta.elbowDeg && figClean.restPoseMeta.elbowDeg.l) || 24;
      figClean.bones.lowerarm_r.quaternion.copy(figClean.restQuats.lowerarm_r).multiply(composeSwingTwistY(108 - restER, 0, 0)).normalize();
      figClean.bones.lowerarm_twist_r.quaternion.copy(figClean.restQuats.lowerarm_twist_r).multiply(composeSwingTwistY(0, -78, 0)).normalize();
      figClean.bones.lowerarm_l.quaternion.copy(figClean.restQuats.lowerarm_l).multiply(composeSwingTwistY(132 - restEL, 0, 0)).normalize();
      figClean.bones.lowerarm_twist_l.quaternion.copy(figClean.restQuats.lowerarm_twist_l).multiply(composeSwingTwistY(0, 78, 0)).normalize();
      ctx.mannequinMgr.updateTwistBones(figClean);
      figClean.rootGroup.updateMatrixWorld(true);
      const handPro = figClean.bones.hand_r.getWorldPosition(new THREE.Vector3());
      const elbowStretch = ctx.mannequinMgr.measureMaxEdgeStretch(figClean);
      if (elbowStretch.hasNaN || elbowStretch.maxStretchMeters >= 0.045) {
        throw new Error(`Elbow flex+twist stretch too high: ${(elbowStretch.maxStretchMeters * 100).toFixed(2)} cm`);
      }
      figClean.bones.lowerarm_twist_r.quaternion.copy(figClean.restQuats.lowerarm_twist_r).multiply(composeSwingTwistY(0, 78, 0)).normalize();
      ctx.mannequinMgr.updateTwistBones(figClean);
      figClean.rootGroup.updateMatrixWorld(true);
      const handSup = figClean.bones.hand_r.getWorldPosition(new THREE.Vector3());
      const twistShift = handPro.distanceTo(handSup);
      if (twistShift >= 0.005) {
        throw new Error(`Concentric forearm twist shifted wrist by ${(twistShift * 1000).toFixed(2)} mm`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v8.0 Check 1: dragging the waist down past the spine's flexion limit keeps bending at the hips
    // (pelvis tilts about the femoral heads, pinned feet stay put); dragging back unfolds to the start.
    {
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
      figClean.rootGroup.updateMatrixWorld(true);
      const fL = figClean.bones.foot_l.getWorldPosition(new THREE.Vector3());
      const fR = figClean.bones.foot_r.getWorldPosition(new THREE.Vector3());
      ctx.joints.beginHandleDrag(figClean, 'spine_01');
      const H0 = ctx.joints.handleWorldPosition(figClean, 'spine_01');
      const path = [];
      for (let k = 1; k <= 40; k++) path.push(k);
      for (let k = 39; k >= 0; k--) path.push(k);
      let maxHinge = 0;
      for (const k of path) {
        ctx.joints.dragHandleTo(figClean, 'spine_01', H0.clone().add(new THREE.Vector3(0, -0.01 * k, 0.003 * k)));
        maxHinge = Math.max(maxHinge, THREE.MathUtils.radToDeg(ctx.joints._hipHingeAngle(figClean)));
        if (k === 40) {
          const drift = Math.max(
            figClean.bones.foot_l.getWorldPosition(new THREE.Vector3()).distanceTo(fL),
            figClean.bones.foot_r.getWorldPosition(new THREE.Vector3()).distanceTo(fR)
          );
          if (drift > 0.001) throw new Error(`Hip hinge moved pinned feet by ${(drift * 1000).toFixed(2)} mm`);
        }
      }
      ctx.joints._drag = null;
      const backHinge = THREE.MathUtils.radToDeg(ctx.joints._hipHingeAngle(figClean));
      const backErr = ctx.joints.handleWorldPosition(figClean, 'spine_01').distanceTo(H0);
      if (maxHinge < 60 || Math.abs(backHinge) > 1 || backErr > 0.01) {
        throw new Error(`Waist->hip hinge failed: maxHinge=${maxHinge.toFixed(1)}deg back=${backHinge.toFixed(2)}deg err=${(backErr * 100).toFixed(2)}cm`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v8.2 Check: ankle pivot sits between the malleoli (not mid-shin) and a pointed / flexed foot does not
    // tear the ankle skin (worst edge length ratio below the knee).
    if (figClean.skinnedMesh.userData.ankleRig) {
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
      figClean.rootGroup.updateMatrixWorld(true);
      const P = figClean.skinnedMesh.geometry.attributes.position;
      let y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < P.count; i++) { y0 = Math.min(y0, P.getY(i)); y1 = Math.max(y1, P.getY(i)); }
      const hRatio = (figClean.bones.foot_l.getWorldPosition(new THREE.Vector3()).y - figClean.rootGroup.position.y - y0) / (y1 - y0);
      if (hRatio < 0.035 || hRatio > 0.06) throw new Error(`Ankle pivot height ${(hRatio * 100).toFixed(1)}% H (want 3.5-6%)`);
      const idx = figClean.skinnedMesh.geometry.index;
      const lowRatio = () => {
        const out = ctx.mannequinMgr._bakeFigureMeshCPU(figClean).outPos;
        let worst = 1;
        for (let t = 0; t < idx.count; t++) {
          const a = idx.getX(t), b = idx.getX(t % 3 === 2 ? t - 2 : t + 1);
          if (P.getY(a) - y0 > 0.15 * (y1 - y0)) continue;
          const l0 = Math.hypot(P.getX(a) - P.getX(b), P.getY(a) - P.getY(b), P.getZ(a) - P.getZ(b));
          if (l0 < 1e-4) continue;
          const l1 = Math.hypot(out[a * 3] - out[b * 3], out[a * 3 + 1] - out[b * 3 + 1], out[a * 3 + 2] - out[b * 3 + 2]);
          worst = Math.max(worst, l1 / l0);
        }
        return worst;
      };
      for (const a of [[45, 15, -10], [-38, 0, 0]]) {
        for (const s of ['l', 'r']) {
          figClean.bones[`foot_${s}`].quaternion.copy(figClean.restQuats[`foot_${s}`]).multiply(composeSwingTwistY(a[0], s === 'l' ? a[1] : -a[1], s === 'l' ? a[2] : -a[2]));
        }
        ctx.mannequinMgr.updateTwistBones(figClean);
        figClean.rootGroup.updateMatrixWorld(true);
        const r = lowRatio();
        if (r > 2.6) throw new Error(`Ankle skin tear at foot (${a.join(',')}): edge ratio ${r.toFixed(2)}`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v8.3 Check: hips are limited in joint coordinates, so a floor cross-legged sit is reachable with limits
    // on (abduction and external rotation open up with flexion), while the extended hip keeps its old range
    // and FK-swinging a flexed thigh outward keeps its anatomical rotation.
    {
      const jcsOf = (n) => hipJCSFromST(decomposeSwingTwistY(figClean.restQuats[n].clone().invert().multiply(figClean.bones[n].quaternion)));
      applyPosePreset(ctx.mannequinMgr, figClean, 'cross_legged', ctx.joints);
      figClean.rootGroup.updateMatrixWorld(true);
      const jl = jcsOf('thigh_l');
      const jr = jcsOf('thigh_r');
      const P = figClean.skinnedMesh.geometry.attributes.position;
      let y0 = Infinity, y1 = -Infinity;
      for (let i = 0; i < P.count; i++) { y0 = Math.min(y0, P.getY(i)); y1 = Math.max(y1, P.getY(i)); }
      const pelvisH = Math.min(...["thigh_l", "thigh_r"].map((n) => figClean.bones[n].getWorldPosition(new THREE.Vector3()).y)) / (y1 - y0);
      if (!(jl.abd < -38 && jr.abd > 38 && jl.rot < -75 && jr.rot > 75 && pelvisH < 0.115)) {
        throw new Error(`Cross-legged sit not reached: L ${JSON.stringify(jl)} R ${JSON.stringify(jr)} hip joints at ${(pelvisH * 100).toFixed(1)}% H`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      // extended hip: abduction still stops near 58, external rotation near 45
      const t = figClean.bones.thigh_l;
      t.quaternion.copy(figClean.restQuats.thigh_l).multiply(composeSwingTwistY(0, -80, -75));
      ctx.joints.clampBoneSwingTwist(figClean, 'thigh_l');
      const je = jcsOf('thigh_l');
      if (Math.abs(je.abd + 58) > 1.5 || Math.abs(je.rot + 45) > 1.5) throw new Error(`Extended hip limits drifted: ${JSON.stringify(je)}`);
      // FK: flex the thigh 80 deg, then swing it 40 deg outward about the vertical -> rotation unchanged
      t.quaternion.copy(figClean.restQuats.thigh_l).multiply(composeSwingTwistY(-80, -10, 0));
      figClean.rootGroup.updateMatrixWorld(true);
      const r0 = jcsOf('thigh_l').rot;
      const lateral = Math.sign(t.getWorldPosition(new THREE.Vector3()).x - figClean.bones.pelvis.getWorldPosition(new THREE.Vector3()).x);
      // swing axis: the vertical made perpendicular to the femur, so the drag carries no explicit axial twist
      const bAx = new THREE.Vector3(0, 1, 0).applyQuaternion(t.getWorldQuaternion(new THREE.Quaternion()));
      const sAx = new THREE.Vector3(0, 1, 0).addScaledVector(bAx, -bAx.y).normalize();
      ctx.joints._applyWorldDeltaToBone(figClean, 'thigh_l', new THREE.Quaternion().setFromAxisAngle(sAx, THREE.MathUtils.degToRad(40 * lateral)), { preserveTwist: true });
      const j1 = jcsOf('thigh_l');
      if (Math.abs(j1.abd) < 25 || Math.abs(j1.rot - r0) > 3) throw new Error(`Hip FK swing changed rotation: ${r0.toFixed(1)} -> ${JSON.stringify(j1)}`);
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v8.4 Check: dragging a stretched leg's foot into the cross-legged spot opens the knee outward on its
    // own (natural knee pole + limit-aware pole), reaches the foot target, and the knee never jumps.
    for (const s of ['l', 'r']) {
      const W = (n) => figClean.bones[n].getWorldPosition(new THREE.Vector3());
      const sideSign = s === 'l' ? 1 : -1;
      applyPosePreset(ctx.mannequinMgr, figClean, 'cross_legged', ctx.joints);
      figClean.rootGroup.updateMatrixWorld(true);
      const footGoal = W(`foot_${s}`);
      const hipX = W(`thigh_${s}`).x;
      const lateral = Math.sign(hipX - W('pelvis').x);
      figClean.bones[`thigh_${s}`].quaternion.copy(figClean.restQuats[`thigh_${s}`]).multiply(composeSwingTwistY(-74, 0, -6 * sideSign));
      figClean.bones[`calf_${s}`].quaternion.copy(figClean.restQuats[`calf_${s}`]).multiply(composeSwingTwistY(4, 0, 0));
      figClean.bones[`foot_${s}`].quaternion.copy(figClean.restQuats[`foot_${s}`]);
      ctx.mannequinMgr.updateTwistBones(figClean);
      figClean.rootGroup.updateMatrixWorld(true);
      ctx.joints.beginHandleDrag(figClean, `foot_${s}`);
      const h0 = ctx.joints.handleWorldPosition(figClean, `foot_${s}`);
      const hGoal = footGoal.clone().add(h0.clone().sub(W(`foot_${s}`)));
      let prevKnee = W(`calf_${s}`);
      let maxKneeStep = 0;
      for (let i = 1; i <= 30; i++) {
        ctx.joints.dragHandleTo(figClean, `foot_${s}`, h0.clone().lerp(hGoal, i / 30));
        const k = W(`calf_${s}`);
        // step 1 only takes the near-straight start leg back inside the solver's reach (same without the change)
        if (i > 1) maxKneeStep = Math.max(maxKneeStep, k.distanceTo(prevKnee));
        prevKnee = k;
      }
      ctx.joints._drag = null;
      const footErr = W(`foot_${s}`).distanceTo(footGoal);
      const kneeOut = (W(`calf_${s}`).x - W(`thigh_${s}`).x) * lateral;
      if (!(footErr < 0.015 && kneeOut > 0.15 && maxKneeStep < 0.05)) {
        throw new Error(`Foot drag into cross-legged (${s}): footErr=${footErr.toFixed(3)} kneeOut=${kneeOut.toFixed(3)} maxKneeStep=${maxKneeStep.toFixed(3)}`);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v8.5 Check: grabbing an ankle and nudging it keeps the knee where the user turned it (no snap back
    // to the default forward knee): chair sit, left knee swung 40 deg outward about the hip->ankle line.
    {
      const W = (n) => figClean.bones[n].getWorldPosition(new THREE.Vector3());
      applyPosePreset(ctx.mannequinMgr, figClean, 'seated', ctx.joints);
      figClean.rootGroup.updateMatrixWorld(true);
      const lateral = Math.sign(W('thigh_l').x - W('pelvis').x);
      const thigh = figClean.bones.thigh_l;
      const axis = W('foot_l').sub(W('thigh_l')).normalize();
      const pw = thigh.parent.getWorldQuaternion(new THREE.Quaternion());
      const tw = thigh.getWorldQuaternion(new THREE.Quaternion());
      thigh.quaternion.copy(pw.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(40 * lateral)).multiply(tw)));
      figClean.rootGroup.updateMatrixWorld(true);
      if ((W('calf_l').x - W('thigh_l').x) * lateral < 0.1) {
        thigh.quaternion.copy(pw.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(axis, THREE.MathUtils.degToRad(-40 * lateral)).multiply(tw)));
        figClean.rootGroup.updateMatrixWorld(true);
      }
      const knee0 = W('calf_l');
      ctx.joints.beginHandleDrag(figClean, 'foot_l');
      const h0 = ctx.joints.handleWorldPosition(figClean, 'foot_l');
      for (let i = 1; i <= 4; i++) ctx.joints.dragHandleTo(figClean, 'foot_l', h0.clone().add(new THREE.Vector3(0.0025 * i * lateral, 0, 0)));
      ctx.joints._drag = null;
      const kneeMoved = W('calf_l').distanceTo(knee0);
      if (kneeMoved > 0.01) throw new Error(`Ankle grab snapped the knee: moved ${(kneeMoved * 100).toFixed(1)} cm for a 1 cm nudge`);
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v8.6 Check 1: grabbing a wrist keeps the elbow where it points (combat guard, 1 cm nudge: the elbow
    // snapped 15.7 cm to the default pole before), and merely holding a straight limb does not bend it
    // (standing ankle: knee popped 4.3 cm; T-pose wrist: elbow dropped 3.9 cm).
    {
      const W = (n) => figClean.bones[n].getWorldPosition(new THREE.Vector3());
      const grab = (preset, bone, mid, dx) => {
        applyPosePreset(ctx.mannequinMgr, figClean, preset, ctx.joints);
        figClean.rootGroup.updateMatrixWorld(true);
        const m0 = W(mid), e0 = W(bone);
        ctx.joints.beginHandleDrag(figClean, bone);
        const h0 = ctx.joints.handleWorldPosition(figClean, bone);
        for (let i = 1; i <= 4; i++) ctx.joints.dragHandleTo(figClean, bone, h0.clone().add(new THREE.Vector3((dx * i) / 4, 0, 0)));
        ctx.joints._drag = null;
        const r = { mid: W(mid).distanceTo(m0), end: W(bone).distanceTo(e0) };
        ctx.mannequinMgr.resetFigurePose(figClean);
        figClean._clavRhythm = undefined;
        return r;
      };
      const guard = grab('combat_guard', 'hand_l', 'lowerarm_l', 0.01);
      if (guard.mid > 0.03) throw new Error(`Wrist grab snapped the elbow: moved ${(guard.mid * 100).toFixed(1)} cm for a 1 cm nudge`);
      const stand = grab('a_pose', 'foot_l', 'calf_l', 0);
      if (stand.mid > 0.005 || stand.end > 0.002) {
        throw new Error(`Holding a straight leg bent it: knee ${(stand.mid * 100).toFixed(1)} cm, foot ${(stand.end * 100).toFixed(1)} cm`);
      }
      const tpose = grab('t_pose', 'hand_r', 'lowerarm_r', 0);
      if (tpose.mid > 0.02) throw new Error(`Holding a straight arm dropped the elbow ${(tpose.mid * 100).toFixed(1)} cm`);
      v86.elbowGrabCm = +(guard.mid * 100).toFixed(1);
      v86.straightHoldCm = +(Math.max(stand.mid, tpose.mid) * 100).toFixed(1);
    }

    // v8.6 Check 2: the thigh twist bone counter-rolls the femur's anatomical rotation (hip joint coordinates),
    // not the swing-twist "twist", which reads ~40 deg too much in a cross-legged sit (Codman).
    {
      applyPosePreset(ctx.mannequinMgr, figClean, 'cross_legged', ctx.joints);
      const th = figClean.bones.thigh_l, tr = figClean.bones.thigh_roll_l;
      if (th && tr) {
        const st = decomposeSwingTwistY(figClean.restQuats.thigh_l.clone().invert().multiply(th.quaternion));
        const rot = hipJCSFromST(st).rot;
        const roll = decomposeSwingTwistY(figClean.restQuats.thigh_roll_l.clone().invert().multiply(tr.quaternion)).ty;
        if (Math.abs(st.ty - rot) < 15 || Math.abs(roll + 0.62 * rot) > 1) {
          throw new Error(`thigh_roll not driven by hip JCS rotation: ty=${st.ty.toFixed(1)} rot=${rot.toFixed(1)} roll=${roll.toFixed(1)}`);
        }
        v86.thighRollDeg = +roll.toFixed(1);
        v86.thighSwingTwistDeg = +st.ty.toFixed(1);
      }
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean._clavRhythm = undefined;
    }

    // v8.6 Check 3: where the shoulder helper pushes a vertex past 4 influences, the merge is continuous:
    // no flip of upperarm <-> upperarm_roll (was 0.98 within 7 mm) or spine_02 <-> spine_03 (was 0.7 / 10 mm)
    if (figClean.skinnedMesh.userData.shoulderHelpers) {
      const g = figClean.skinnedMesh.geometry;
      const names = figClean.skinnedMesh.skeleton.bones.map((b) => b.name);
      const ji = g.attributes.skinIndex, wi = g.attributes.skinWeight, idx = g.index;
      const wOf = (i, nm) => {
        let w = 0;
        for (let k = 0; k < 4; k++) if (names[ji.getComponent(i, k)] === nm) w += wi.getComponent(i, k);
        return w;
      };
      let worst = 0, worstPair = '';
      for (let t = 0; t < idx.count; t++) {
        const a = idx.getX(t), b = idx.getX(t % 3 === 2 ? t - 2 : t + 1);
        if (wOf(a, 'shoulder_helper_l') + wOf(b, 'shoulder_helper_l') < 0.02) continue;
        for (const nm of ['upperarm_l', 'upperarm_roll_l', 'spine_02', 'spine_03']) {
          const d = Math.abs(wOf(a, nm) - wOf(b, nm));
          if (d > worst) { worst = d; worstPair = nm; }
        }
      }
      if (worst > 0.45) throw new Error(`Shoulder helper weights jump ${worst.toFixed(2)} on ${worstPair} across one edge`);
      v86.helperWeightJump = +worst.toFixed(2);
    }

    // v8.0 Check 2: back sculpt detail is softened (vertex colour B) over the scapulae, untouched on the chest
    {
      const g = figClean.skinnedMesh.geometry;
      const col = g.attributes.color;
      const P = g.attributes.position;
      const N = g.attributes.normal;
      if (figClean.material.normalMap && col) {
        let backMin = 1, frontMin = 1;
        for (let i = 0; i < P.count; i++) {
          const y = P.getY(i), ax = Math.abs(P.getX(i));
          if (y < 1.25 || y > 1.4 || ax < 0.05 || ax > 0.14) continue;
          if (N.getZ(i) < -0.7) backMin = Math.min(backMin, col.getZ(i));
          if (N.getZ(i) > 0.7) frontMin = Math.min(frontMin, col.getZ(i));
        }
        if (backMin > 0.5 || frontMin < 0.99) {
          throw new Error(`Back detail mask wrong: scapula keep=${backMin.toFixed(2)} chest keep=${frontMin.toFixed(2)}`);
        }
      }
    }

    // v7.1 Check 2: Extreme stress-test pose mesh integrity (no armpit/groin balloon or tear)
    applyStressTestPose(ctx.mannequinMgr, figClean, ctx.joints);
    const stretchClamped = ctx.mannequinMgr.measureMaxEdgeStretch(figClean);
    if (stretchClamped.hasNaN || stretchClamped.maxStretchMeters >= 0.06) {
      throw new Error(
        `Stress-pose stretch too high: ${(stretchClamped.maxStretchMeters * 100).toFixed(2)} cm (NaN=${stretchClamped.hasNaN})`
      );
    }

    // v7.1 Check 3: Even with joint limits disabled + extreme 170deg abduction, DQS bulge stays bounded
    const prevLim = ctx.joints.limitsEnabled;
    ctx.joints.limitsEnabled = false;
    ctx.mannequinMgr.resetFigurePose(figClean);
    figClean.bones.upperarm_l.quaternion.copy(figClean.restQuats.upperarm_l).multiply(composeSwingTwistY(25, 0, 170)).normalize();
    figClean.rootGroup.updateMatrixWorld(true);
    const stretchUnclamped = ctx.mannequinMgr.measureMaxEdgeStretch(figClean);
    ctx.joints.limitsEnabled = prevLim;
    if (stretchUnclamped.hasNaN || stretchUnclamped.maxStretchMeters >= 0.065) {
      throw new Error(
        `Unclamped extreme abduction stretch too high: ${(stretchUnclamped.maxStretchMeters * 100).toFixed(2)} cm`
      );
    }

    // v7.1 Check 4: Adding a handheld prop via UI attaches to hand automatically (never floats)
    ctx.mannequinMgr.resetFigurePose(figClean);
    ctx.joints.clearSelection();
    document.querySelector('#prop-catalog-grid [data-prop-type="coffee_mug"]')?.click();
    const mugProp = ctx.propMgr.props[ctx.propMgr.props.length - 1];
    if (!mugProp || mugProp.attachTo !== 'hand_r') {
      throw new Error(`Expected coffee_mug to auto-attach to hand_r, got attachTo=${mugProp ? mugProp.attachTo : 'null'}`);
    }
    ctx.propMgr.clearAll();

    // v7.2 Check 1: CC0 .glb furniture asset loaded & normalized to human height + floor origin
    const chair = ctx.propMgr.addProp('wooden_chair');
    ctx.propMgr.snapPropToGround(chair.id);
    const chairVerts = chair.mesh.geometry.attributes.position.count;
    const chairBox = new THREE.Box3().setFromObject(chair.mesh);
    const chairHeight = chairBox.max.y - chairBox.min.y;
    if (chairVerts < 200 || Math.abs(chairBox.min.y) > 0.002 || chairHeight < 0.85 || chairHeight > 1.00) {
      throw new Error(`wooden_chair CC0 GLB validation failed: verts=${chairVerts} minY=${chairBox.min.y.toFixed(4)} h=${chairHeight.toFixed(3)}`);
    }
    ctx.propMgr.clearAll();

    // v8.7 Check: every GLB-backed prop really loaded its .glb (no silent procedural fallback); furniture sits on y=0
    const glbSpecs = Object.values(PROP_CATALOG).filter((s) => s.glbFile);
    const glbMissing = glbSpecs.filter((s) => !ctx.propMgr.glbLoaded.has(s.key)).map((s) => s.key);
    const glbOffFloor = glbSpecs
      .filter((s) => s.category === 'scene' && ctx.propMgr.glbLoaded.has(s.key))
      .filter((s) => Math.abs(ctx.propMgr._geoCache.get(s.key).boundingBox.min.y) > 0.002)
      .map((s) => s.key);
    if (glbMissing.length || glbOffFloor.length) {
      throw new Error(`Prop GLB check failed: not loaded=[${glbMissing}] off floor=[${glbOffFloor}]`);
    }
    v86.propGlbLoaded = glbSpecs.length;

    // v9.0 Check: dedicated offline-modeled clothed mannequin GLBs (js/garments.js + mannequinMgr.setOutfit).
    // Switching outfits swaps to a dedicated 59-bone clothed GLB (with shoes grounded at y = 0), preserves
    // the current pose, attaches 4 skirt helper bones on `studio_female_uniform`, and restores the naked base
    // model + painted shorts on `none`.
    {
      // v9.2: the clothed GLB takes over the naked model's processed rig, so the same pose puts every joint in
      // the same place (relative to the pelvis: the clothed body stands on shoe soles) and the shoulder helpers
      // + correctives come along.
      const rigJoints = ['clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l', 'upperarm_r', 'lowerarm_r', 'hand_r', 'head', 'calf_l', 'foot_l', 'ball_r'];
      const relJoints = (f) => {
        f.rootGroup.updateMatrixWorld(true);
        const p0 = f.bones.pelvis.getWorldPosition(new THREE.Vector3());
        return rigJoints.map((nm) => f.bones[nm].getWorldPosition(new THREE.Vector3()).sub(p0));
      };
      const nudeFig = ctx.mannequinMgr.getActiveFigure();
      applyPosePreset(ctx.mannequinMgr, nudeFig, 'reach_high', ctx.joints);
      const nudeJ = relJoints(nudeFig);
      const nudeMorphs = nudeFig.skinnedMesh.morphTargetInfluences.length;
      await ctx.mannequinMgr.setOutfit('tee_shorts');
      let curFig = ctx.mannequinMgr.getActiveFigure();
      const teeJ = relJoints(curFig);
      const rigJointDiffMm = Math.max(...teeJ.map((v, k) => v.distanceTo(nudeJ[k]))) * 1000;
      const teeHelpers = Object.keys(curFig.skinnedMesh.userData.shoulderHelpers || {}).length;
      const teeMorphs = (curFig.skinnedMesh.morphTargetInfluences || []).length;
      const teeOverhead = curFig.skinnedMesh.morphTargetDictionary && curFig.skinnedMesh.morphTargetDictionary.overhead_r !== undefined;
      ctx.mannequinMgr.updateDynamicMuscles(curFig);
      // raised-arm correctives (overhead / overflex / overreach / overcross keys) must be driven on the clothed model
      let teeOverheadW = 0;
      for (const [nm, mi] of Object.entries(curFig.skinnedMesh.morphTargetDictionary || {})) {
        if (/^over[a-z]*_r$/.test(nm)) teeOverheadW += curFig.skinnedMesh.morphTargetInfluences[mi];
      }
      const teeStretch = ctx.mannequinMgr.measureMaxEdgeStretch(curFig);
      if (
        !(rigJointDiffMm < 2) ||
        !curFig.shoulderFixed ||
        teeHelpers !== 2 ||
        teeMorphs !== nudeMorphs ||
        !teeOverhead ||
        !(teeOverheadW > 0.5) ||
        teeStretch.hasNaN ||
        !(teeStretch.maxStretchMeters < 0.08)
      ) {
        throw new Error(
          `Clothed rig transplant check failed: jointDiff=${rigJointDiffMm.toFixed(2)}mm shoulderFixed=${curFig.shoulderFixed} ` +
            `helpers=${teeHelpers} morphs=${teeMorphs}/${nudeMorphs} overhead=${teeOverhead}/${teeOverheadW.toFixed(2)} ` +
            `stretch=${(teeStretch.maxStretchMeters * 100).toFixed(2)}cm nan=${teeStretch.hasNaN}`
        );
      }
      v86.clothedRigJointDiffMm = +rigJointDiffMm.toFixed(3);
      v86.clothedMorphs = teeMorphs;
      v86.clothedReachHighStretchCm = +(teeStretch.maxStretchMeters * 100).toFixed(2);
      v86.clothedOverheadWeight = +teeOverheadW.toFixed(2);
      const teeKey = curFig.modelKey;
      const teeClothed = !!curFig.clothed;
      const teeBones = Object.keys(curFig.bones).length;

      applyPosePreset(ctx.mannequinMgr, curFig, 'walk_stride', ctx.joints);
      const strideArmY = curFig.bones.hand_l.getWorldPosition(new THREE.Vector3()).y;

      await ctx.mannequinMgr.setOutfit('suit');
      curFig = ctx.mannequinMgr.getActiveFigure();
      const suitKey = curFig.modelKey;
      const suitArmY = curFig.bones.hand_l.getWorldPosition(new THREE.Vector3()).y;
      const poseKept = Math.abs(suitArmY - strideArmY) < 0.04;

      // Grounded shoes check on suit
      let suitMinY = Infinity;
      const sPos = curFig.skinnedMesh.geometry.attributes.position;
      for (let i = 0; i < sPos.count; i += 4) suitMinY = Math.min(suitMinY, sPos.getY(i));

      // Female academy uniform + pleated skirt helper bones check
      await ctx.mannequinMgr.switchActiveGender('female');
      await ctx.mannequinMgr.setOutfit('uniform');
      curFig = ctx.mannequinMgr.getActiveFigure();
      const uniKey = curFig.modelKey;
      const uniBones = Object.keys(curFig.bones).length;
      const skirtHelpers = (curFig.skirtRigBones || []).length;

      // Formal alias resolves to suit on male, uniform on female
      await ctx.mannequinMgr.setOutfit('formal');
      curFig = ctx.mannequinMgr.getActiveFigure();
      const femaleFormalModel = curFig.modelKey;

      await ctx.mannequinMgr.switchActiveGender('male');
      curFig = ctx.mannequinMgr.getActiveFigure();
      const maleFormalModel = curFig.modelKey;

      await ctx.mannequinMgr.setOutfit('none');
      curFig = ctx.mannequinMgr.getActiveFigure();
      ctx.mannequinMgr.resetFigurePose(curFig);
      figClean = curFig;
      const restoredModel = curFig.modelKey;
      const shortsBack = curFig.material.userData.studioUniforms.uShowGarment.value === 1;

      if (
        teeKey !== 'studio_male_tee_shorts' ||
        !teeClothed ||
        teeBones !== 59 ||
        suitKey !== 'studio_male_suit' ||
        !poseKept ||
        Math.abs(suitMinY) > 0.003 ||
        uniKey !== 'studio_female_uniform' ||
        uniBones !== 59 ||
        skirtHelpers !== 4 ||
        femaleFormalModel !== 'studio_female_uniform' ||
        maleFormalModel !== 'studio_male_suit' ||
        restoredModel !== 'studio_male' ||
        !shortsBack
      ) {
        throw new Error(
          `Clothed mannequin check failed: tee=${teeKey} clothed=${teeClothed} bones=${teeBones} ` +
            `suit=${suitKey} poseKept=${poseKept} minY=${suitMinY.toFixed(4)} uni=${uniKey} ` +
            `uniBones=${uniBones} skirtHelpers=${skirtHelpers} fFormal=${femaleFormalModel} ` +
            `mFormal=${maleFormalModel} restored=${restoredModel} shortsBack=${shortsBack}`
        );
      }
      v86.clothedModelsTested = 7;
      v86.uniformSkirtHelpers = skirtHelpers;
      v86.formalOutfit = maleFormalModel;

      // v9.3 Check 1: Female clothed -> clicking normal model buttons (studio_female / female_pro) switches cleanly
      await ctx.mannequinMgr.switchActiveModel('studio_female');
      await ctx.mannequinMgr.setOutfit('uniform');
      await ctx.mannequinMgr.switchActiveModel('studio_female');
      const fSwitchedStudio = ctx.mannequinMgr.getActiveFigure();
      if (fSwitchedStudio.modelKey !== 'studio_female' || fSwitchedStudio.clothed) {
        throw new Error(`Female clothed -> studio_female failed: got ${fSwitchedStudio.modelKey}`);
      }
      await ctx.mannequinMgr.setOutfit('suit');
      await ctx.mannequinMgr.switchActiveModel('female_pro');
      const fSwitchedPro = ctx.mannequinMgr.getActiveFigure();
      if (fSwitchedPro.modelKey !== 'female_pro' || fSwitchedPro.clothed) {
        throw new Error(`Female clothed -> female_pro failed: got ${fSwitchedPro.modelKey}`);
      }
      await ctx.mannequinMgr.switchActiveModel('studio_male');
      figClean = ctx.mannequinMgr.getActiveFigure();

      // v9.3 Check 2: Individual visibility toggle for figures & props
      ctx.mannequinMgr.setFigureVisible(figClean.id, false);
      ctx.joints.syncVisibilityState();
      const hiddenHandles = [...ctx.joints.handleMap.values()].filter((it) => it.el.style.display === 'block').length;
      const objHiddenFig = ctx.mannequinMgr.exportSceneToOBJ(ctx.propMgr);
      if (figClean.rootGroup.visible || hiddenHandles !== 0 || objHiddenFig.includes('o Figure_1_')) {
        throw new Error(`Figure visibility hide failed: visible=${figClean.rootGroup.visible} handles=${hiddenHandles}`);
      }
      ctx.mannequinMgr.setFigureVisible(figClean.id, true);
      ctx.joints.syncVisibilityState();

      const visProp = ctx.propMgr.addProp('box_stool');
      ctx.propMgr.setPropVisible(visProp.id, false);
      if (visProp.mesh.visible) throw new Error('Prop visibility hide failed');
      ctx.propMgr.setPropVisible(visProp.id, true);
      if (!visProp.mesh.visible) throw new Error('Prop visibility restore failed');
      ctx.propMgr.clearAll();

      // v9.3 Check 3: Upward-looking (low-angle / worm's-eye) camera polar angle range
      const savedCamPos = ctx.studioScene.camera.position.clone();
      const savedTarget = ctx.studioScene.controls.target.clone();
      ctx.studioScene.controls.target.set(0, 0.92, 0);
      ctx.studioScene.camera.position.set(0, -0.6, 1.8);
      ctx.studioScene.controls.update();
      const lowAngleY = ctx.studioScene.camera.position.y;
      ctx.studioScene.camera.position.copy(savedCamPos);
      ctx.studioScene.controls.target.copy(savedTarget);
      ctx.studioScene.controls.update();
      if (!(ctx.studioScene.controls.maxPolarAngle > Math.PI * 0.9 && lowAngleY < 0)) {
        throw new Error(`Low-angle camera clamped: maxPolar=${ctx.studioScene.controls.maxPolarAngle.toFixed(3)} y=${lowAngleY.toFixed(3)}`);
      }
      v86.lowAngleCamY = +lowAngleY.toFixed(2);
    }

    // v7.2 Check 2: Lying preset category applies cleanly onto floor with bounded stretch
    applyPosePreset(ctx.mannequinMgr, figClean, 'supine_rest', ctx.joints);
    const lyingStretch = ctx.mannequinMgr.measureMaxEdgeStretch(figClean);
    if (lyingStretch.hasNaN || lyingStretch.maxStretchMeters >= 0.06) {
      throw new Error(`supine_rest stretch failed: ${(lyingStretch.maxStretchMeters * 100).toFixed(2)} cm`);
    }

    // v7.2 Check 3: Visual 3D thumbnail sprite cards (no .card-sub text descriptions)
    const poseCards = document.querySelectorAll('#pose-preset-grid .thumb-card');
    const handCards = document.querySelectorAll('#hand-preset-grid .thumb-card');
    const propCards = document.querySelectorAll('#prop-catalog-grid .thumb-card');
    const badSubs = document.querySelectorAll('#pose-preset-grid .card-sub, #hand-preset-grid .card-sub, #prop-catalog-grid .card-sub').length;
    if (
      poseCards.length !== POSE_PRESETS.length ||
      handCards.length !== 20 ||
      propCards.length !== Object.keys(PROP_CATALOG).length ||
      badSubs !== 0 ||
      !poseCards[0].style.backgroundImage.includes('poses_atlas.webp') ||
      !handCards[0].style.backgroundImage.includes('hands_atlas.webp') ||
      !propCards[0].style.backgroundImage.includes('props_atlas.webp')
    ) {
      throw new Error(`Thumbnail UI grid validation failed: poses=${poseCards.length} hands=${handCards.length} props=${propCards.length} badSubs=${badSubs}`);
    }

    // v7.3 Check 1: Deltoid cap follows the arm (lateral shoulder skin no longer bound to the clavicle)
    {
      const m = figClean.skinnedMesh;
      const sk = m.skeleton;
      const ci = sk.bones.indexOf(figClean.bones.clavicle_r);
      const ui = sk.bones.indexOf(figClean.bones.upperarm_r);
      const J = new THREE.Vector3().setFromMatrixPosition(sk.boneInverses[ui].clone().invert());
      const ji = m.geometry.attributes.skinIndex;
      const wi = m.geometry.attributes.skinWeight;
      const p = new THREE.Vector3();
      let sum = 0;
      let cnt = 0;
      for (let i = 0; i < ji.count; i++) {
        p.fromBufferAttribute(m.geometry.attributes.position, i).applyMatrix4(m.bindMatrix);
        // lateral deltoid belly: 2-5 cm out from the (relocated) pivot, 1-8 cm below it
        const dx = J.x - p.x;
        const dy = p.y - J.y;
        if (dx < 0.02 || dx > 0.05 || dy < -0.08 || dy > -0.01 || Math.abs(p.z - J.z) > 0.04) continue;
        for (let k = 0; k < 4; k++) if (ji.getComponent(i, k) === ci) sum += wi.getComponent(i, k);
        cnt++;
      }
      const capClav = cnt ? sum / cnt : 1;
      if (!cnt || capClav > 0.25) {
        throw new Error(`Deltoid cap still clavicle-bound: mean clavicle weight ${capClav.toFixed(2)} over ${cnt} verts`);
      }
    }

    // v7.3 Check 2: Press-and-drag on the selected figure slides it on the floor (one undo step);
    // dragging an unselected figure orbits the camera instead of moving it.
    {
      ctx.mannequinMgr.resetFigurePose(figClean);
      ctx.studioScene.tweenState = null;
      ctx.studioScene.resetView();
      ctx.studioScene.tweenState = null;
      ctx.studioScene.update();
      figClean.rootGroup.updateMatrixWorld(true);
      const canvas = ctx.studioScene.canvas;
      const rect = canvas.getBoundingClientRect();
      const chest = new THREE.Vector3();
      figClean.bones.spine_02.getWorldPosition(chest);
      chest.z += 0.06;
      const scr = chest.clone().project(ctx.studioScene.camera);
      const cx = rect.left + ((scr.x + 1) / 2) * rect.width;
      const cy = rect.top + ((1 - scr.y) / 2) * rect.height;
      const fire = (type, x, y) =>
        canvas.dispatchEvent(
          new PointerEvent(type, { clientX: x, clientY: y, button: 0, buttons: type === 'pointerup' ? 0 : 1, pointerId: 1, pointerType: 'mouse', isPrimary: true, bubbles: true })
        );
      const dragBy = (dx) => {
        fire('pointerdown', cx, cy);
        for (let k = 1; k <= 4; k++) fire('pointermove', cx + (dx * k) / 4, cy);
        fire('pointerup', cx + dx, cy);
      };

      ctx.joints.clearSelection();
      const p0 = figClean.rootGroup.position.clone();
      dragBy(60);
      if (figClean.rootGroup.position.distanceTo(p0) > 1e-6) {
        throw new Error('Unselected figure moved on drag (should orbit instead)');
      }
      ctx.studioScene.tweenState = null;
      ctx.studioScene.resetView();
      ctx.studioScene.tweenState = null;
      ctx.studioScene.update();

      ctx.joints.selectWholeFigure(figClean.id, 'translate');
      const histLen = ctx.history.index;
      dragBy(80);
      const moved = figClean.rootGroup.position.clone().sub(p0);
      if (moved.length() < 0.05 || Math.abs(moved.y) > 1e-6 || !ctx.studioScene.controls.enabled || ctx.history.index !== histLen + 1) {
        throw new Error(
          `Direct drag-move failed: moved=${moved.toArray().map((v) => v.toFixed(3))} orbit=${ctx.studioScene.controls.enabled} hist=${histLen}->${ctx.history.index}`
        );
      }
      figClean.rootGroup.position.copy(p0);
      figClean.rootGroup.updateMatrixWorld(true);
    }

    // ---- v10.5：透视辅助线、接触与放置、重心、工程存储 ----
    const v105 = {};
    {
      const cam = ctx.studioScene.camera;
      const savedPos = cam.position.clone();
      const savedTarget = ctx.studioScene.controls.target.clone();
      // 1. 平视镜头：视平线必须穿过画面中心（镜头高度处），且水平
      ctx.studioScene.tweenState = null;
      ctx.studioScene.controls.target.set(0, 1.3, 0);
      cam.position.set(0.8, 1.3, 2.6);
      ctx.studioScene.controls.update();
      cam.updateMatrixWorld(true);
      ctx.guides.setState({ horizon: true, vpMode: 'three', reference: 'world' });
      const W = 1000;
      const H = 600;
      const g1 = ctx.guides.compute(W, H);
      const hy = g1.horizon ? (g1.horizon[0][1] + g1.horizon[1][1]) / 2 : NaN;
      const tilt = g1.horizon ? Math.abs(g1.horizon[0][1] - g1.horizon[1][1]) : NaN;
      if (!(Math.abs(hy - H / 2) < 0.5 && tilt < 0.5) || !g1.vps.x.finite || !g1.vps.z.finite || g1.vps.y.finite) {
        throw new Error(`Horizon/VP check failed: y=${hy} tilt=${tilt} vpY.finite=${g1.vps.y.finite}`);
      }
      // 两个水平消失点都在视平线上
      const onHorizon = (vp) => Math.abs(vp.p[1] - hy) < 0.5;
      if (!onHorizon(g1.vps.x) || !onHorizon(g1.vps.z)) throw new Error('Horizontal vanishing points are off the horizon');
      // 俯拍：视平线在画面上方，竖直消失点在画面下方
      cam.position.set(0.8, 3.2, 2.6);
      ctx.studioScene.controls.target.set(0, 0.9, 0);
      ctx.studioScene.controls.update();
      cam.updateMatrixWorld(true);
      const g2 = ctx.guides.compute(W, H);
      if (g2.horizon || g2.horizonSide !== 'above' || !g2.vps.y.finite || g2.vps.y.p[1] < H) {
        throw new Error(`High-angle guides wrong: side=${g2.horizonSide} vpY=${g2.vps.y.p}`);
      }
      v105.horizonCenterPx = +hy.toFixed(2);
      ctx.guides.setState({ horizon: false, vpMode: 'off' });
      cam.position.copy(savedPos);
      ctx.studioScene.controls.target.copy(savedTarget);
      ctx.studioScene.controls.update();

      // 2. 坐到椅子上：臀部落在坐面（±1.5 cm），朝向与椅子一致，双脚贴地（不穿地）
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean.rootGroup.position.set(0, 0, 0);
      figClean.rootGroup.rotation.y = 0;
      ctx.mannequinMgr.snapFeetToGround(figClean);
      const chair = ctx.propMgr.addProp('wooden_chair');
      ctx.propMgr.snapPropToGround(chair.id);
      chair.mesh.position.x = 0.7;
      chair.mesh.position.z = -0.3;
      chair.mesh.rotation.y = 0.6;
      chair.mesh.updateMatrixWorld(true);
      const sit = ctx.contact.sitOnProp(figClean, chair);
      if (!sit.ok) throw new Error(`sitOnProp failed: ${sit.message}`);
      // 坐面下方 3 cm 内必须有身体（臀部压在坐面上），且不能有身体穿进坐面 2 cm 以上
      const seatY = sit.seatY;
      const seatM = ctx.contact._measureSeat(chair);
      const seatLat = new THREE.Vector3(seatM.fwd.z, 0, -seatM.fwd.x);
      let onSeat = 0;
      let sunk = 0;
      ctx.contact._sampleSkin(figClean, 3, (p) => {
        // 只看坐面正上方（前沿往里 8 cm、左右 16 cm 内，避开垂下的小腿）
        const d = p.clone().sub(seatM.center);
        const f = d.dot(seatM.fwd);
        if (f > seatM.frontDist - 0.08 || f < -seatM.backDist || Math.abs(d.dot(seatLat)) > 0.16) return;
        if (Math.abs(p.y - seatY) < 0.03) onSeat++;
        if (p.y < seatY - 0.02 && p.y > seatY - 0.12) sunk++;
      });
      const yawErr = Math.abs(figClean.rootGroup.rotation.y - 0.6);
      if (onSeat < 20 || sunk > 5 || yawErr > 1e-6 || sit.footMin < -0.02 || sit.footMin > 0.05) {
        throw new Error(`Seat contact wrong: onSeat=${onSeat} sunk=${sunk} yawErr=${yawErr} footMin=${sit.footMin}`);
      }
      v105.seatContactVerts = onSeat;
      v105.seatFootMinCm = +(sit.footMin * 100).toFixed(1);
      // 坐在椅子上时重心应落在支撑面（坐面 + 脚）内
      ctx.contact.setComVisible(true);
      ctx.contact.updateCom(true);
      const comSeat = ctx.contact.lastCom.find((c) => c.figId === figClean.id);
      if (!comSeat || !comSeat.inside || comSeat.onProp < 10) throw new Error(`Seated COM support wrong: ${JSON.stringify(comSeat)}`);
      ctx.propMgr.clearAll();

      // 3. A-Pose 站立：重心约在骨盆高度（0.5–0.6 H），投影在双脚支撑面内
      ctx.mannequinMgr.resetFigurePose(figClean);
      figClean.rootGroup.position.set(0, 0, 0);
      figClean.rootGroup.rotation.y = 0;
      ctx.mannequinMgr.snapFeetToGround(figClean);
      ctx.contact.updateCom(true);
      const comStand = ctx.contact.lastCom.find((c) => c.figId === figClean.id);
      const comFrac = comStand.com[1] / 1.78;
      if (!comStand.inside || comFrac < 0.5 || comFrac > 0.6) throw new Error(`Standing COM wrong: ${JSON.stringify(comStand)} frac=${comFrac}`);
      v105.standingComHeightFrac = +comFrac.toFixed(3);
      ctx.contact.setComVisible(false);

      // 4. 手掌触碰（推墙）：右手掌心贴到身前约 38 cm、胸口高度的竖直面上（法线朝人偶），掌心中心离目标 < 2 cm，
      //    掌心与墙面夹角 < 37°（推墙需要约 90° 腕背伸，解剖限位 65°，靠前臂旋前 + 换手指朝向补足）
      const chest = figClean.bones.spine_03.getWorldPosition(new THREE.Vector3());
      const touchPt = chest.clone().add(new THREE.Vector3(-0.12, 0.0, 0.38));
      const tr = ctx.contact.placeLimbOn(figClean, 'hand_r', touchPt, new THREE.Vector3(0, 0, -1), '测试面');
      const pf = ctx.contact._palmFrame(figClean, 'r');
      const palmErr = pf.palmCenter.distanceTo(touchPt);
      const palmFacing = pf.palm.dot(new THREE.Vector3(0, 0, 1));
      if (!tr.ok || tr.partial || palmErr > 0.02 || palmFacing < 0.8) {
        throw new Error(`Palm touch failed: ${tr.message} err=${palmErr.toFixed(3)} facing=${palmFacing.toFixed(2)}`);
      }
      v105.palmTouchErrMm = +(palmErr * 1000).toFixed(1);
      ctx.mannequinMgr.resetFigurePose(figClean);

      // 5. 工程存储：建临时工程 → 读回快照与视图 → 删除（不打开、不影响当前场景）
      const meta = await ctx.projectSession.importFile(
        { format: 'posestudio-project', version: 1, name: '__selftest__', snapshot: ctx.captureSnapshot(), view: ctx.captureView() },
        '__selftest__'
      );
      const back = await ctx.projectSession.store.getData(meta.id);
      const listed = (await ctx.projectSession.store.list()).some((m) => m.id === meta.id);
      await ctx.projectSession.store.delete(meta.id, { purge: true });
      const gone = !(await ctx.projectSession.store.getMeta(meta.id));
      if (!back || !back.snapshot?.mannequins?.figures?.length || !back.view?.camera || !listed || !gone) {
        throw new Error('Project store round-trip failed');
      }
      v105.projectStore = ctx.projectSession.store.kind;
    }

    // ---- v10.7 照片识别姿势：渲染已知姿势 → MediaPipe 识别 → 套回人偶，比较骨段方向 ----
    const v107 = {};
    {
      const pp = await import('./photo_pose.js');
      const THREEp = THREE;
      const fig = figClean;
      const SEG = [['upperarm_l', 'lowerarm_l'], ['lowerarm_l', 'hand_l'], ['upperarm_r', 'lowerarm_r'], ['lowerarm_r', 'hand_r'],
        ['thigh_l', 'calf_l'], ['calf_l', 'foot_l'], ['thigh_r', 'calf_r'], ['calf_r', 'foot_r'], ['pelvis', 'spine_03'], ['spine_03', 'head']];
      const wpos = (n) => fig.bones[n].getWorldPosition(new THREEp.Vector3());
      const dirs = () => SEG.map(([a, c]) => wpos(c).sub(wpos(a)).normalize());
      const cam = ctx.studioScene.camera;
      const ctl = ctx.studioScene.controls;
      const camPos = cam.position.clone();
      const camTgt = ctl.target.clone();
      cam.position.set(0, 1.05, 3.35);
      ctl.target.set(0, 0.92, 0);
      ctl.update();
      ctx.mannequinMgr.resetFigurePose(fig);
      const yaw0 = fig.rootGroup.rotation.y;
      fig.rootGroup.rotation.y = THREEp.MathUtils.degToRad(35);
      applyPosePreset(ctx.mannequinMgr, fig, 'walk_stride', ctx.joints);
      ctx.mannequinMgr.snapFeetToGround(fig);
      fig.rootGroup.updateMatrixWorld(true);
      const before = dirs();
      ctx.joints.clearSelection();
      ctx.studioScene.render();
      const src = ctx.studioScene.renderer.domElement;
      const shot = document.createElement('canvas');
      shot.width = src.width;
      shot.height = src.height;
      shot.getContext('2d').drawImage(src, 0, 0);
      const detector = new pp.PhotoPoseDetector();
      const det = await detector.detectRefined(shot);
      if (!det) throw new Error('Photo pose: no person detected in a rendered figure');
      ctx.mannequinMgr.resetFigurePose(fig);
      fig.rootGroup.rotation.y = 1.2;
      const rep = pp.applyDetectionToFigure(fig, det, {
        mannequinMgr: ctx.mannequinMgr, joints: ctx.joints, camera: cam, controlsTarget: ctl.target, faceCamera: true,
      });
      const after = dirs();
      const errs = before.map((v, i) => THREEp.MathUtils.radToDeg(v.angleTo(after[i])));
      const meanErr = errs.reduce((a, v) => a + v, 0) / errs.length;
      if (rep.skipped.length || meanErr > 30) {
        throw new Error(`Photo pose round-trip too far off: mean ${meanErr.toFixed(1)} deg, skipped ${rep.skipped.join(',')}`);
      }
      // 俯仰角 0 → 25°：骨盆应整体后仰约 25°（坐标系换算方向正确）
      const pelvisUp = () => wpos('spine_03').sub(wpos('pelvis')).normalize();
      const up0 = pelvisUp();
      pp.applyDetectionToFigure(fig, det, {
        mannequinMgr: ctx.mannequinMgr, joints: ctx.joints, camera: cam, controlsTarget: ctl.target, faceCamera: false, cameraPitchDeg: 25,
      });
      const tiltDeg = THREEp.MathUtils.radToDeg(pelvisUp().angleTo(up0));
      if (tiltDeg < 15 || tiltDeg > 35) throw new Error(`Photo pose camera pitch: torso tilt ${tiltDeg.toFixed(1)} deg (expected ~25)`);
      v107.photoPoseMeanDeg = +meanErr.toFixed(1);
      v107.photoPoseMs = Math.round(det.ms);
      v107.photoPosePitchTiltDeg = +tiltDeg.toFixed(1);
      ctx.mannequinMgr.resetFigurePose(fig);
      fig.rootGroup.rotation.y = yaw0;
      cam.position.copy(camPos);
      ctl.target.copy(camTgt);
      ctl.update();
    }

    // v10.8 bone lengths: exact segment ratios, identity skin at rest, soles on the floor, stress pose no
    // worse than stock, snapshot round trip, and an exact return to the loaded mesh
    const v108 = {};
    {
      const M = ctx.mannequinMgr;
      const fig = figClean;
      const P = fig.skinnedMesh.geometry.attributes.position;
      const pos0 = Float32Array.from(P.array);
      const wpos = (n) => fig.bones[n].getWorldPosition(new THREE.Vector3());
      const segLen = (a, b) => wpos(b).distanceTo(wpos(a));
      M.resetFigurePose(fig);
      fig.rootGroup.updateMatrixWorld(true);
      const before = { thigh: segLen('thigh_l', 'calf_l'), fore: segLen('lowerarm_r', 'hand_r'), neck: segLen('neck_01', 'head') };
      const t0 = performance.now();
      M.setFigureProportions(fig, { legs: 1.2, arms: 1.15, torso: 1.2, neck: 1.5, shoulders: 1.2 });
      v108.proportionMs = Math.round(performance.now() - t0);
      M.resetFigurePose(fig);
      fig.rootGroup.updateMatrixWorld(true);
      const ratios = [segLen('thigh_l', 'calf_l') / before.thigh / 1.2, segLen('lowerarm_r', 'hand_r') / before.fore / 1.15, segLen('neck_01', 'head') / before.neck / 1.5];
      if (ratios.some((r) => Math.abs(r - 1) > 0.002)) throw new Error(`Proportions: segment ratios off ${ratios.map((r) => r.toFixed(4))}`);
      const restStretch = M.measureMaxEdgeStretch(fig);
      if (restStretch.maxStretchMeters > 1e-4) throw new Error(`Proportions: rest skin not identity (${restStretch.maxStretchMeters} m)`);
      let minY = Infinity;
      const tv = new THREE.Vector3();
      for (let i = 0; i < P.count; i += 9) {
        fig.skinnedMesh.getVertexPosition(i, tv);
        tv.applyMatrix4(fig.skinnedMesh.matrixWorld);
        minY = Math.min(minY, tv.y);
      }
      if (Math.abs(minY) > 0.01) throw new Error(`Proportions: soles left the floor (${minY.toFixed(3)} m)`);
      applyStressTestPose(M, fig, ctx.joints);
      v108.proportionStressStretchCm = Number((M.measureMaxEdgeStretch(fig).maxStretchMeters * 100).toFixed(2));
      if (v108.proportionStressStretchCm > stretchClamped.maxStretchMeters * 100 * 1.25 + 0.5) {
        throw new Error(`Proportions: stress pose stretch ${v108.proportionStressStretchCm} cm vs ${(stretchClamped.maxStretchMeters * 100).toFixed(2)} cm stock`);
      }
      const snap = M.exportAllSnapshot();
      M.setFigureProportions(fig, {});
      M.applyAllSnapshot(snap);
      if (Math.abs(fig.proportions.legs - 1.2) > 1e-6) throw new Error('Proportions: snapshot round trip lost the leg length');
      M.setFigureProportions(fig, {});
      let maxDiff = 0;
      for (let i = 0; i < P.array.length; i++) maxDiff = Math.max(maxDiff, Math.abs(P.array[i] - pos0[i]));
      if (maxDiff > 0) throw new Error(`Proportions: reset left the mesh ${maxDiff} m off`);
      M.resetFigurePose(fig);
      M.snapFeetToGround(fig);
    }

    // v10.9 contact locks: A's palm on B's shoulder stays put (within a few mm, palm flat on the skin) while B
    // turns, B's arm / shoulder is dragged, B moves, gets a preset and new proportions, and A's own spine is dragged;
    // survives snapshot + undo / redo; two figures holding each other converge; sliding re-anchors; a hidden target
    // pauses the lock, a deleted one removes it; the same arm cannot be a target.
    const v109 = {};
    {
      const M = ctx.mannequinMgr;
      const C = ctx.contact;
      const J = ctx.joints;
      const A = figClean;
      if (M.figures.length >= 4) M.removeFigure(M.figures.find((f) => f !== A).id);
      const B = await M.addFigure('studio_male');
      M.setActiveFigure(A.id);
      for (const f of [A, B]) {
        f.contacts = [];
        M.resetFigurePose(f);
      }
      A.rootGroup.position.set(0, 0, 0);
      A.rootGroup.rotation.y = 0;
      B.rootGroup.position.set(0.15, 0, 0.5);
      B.rootGroup.rotation.y = Math.PI;
      M.snapFeetToGround(A);
      M.snapFeetToGround(B);
      // the top of a figure's shoulder, hit from above (same result object as clicking it in the viewport)
      const shoulderHit = (fig, s) => {
        fig.rootGroup.updateMatrixWorld(true);
        const top = fig.bones[`clavicle_${s}`].getWorldPosition(new THREE.Vector3()).lerp(fig.bones[`upperarm_${s}`].getWorldPosition(new THREE.Vector3()), 0.6);
        top.y += 0.4;
        const ray = new THREE.Ray(top, new THREE.Vector3(0, -1, 0));
        C.raycaster.ray.copy(ray);
        C.raycaster.far = 2;
        const h = C.raycaster.intersectObject(fig.skinnedMesh, false)[0];
        if (!h) throw new Error(`Contact lock: no shoulder under the ray on ${fig.id}`);
        return C._hitInfo(h, ray, 'test', { kind: 'figure', fig });
      };
      const r = C.touchAndLock(A, 'hand_r', shoulderHit(B, 'l'));
      if (!r.ok || !r.locked) throw new Error(`Contact lock: touchAndLock failed: ${r.message}`);
      const c = C.getContact(A, 'hand_r');
      let worstPos = 0;
      let worstTilt = 0;
      let msSum = 0;
      let msN = 0;
      const check = (name, fig = A, cc = c) => {
        fig.rootGroup.updateMatrixWorld(true);
        const t = performance.now();
        C.enforceLocks();
        msSum += performance.now() - t;
        msN++;
        const e = C.contactError(fig, cc);
        if (!e || e.posMm > 5 || e.tiltDeg > 10) {
          throw new Error(`Contact lock after ${name}: ${e ? `${e.posMm.toFixed(1)} mm, palm tilt ${e.tiltDeg.toFixed(1)} deg` : 'target lost'}`);
        }
        worstPos = Math.max(worstPos, e.posMm);
        worstTilt = Math.max(worstTilt, e.tiltDeg);
        return e;
      };
      check('lock');
      // 1. turn B (as a drag: 8 frames, 23 deg in all)
      for (let i = 0; i < 8; i++) {
        B.rootGroup.rotation.y += 0.05;
        check('turning B');
      }
      // 2. drag B's left hand (the touched shoulder rises / rotates with it), then B's shoulder handle
      J.beginHandleDrag(B, 'hand_l');
      const hB = J.handleWorldPosition(B, 'hand_l');
      for (let i = 1; i <= 6; i++) {
        J.dragHandleTo(B, 'hand_l', hB.clone().add(new THREE.Vector3(0.03 * i, 0.05 * i, 0.02 * i)));
        check("dragging B's arm");
      }
      J._drag = null;
      J.beginHandleDrag(B, 'upperarm_l');
      const sB = J.handleWorldPosition(B, 'upperarm_l');
      for (let i = 1; i <= 4; i++) {
        J.dragHandleTo(B, 'upperarm_l', sB.clone().add(new THREE.Vector3(0, 0.008 * i, -0.005 * i)));
        check("dragging B's shoulder");
      }
      J._drag = null;
      // 3. move B 8 cm sideways
      for (let i = 0; i < 4; i++) {
        B.rootGroup.position.x += 0.02;
        check('moving B');
      }
      // 4. preset and proportions on B
      applyPosePreset(M, B, 'hero_hips', J);
      check('preset on B');
      M.setFigureProportions(B, { shoulders: 1.15, torso: 1.1 });
      check('proportions on B');
      // 5. drag A's own chest
      J.beginHandleDrag(A, 'spine_03');
      const hs = J.handleWorldPosition(A, 'spine_03');
      for (let i = 1; i <= 4; i++) {
        J.dragHandleTo(A, 'spine_03', hs.clone().add(new THREE.Vector3(0.01 * i, -0.005 * i, 0.012 * i)));
        check("dragging A's chest");
      }
      J._drag = null;
      v109.lockMaxErrMm = +worstPos.toFixed(2);
      v109.lockMaxTiltDeg = +worstTilt.toFixed(1);
      v109.lockEnforceMs = +(msSum / msN).toFixed(2);
      // the same arm cannot be the target
      const fa = A.bones.lowerarm_r.getWorldPosition(new THREE.Vector3()).lerp(A.bones.hand_r.getWorldPosition(new THREE.Vector3()), 0.4);
      const fRay = new THREE.Ray(fa.clone().add(new THREE.Vector3(0, 0, 0.4)), new THREE.Vector3(0, 0, -1));
      C.raycaster.ray.copy(fRay);
      const fh = C.raycaster.intersectObject(A.skinnedMesh, false)[0];
      if (fh && C._lockAllowed(A, 'hand_r', C._hitInfo(fh, fRay, 'self', { kind: 'figure', fig: A })).ok) {
        throw new Error('Contact lock: the hand was allowed to lock onto its own forearm');
      }
      // 6. snapshot + undo / redo
      const snapLocked = ctx.captureSnapshot();
      const poseA = snapLocked.mannequins.figures.find((f) => f.id === A.id).pose;
      if (!poseA.contacts || poseA.contacts.length !== 1 || !poseA.contacts[0].target?.meshKey || '_last' in poseA.contacts[0]) {
        throw new Error(`Contact lock: snapshot contacts wrong: ${JSON.stringify(poseA.contacts)}`);
      }
      ctx.history.push(snapLocked);
      B.rootGroup.rotation.y -= 0.15;
      ctx.history.push(ctx.captureSnapshot());
      C.unlockAll();
      ctx.history.push(ctx.captureSnapshot());
      await ctx.applySnapshot(ctx.history.undo());
      const cu = C.getContact(A, 'hand_r');
      if (!cu) throw new Error('Contact lock: undo did not bring the contact back');
      check('undo', A, cu);
      await ctx.applySnapshot(ctx.history.redo());
      if (A.contacts.length) throw new Error('Contact lock: redo did not remove the contact again');
      await ctx.applySnapshot(ctx.history.undo());
      const c2 = C.getContact(A, 'hand_r');
      check('undo again', A, c2);
      // 7. two figures holding each other (cycle): B's right hand on A's left shoulder, then A turns a bit
      const rb = C.touchAndLock(B, 'hand_r', shoulderHit(A, 'l'));
      if (!rb.ok || !rb.locked) throw new Error(`Contact lock: second lock failed: ${rb.message}`);
      const cb = C.getContact(B, 'hand_r');
      A.rootGroup.rotation.y += 0.12;
      const tc = performance.now();
      for (let i = 0; i < 3; i++) C.enforceLocks();
      v109.lockCycleMs = +((performance.now() - tc) / 3).toFixed(1);
      const ea = C.contactError(A, c2);
      const eb = C.contactError(B, cb);
      v109.lockCycleErrMm = +Math.max(ea.posMm, eb.posMm).toFixed(2);
      if (v109.lockCycleErrMm > 5) throw new Error(`Contact lock: mutual holds did not converge (${ea.posMm.toFixed(1)} / ${eb.posMm.toFixed(1)} mm)`);
      C.unlockContact(B, 'hand_r', { silent: true });
      // 8. slide along B's shoulder toward the neck: re-anchored, still on the skin
      const triBefore = c2.target.tri.join();
      const neck = B.bones.neck_01.getWorldPosition(new THREE.Vector3());
      const F0 = C._anchorFrame(c2.target);
      const along = neck.clone().sub(F0.p);
      along.addScaledVector(F0.n, -along.dot(F0.n)).setLength(0.03);
      const g = F0.p.clone().add(along);
      C.slideContactRay(A, 'hand_r', new THREE.Ray(g.clone().addScaledVector(F0.n, 0.3), F0.n.clone().negate()));
      const cs = C.getContact(A, 'hand_r');
      if (cs.target.tri.join() === triBefore) throw new Error('Contact lock: sliding did not move the contact');
      v109.lockSlideErrMm = +check('slide', A, cs).posMm.toFixed(2);
      // 9. hidden target pauses the lock; deleted target removes it
      M.setFigureVisible(B, false);
      B.rootGroup.rotation.y += 0.3;
      C.enforceLocks();
      if (!cs._state || !cs._state.suspended) throw new Error('Contact lock: hidden target did not pause the lock');
      M.setFigureVisible(B, true);
      check('unhide', A, cs);
      M.removeFigure(B.id);
      C.enforceLocks();
      if (A.contacts.length) throw new Error('Contact lock: deleting the target figure left the contact behind');
      // 10. palm side from hand chirality: with a fist the fingers curl toward the palm on both hands of both
      //     models (studio_female's relaxed middle finger bends slightly backward, which flipped the old guess), and a
      //     female hand placed on a male shoulder lands palm-down, not with the back of the hand
      const Fm = await M.addFigure('studio_female');
      M.setActiveFigure(A.id);
      Fm.contacts = [];
      const fist = HAND_PRESETS.find((h) => h.id === 'fist');
      for (const f of [A, Fm]) {
        M.resetFigurePose(f);
        applyHandState(f, 'both', fist.fingers, fist.spread);
        f.rootGroup.updateMatrixWorld(true);
        for (const s of ['l', 'r']) {
          const pf = C._palmFrame(f, s);
          const name = (re) => Object.keys(f.bones).find((n) => re.test(n) && n.endsWith(`_${s}`));
          const curl = f.bones[name(/^middle_03/)].getWorldPosition(new THREE.Vector3()).sub(f.bones[name(/^middle_01/)].getWorldPosition(new THREE.Vector3())).dot(pf.palm);
          if (curl < 0.02) throw new Error(`Palm side wrong on ${f.modelKey} hand_${s}: fist curls ${(curl * 100).toFixed(1)} cm toward the computed palm`);
        }
        M.resetFigurePose(f);
      }
      A.rootGroup.position.set(0, 0, 0);
      A.rootGroup.rotation.y = 0;
      Fm.rootGroup.position.set(-0.15, 0, 0.5);
      Fm.rootGroup.rotation.y = Math.PI;
      M.snapFeetToGround(A);
      M.snapFeetToGround(Fm);
      const shA = shoulderHit(A, 'l');
      const rf = C.touchAndLock(Fm, 'hand_r', shA);
      const pfF = C._palmFrame(Fm, 'r');
      v109.femalePalmFacing = +(-pfF.palm.dot(shA.normal)).toFixed(2);
      const ef = C.contactError(Fm, C.getContact(Fm, 'hand_r'));
      if (!rf.ok || !rf.locked || v109.femalePalmFacing < 0.8 || ef.posMm > 5) {
        throw new Error(`Female palm on male shoulder: ${rf.message} facing=${v109.femalePalmFacing} err=${ef.posMm.toFixed(1)} mm`);
      }
      // 11. v10.10 three hand touch modes on the same shoulder (female hand on male shoulder): the contact point lies on
      //     the hand's skin (gap 1.5 mm), heel lifts the fingers off the surface, palm lies flat, tips point the fingers
      //     into it at an angle with the point carried by the middle fingertip bone; each stays locked when the target turns
      let worstMode = 0;
      const lean = {};
      for (const mode of ['heel', 'palm', 'tips']) {
        M.resetFigurePose(Fm); // also zeroes root y / z
        Fm.contacts = [];
        Fm.rootGroup.position.set(-0.15, 0, 0.5);
        A.rootGroup.rotation.y = 0;
        M.snapFeetToGround(Fm);
        const hm = shoulderHit(A, 'l');
        const rm = C.touchAndLock(Fm, 'hand_r', hm, mode);
        const cm = C.getContact(Fm, 'hand_r');
        if (!rm.ok || rm.partial || !rm.locked || cm?.mode !== mode) throw new Error(`Touch mode ${mode}: ${rm.message}`);
        if (mode === 'tips' && cm.ptBone !== 'middle_03_r') throw new Error(`Touch mode tips: point carried by ${cm.ptBone}`);
        lean[mode] = C._palmFrame(Fm, 'r').fingers.dot(hm.normal);
        let em = C.contactError(Fm, cm).posMm;
        A.rootGroup.rotation.y = 0.15;
        C.enforceLocks({ force: true });
        em = Math.max(em, C.contactError(Fm, cm).posMm);
        worstMode = Math.max(worstMode, em);
        if (em > 3) throw new Error(`Touch mode ${mode}: contact error ${em.toFixed(1)} mm`);
      }
      A.rootGroup.rotation.y = 0;
      if (!(lean.heel > 0.15 && Math.abs(lean.palm) < 0.35 && lean.tips < -0.25)) {
        throw new Error(`Touch modes wrong hand angle: ${JSON.stringify(lean)}`);
      }
      v109.touchModeMaxErrMm = +worstMode.toFixed(2);
      v109.touchHeelFingersUp = +lean.heel.toFixed(2);
      v109.touchPalmFingersN = +lean.palm.toFixed(2);
      v109.touchTipsFingersDown = +(-lean.tips).toFixed(2);
      // switching mode on a locked hand keeps the same target point
      const tBefore = JSON.stringify(C.getContact(Fm, 'hand_r').target.tri);
      const rs = C.changeTouchMode(Fm, 'hand_r', 'palm');
      const cSw = C.getContact(Fm, 'hand_r');
      if (!rs?.ok || cSw.mode !== 'palm' || JSON.stringify(cSw.target.tri) !== tBefore || cSw.ptBone || C.contactError(Fm, cSw).posMm > 3) {
        throw new Error(`Touch mode switch failed: ${rs?.message}`);
      }
      M.removeFigure(Fm.id);
      A.contacts = [];
      M.setActiveFigure(A.id);
      A.rootGroup.position.set(0, 0, 0);
      A.rootGroup.rotation.y = 0;
    }

    // ---- v10.10 锁骨节律记录丢失后不再叠加；右侧面板可移动 / 缩放 / 半透明；打光预设已移除 ----
    const v1010 = {};
    {
      const J = ctx.joints;
      const M = ctx.mannequinMgr;
      const f = figClean;
      M.setActiveFigure(f.id);
      M.resetFigurePose(f);
      f.rootGroup.position.set(0, 0, 0);
      f.rootGroup.rotation.y = 0;
      f.rootGroup.updateMatrixWorld(true);
      // arm forward at chest height, then 4 x (snapshot round trip = undo / redo / project load, then a small wrist drag)
      J.beginHandleDrag(f, 'hand_r');
      const hs = J.handleWorldPosition(f, 'hand_r');
      const P0 = f.bones.spine_03.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(-0.2, 0, 0.35));
      for (let k = 1; k <= 10; k++) J.dragHandleTo(f, 'hand_r', hs.clone().lerp(P0, k / 10));
      J._drag = null;
      f.rootGroup.updateMatrixWorld(true);
      const clav0 = f.bones.clavicle_r.quaternion.clone();
      const elbow0 = f.bones.lowerarm_r.getWorldPosition(new THREE.Vector3());
      for (let i = 0; i < 4; i++) {
        M.applyFigurePose(f, M.exportFigurePose(f));
        M.updateTwistBones(f);
        f.rootGroup.updateMatrixWorld(true);
        J.beginHandleDrag(f, 'hand_r');
        const h0 = J.handleWorldPosition(f, 'hand_r');
        for (const k of [1, 2, 3, 4, 3, 2, 1, 0]) J.dragHandleTo(f, 'hand_r', h0.clone().add(new THREE.Vector3(0.004 * k, 0, 0)));
        J._drag = null;
        f.rootGroup.updateMatrixWorld(true);
      }
      const clavDrift = THREE.MathUtils.radToDeg(f.bones.clavicle_r.quaternion.angleTo(clav0));
      const elbowDrift = f.bones.lowerarm_r.getWorldPosition(new THREE.Vector3()).distanceTo(elbow0);
      if (clavDrift > 1 || elbowDrift > 0.005) {
        throw new Error(`Clavicle rhythm stacks after a pose round trip: clavicle ${clavDrift.toFixed(1)} deg, elbow ${(elbowDrift * 100).toFixed(1)} cm`);
      }
      v1010.clavRhythmDriftDeg = +clavDrift.toFixed(2);
      M.resetFigurePose(f);

      // side panel: drag the header, drag the corner grip, double-click resets; translucent background; no light presets
      const ui = ctx.ui;
      const d = document.getElementById('studio-drawer');
      const keyR = 'posestudio.drawerRect';
      const keyA = 'posestudio.drawerAlpha';
      const savedR = localStorage.getItem(keyR);
      const savedA = localStorage.getItem(keyA);
      ui.openPanel('lighting');
      d.getAnimations().forEach((a) => a.finish()); // pop-in scales the panel for 0.14 s
      const header = d.querySelector('.drawer-header');
      const grip = d.querySelector('.frame-resize');
      const ptr = (el, type, x, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, button: 0, pointerId: 77, clientX: x, clientY: y }));
      // shrink first with the corner grip (room to move in any window size), then drag the header
      const b0 = d.getBoundingClientRect();
      ptr(grip, 'pointerdown', b0.left + 4, b0.bottom - 4);
      ptr(grip, 'pointermove', b0.left + 104, b0.bottom - 104);
      ptr(grip, 'pointerup', b0.left + 104, b0.bottom - 104);
      const b1 = d.getBoundingClientRect();
      const resized = Math.abs(b1.width - b0.width + 100) < 2 && Math.abs(b1.height - b0.height + 100) < 2 && Math.abs(b1.right - b0.right) < 2;
      const hx = b1.left + 30;
      const hy = b1.top + 12;
      ptr(header, 'pointerdown', hx, hy);
      ptr(header, 'pointermove', hx - 60, hy - 40);
      ptr(header, 'pointerup', hx - 60, hy - 40);
      const b2 = d.getBoundingClientRect();
      const moved = Math.abs(b2.left - b1.left + 60) < 2 && Math.abs(b2.top - b1.top + 40) < 2 && Math.abs(b2.width - b1.width) < 2;
      const stored = !!localStorage.getItem(keyR);
      header.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const b3 = d.getBoundingClientRect();
      const reset = !d.classList.contains('custom-rect') && Math.abs(b3.left - b0.left) < 2 && Math.abs(b3.width - b0.width) < 2;
      document.getElementById('btn-drawer-opacity').click();
      const alpha = parseFloat(getComputedStyle(d).getPropertyValue('--drawer-alpha'));
      const bgAlpha = parseFloat((getComputedStyle(d).backgroundColor.match(/[\d.]+(?=\))/) || ['1'])[0]);
      const noLightPresets = !document.getElementById('light-preset-grid');
      if (savedR === null) localStorage.removeItem(keyR);
      else localStorage.setItem(keyR, savedR);
      if (savedA === null) localStorage.removeItem(keyA);
      else localStorage.setItem(keyA, savedA);
      ui.closePanel();
      if (!moved || !resized || !stored || !reset || !(bgAlpha < 0.9) || !(alpha > 0 && alpha < 1) || !noLightPresets) {
        throw new Error(`Side panel frame: ${JSON.stringify({ moved, resized, stored, reset, alpha, bgAlpha, noLightPresets })}`);
      }
      v1010.drawerBgAlpha = +bgAlpha.toFixed(2);
    }

    // ---- v10.11：拖动性能（IK 只刷新改动的骨骼段、接触求解就近搜索、阴影限频）+ 关节菜单可移动 + 灯光箭头可移动
    const v1011 = {};
    {
      const J = ctx.joints;
      const M = ctx.mannequinMgr;
      const C = ctx.contact;
      const f = figClean;
      M.setActiveFigure(f.id);
      // 1. 只刷新改动段的 IK / CCD 与每步整个人偶刷新的结果逐位一致
      const script = () => {
        M.resetFigurePose(f);
        f.rootGroup.updateMatrixWorld(true);
        for (const [bone, off] of [['spine_03', [0.12, -0.06, 0.08]], ['hand_r', [-0.25, 0.3, 0.3]], ['hand_l', [0.2, 0.45, 0.1]]]) {
          J.beginHandleDrag(f, bone);
          const h0 = J.effectorWorldPosition(f, bone).clone();
          for (let k = 1; k <= 8; k++) J.dragHandleTo(f, bone, h0.clone().add(new THREE.Vector3(...off).multiplyScalar(k / 8)));
          J._drag = null;
        }
        return Object.values(f.bones).map((b) => b.quaternion.clone());
      };
      let t0 = performance.now();
      const qScoped = script();
      const scopedMs = performance.now() - t0;
      const refresh = J._refreshFrom;
      J._refreshFrom = (fig) => fig.rootGroup.updateMatrixWorld(true);
      t0 = performance.now();
      const qFull = script();
      const fullMs = performance.now() - t0;
      J._refreshFrom = refresh;
      const ikDiff = Math.max(...qScoped.map((q, i) => q.angleTo(qFull[i])));
      if (!(ikDiff < 1e-6)) throw new Error(`Scoped matrix refresh changed the IK result: ${ikDiff}`);
      v1011.ikScopedVsFullMs = `${scopedMs.toFixed(0)}/${fullMs.toFixed(0)}`;

      // 2. 接触求解：目标只挪了 5 mm 时就近搜索（尝试次数少），结果和全范围搜索一样好
      M.resetFigurePose(f);
      J.beginHandleDrag(f, 'hand_r');
      const hs = J.handleWorldPosition(f, 'hand_r');
      const P0 = f.bones.spine_03.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(-0.2, 0, 0.35));
      for (let k = 1; k <= 10; k++) J.dragHandleTo(f, 'hand_r', hs.clone().lerp(P0, k / 10));
      J._drag = null;
      f.rootGroup.updateMatrixWorld(true);
      const hand = f.bones.hand_r;
      const Pc = hand.localToWorld(new THREE.Vector3(0, 0.08, 0));
      // 手腕屈到超过限位（腕自己转不到）：只能靠肘向 / 手指朝向搜索去凑
      const Qh = hand.getWorldQuaternion(new THREE.Quaternion());
      const axis = new THREE.Vector3(1, 0, 0).applyQuaternion(Qh);
      const Qd = new THREE.Quaternion().setFromAxisAngle(axis, 1.7).multiply(Qh);
      const cc = { bone: 'hand_r', limbPt: [0, 0.08, 0], relQ: Qd.toArray(), gap: 0, target: { kind: 'fixed', p: Pc.toArray(), n: [0, 1, 0] } };
      let attempts = 0;
      const ik = C._ikAttempt;
      C._ikAttempt = function (...a) {
        attempts++;
        return ik.apply(this, a);
      };
      try {
        C._solveContact(f, cc);
        const firstAttempts = attempts;
        cc.target.p = Pc.clone().add(new THREE.Vector3(0.005, 0, 0)).toArray();
        const start = Object.values(f.bones).map((b) => b.quaternion.clone());
        const rhythm = C._saveRhythm(f);
        const restore = () => {
          Object.values(f.bones).forEach((b, i) => b.quaternion.copy(start[i]));
          f._clavRhythm = C._saveRhythm({ _clavRhythm: rhythm });
          f.rootGroup.updateMatrixWorld(true);
        };
        attempts = 0;
        cc._last = null;
        C._solveContact(f, cc);
        const localAttempts = attempts;
        const local = C.contactError(f, cc);
        restore();
        attempts = 0;
        cc._last = cc._wide = null;
        C._solveContact(f, cc);
        const wideAttempts = attempts;
        const wide = C.contactError(f, cc);
        if (!(firstAttempts >= 9) || !(localAttempts < wideAttempts) || local.posMm > wide.posMm + 1 || local.tiltDeg > wide.tiltDeg + 2) {
          throw new Error(`Contact local search: ${JSON.stringify({ firstAttempts, localAttempts, wideAttempts, local, wide })}`);
        }
        v1011.contactAttemptsLocalWide = `${localAttempts}/${wideAttempts}`;
        v1011.contactLocalExtraErrMm = +(local.posMm - wide.posMm).toFixed(2);
      } finally {
        C._ikAttempt = ik;
      }
      M.resetFigurePose(f);

      // 3. 底部关节菜单：拖标题行移动、拖右下角调大小、双击复位、底色半透明（不模糊背后）
      const ui = ctx.ui;
      const bar = document.getElementById('joint-bar');
      const keyR = 'posestudio.jointBarRect';
      const keyA = 'posestudio.jointBarAlpha';
      const savedR = localStorage.getItem(keyR);
      const savedA = localStorage.getItem(keyA);
      J.selectJoint('hand_r');
      ui.syncJointBar?.();
      const ptr = (el, type, x, y, extra = {}) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, pointerId: 78, clientX: x, clientY: y, ...extra }));
      const head = bar.querySelector('.joint-bar-header');
      const grip = bar.querySelector('.frame-resize');
      const b0 = bar.getBoundingClientRect();
      const tx = b0.left + 20;
      const ty = b0.top + 10;
      ptr(head, 'pointerdown', tx, ty);
      ptr(head, 'pointermove', tx + 40, ty - 60);
      ptr(head, 'pointerup', tx + 40, ty - 60);
      const b1 = bar.getBoundingClientRect();
      const barMoved = Math.abs(b1.left - b0.left - 40) < 2 && Math.abs(b1.top - b0.top + 60) < 2;
      ptr(grip, 'pointerdown', b1.right - 4, b1.bottom - 4);
      ptr(grip, 'pointermove', b1.right - 84, b1.bottom - 34);
      ptr(grip, 'pointerup', b1.right - 84, b1.bottom - 34);
      const b2 = bar.getBoundingClientRect();
      const barResized = Math.abs(b2.width - b1.width + 80) < 2 && Math.abs(b2.left - b1.left) < 2 && Math.abs(b2.height - (b1.height - 30)) < 2;
      const barStored = !!localStorage.getItem(keyR);
      head.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      const b3 = bar.getBoundingClientRect();
      const barReset = !bar.classList.contains('custom-rect') && Math.abs(b3.left - b0.left) < 2 && Math.abs(b3.width - b0.width) < 2;
      document.getElementById('btn-bar-opacity').click();
      const cs = getComputedStyle(bar);
      const barBgAlpha = parseFloat((cs.backgroundColor.match(/[\d.]+(?=\))/) || ['1'])[0]);
      const noBlur = !cs.backdropFilter || cs.backdropFilter === 'none';
      if (savedR === null) localStorage.removeItem(keyR);
      else localStorage.setItem(keyR, savedR);
      if (savedA === null) localStorage.removeItem(keyA);
      else localStorage.setItem(keyA, savedA);
      J.clearSelection();
      if (!barMoved || !barResized || !barStored || !barReset || !(barBgAlpha < 0.9) || !noBlur) {
        throw new Error(`Joint bar frame: ${JSON.stringify({ barMoved, barResized, barStored, barReset, barBgAlpha, noBlur })}`);
      }
      v1011.jointBarBgAlpha = +barBgAlpha.toFixed(2);

      // 4. 金色箭头：拖尾部小球只挪箭头、光的方向不变；拖箭头本身仍然改方向；复位回到默认位置
      const L = ctx.lighting;
      const S = ctx.studioScene;
      const keyG = 'posestudio.lightGizmoPos';
      const savedG = localStorage.getItem(keyG);
      const lightBefore = { azimuth: L.state.azimuth, elevation: L.state.elevation };
      L.setGizmoPosition(null, false);
      S.update();
      S.camera.updateMatrixWorld(true);
      L.gizmoGroup.updateMatrixWorld(true);
      const canvas = S.canvas;
      const rect = canvas.getBoundingClientRect();
      const toScreen = (p) => {
        const v = p.clone().project(S.camera);
        return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height };
      };
      const gz0 = L.gizmoGroup.position.clone();
      const knob = toScreen(L.moveKnob.getWorldPosition(new THREE.Vector3()));
      const keyPos0 = L.keyLight.position.clone();
      ptr(canvas, 'pointerdown', knob.x, knob.y);
      ptr(canvas, 'pointermove', knob.x + 50, knob.y + 30);
      ptr(canvas, 'pointerup', knob.x + 50, knob.y + 30);
      const gz1 = L.gizmoGroup.position.clone();
      const arrowMoved = gz1.distanceTo(gz0) > 0.05;
      const lightKept = L.keyLight.position.distanceTo(keyPos0) < 1e-6 && L.state.azimuth === lightBefore.azimuth;
      const gzStored = !!localStorage.getItem(keyG);
      // 箭头杆中部（不是尾部小球）：拖动 = 改方向，箭头留在挪到的位置
      L.gizmoGroup.updateMatrixWorld(true);
      const mid = toScreen(L.gizmoGroup.localToWorld(new THREE.Vector3(0, 0, -0.08)));
      ptr(canvas, 'pointerdown', mid.x, mid.y);
      ptr(canvas, 'pointermove', mid.x + 40, mid.y);
      ptr(canvas, 'pointerup', mid.x + 40, mid.y);
      const rotated = L.state.azimuth !== lightBefore.azimuth;
      const stayed = L.gizmoGroup.position.distanceTo(gz1) < 1e-6;
      L.setGizmoPosition(null);
      const resetOK = !L.gizmoPos && !localStorage.getItem(keyG);
      L.setState(lightBefore, false);
      const backHome = L.gizmoGroup.position.distanceTo(gz0) < 1e-6;
      if (savedG === null) localStorage.removeItem(keyG);
      else localStorage.setItem(keyG, savedG);
      L.gizmoPos = undefined;
      L.setState({}, false);
      if (!arrowMoved || !lightKept || !gzStored || !rotated || !stayed || !resetOK || !backHome) {
        throw new Error(`Light arrow move: ${JSON.stringify({ arrowMoved, lightKept, gzStored, rotated, stayed, resetOK, backHome })}`);
      }
      v1011.lightArrowMovedCm = +(gz1.distanceTo(gz0) * 100).toFixed(1);

      // 5. 拖动中被限频跳过的阴影：高质量帧（停下来 / 导出）一定先重画
      S.shadowDirty = true;
      S.renderer.shadowMap.needsUpdate = false;
      S.render();
      if (S.shadowDirty || S.renderer.shadowMap.needsUpdate) throw new Error('Quality render skipped a pending shadow-map update');
    }

    // ---- v10.12：GitHub Pages 这类静态托管上没有 server.ps1 的 /api：工程退回浏览器 IndexedDB，存取删都能用
    const v1012 = {};
    {
      const realFetch = window.fetch;
      window.fetch = (u, o) => (String(u).includes('api/ping') ? Promise.resolve(new Response('not found', { status: 404 })) : realFetch(u, o));
      let store;
      try {
        store = await createProjectStore();
      } finally {
        window.fetch = realFetch;
      }
      const id = 'p_selftest_static_host';
      // 无头 Edge 的 --virtual-time-budget 下 IndexedDB 写事务的 oncomplete 不会触发（页面看起来空闲，虚拟时间直接走完），
      // 整个自检就停在这里。限时 8 秒：无头浏览器里超时只记为跳过，正常浏览器里超时照样算失败。
      const headless = /Headless/.test(navigator.userAgent);
      const roundTrip = async () => {
        await store.put({ id, name: 'selftest', createdAt: 0, updatedAt: 0, thumb: null, figures: 1 }, { snapshot: { selftest: 1 }, view: null });
        const back = await store.getData(id);
        const listed = (await store.list()).some((m) => m.id === id);
        await store.delete(id);
        const gone = !(await store.list()).some((m) => m.id === id);
        return { back, listed, gone };
      };
      const res = await Promise.race([roundTrip(), new Promise((resolve) => setTimeout(() => resolve(null), 8000))]);
      if (!res && headless && store.kind === 'indexeddb') {
        v1012.staticHostStore = 'indexeddb (headless: write skipped)';
      } else {
        const { back, listed, gone } = res || {};
        if (!res || store.kind === 'file' || !back || back.snapshot?.selftest !== 1 || !listed || !gone) {
          throw new Error(`Static hosting project store: ${JSON.stringify({ kind: store.kind, timedOut: !res, back: !!back, listed, gone })}`);
        }
        v1012.staticHostStore = store.kind;
      }
    }

    // ---- v10.12：矫正形变在 CPU 混合（MorphProxy）、每骨对偶四元数在 CPU 算好放进骨骼贴图；
    //      画面必须和 three.js 自带形变 + 着色器内换算逐像素一致。拖动时降分辨率，停下的高质量帧不降。
    {
      const S = ctx.studioScene;
      const M = ctx.mannequinMgr;
      const r = S.renderer;
      const gl = r.getContext();
      const fig = figClean;
      const mesh = fig.skinnedMesh;
      const dict = mesh.morphTargetDictionary;
      const infl = mesh.morphTargetInfluences;
      const savedInfl = [...infl];
      const set = { elbow_flex_l: 0.9, knee_flex_r: 0.7, overhead_l: 0.6, deltoid_r: 0.8, hip_flex_l: 0.5, spine_flex: 0.4 };
      for (const [k, v] of Object.entries(set)) if (dict[k] != null) infl[dict[k]] = v;
      v1012.morphActive = infl.filter((v) => Math.abs(v) > 1e-4).length;
      // (1) mixed deltas = sum of influence x target, every vertex of the union
      const rg = fig.morphProxy && fig.morphProxy.sync(mesh);
      if (!rg) throw new Error('MorphProxy: no render geometry for the active figure');
      const P = mesh.geometry.morphAttributes.position;
      const Nm = mesh.geometry.morphAttributes.normal;
      let mixErr = 0;
      for (const v of fig.morphProxy.union) {
        for (let c = 0; c < 3; c++) {
          let ep = 0;
          let en = 0;
          for (let t = 0; t < P.length; t++) {
            if (!infl[t]) continue;
            ep += infl[t] * P[t].array[v * 3 + c];
            if (Nm && Nm[t]) en += infl[t] * Nm[t].array[v * 3 + c];
          }
          mixErr = Math.max(mixErr, Math.abs(ep - fig.morphProxy.dPos.array[v * 3 + c]), Math.abs(en - fig.morphProxy.dNrm.array[v * 3 + c]));
        }
      }
      v1012.morphMixErr = Number(mixErr.toExponential(1));
      if (!(mixErr < 1e-5)) throw new Error(`MorphProxy mix error ${mixErr}`);
      // (2) pixels: proxy + CPU DQs vs three.js morphs + in-shader conversion (16x16 bone texture = old path)
      const figs = M.figures.filter((f) => f.skinnedMesh && f.skinnedMesh.skeleton);
      const skels = [...new Set(figs.map((f) => f.skinnedMesh.skeleton))];
      if (!skels.every((sk) => sk.boneTexture && sk.boneTexture.image.width === 32)) {
        throw new Error(`Bone DQ texture not installed: ${skels.map((sk) => sk.boneTexture && sk.boneTexture.image.width)}`);
      }
      const big = skels.map((sk) => sk.boneTexture);
      const ups = skels.map((sk) => sk.update);
      const oldPath = () => {
        M.morphProxyEnabled = false;
        skels.forEach((sk) => {
          const a = new Float32Array(16 * 16 * 4);
          a.set(sk.boneMatrices.subarray(0, a.length));
          const t = new THREE.DataTexture(a, 16, 16, THREE.RGBAFormat, THREE.FloatType);
          t.needsUpdate = true;
          sk.boneTexture = t;
          sk.update = () => {};
        });
      };
      const newPath = () => {
        M.morphProxyEnabled = true;
        skels.forEach((sk, i) => {
          if (sk.boneTexture !== big[i]) sk.boneTexture.dispose();
          sk.boneTexture = big[i];
          big[i].needsUpdate = true;
          sk.update = ups[i];
        });
      };
      const W = S.canvas.width;
      const H = S.canvas.height;
      const grab = (quality) => {
        if (quality) {
          r.shadowMap.needsUpdate = true;
          S.render();
        } else {
          S.renderFast();
        }
        const px = new Uint8Array(W * H * 4);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
        return px;
      };
      const cmp = (a, b) => {
        let mx = 0;
        let n = 0;
        for (let i = 0; i < a.length; i++) {
          const d = Math.abs(a[i] - b[i]);
          if (d > mx) mx = d;
          if (d > 2) n++;
        }
        return [mx, n];
      };
      const outlineWas = figs.map((f) => f.outline && f.outline.visible);
      figs.forEach((f) => { if (f.outline) f.outline.visible = true; });
      r.shadowMap.needsUpdate = true; // the shadow map must already hold the test pose for the fast frames
      S.renderFast();
      const ratio0 = r.getPixelRatio();
      const fastNew = grab(false);
      const qualNew = grab(true);
      oldPath();
      const fastOld = grab(false);
      const qualOld = grab(true);
      newPath();
      // (3) disposing the proxy must not free the body's own buffers (shared attributes are detached first)
      fig.morphProxy.dispose();
      fig.morphProxy = null;
      const fastAfter = grab(false);
      const [dispMax, dispBad] = cmp(fastNew, fastAfter);
      if (dispBad > 0 || !fig.morphProxy || !fig.morphProxy.renderGeo) {
        throw new Error(`MorphProxy dispose broke rendering: ${dispMax}/${dispBad}px`);
      }
      figs.forEach((f, i) => { if (f.outline) f.outline.visible = outlineWas[i]; });
      const [fastMax, fastBad] = cmp(fastNew, fastOld);
      const [qualMax, qualBad] = cmp(qualNew, qualOld);
      v1012.proxyPixelMaxDiff = Math.max(fastMax, qualMax);
      if (fastBad > 0 || qualBad > 0) {
        throw new Error(`MorphProxy / bone DQ pixels differ: fast ${fastMax}/${fastBad}px, quality ${qualMax}/${qualBad}px`);
      }
      // (4) timing (not gated: GPU noise), GPU-synchronised
      const px1 = new Uint8Array(4);
      const time = (k) => {
        S.renderFast();
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1);
        const t0 = performance.now();
        for (let i = 0; i < k; i++) {
          S.renderFast();
          gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px1);
        }
        return (performance.now() - t0) / k;
      };
      const tNew = [];
      const tOld = [];
      for (let k = 0; k < 3; k++) {
        tNew.push(time(4));
        oldPath();
        tOld.push(time(4));
        newPath();
      }
      const med = (a) => Number(a.sort((x, y) => x - y)[1].toFixed(1));
      v1012.fastFrameMs = med(tNew);
      v1012.fastFrameOldPathMs = med(tOld);
      for (let i = 0; i < infl.length; i++) infl[i] = savedInfl[i];
      // (5) interactive vs settled pixel ratio
      const cap0 = S.liveRatioCap;
      S.liveRatioCap = 1.0;
      S.renderFast();
      const prMoving = r.getPixelRatio();
      S.render();
      const prSettled = r.getPixelRatio();
      S.liveRatioCap = Infinity;
      S.renderFast();
      const prMovingUncapped = r.getPixelRatio();
      S.liveRatioCap = cap0;
      S.render();
      if (prMoving !== Math.min(1.0, prSettled) || prSettled !== S._livePixelRatio() || prMovingUncapped !== prSettled) {
        throw new Error(`Pixel ratio split: ${JSON.stringify({ prMoving, prSettled, prMovingUncapped })}`);
      }
      v1012.settledPixelRatio = prSettled;
      v1012.touchDevice = S.touchDevice;
      v1012.pixelRatioBefore = ratio0;
    }

    // ---- v10.13：iPad 触屏手势。双指缩放 / 平移（第一根手指落在关节点上、已经拖动了关节也行，那一下会撤回）、
    //      双指轻点撤销、三指轻点重做、双击关节点 = 钉住
    const v1013 = {};
    {
      const S = ctx.studioScene;
      const J = ctx.joints;
      const H = ctx.history;
      const TG = ctx.touchGestures;
      const canvas = S.canvas;
      const overlay = document.getElementById('joint-overlay');
      const wait = (ms) => new Promise((res) => setTimeout(res, ms));
      const fire = (el, type, id, x, y, primary) =>
        el.dispatchEvent(
          new PointerEvent(type, {
            pointerId: id,
            pointerType: 'touch',
            isPrimary: !!primary,
            clientX: x,
            clientY: y,
            button: 0,
            buttons: type === 'pointerup' ? 0 : 1,
            bubbles: true,
            cancelable: true,
          })
        );
      const settleView = () => {
        S.tweenState = null;
        stopOrbitInertia(S.controls);
        S.camera.position.copy(S.homeView.position);
        S.controls.target.copy(S.homeView.target);
        S.controls.update();
      };
      const camDist = () => S.camera.position.distanceTo(S.controls.target);
      const camDir = () => S.camera.position.clone().sub(S.controls.target).normalize();
      const poseKey = () => Object.values(figClean.bones).map((b) => b.quaternion.toArray().map((v) => v.toFixed(5)).join(',')).join('|');
      J.clearSelection();
      settleView();
      const rect = canvas.getBoundingClientRect();
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;

      // (A) pinch apart on the canvas: closer, same viewing direction, history untouched
      const histA = H.index;
      const d0 = camDist();
      const dir0 = camDir();
      fire(canvas, 'pointerdown', 1, cx - 60, cy, true);
      fire(canvas, 'pointerdown', 2, cx + 60, cy, false);
      for (let k = 1; k <= 10; k++) {
        fire(canvas, 'pointermove', 1, cx - 60 - k * 10, cy);
        fire(canvas, 'pointermove', 2, cx + 60 + k * 10, cy);
      }
      fire(canvas, 'pointerup', 1, cx - 160, cy);
      fire(canvas, 'pointerup', 2, cx + 160, cy);
      const d1 = camDist();
      const dirDeg = THREE.MathUtils.radToDeg(dir0.angleTo(camDir()));
      v1013.touchPinchDistRatio = Number((d1 / d0).toFixed(3));
      if (!(d1 < d0 * 0.8) || dirDeg > 0.5 || H.index !== histA || !S.controls.enabled) {
        throw new Error(`Touch pinch: ${JSON.stringify({ d0, d1, dirDeg, hist: [histA, H.index], orbit: S.controls.enabled })}`);
      }

      // (B) two-finger pan: the orbit target moves, distance stays
      const t0 = S.controls.target.clone();
      const dB = camDist();
      fire(canvas, 'pointerdown', 1, cx - 60, cy, true);
      fire(canvas, 'pointerdown', 2, cx + 60, cy, false);
      for (let k = 1; k <= 8; k++) {
        fire(canvas, 'pointermove', 1, cx - 60 + k * 10, cy);
        fire(canvas, 'pointermove', 2, cx + 60 + k * 10, cy);
      }
      fire(canvas, 'pointerup', 1, cx + 20, cy);
      fire(canvas, 'pointerup', 2, cx + 140, cy);
      const panCm = S.controls.target.distanceTo(t0) * 100;
      v1013.touchPanCm = Number(panCm.toFixed(1));
      if (!(panCm > 1) || Math.abs(camDist() / dB - 1) > 0.01) {
        throw new Error(`Touch pan: ${JSON.stringify({ panCm, distRatio: camDist() / dB })}`);
      }

      // (C) first finger on a joint handle drags the arm, then a second finger lands: the drag is taken back
      settleView();
      S.update();
      J.updateOverlay();
      const handle = overlay.querySelector('[data-bone="lowerarm_r"]') || overlay.querySelector('.joint-handle');
      const hr = handle.getBoundingClientRect();
      const hx = hr.left + hr.width / 2;
      const hy = hr.top + hr.height / 2;
      const histC = H.index;
      const poseC = poseKey();
      fire(handle, 'pointerdown', 1, hx, hy, true);
      for (let k = 1; k <= 6; k++) fire(handle, 'pointermove', 1, hx + k * 8, hy - k * 6);
      const draggedAway = poseKey() !== poseC;
      const dC = camDist();
      fire(canvas, 'pointerdown', 2, hx + 200, hy, false);
      await wait(60); // undo -> applySnapshot is async
      const restored = poseKey() === poseC && H.index === histC;
      for (let k = 1; k <= 6; k++) {
        fire(handle, 'pointermove', 1, hx + 48 - k * 10, hy - 36);
        fire(canvas, 'pointermove', 2, hx + 200 + k * 10, hy);
      }
      fire(handle, 'pointerup', 1, hx - 12, hy - 36);
      fire(canvas, 'pointerup', 2, hx + 260, hy);
      await wait(30);
      v1013.touchCancelRestored = restored;
      v1013.touchZoomAfterHandle = Number((camDist() / dC).toFixed(3));
      if (!draggedAway || !restored || poseKey() !== poseC || H.index !== histC || !(camDist() < dC * 0.95) || !S.controls.enabled) {
        throw new Error(
          `Touch on handle then pinch: ${JSON.stringify({ draggedAway, restored, poseNow: poseKey() === poseC, hist: [histC, H.index], zoom: camDist() / dC, orbit: S.controls.enabled })}`
        );
      }

      // (D) two-finger tap = undo, three-finger tap = redo
      J.clearSelection();
      const b = figClean.bones.head;
      const qHead = b.quaternion.clone();
      b.rotateY(0.2);
      figClean.rootGroup.updateMatrixWorld(true);
      H.push(ctx.captureSnapshot());
      const histD = H.index;
      fire(canvas, 'pointerdown', 1, cx - 40, cy, true);
      fire(canvas, 'pointerdown', 2, cx + 40, cy, false);
      fire(canvas, 'pointerup', 1, cx - 40, cy);
      fire(canvas, 'pointerup', 2, cx + 40, cy);
      await wait(60);
      const afterUndo = H.index;
      const headBack = figClean.bones.head.quaternion.angleTo(qHead) < 1e-4;
      fire(canvas, 'pointerdown', 1, cx - 40, cy, true);
      fire(canvas, 'pointerdown', 2, cx + 40, cy, false);
      fire(canvas, 'pointerdown', 3, cx, cy + 40, false);
      fire(canvas, 'pointerup', 1, cx - 40, cy);
      fire(canvas, 'pointerup', 2, cx + 40, cy);
      fire(canvas, 'pointerup', 3, cx, cy + 40);
      await wait(60);
      const afterRedo = H.index;
      if (afterUndo !== histD - 1 || !headBack || afterRedo !== histD) {
        throw new Error(`Touch tap undo/redo: ${JSON.stringify({ histD, afterUndo, headBack, afterRedo })}`);
      }
      v1013.touchTapUndoRedo = `${histD}->${afterUndo}->${afterRedo}`;
      const sUndo = H.undo();
      if (sUndo) await ctx.applySnapshot(sUndo);

      // (E) double tap on the left wrist handle pins it (exactly once)
      J.updateOverlay();
      const wrist = overlay.querySelector('[data-bone="hand_l"]');
      const pinWas = J.pins.hand_l;
      const wr = wrist.getBoundingClientRect();
      const wx = wr.left + wr.width / 2;
      const wy = wr.top + wr.height / 2;
      for (let k = 0; k < 2; k++) {
        fire(wrist, 'pointerdown', 1, wx, wy, true);
        fire(wrist, 'pointerup', 1, wx, wy);
      }
      await wait(40);
      const pinNow = J.pins.hand_l;
      if (pinNow === pinWas) throw new Error(`Touch double tap did not toggle the wrist pin (${pinWas} -> ${pinNow})`);
      J.togglePin('hand_l');
      v1013.touchDoubleTapPin = `${pinWas}->${pinNow}`;
      v1013.touchStats = JSON.stringify(TG.stats);
      J.clearSelection();
      settleView();
    }

    // ---- v10.14：不再限制 4 个人偶。加到 7 个（按钮不会变灰，第 5 个起排在后面几排、互不重叠），再删回原样
    const v1014 = {};
    {
      const M = ctx.mannequinMgr;
      const keep = new Set(M.figures.map((f) => f.id));
      const addBtn = document.getElementById('btn-add-second');
      while (M.figures.length < 7) {
        const n0 = M.figures.length;
        await M.addFigure();
        ctx.ui.syncGenderButtons();
        if (M.figures.length !== n0 + 1 || addBtn.disabled) {
          throw new Error(`Figure cap: adding #${n0 + 1} gave ${M.figures.length} figures, add button disabled=${addBtn.disabled}`);
        }
      }
      const stand = M.figures.map((f) => {
        const p = new THREE.Vector3();
        f.bones.pelvis.getWorldPosition(p);
        return p;
      });
      let minGap = Infinity;
      for (let i = 0; i < stand.length; i++) {
        for (let j = i + 1; j < stand.length; j++) minGap = Math.min(minGap, Math.hypot(stand[i].x - stand[j].x, stand[i].z - stand[j].z));
      }
      const dup = await M.duplicateFigure(M.figures[0].id);
      const count = M.figures.length;
      for (const f of [...M.figures]) if (!keep.has(f.id)) M.removeFigure(f.id);
      M.setActiveFigure(figClean.id);
      ctx.ui.syncGenderButtons();
      if (!dup || count !== 8 || !(minGap > 0.45) || M.figures.length !== keep.size) {
        throw new Error(`Figure cap: ${JSON.stringify({ dup: !!dup, count, minGap, left: M.figures.length })}`);
      }
      v1014.figuresAdded = count;
      v1014.figureMinGapM = Number(minGap.toFixed(2));
    }

    // ---- v10.15 画笔：在人偶表面画线，笔画跟着姿势 / 换衣服 / 撤销 / 橡皮 / 复制 / 双指取消
    const v1015 = {};
    {
      const P = ctx.painter;
      const M = ctx.mannequinMgr;
      const S = ctx.studioScene;
      const H = ctx.history;
      const cv = S.renderer.domElement;
      let fig = M.getActiveFigure();
      M.resetFigurePose(fig);
      fig.rootGroup.updateMatrixWorld(true);
      P.applySnapshot({ strokes: [] });

      // 1) 批量 CPU 蒙皮与逐顶点版一致（弯着手肘，有形变目标）
      const la = fig.bones.lowerarm_l;
      const la0 = la.quaternion.clone();
      la.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.9));
      M.updateTwistBones(fig);
      fig.rootGroup.updateMatrixWorld(true);
      {
        const m = fig.skinnedMesh;
        const n = m.geometry.attributes.position.count;
        const out = new Float32Array(n * 3);
        const t0 = performance.now();
        skinVerticesWorld(m, out);
        v1015.paintSkinAllMs = Number((performance.now() - t0).toFixed(1));
        let md = 0;
        const v = new THREE.Vector3();
        for (let i = 0; i < n; i += 13) {
          skinnedVertexWorld(m, i, v);
          md = Math.max(md, Math.hypot(v.x - out[i * 3], v.y - out[i * 3 + 1], v.z - out[i * 3 + 2]));
        }
        v1015.paintSkinBatchDiffMm = Number((md * 1000).toFixed(4));
        if (md > 1e-4) throw new Error(`Paint: batch skinning differs from per-vertex by ${md * 1000} mm`);
      }
      la.quaternion.copy(la0);
      M.updateTwistBones(fig);
      fig.rootGroup.updateMatrixWorld(true);

      // 正面看胸口
      const wp = (b) => new THREE.Vector3().setFromMatrixPosition(fig.bones[b].matrixWorld);
      const yaw = fig.rootGroup.rotation.y;
      const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
      const chest = wp('spine_03');
      S.controls.target.copy(chest);
      S.camera.position.copy(chest).addScaledVector(fwd, 1.5);
      S.controls.update();
      stopOrbitInertia(S.controls);
      S.camera.updateMatrixWorld();
      S.render();
      const rect = cv.getBoundingClientRect();
      const toScreen = (v) => {
        const q = v.clone().project(S.camera);
        return [rect.left + (q.x * 0.5 + 0.5) * rect.width, rect.top + (0.5 - q.y * 0.5) * rect.height];
      };
      let pid = 900;
      const fire = (type, x, y, extra = {}) =>
        cv.dispatchEvent(
          new PointerEvent(type, { pointerId: pid, pointerType: 'mouse', isPrimary: true, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true, ...extra })
        );
      const drag = (a, b, steps = 24) => {
        pid++;
        fire('pointerdown', a[0], a[1]);
        for (let k = 1; k <= steps; k++) fire('pointermove', a[0] + ((b[0] - a[0]) * k) / steps, a[1] + ((b[1] - a[1]) * k) / steps);
        fire('pointerup', b[0], b[1]);
      };
      P.setActive(true);
      P.setMode('draw');
      P.setColor('#e5484d');
      P.setWidthMm(5);

      // 2) 横穿胸口画一笔：每个点投回屏幕都落在拖动的直线上
      const shL = toScreen(wp('upperarm_l'));
      const shR = toScreen(wp('upperarm_r'));
      const yC = (shL[1] + shR[1]) / 2 + 0.35 * Math.abs(shL[0] - shR[0]);
      const A = [shL[0] + (shR[0] - shL[0]) * 0.25, yC];
      const B = [shL[0] + (shR[0] - shL[0]) * 0.75, yC];
      const h0 = H.index;
      drag(A, B);
      if (P.strokes.length !== 1 || H.index !== h0 + 1) throw new Error(`Paint: chest stroke ${P.strokes.length}, history ${h0}->${H.index}`);
      S.render();
      const chestStroke = P.strokes[0];
      let lineErr = 0;
      {
        const W = P._fs.get(fig.id).world.get(chestStroke.id);
        for (let i = 0; i < chestStroke.f.length; i++) {
          const [x, y] = toScreen(new THREE.Vector3(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]));
          lineErr = Math.max(lineErr, Math.abs(y - yC));
        }
      }
      v1015.paintChestPoints = chestStroke.f.length;
      v1015.paintLineErrPx = Number(lineErr.toFixed(2));
      if (chestStroke.f.length < 8 || lineErr > 1.5) throw new Error(`Paint: chest stroke ${chestStroke.f.length} pts, off the drag line by ${lineErr}px`);

      // 3) 沿左前臂画一笔，弯手肘：笔画点在前臂骨骼坐标里几乎不动（跟着肌肉走），世界坐标明显移动
      const el = toScreen(wp('lowerarm_l'));
      const hd = toScreen(wp('hand_l'));
      const lerp2 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      drag(lerp2(el, hd, 0.35), lerp2(el, hd, 0.75), 16);
      if (P.strokes.length !== 2) throw new Error(`Paint: forearm stroke not created (${P.strokes.length})`);
      S.render();
      const armStroke = P.strokes[1];
      const local = (W, bone) => {
        const inv = bone.matrixWorld.clone().invert();
        const out = [];
        for (let i = 0; i < W.length / 3; i++) out.push(new THREE.Vector3(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]).applyMatrix4(inv));
        return out;
      };
      const W0 = P._fs.get(fig.id).world.get(armStroke.id).slice();
      const L0 = local(W0, la);
      la.quaternion.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.9));
      M.updateTwistBones(fig);
      fig.rootGroup.updateMatrixWorld(true);
      const ts = performance.now();
      P.sync();
      v1015.paintSyncMs = Number((performance.now() - ts).toFixed(2));
      const W1 = P._fs.get(fig.id).world.get(armStroke.id);
      const L1 = local(W1, la);
      let follow = 0;
      let moved = 0;
      for (let i = 0; i < L0.length; i++) {
        follow = Math.max(follow, L0[i].distanceTo(L1[i]));
        moved = Math.max(moved, Math.hypot(W1[i * 3] - W0[i * 3], W1[i * 3 + 1] - W0[i * 3 + 1], W1[i * 3 + 2] - W0[i * 3 + 2]));
      }
      la.quaternion.copy(la0);
      M.updateTwistBones(fig);
      fig.rootGroup.updateMatrixWorld(true);
      P.sync();
      v1015.paintArmPoints = armStroke.f.length;
      v1015.paintFollowErrMm = Number((follow * 1000).toFixed(1));
      v1015.paintFollowMovedCm = Number((moved * 100).toFixed(1));
      if (follow > 0.006 || moved < 0.05) throw new Error(`Paint: forearm stroke follow err ${follow * 1000} mm, moved ${moved * 100} cm`);

      // 4) 撤销 / 重做
      await ctx.applySnapshot(H.undo());
      const afterUndo = P.strokes.length;
      await ctx.applySnapshot(H.redo());
      fig = M.getActiveFigure();
      v1015.paintUndoRedo = `2->${afterUndo}->${P.strokes.length}`;
      if (afterUndo !== 1 || P.strokes.length !== 2) throw new Error(`Paint undo/redo: ${v1015.paintUndoRedo}`);

      // 5) 橡皮竖着擦过胸口那一笔的中间：一笔变两笔，前臂那笔不动
      S.render();
      P.setMode('erase');
      const mid = [(A[0] + B[0]) / 2, yC];
      drag([mid[0], yC - 25], [mid[0], yC + 25], 10);
      P.setMode('draw');
      const chestPieces = P.strokes.filter((s) => s.id !== armStroke.id).length;
      v1015.paintEraseSplit = `1->${chestPieces}`;
      if (chestPieces !== 2 || !P.strokes.some((s) => s.id === armStroke.id)) throw new Error(`Paint erase: ${v1015.paintEraseSplit}, strokes ${P.strokes.length}`);

      // 6) 工程存取：JSON 往返后完全一样
      const json = JSON.stringify(P.exportSnapshot());
      P.applySnapshot(JSON.parse(json));
      v1015.paintJsonBytesPerPoint = Math.round(json.length / P.strokes.reduce((a, s) => a + s.f.length, 0));
      if (JSON.stringify(P.exportSnapshot()) !== json) throw new Error('Paint: snapshot JSON round trip changed');

      // 7) 换衣服：笔画投到衣服表面（相对骨盆偏移 < 2.5 cm），换回裸体回到原处
      S.render();
      const pelvisRel = () => {
        const f = M.getActiveFigure();
        const pv = new THREE.Vector3().setFromMatrixPosition(f.bones.pelvis.matrixWorld);
        const st = P._fs.get(f.id);
        const out = [];
        for (const s of P.strokes) {
          const W = st.world.get(s.id);
          if (!W) continue;
          for (let i = 0; i < W.length / 3; i++) out.push(new THREE.Vector3(W[i * 3], W[i * 3 + 1], W[i * 3 + 2]).sub(pv));
        }
        return out;
      };
      const R0 = pelvisRel();
      await M.setOutfit('tee_shorts');
      S.render();
      const R1 = pelvisRel();
      await M.setOutfit('none');
      S.render();
      const R2 = pelvisRel();
      fig = M.getActiveFigure();
      let shift = 0;
      let back = 0;
      for (let i = 0; i < R0.length; i++) {
        if (R1[i]) shift = Math.max(shift, R0[i].distanceTo(R1[i]));
        if (R2[i]) back = Math.max(back, R0[i].distanceTo(R2[i]));
      }
      v1015.paintOutfitShiftMm = Number((shift * 1000).toFixed(1));
      v1015.paintOutfitBackMm = Number((back * 1000).toFixed(2));
      if (R1.length !== R0.length || R2.length !== R0.length || shift > 0.025 || back > 0.0005) {
        throw new Error(`Paint outfit remap: ${R0.length}/${R1.length}/${R2.length} pts, shift ${shift * 1000} mm, back ${back * 1000} mm`);
      }

      // 8) 复制人偶带着笔画
      const nSrc = P.strokesOf(fig.id).length;
      const dup = await M.duplicateFigure(fig.id);
      const nDup = P.strokesOf(dup.id).length;
      M.removeFigure(dup.id);
      M.setActiveFigure(fig.id);
      P.exportSnapshot();
      v1015.paintDuplicate = `${nSrc}->${nDup}`;
      if (nDup !== nSrc || P.strokes.length !== nSrc) throw new Error(`Paint duplicate: ${v1015.paintDuplicate}, left ${P.strokes.length}`);

      // 9) 触屏：一根手指在画，第二根手指落下 = 双指手势，这一笔取消
      {
        const before = P.strokes.length;
        const hb = H.index;
        const t = (type, id, x, y, primary) =>
          cv.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: 'touch', isPrimary: primary, button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y, bubbles: true, cancelable: true }));
        t('pointerdown', 501, A[0], yC + 30, true);
        for (let k = 1; k <= 8; k++) t('pointermove', 501, A[0] + k * 6, yC + 30, true);
        const drawing = !!P._live;
        t('pointerdown', 502, B[0], yC + 80, false);
        const cancelled = !P._live;
        t('pointerup', 502, B[0], yC + 80, false);
        t('pointerup', 501, A[0] + 48, yC + 30, true);
        v1015.paintTouchCancel = drawing && cancelled && P.strokes.length === before && H.index === hb;
        if (!v1015.paintTouchCancel) throw new Error(`Paint touch cancel: drawing ${drawing}, cancelled ${cancelled}, strokes ${before}->${P.strokes.length}, history ${hb}->${H.index}`);
      }

      v1015.paintGridMs = P.stats.gridMs;
      const nClr = P.clear(fig.id);
      P.setActive(false);
      if (nClr < 3 || P.strokes.length) throw new Error(`Paint clear: ${nClr}, left ${P.strokes.length}`);
      S.tweenState = null;
      stopOrbitInertia(S.controls);
      S.camera.position.copy(S.homeView.position);
      S.controls.target.copy(S.homeView.target);
      S.controls.update();
    }

    // v10.16 children (MakeHuman CC0 age targets, ages 3-14) + bust slider
    const v1016 = {};
    {
      const M = ctx.mannequinMgr;
      const restHeight = (f) => {
        const P = f.skinnedMesh.geometry.attributes.position;
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < P.count; i++) { const y = P.getY(i); if (y < lo) lo = y; if (y > hi) hi = y; }
        return [hi - lo, lo];
      };
      const nBefore = M.figures.length;
      let kid = await M.addFigure('child_male', { age: 3 });
      if (!kid.isChild || kid.age !== 3) throw new Error(`Child: expected age 3, got ${kid.age}`);
      const [h3, lo3] = restHeight(kid);
      // WHO median 0.961 m; Catmull-Clark shrinks the extremes by a few mm
      if (Math.abs(h3 - 0.961) > 0.015 || Math.abs(lo3) > 0.01) throw new Error(`Child: age 3 height ${h3.toFixed(3)} m, soles ${lo3.toFixed(3)} m`);
      if (M.measureMaxEdgeStretch(kid).maxStretchMeters > 1e-4) throw new Error('Child: rest skin is not identity after the age bake');
      applyStressTestPose(M, kid, ctx.joints);
      const dir = (f) => {
        f.rootGroup.updateMatrixWorld(true);
        return f.bones.hand_l.getWorldPosition(new THREE.Vector3()).sub(f.bones.lowerarm_l.getWorldPosition(new THREE.Vector3())).normalize();
      };
      const d3 = dir(kid);
      const t0 = performance.now();
      kid = await M.setFigureAge(kid, 14);
      v1016.childAgeRebuildMs = Math.round(performance.now() - t0);
      const [h14] = restHeight(kid);
      v1016.childHeights = `${h3.toFixed(3)}/${h14.toFixed(3)}`;
      if (kid.age !== 14 || Math.abs(h14 - 1.632) > 0.02) throw new Error(`Child: age 14 height ${h14.toFixed(3)} m (age ${kid.age})`);
      v1016.childAgePoseKeptDeg = +THREE.MathUtils.radToDeg(dir(kid).angleTo(d3)).toFixed(2);
      // poses are stored relative to the rest frames, which differ a little between ages (as between models):
      // worst case 3 -> 14 in the stress pose is ~3 deg, a plain elbow bend keeps within 0.3 deg
      if (v1016.childAgePoseKeptDeg > 5) throw new Error(`Child: age change moved the forearm ${v1016.childAgePoseKeptDeg} deg`);
      v1016.childStressStretchCm = Number((M.measureMaxEdgeStretch(kid).maxStretchMeters * 100).toFixed(2));
      if (v1016.childStressStretchCm > stretchClamped.maxStretchMeters * 100 + 0.5) throw new Error(`Child: stress stretch ${v1016.childStressStretchCm} cm`);
      const snapPose = M.exportAllSnapshot().figures.find((x) => x.id === kid.id).pose;
      if (snapPose.age !== 14) throw new Error('Child: snapshot lost the age');
      const outfit0 = M.outfitKey;
      await M.setOutfit('suit');
      kid = M.getFigure(kid.id);
      if (kid.modelKey !== 'child_male' || kid.outfitKey !== 'none' || kid.material.userData.studioUniforms.uShowGarment.value !== 1) {
        throw new Error(`Child: outfit changed it to ${kid.modelKey} / ${kid.outfitKey}`);
      }
      await M.setOutfit(outfit0);
      M.removeFigure(kid.id);
      if (M.figures.length !== nBefore) throw new Error('Child: figure not removed');

      // bust: the apex region moves forward, rest skin stays identity, reset is exact
      const fig = figClean;
      M.resetFigurePose(fig);
      const P = fig.skinnedMesh.geometry.attributes.position;
      const pos0 = Float32Array.from(P.array);
      const t1 = performance.now();
      M.setFigureProportions(fig, { bust: 1.5 });
      v1016.bustMs = Math.round(performance.now() - t1);
      const B = fig._prop0.bust;
      let dz = 0, nB = 0;
      for (let i = 0; i < B.f.length; i++) if (B.f[i] > 0.8) { dz += P.array[i * 3 + 2] - pos0[i * 3 + 2]; nB++; }
      v1016.bustApexForwardCm = nB ? +((dz / nB) * 100).toFixed(2) : 0;
      if (!(v1016.bustApexForwardCm > 0.8 && v1016.bustApexForwardCm < 4)) throw new Error(`Bust: apex moved ${v1016.bustApexForwardCm} cm`);
      if (M.measureMaxEdgeStretch(fig).maxStretchMeters > 1e-4) throw new Error('Bust: rest skin is not identity');
      M.setFigureProportions(fig, {});
      let maxDiff = 0;
      for (let i = 0; i < P.array.length; i++) maxDiff = Math.max(maxDiff, Math.abs(P.array[i] - pos0[i]));
      if (maxDiff > 0) throw new Error(`Bust: reset left the mesh ${maxDiff} m off`);
      M.setActiveFigure(fig.id);
    }

    // ---- v10.17：全身选中 = 无底色的图标按键行；预热下一个"添加人偶"不会改动场景
    const v1017 = {};
    {
      const M = ctx.mannequinMgr;
      const bar = document.getElementById('joint-bar');
      ctx.joints.selectWholeFigure(M.figures[0].id, 'translate');
      ctx.ui.syncJointBar();
      const bg = getComputedStyle(bar).backgroundColor;
      if (!bar.classList.contains('icon-mode') || !/rgba\(0, 0, 0, 0\)|transparent/.test(bg)) throw new Error(`Figure bar: icon-mode=${bar.classList.contains('icon-mode')} bg=${bg}`);
      const shown = [...bar.querySelectorAll('.joint-bar-actions .mini-btn')].filter((b) => b.offsetParent !== null);
      const noIcon = shown.filter((b) => !b.querySelector('svg.ico') || b.offsetWidth > 48);
      if (noIcon.length) throw new Error(`Figure bar: buttons without a compact icon: ${noIcon.map((b) => b.id).join(',')}`);
      if (document.getElementById('figure-yrot-row').style.display !== 'none') throw new Error('Figure bar: facing slider shown in move mode');
      ctx.joints.setWholeTransformMode('rotate');
      ctx.ui.syncJointBar();
      if (document.getElementById('figure-yrot-row').style.display === 'none') throw new Error('Figure bar: facing slider missing in rotate mode');
      ctx.joints.setWholeTransformMode('translate');
      v1017.iconBarButtons = shown.length;
      ctx.joints.clearSelection();
      ctx.ui.syncJointBar();
      if (bar.classList.contains('icon-mode')) throw new Error('Figure bar: icon-mode left on after deselect');
      const n0 = M.figures.length;
      const sceneN = ctx.studioScene.scene.children.length;
      const t2 = performance.now();
      await M.prewarmNextFigure();
      v1017.prewarmMs = Math.round(performance.now() - t2);
      if (M.figures.length !== n0 || ctx.studioScene.scene.children.length !== sceneN) throw new Error('Prewarm changed the scene');
    }

    // ---- v10.18：个人姿势库 / 多选与成组 / 编号牌 / PWA / 面板图标化
    const v1018 = {};
    {
      const M = ctx.mannequinMgr;
      const J = ctx.joints;
      const fig = M.figures[0];
      M.setActiveFigure(fig.id);
      // 1) 姿势库：存 → 复位 → 套回，关节与离地高度都一致（不碰用户真实的库：内存后端）
      const sitLike = POSE_PRESETS.find((p) => p.category === 'sitting') || POSE_PRESETS[3];
      applyPosePreset(M, fig, sitLike);
      M.snapFeetToGround(fig);
      fig.rootGroup.position.y += 0.25;
      fig.rootGroup.updateMatrixWorld(true);
      const entry = { name: '自检姿势', ...captureLibraryPose(M, fig) };
      const y0 = fig.rootGroup.position.y;
      const d0 = M.exportFigurePose(fig).deltas;
      M.resetFigurePose(fig);
      applyLibraryPose(M, fig, entry, 1);
      const d1 = M.exportFigurePose(fig).deltas;
      let maxDiff = 0;
      for (const k of Object.keys(d0)) for (let i = 0; i < 4; i++) maxDiff = Math.max(maxDiff, Math.abs(Math.abs(d0[k][i]) - Math.abs(d1[k][i])));
      v1018.libPoseMaxDiff = +maxDiff.toFixed(5);
      v1018.libLiftCm = +(entry.pose.lift * 100).toFixed(1);
      if (maxDiff > 1e-3) throw new Error(`Pose library: re-applied pose differs by ${maxDiff}`);
      if (Math.abs(fig.rootGroup.position.y - y0) > 0.01) throw new Error(`Pose library: lift not restored (${fig.rootGroup.position.y} vs ${y0})`);
      const memBackend = () => {
        const items = [];
        return {
          kind: 'memory',
          all: async () => items.slice(),
          putMany: async (a) => {
            for (const it of a) {
              const i = items.findIndex((x) => x.id === it.id);
              if (i >= 0) items[i] = it;
              else items.push(it);
            }
          },
          remove: async (id) => {
            const i = items.findIndex((x) => x.id === id);
            if (i >= 0) items.splice(i, 1);
          },
        };
      };
      const libA = new PoseLibrary(null);
      libA.backend = memBackend();
      const libB = new PoseLibrary(null);
      libB.backend = memBackend();
      await libA.add(entry);
      const doc = JSON.parse(JSON.stringify(await libA.exportDoc()));
      const n1 = await libB.importDoc(doc);
      const n2 = await libB.importDoc(doc);
      if (n1 !== 1 || n2 !== 0) throw new Error(`Pose library: import added ${n1} then ${n2}`);
      const t3 = performance.now();
      const thumb = makePoseThumbnail(ctx, fig, 96);
      v1018.libThumbMs = Math.round(performance.now() - t3);
      if (!/^data:image\/(webp|jpeg)/.test(thumb || '')) throw new Error('Pose library: no thumbnail');
      M.resetFigurePose(fig);
      M.snapFeetToGround(fig);

      // 2) 多选 + 成组：一起平移、组随快照保存、点组员先选整组、再点一下单选
      let added = null;
      if (M.figures.length < 2) added = await M.addFigure();
      const f2 = M.figures.find((f) => f !== fig);
      fig.rootGroup.position.x = -0.5;
      f2.rootGroup.position.x = 0.5;
      J.selectMulti([{ kind: 'figure', id: fig.id }, { kind: 'figure', id: f2.id }], { picking: true });
      ctx.ui.syncJointBar();
      if (J.selectionMode !== 'multi' || !document.getElementById('joint-bar').classList.contains('icon-mode')) throw new Error('Multi: bar not in icon mode');
      const p1 = fig.rootGroup.position.clone();
      const p2 = f2.rootGroup.position.clone();
      J._multiBegin();
      J.multiPivot.position.x += 0.3;
      J.multiPivot.position.z -= 0.2;
      J._multiApply();
      J._multiStart = null;
      const m1 = fig.rootGroup.position.clone().sub(p1);
      const m2 = f2.rootGroup.position.clone().sub(p2);
      if (Math.abs(m1.x - 0.3) > 1e-4 || m1.distanceTo(m2) > 1e-4) throw new Error(`Multi: moved ${m1.toArray()} / ${m2.toArray()}`);
      document.getElementById('btn-obj-group').click();
      if (!fig.groupId || fig.groupId !== f2.groupId) throw new Error('Group: group button did not group');
      const snap = ctx.captureSnapshot();
      const gid = fig.groupId;
      fig.groupId = null;
      f2.groupId = null;
      await ctx.applySnapshot(snap);
      const g1 = M.getFigure(fig.id);
      const g2 = M.getFigure(f2.id);
      if (!g1 || !g2 || g1.groupId !== gid || g2.groupId !== gid) throw new Error('Group: groupId not restored from snapshot');
      J.clearSelection();
      J._handleMultiPick({ kind: 'figure', id: g2.id }, false);
      if (J.selectionMode !== 'multi' || J.multi.group !== gid) throw new Error('Group: tapping a member did not select the group');
      J._handleMultiPick({ kind: 'figure', id: g2.id }, false);
      if (J.selectionMode !== 'figure') throw new Error(`Group: second tap did not drill in (${J.selectionMode})`);
      // 编号牌：两个以上人偶时每人一个
      J.updateOverlay();
      v1018.figBadges = document.querySelectorAll('.fig-badge').length;
      if (v1018.figBadges !== M.figures.length) throw new Error(`Badges: ${v1018.figBadges} for ${M.figures.length} figures`);
      J.clearSelection();
      for (const f of M.figures) f.groupId = null;
      if (added) M.removeFigure(added.id);
      const back = M.figures[0];
      M.setActiveFigure(back.id);
      back.rootGroup.position.set(0, back.rootGroup.position.y, 0);
      M.snapFeetToGround(back);
      J.updateOverlay();
      if (document.querySelectorAll('.fig-badge').length !== (M.figures.length >= 2 ? M.figures.length : 0)) throw new Error('Badges: stale badge after removing a figure');

      // 3) PWA 外壳：manifest + service worker 文件在
      const man = document.querySelector('link[rel="manifest"]');
      if (!man) throw new Error('PWA: no manifest link');
      const mj = await (await fetch(man.href)).json();
      if (!mj.icons || mj.icons.length < 2 || mj.display !== 'standalone') throw new Error('PWA: manifest incomplete');
      const swText = await (await fetch('./sw.js')).text();
      if (!swText.includes('sw-manifest.json')) throw new Error('PWA: sw.js missing');
      v1018.pwaIcons = mj.icons.length;

      // 4) 右侧面板按钮：图标 + 短标签
      const tiles = [...document.querySelectorAll('.drawer-pane .ico-tile')];
      const bad = tiles.filter((b) => !b.querySelector('svg.ico') || !b.querySelector('.lbl'));
      if (tiles.length < 15 || bad.length) throw new Error(`Panel icons: ${tiles.length} tiles, bad ${bad.map((b) => b.id).join(',')}`);
      v1018.panelIconTiles = tiles.length;
      figClean = M.figures[0]; // 快照恢复可能换了人偶对象
    }

    // ---- v10.19：动作捕捉自然姿势（站 / 椅子坐 / 席地坐 / 躺）
    const v1019 = {};
    {
      const M = ctx.mannequinMgr;
      const fig = M.figures[0];
      const mocap = POSE_PRESETS.filter((p) => p.source && p.source.startsWith('CMU'));
      if (mocap.length !== 27) throw new Error(`Mocap presets: ${mocap.length}`); // 26 个新姿势 + 换成动捕数据的 lounge_elbow
      const wp = (n) => fig.bones[n].getWorldPosition(new THREE.Vector3());
      M.resetFigurePose(fig);
      M.snapFeetToGround(fig);
      fig.rootGroup.updateMatrixWorld(true);
      const ref = wp('pelvis').y; // 这个人偶站直时的骨盆高度（各模型 / 年龄不同）
      const counts = { stand: 0, chair: 0, floor: 0, lie: 0 };
      let worstStretch = 0;
      for (const p of mocap) {
        applyPosePreset(M, fig, p.id, ctx.joints);
        fig.rootGroup.updateMatrixWorld(true);
        const pelvis = wp('pelvis');
        const neck = wp('neck_01');
        const head = wp('head');
        const torsoUpY = neck.clone().sub(pelvis).normalize().y;
        const h = head.y;
        let kind;
        if (p.category === 'lying') kind = 'lie';
        else if (p.category === 'standing') kind = 'stand';
        else kind = p.id.startsWith('chair_') ? 'chair' : 'floor';
        if (kind === 'stand' && !(pelvis.y > 0.85 * ref && torsoUpY > 0.9)) throw new Error(`${p.id}: not standing (pelvis ${pelvis.y.toFixed(2)} / ${ref.toFixed(2)})`);
        if (kind === 'chair' && !(ctx.contact.isSeatedPose(fig) && pelvis.y > 0.35 * ref)) throw new Error(`${p.id}: not a chair sit`);
        if (kind === 'floor' && !(pelvis.y < 0.3 * ref && torsoUpY > 0.45)) throw new Error(`${p.id}: not a floor sit (pelvis ${pelvis.y.toFixed(2)}, up ${torsoUpY.toFixed(2)})`);
        if (kind === 'lie' && !((h < 0.6 * ref || torsoUpY < 0.7) && pelvis.y < 0.42 * ref)) throw new Error(`${p.id}: not lying (head ${h.toFixed(2)}, up ${torsoUpY.toFixed(2)}, ref ${ref.toFixed(2)})`);
        counts[kind]++;
        worstStretch = Math.max(worstStretch, M.measureMaxEdgeStretch(fig).maxStretchMeters);
      }
      // 席地 / 躺：臀部、躯干要真的落在地上——最低的躯干顶点（不含前臂、手、小腿、脚）离整体最低点不超过几厘米。
      // （以前 fallen_sit / lounge_elbow / hug_knees 被伸到地面以下的脚或手顶起 28–43 cm，看起来像站着。）
      const geo = fig.skinnedMesh.geometry;
      const si = geo.attributes.skinIndex;
      const sw = geo.attributes.skinWeight;
      const limbRe = /^(lowerarm|hand|thumb|index|middle|ring|pinky|calf|foot|ball)/;
      const isLimb = fig.skinnedMesh.skeleton.bones.map((b) => limbRe.test(b.name));
      const torsoGap = () => {
        fig.rootGroup.updateMatrixWorld(true);
        const baked = M._bakeFigureMeshCPU(fig);
        const mw = fig.skinnedMesh.matrixWorld;
        const v = new THREE.Vector3();
        let all = Infinity;
        let torso = Infinity;
        for (let i = 0; i < si.count; i++) {
          v.set(baked.outPos[i * 3], baked.outPos[i * 3 + 1], baked.outPos[i * 3 + 2]).applyMatrix4(mw);
          all = Math.min(all, v.y);
          let wl = 0;
          for (let k = 0; k < 4; k++) if (isLimb[si.getComponent(i, k)]) wl += sw.getComponent(i, k);
          if (wl <= 0.3) torso = Math.min(torso, v.y);
        }
        return torso - all;
      };
      let worstGap = 0;
      for (const id of [...mocap.filter((p) => p.category === 'lying' || p.id.startsWith('floor_')).map((p) => p.id), 'cross_legged', 'hug_knees', 'fallen_sit', 'lounge_elbow', 'supine_rest', 'side_sleep', 'prone_props']) {
        applyPosePreset(M, fig, id, ctx.joints);
        const gap = torsoGap();
        if (gap > 0.08 * (ref / 0.95)) throw new Error(`${id}: body floats ${(gap * 100).toFixed(1)} cm above the floor`);
        worstGap = Math.max(worstGap, gap);
      }
      v1019.floorGapCm = +(worstGap * 100).toFixed(1);
      v1019.mocapPoses = `${counts.stand}/${counts.chair}/${counts.floor}/${counts.lie}`;
      v1019.mocapStretchCm = +(worstStretch * 100).toFixed(2);
      if (worstStretch > 0.06) throw new Error(`Mocap presets: skin stretch ${v1019.mocapStretchCm} cm`);
      // v10.20 cloth: the exact CPU bake (cloth simulation input) must match what three.js skins. On the
      // rigid chest DQS and LBS agree within millimetres, so compare it with three's own (LBS) skinning there.
      {
        applyPosePreset(M, fig, 'seated', ctx.joints);
        M.updateDynamicMuscles(fig);
        fig.rootGroup.updateMatrixWorld(true);
        const sk = fig.skinnedMesh;
        sk.skeleton.update();
        const ex = M._bakeFigureMeshCPU(fig, { exact: true });
        const chest = sk.skeleton.bones.findIndex((b) => b.name === 'spine_03');
        const v = new THREE.Vector3();
        let worst = 0;
        for (let i = 0; i < ex.count; i++) {
          if (si.getX(i) !== chest || sw.getX(i) < 0.95) continue;
          sk.getVertexPosition(i, v);
          worst = Math.max(worst, Math.hypot(v.x - ex.outPos[i * 3], v.y - ex.outPos[i * 3 + 1], v.z - ex.outPos[i * 3 + 2]));
        }
        v1019.exactBakeChestErrMm = +(worst * 1000).toFixed(1);
        if (!(worst < 0.005)) throw new Error(`Exact CPU skinning off by ${v1019.exactBakeChestErrMm} mm on the chest (seated)`);
      }
      // v10.20 按重力放稳：躺 / 席地预设套用后已经稳（再算一次几乎不用转），站姿、椅子坐不会被放倒
      {
        const { computeSettle } = await import('./settle.js');
        let worstResid = 0;
        for (const id of ['supine_rest', 'side_sleep', 'cross_legged', 'lie_side_curl', 'floor_mermaid', 'prone_props']) {
          applyPosePreset(M, fig, id, ctx.joints);
          if (!(fig._settle && fig._settle.supported)) throw new Error(`${id}: settle did not find a stable rest`);
          worstResid = Math.max(worstResid, computeSettle(M, fig).angle);
        }
        v1019.settleResidualDeg = +((worstResid * 180) / Math.PI).toFixed(2);
        if (worstResid > (0.5 * Math.PI) / 180) throw new Error(`Settled presets still tip by ${v1019.settleResidualDeg} deg`);
        fig._settle = null;
        applyPosePreset(M, fig, 'seated', ctx.joints);
        if (fig._settle) throw new Error('chair sit was settled onto the floor');
      }
      // 姿势卡片：缩略图集 8 × 10，最后一张能取到
      const card = [...document.querySelectorAll('#pose-preset-grid [data-pose-id], #pose-preset-grid .thumb-card')].pop();
      if (card && !/poses_atlas\.webp/.test(card.style.backgroundImage)) throw new Error('Pose atlas sprite missing');
      M.resetFigurePose(fig);
      M.snapFeetToGround(fig);
    }

    // ---- v10.21：道具长宽高独立调节
    const v1021 = {};
    {
      const P = ctx.propMgr;
      const M = ctx.mannequinMgr;
      const fig = M.figures[0];
      const keep = P.exportSnapshot();
      // 家具：改高，底面留在原处；尺寸 = 原始尺寸 × 比例
      const chair = P.addProp('wooden_chair', { position: [1.5, 0, 0] });
      P.snapPropToGround(chair.id);
      const base = P.getPropBaseSize('wooden_chair');
      P.setPropScale(chair.id, 1.5, 0.6, 2);
      chair.mesh.updateMatrixWorld(true);
      const cb = new THREE.Box3().setFromObject(chair.mesh);
      const size = P.getPropSize(chair.id);
      v1021.propSizeErrMm = +(Math.max(
        Math.abs(size.x - base.x * 1.5), Math.abs(size.y - base.y * 0.6), Math.abs(size.z - base.z * 2),
        Math.abs(cb.max.y - cb.min.y - base.y * 0.6)) * 1000).toFixed(3);
      v1021.propScaledFloorMm = +(Math.abs(cb.min.y) * 1000).toFixed(3);
      if (v1021.propSizeErrMm > 0.5 || v1021.propScaledFloorMm > 0.5) throw new Error(`Prop size: err ${v1021.propSizeErrMm} mm, floor ${v1021.propScaledFloorMm} mm`);
      // 手持：长宽高不同的剑仍按握法朝向、真实尺寸，人偶整体缩放也不改道具尺寸
      M.resetFigurePose(fig);
      const sword = P.addProp('longsword');
      P.attachPropToHand(sword.id, fig, 'r');
      const qRef = sword.mesh.quaternion.clone();
      P.setPropScale(sword.id, 1.4, 0.8, 1.2);
      M.setFigureScale(fig, 1.15);
      fig.rootGroup.updateMatrixWorld(true);
      P.updateAttachedProps(M);
      const ws = new THREE.Vector3();
      const wq = new THREE.Quaternion();
      sword.mesh.matrixWorld.decompose(new THREE.Vector3(), wq, ws);
      v1021.heldPropScaleErr = +Math.max(Math.abs(ws.x - 1.4), Math.abs(ws.y - 0.8), Math.abs(ws.z - 1.2)).toExponential(2);
      v1021.heldPropTurnDeg = +((qRef.angleTo(wq) * 180) / Math.PI).toFixed(3);
      M.setFigureScale(fig, 1);
      fig.rootGroup.updateMatrixWorld(true);
      if (v1021.heldPropScaleErr > 1e-4 || v1021.heldPropTurnDeg > 0.05) throw new Error(`Held prop scale ${v1021.heldPropScaleErr}, turn ${v1021.heldPropTurnDeg} deg`);
      // 快照往返保留三轴比例
      const snap = P.exportSnapshot();
      P.applySnapshot(snap, M);
      const back = P.getProp(chair.id).mesh.scale.toArray();
      if (Math.abs(back[0] - 1.5) + Math.abs(back[1] - 0.6) + Math.abs(back[2] - 2) > 1e-3) throw new Error(`Prop scale lost in snapshot: ${back}`);
      // 面板：长 / 宽按原始尺寸较长 / 较短的水平轴
      P.applySnapshot(keep, M);
      const sofa = P.addProp('lounge_sofa');
      ctx.joints.selectProp(sofa.id);
      ctx.ui.syncPropsPanel();
      const longRow = document.querySelector('.prop-size-row[data-dim="long"]');
      v1021.sofaLongAxis = longRow?.dataset.axis;
      if (v1021.sofaLongAxis !== 'x') throw new Error(`Sofa 长 row points at ${v1021.sofaLongAxis}`);
      P.applySnapshot(keep, M);
      ctx.joints.clearSelection();
    }

    ctx.mannequinMgr.resetFigurePose(figClean);
    ctx.joints.clearSelection();
    ctx.studioScene.update();
    ctx.studioScene.render();
    ctx.joints.updateOverlay();

    if (ctx.runtimeErrors.length > 0) {
      throw new Error(`Runtime errors: ${ctx.runtimeErrors.join('; ')}`);
    }

    resultEl.dataset.status = 'PASS';
    resultEl.textContent = JSON.stringify({
      status: 'PASS',
      modelsTested: 10,
      bones: 59,
      anatTargets: Object.keys(morphDict).length,
      elbowCorrective: Number(bicepL.toFixed(3)),
      kneeCorrective: Number(quadL.toFixed(3)),
      squatDrop: Number(pelvisDrop.toFixed(3)),
      squatFootDrift: Number(footDrift.toFixed(4)),
      visibleHandles: visibleHandles.length,
      ikMoved: Number(handAfter.distanceTo(handBefore).toFixed(3)),
      pngLength: pngData.length,
      skullStretchMm: Number(skullStretchMm.toFixed(3)),
      posesCount: POSE_PRESETS.length,
      handsCount: HAND_PRESETS.length,
      propsCount: Object.keys(PROP_CATALOG).length,
      chairVerts,
      presetBlend50Elbow: halfElbowDeg,
      handFocusHandles: visibleFingerHandles,
      propFollowDist: Number(swordMoved.toFixed(3)),
      objBytes: objText.length,
      stressStretchCm: Number((stretchClamped.maxStretchMeters * 100).toFixed(2)),
      unclamped170StretchCm: Number((stretchUnclamped.maxStretchMeters * 100).toFixed(2)),
      ...v86,
      ...v105,
      ...v107,
      ...v108,
      ...v109,
      ...v1010,
      ...v1011,
      ...v1012,
      ...v1013,
      ...v1014,
      ...v1015,
      ...v1016,
      ...v1017,
      ...v1018,
      ...v1019,
      ...v1021,
    });
  } catch (err) {
    resultEl.dataset.status = 'FAIL';
    resultEl.textContent = err.message;
  }
  document.body.appendChild(resultEl);
}

bootstrap();


// ---- cloth simulation (long coat, local Blender server) -------------------------------------------------
function bindClothSim(clothSim, mannequinMgr, history, studioScene) {
  const $ = (id) => document.getElementById(id);
  const btn = $('btn-cloth-sim');
  if (!btn) return;
  const status = $('cloth-sim-status');
  const cancel = $('btn-cloth-cancel');
  const removeBtn = $('btn-cloth-remove');
  let style = 'balmacaan';
  let quality = 'normal';
  const render = () => (studioScene.requestRender ? studioScene.requestRender() : null);
  const refresh = () => {
    const fig = mannequinMgr.getActiveFigure();
    removeBtn.style.display = fig && clothSim.has(fig) ? '' : 'none';
    if (fig && clothSim.has(fig) && clothSim.isStale(fig) && !clothSim.busy) {
      status.textContent = '姿势或道具已改动，风衣已隐藏。改回原姿势会重新显示，或者重新模拟。';
    }
  };
  document.querySelectorAll('#cloth-style-grid .card-btn').forEach((b) => {
    b.addEventListener('click', () => {
      style = b.dataset.clothStyle;
      document.querySelectorAll('#cloth-style-grid .card-btn').forEach((o) => o.classList.toggle('active', o === b));
    });
  });
  document.querySelectorAll('#cloth-quality-grid .card-btn').forEach((b) => {
    b.addEventListener('click', () => {
      quality = b.dataset.clothQuality;
      document.querySelectorAll('#cloth-quality-grid .card-btn').forEach((o) => o.classList.toggle('active', o === b));
    });
  });
  btn.addEventListener('click', async () => {
    const fig = mannequinMgr.getActiveFigure();
    if (!fig || clothSim.busy) return;
    const health = await clothSim.serverAvailable();
    if (!health) {
      status.textContent = '连不上本地模拟服务：请在电脑上双击 start_cloth.bat（或运行 tools/cloth_server.py），再从它打开的网址使用本应用。';
      return;
    }
    if (!health.blender) {
      status.textContent = '模拟服务已启动，但没有找到 Blender。请安装 Blender 4.x，或设置 POSER_BLENDER 指向 blender.exe。';
      return;
    }
    btn.disabled = true;
    cancel.style.display = '';
    const t0 = performance.now();
    try {
      const meta = await clothSim.simulate(fig, { style, quality }, (s) => {
        const pct = Math.round((s.progress || 0) * 100);
        status.textContent = `${s.message || s.stage || ''}${pct ? ` · ${pct}%` : ''}`;
      });
      const secs = Math.round((performance.now() - t0) / 1000);
      status.textContent = `完成：${meta.clothVerts || ''} 顶点布料，用时 ${secs} 秒。改动姿势后风衣会自动隐藏。`;
      render();
    } catch (e) {
      status.textContent = `模拟没有完成：${e.message || e}`;
    } finally {
      btn.disabled = false;
      cancel.style.display = 'none';
      refresh();
    }
  });
  cancel.addEventListener('click', () => clothSim.cancel());
  removeBtn.addEventListener('click', () => {
    clothSim.remove(mannequinMgr.getActiveFigure());
    status.textContent = '';
    refresh();
    render();
  });
  // a coat belongs to the pose it was simulated in: hide it when the figure or the furniture moves
  const sync = () => {
    if (!clothSim.results.size) return;
    clothSim.syncVisibility();
    refresh();
  };
  history.onChange(sync);
  setInterval(sync, 1000);
}
