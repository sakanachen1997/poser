import * as THREE from 'three';
import { StudioScene } from './scene.js';
import { StudioLighting } from './lighting.js';
import { ViewCube } from './viewcube.js';
import { MannequinManager, DEFAULT_MODEL, modelKeyFor, MODEL_CATALOG } from './mannequin.js';
import { JointController } from './joints.js';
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
    }
  });

  function animate() {
    requestAnimationFrame(animate);
    studioScene.update();
    studioScene.render();
    viewCube.render();
    joints.updateOverlay();
  }
  animate();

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
    });
  } catch (err) {
    resultEl.dataset.status = 'FAIL';
    resultEl.textContent = err.message;
  }
  document.body.appendChild(resultEl);
}

bootstrap();
