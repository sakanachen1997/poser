import * as THREE from 'three';
import { StudioScene } from './scene.js';
import { StudioLighting } from './lighting.js';
import { ViewCube } from './viewcube.js';
import { MannequinManager } from './mannequin.js';
import { JointController } from './joints.js';
import { HistoryManager } from './history.js';
import { StudioUI } from './ui.js';
import { applyPosePreset, applyHandState } from './presets.js';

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
        const targetGender = targetFigs[i].pose.gender;
        if (i >= mannequinMgr.figures.length) {
          await mannequinMgr.addSecondFigure(targetGender);
        } else if (mannequinMgr.figures[i].gender !== targetGender) {
          mannequinMgr.setActiveFigure(mannequinMgr.figures[i].id);
          await mannequinMgr.switchActiveGender(targetGender);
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
  const initGender = params.get('gender') === 'female' ? 'female' : 'male';
  const initPose = params.get('pose');

  try {
    await mannequinMgr.spawnPrimary(initGender);
    loadingEl.classList.add('hidden');
  } catch (err) {
    loadingText.textContent = `模型加载失败：${err.message}`;
    runtimeErrors.push(err.message);
    return;
  }

  // Slight natural relaxed curl on default A-pose fingers
  applyHandState(mannequinMgr.getActiveFigure(), 'both', [14, 16, 22, 28, 34], 15);
  if (initPose) {
    applyPosePreset(mannequinMgr, mannequinMgr.getActiveFigure(), initPose);
  }
  history.reset(captureSnapshot());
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
    if (!figMale || Object.keys(figMale.bones).length !== 53) {
      throw new Error(`Expected 53 bones, got ${figMale ? Object.keys(figMale.bones).length : 0}`);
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

    // Switch to Female preserving pose
    await ctx.mannequinMgr.switchActiveGender('female');
    const figFemale = ctx.mannequinMgr.getActiveFigure();
    if (!figFemale || figFemale.gender !== 'female') {
      throw new Error('Failed to switch to female mannequin');
    }

    // Apply dynamic preset + light rotation + PNG export check
    applyPosePreset(ctx.mannequinMgr, figFemale, 'hero_hips');
    ctx.lighting.setState({ azimuth: -35, elevation: 55 }, true);
    const pngData = ctx.studioScene.capturePNG({ transparent: false });
    if (!pngData.startsWith('data:image/png;base64,')) {
      throw new Error('PNG capture failed');
    }

    if (ctx.runtimeErrors.length > 0) {
      throw new Error(`Runtime errors: ${ctx.runtimeErrors.join('; ')}`);
    }

    // Restore clean Male A-Pose if ?pose=female isn't requested
    await ctx.mannequinMgr.switchActiveGender('male');
    ctx.mannequinMgr.resetFigurePose(ctx.mannequinMgr.getActiveFigure());
    ctx.lighting.applyPreset('studio_blue');
    ctx.studioScene.update();
    ctx.studioScene.render();
    ctx.joints.updateOverlay();

    resultEl.dataset.status = 'PASS';
    resultEl.textContent = JSON.stringify({
      status: 'PASS',
      bones: Object.keys(figFemale.bones).length,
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
