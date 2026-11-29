import * as THREE from 'three';
import { StudioScene } from './scene.js';
import { StudioLighting } from './lighting.js';
import { ViewCube } from './viewcube.js';
import { MannequinManager, DEFAULT_MODEL, modelKeyFor, MODEL_CATALOG, patchShaderForDQS } from './mannequin.js';
import { JointController, composeSwingTwistY } from './joints.js';
import { HistoryManager } from './history.js';
import { StudioUI } from './ui.js';
import { applyPosePreset, applyHandState, HAND_PRESETS } from './presets.js';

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
  const history = new HistoryManager(60);

  let ui = null;
  let lighting = null;
  let joints = null;

  const captureSnapshot = () => ({
    mannequins: mannequinMgr.exportAllSnapshot(),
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
      // Reconcile figure count and gender if undo crossed a gender switch or add/remove
      while (mannequinMgr.figures.length > targetFigs.length && mannequinMgr.figures.length > 1) {
        mannequinMgr.removeExtraFigures();
      }
      for (let i = 0; i < targetFigs.length; i++) {
        const targetModel = targetFigs[i].pose.modelKey || (targetFigs[i].pose.gender === 'female' ? 'studio_female' : 'studio_male');
        if (i >= mannequinMgr.figures.length) {
          await mannequinMgr.addSecondFigure(targetModel);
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
  };

  lighting = new StudioLighting(studioScene, (state, commit) => {
    if (ui) ui.syncLightingControls();
    if (commit) history.push(captureSnapshot());
  });

  joints = new JointController(studioScene, mannequinMgr, overlayEl, {
    onSelect: () => {
      if (ui) {
        ui.syncGenderButtons();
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
    await mannequinMgr.spawnPrimary(initModel);
    loadingEl.classList.add('hidden');
  } catch (err) {
    loadingText.textContent = `模型加载失败：${err.message}`;
    runtimeErrors.push(err.message);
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
  if (params.get('outline') === '1') mannequinMgr.setOutlineVisible(true);
  if (params.get('hud') === '0') {
    ui.hudLayer.classList.add('ui-hidden');
    joints.setHandlesVisible(false);
    joints.setGizmoVisible(false);
    lighting.setGizmoVisible(false);
  }
  history.reset(captureSnapshot());
  // Debug/automation handle (used by tools/verify_app.py and manual console inspection)
  window.__poseStudio = { THREE, studioScene, mannequinMgr, joints, history, ui, lighting };
  ui.syncLightingControls();
  ui.syncGenderButtons();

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
      joints.deselectJoint();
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

  // Cheap change detection: camera matrices + every bone transform + light direction/strength
  let sigPrev = new Float32Array(0);
  let sigCur = new Float32Array(0);
  const sceneSignature = () => {
    const cam = studioScene.camera;
    let n = 32 + 8;
    for (const f of mannequinMgr.figures) n += 8 + Object.keys(f.bones).length * 7;
    if (sigCur.length !== n) sigCur = new Float32Array(n);
    let i = 0;
    const me = cam.matrixWorld.elements;
    const pe = cam.projectionMatrix.elements;
    for (let k = 0; k < 16; k++) sigCur[i++] = me[k];
    for (let k = 0; k < 16; k++) sigCur[i++] = pe[k];
    const L = lighting.keyLight;
    sigCur[i++] = L.position.x;
    sigCur[i++] = L.position.y;
    sigCur[i++] = L.position.z;
    sigCur[i++] = L.intensity;
    sigCur[i++] = lighting.rimLight.intensity;
    sigCur[i++] = lighting.hemiLight.intensity;
    sigCur[i++] = L.castShadow ? 1 : 0;
    sigCur[i++] = mannequinMgr.figures.length;
    for (const f of mannequinMgr.figures) {
      const rp = f.rootGroup.position;
      sigCur[i++] = f.skinnedMesh.id;
      sigCur[i++] = rp.x;
      sigCur[i++] = rp.y;
      sigCur[i++] = rp.z;
      sigCur[i++] = f.rootGroup.scale.x;
      sigCur[i++] = f.headScale;
      sigCur[i++] = 0;
      sigCur[i++] = 0;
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

    if (ctx.runtimeErrors.length > 0) {
      throw new Error(`Runtime errors: ${ctx.runtimeErrors.join('; ')}`);
    }

    // Restore clean default A-Pose
    await ctx.mannequinMgr.switchActiveModel('studio_male');
    ctx.mannequinMgr.resetFigurePose(ctx.mannequinMgr.getActiveFigure());
    ctx.lighting.applyPreset('studio_blue');
    ctx.studioScene.update();
    ctx.studioScene.render();
    ctx.joints.updateOverlay();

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
    });
  } catch (err) {
    resultEl.dataset.status = 'FAIL';
    resultEl.textContent = err.message;
  }
  document.body.appendChild(resultEl);
}

bootstrap();
