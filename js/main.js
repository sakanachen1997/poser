import * as THREE from 'three';
import { StudioScene } from './scene.js';
import { StudioLighting } from './lighting.js';
import { ViewCube } from './viewcube.js';
import { MannequinManager, DEFAULT_MODEL, modelKeyFor, MODEL_CATALOG, patchShaderForDQS } from './mannequin.js';
import { JointController, composeSwingTwistY } from './joints.js';
import { PropManager, PROP_CATALOG } from './props.js';
import { HistoryManager } from './history.js';
import { StudioUI } from './ui.js';
import { POSE_PRESETS, HAND_PRESETS, applyPosePreset, blendPosePreset, applyHandState } from './presets.js';
import { bakeAllThumbnailAtlases } from './thumb_baker.js';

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

  let ui = null;
  let lighting = null;
  let joints = null;

  const captureSnapshot = () => ({
    mannequins: mannequinMgr.exportAllSnapshot(),
    props: propMgr.exportSnapshot(),
    lighting: lighting.getState(),
  });

  const applySnapshot = async (snap) => {
    if (!snap) return;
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
        if (i >= mannequinMgr.figures.length) {
          await mannequinMgr.addFigure(targetModel);
        } else if (mannequinMgr.figures[i].modelKey !== targetModel) {
          mannequinMgr.setActiveFigure(mannequinMgr.figures[i].id);
          await mannequinMgr.switchActiveModel(targetModel);
        }
      }
      mannequinMgr.applyAllSnapshot(snap.mannequins);
      joints.deselectJoint();
      if (ui) {
        ui.syncGenderButtons();
        ui.syncJointBar();
      }
    }
    if (Array.isArray(snap.props)) {
      propMgr.applySnapshot(snap.props, mannequinMgr);
      if (ui) ui.syncPropsPanel();
    }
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
    onTransform: () => {
      if (ui) ui.syncJointBar();
    },
    onCommit: () => {
      history.push(captureSnapshot());
    },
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
  });

  const params = new URLSearchParams(window.location.search);
  const initModelParam = params.get('model');
  const initGenderParam = params.get('gender');
  const initModel = initModelParam || (initGenderParam === 'female' ? 'studio_female' : DEFAULT_MODEL);
  const initPose = params.get('pose');
  const initHand = params.get('hand');
  const dualAction = params.get('dual_action') === '1' || params.get('dual_sprint') === '1';

  try {
    await Promise.all([mannequinMgr.spawnPrimary(initModel), propMgr.preload()]);
    loadingEl.classList.add('hidden');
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
  // ?view=front|side|back|left|three_quarter  &hud=0 (used for screenshots / automation)
  const viewParam = params.get('view');
  const VIEW_DIRS = {
    front: [0, 0.05, 1],
    back: [0, 0.05, -1],
    side: [1, 0.05, 0],
    left: [-1, 0.05, 0],
    three_quarter: [0.75, 0.12, 1],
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
  if (params.get('outline') === '1') mannequinMgr.setOutlineVisible(true);
  if (params.get('hud') === '0') {
    ui.hudLayer.classList.add('ui-hidden');
    joints.setHandlesVisible(false);
    joints.setGizmoVisible(false);
    lighting.setGizmoVisible(false);
  }
  if (params.get('open_tab')) {
    ui.studioDrawer.classList.add('open');
    ui.switchDrawerTab(params.get('open_tab'));
  }

  // Auto-restore last session only on clean URL (never interfere with ?selftest=1 or debug params)
  const AUTOSAVE_KEY = 'posestudio_autosave_v7';
  if (!window.location.search) {
    try {
      const savedRaw = localStorage.getItem(AUTOSAVE_KEY);
      if (savedRaw) {
        const saved = JSON.parse(savedRaw);
        if (saved && saved.mannequins && Array.isArray(saved.mannequins.figures) && saved.mannequins.figures.length > 0) {
          await applySnapshot(saved);
          ui.showToast('已自动恢复上次编辑进度');
        }
      }
    } catch {
      // Ignore corrupt autosave
    }
  }

  history.reset(captureSnapshot());
  if (!params.has('selftest')) {
    let saveTimer = null;
    history.onChange(() => {
      if (history.index <= 0 && propMgr.props.length === 0) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        try {
          localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(captureSnapshot()));
        } catch {
          // Ignore quota exceeded
        }
      }, 600);
    });
  }

  // Debug/automation handle (used by tools/verify_app.py and manual console inspection)
  window.__poseStudio = { THREE, studioScene, mannequinMgr, propMgr, joints, history, ui, lighting };
  ui.syncLightingControls();
  ui.syncGenderButtons();
  ui.syncPropsPanel();

  // Keyboard shortcuts
  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    const key = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey) {
      e.preventDefault();
      const s = history.undo();
      if (s) applySnapshot(s);
    } else if ((e.ctrlKey || e.metaKey) && (key === 'y' || (key === 'z' && e.shiftKey))) {
      e.preventDefault();
      const s = history.redo();
      if (s) applySnapshot(s);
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
    const hits = ray.intersectObjects(mannequinMgr.figures.map((f) => f.skinnedMesh), false);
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
    let n = 32 + 14 + 1 + propMgr.props.length * 18;
    for (const f of mannequinMgr.figures) n += 10 + Object.keys(f.bones).length * 7;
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
    sigCur[i++] = L.castShadow ? 1 : 0;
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
      sigCur[i++] = rp.x;
      sigCur[i++] = rp.y;
      sigCur[i++] = rp.z;
      sigCur[i++] = f.rootGroup.rotation.y;
      sigCur[i++] = f.rootGroup.scale.x;
      sigCur[i++] = f.headScale;
      sigCur[i++] = f.outline && f.outline.visible ? 1 : 0;
      sigCur[i++] = f.outline && f.outline.material ? f.outline.material.color.getHex() : 0;
      sigCur[i++] = f.muscleTension ?? 1;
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
      ui.showToast(`画面较卡，已自动降低实时渲染分辨率（${studioScene.renderer.getPixelRatio().toFixed(2)}×）`);
    }
  };

  function animate() {
    requestAnimationFrame(animate);
    studioScene.update();
    const now = performance.now();
    const { camChanged, sceneChanged } = sceneSignature();
    if (sceneChanged) studioScene.renderer.shadowMap.needsUpdate = true;
    const active = camChanged || sceneChanged || now - lastInputAt < 150;
    if (active) {
      watchFrameRate(now);
      studioScene.renderFast();
      viewCube.render();
      joints.updateOverlay();
      lastActiveAt = now;
      qualityPending = true;
    } else if (qualityPending && now - lastActiveAt > 200) {
      qualityPending = false;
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
    if (Object.keys(morphDict).length !== 18) {
      throw new Error(`Expected 18 pose-space corrective/muscle targets, got ${Object.keys(morphDict).length}`);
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
    if (visibleHandles.length !== 17) {
      throw new Error(`Expected 17 visible primary cyan handles, got ${visibleHandles.length}`);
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

    // Verify switching across all 8 models (Blender Studio v5 + legacy v1-v4)
    const switchOrder = [
      'studio_female',
      'male_anat',
      'female_anat',
      'male_pro',
      'female_pro',
      'male',
      'female',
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
    const figClean = ctx.mannequinMgr.getActiveFigure();
    ctx.mannequinMgr.resetFigurePose(figClean);
    ctx.lighting.applyPreset('studio_blue');
    ctx.studioScene.update();
    ctx.studioScene.render();
    ctx.joints.updateOverlay();

    // v7 Check 1: 48 pose presets, 20 hand presets, 24 props, and 50% pose blending interpolation
    if (POSE_PRESETS.length !== 48 || HAND_PRESETS.length !== 20 || Object.keys(PROP_CATALOG).length !== 24) {
      throw new Error(
        `Expected 48 poses, 20 hands & 24 props, got ${POSE_PRESETS.length}, ${HAND_PRESETS.length}, ${Object.keys(PROP_CATALOG).length}`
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

    // v7 Check 2: Hand focus mode exposes 15 finger handles and exits back to 17 body handles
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
    if (visibleFingerHandles !== 15 || restoredPrimaryHandles !== 17) {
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
      poseCards.length !== 48 ||
      handCards.length !== 20 ||
      propCards.length !== 24 ||
      badSubs !== 0 ||
      !poseCards[0].style.backgroundImage.includes('poses_atlas.webp') ||
      !handCards[0].style.backgroundImage.includes('hands_atlas.webp') ||
      !propCards[0].style.backgroundImage.includes('props_atlas.webp')
    ) {
      throw new Error(`Thumbnail UI grid validation failed: poses=${poseCards.length} hands=${handCards.length} props=${propCards.length} badSubs=${badSubs}`);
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
      modelsTested: 8,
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
    });
  } catch (err) {
    resultEl.dataset.status = 'FAIL';
    resultEl.textContent = err.message;
  }
  document.body.appendChild(resultEl);
}

bootstrap();
