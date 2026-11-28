import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

export const HANDLE_DEFS = [
  // 14 Cyan Circles
  { bone: 'head', label: '头部 Head', shape: 'circle', detail: false, offsetLocal: [0, 0.105, 0.055] },
  { bone: 'neck_01', label: '颈部 Neck', shape: 'circle', detail: false, offsetLocal: [0, 0.015, 0.055] },
  { bone: 'upperarm_r', label: '右肩 R.Shoulder', shape: 'circle', detail: false },
  { bone: 'upperarm_l', label: '左肩 L.Shoulder', shape: 'circle', detail: false },
  { bone: 'lowerarm_r', label: '右肘 R.Elbow', shape: 'circle', detail: false },
  { bone: 'lowerarm_l', label: '左肘 L.Elbow', shape: 'circle', detail: false },
  { bone: 'hand_r', label: '右手腕 R.Wrist', shape: 'circle', detail: false, ikChain: 'arm_r' },
  { bone: 'hand_l', label: '左手腕 L.Wrist', shape: 'circle', detail: false, ikChain: 'arm_l' },
  { bone: 'thigh_r', label: '右髋 R.Hip', shape: 'circle', detail: false, offsetLocal: [0, 0.01, 0.06] },
  { bone: 'thigh_l', label: '左髋 L.Hip', shape: 'circle', detail: false, offsetLocal: [0, 0.01, 0.06] },
  { bone: 'calf_r', label: '右膝 R.Knee', shape: 'circle', detail: false },
  { bone: 'calf_l', label: '左膝 L.Knee', shape: 'circle', detail: false },
  { bone: 'foot_r', label: '右踝 R.Ankle', shape: 'circle', detail: false, ikChain: 'leg_r' },
  { bone: 'foot_l', label: '左踝 L.Ankle', shape: 'circle', detail: false, ikChain: 'leg_l' },

  // 3 Cyan Squares (Torso centerline: chest -> abs -> navel/pelvis)
  { bone: 'spine_03', label: '上胸腔 Chest', shape: 'square', detail: false, offsetLocal: [0, 0.145, 0.085] },
  { bone: 'spine_01', label: '腰腹部 Waist', shape: 'square', detail: false, offsetLocal: [0, 0.015, 0.095] },
  { bone: 'pelvis', label: '骨盆重心 Pelvis', shape: 'square', detail: false, offsetLocal: [0, 0.045, 0.105] },

  // 4 Optional Detail Handles
  { bone: 'clavicle_r', label: '右锁骨 R.Clavicle', shape: 'circle', detail: true, offsetLocal: [0, 0.04, 0] },
  { bone: 'clavicle_l', label: '左锁骨 L.Clavicle', shape: 'circle', detail: true, offsetLocal: [0, 0.04, 0] },
  { bone: 'ball_r', label: '右前脚掌 R.Toe', shape: 'circle', detail: true, offsetLocal: [0, 0.02, 0] },
  { bone: 'ball_l', label: '左前脚掌 L.Toe', shape: 'circle', detail: true, offsetLocal: [0, 0.02, 0] },
];

const IK_CHAINS = {
  arm_l: { root: 'upperarm_l', mid: 'lowerarm_l', end: 'hand_l', isArm: true, side: 1 },
  arm_r: { root: 'upperarm_r', mid: 'lowerarm_r', end: 'hand_r', isArm: true, side: -1 },
  leg_l: { root: 'thigh_l', mid: 'calf_l', end: 'foot_l', isArm: false, side: 1 },
  leg_r: { root: 'thigh_r', mid: 'calf_r', end: 'foot_r', isArm: false, side: -1 },
};

/**
 * Biomechanical Swing-Twist Cone & 1-DOF Hinge Limits (degrees relative to bone rest frame).
 * x = flexion/pitch swing, z = abduction/lateral swing, y = axial twist around bone Y.
 */
export const SWING_TWIST_LIMITS = {
  spine_01: { x: [-22, 28], z: [-20, 20], y: [-20, 20], cone: true },
  spine_02: { x: [-20, 26], z: [-18, 18], y: [-20, 20], cone: true },
  spine_03: { x: [-22, 26], z: [-20, 20], y: [-22, 22], cone: true },
  neck_01: { x: [-32, 35], z: [-28, 28], y: [-38, 38], cone: true },
  head: { x: [-32, 38], z: [-26, 26], y: [-45, 45], cone: true },

  clavicle_l: { x: [-15, 18], z: [-12, 32], y: [-12, 12], cone: true },
  clavicle_r: { x: [-15, 18], z: [-32, 12], y: [-12, 12], cone: true },

  upperarm_l: { x: [-65, 135], z: [-35, 135], y: [-55, 65], cone: true },
  upperarm_r: { x: [-65, 135], z: [-135, 35], y: [-65, 55], cone: true },

  // Elbows are strict 1-DOF hinges (+X flexes forearm onto bicep, -38 deg reaches straight arm)
  lowerarm_l: { x: [-38, 105], z: [-2, 2], y: [0, 0], hinge: true, twistTarget: 'lowerarm_twist_l' },
  lowerarm_r: { x: [-38, 105], z: [-2, 2], y: [0, 0], hinge: true, twistTarget: 'lowerarm_twist_r' },
  lowerarm_twist_l: { x: [0, 0], z: [0, 0], y: [-80, 85] },
  lowerarm_twist_r: { x: [0, 0], z: [0, 0], y: [-85, 80] },

  hand_l: { x: [-60, 65], z: [-22, 28], y: [-12, 12], cone: true, twistTarget: 'lowerarm_twist_l' },
  hand_r: { x: [-60, 65], z: [-28, 22], y: [-12, 12], cone: true, twistTarget: 'lowerarm_twist_r' },

  thigh_l: { x: [-115, 42], z: [-25, 58], y: [-35, 42], cone: true },
  thigh_r: { x: [-115, 42], z: [-58, 25], y: [-42, 35], cone: true },

  // Knees are strict 1-DOF hinges (+X bends shin backward toward -Z)
  calf_l: { x: [0, 142], z: [-2, 2], y: [-10, 10], hinge: true },
  calf_r: { x: [0, 142], z: [-2, 2], y: [-10, 10], hinge: true },

  foot_l: { x: [-40, 48], z: [-20, 20], y: [-18, 18], cone: true },
  foot_r: { x: [-40, 48], z: [-20, 20], y: [-18, 18], cone: true },
  ball_l: { x: [-45, 30], z: [-10, 10], y: [-8, 8], hinge: true },
  ball_r: { x: [-45, 30], z: [-10, 10], y: [-8, 8], hinge: true },
};

const _tmpV1 = new THREE.Vector3();

/**
 * Decompose deltaQ around local Y = (0,1,0) into swing (tilt in XZ) and twist (axial Y).
 */
export function decomposeSwingTwistY(deltaQ) {
  const q = deltaQ.clone().normalize();
  if (q.w < 0) q.set(-q.x, -q.y, -q.z, -q.w);

  // Twist around Y = (0, 1, 0)
  const tLen = Math.hypot(q.y, q.w);
  const twistQ = tLen > 1e-7
    ? new THREE.Quaternion(0, q.y / tLen, 0, q.w / tLen)
    : new THREE.Quaternion();
  const twistRad = 2 * Math.atan2(twistQ.y, twistQ.w);

  // Swing = deltaQ * inv(twistQ)
  const swingQ = q.clone().multiply(twistQ.clone().invert()).normalize();
  if (swingQ.w < 0) swingQ.set(-swingQ.x, -swingQ.y, -swingQ.z, -swingQ.w);

  const sLen = Math.hypot(swingQ.x, swingQ.z);
  const swingRad = 2 * Math.atan2(sLen, swingQ.w);
  const tx = sLen > 1e-6 ? THREE.MathUtils.radToDeg((swingRad * swingQ.x) / sLen) : 0;
  const tz = sLen > 1e-6 ? THREE.MathUtils.radToDeg((swingRad * swingQ.z) / sLen) : 0;
  const ty = THREE.MathUtils.radToDeg(twistRad);

  return { tx, ty, tz };
}

export function composeSwingTwistY(txDeg, tyDeg, tzDeg) {
  const radX = THREE.MathUtils.degToRad(txDeg);
  const radZ = THREE.MathUtils.degToRad(tzDeg);
  const radY = THREE.MathUtils.degToRad(tyDeg);
  const swingAng = Math.hypot(radX, radZ);

  const swingQ = new THREE.Quaternion();
  if (swingAng > 1e-6) {
    const half = swingAng * 0.5;
    const s = Math.sin(half) / swingAng;
    swingQ.set(radX * s, 0, radZ * s, Math.cos(half));
  }

  const twistQ = new THREE.Quaternion(0, Math.sin(radY * 0.5), 0, Math.cos(radY * 0.5));
  return swingQ.multiply(twistQ).normalize();
}

export class JointController {
  constructor(studioScene, mannequinMgr, overlayEl, { onSelect, onTransform, onCommit }) {
    this.studioScene = studioScene;
    this.mannequinMgr = mannequinMgr;
    this.overlayEl = overlayEl;
    this.onSelect = onSelect;
    this.onTransform = onTransform;
    this.onCommit = onCommit;

    this.handlesVisible = true;
    this.detailVisible = false;
    this.gizmoVisible = true;
    this.ikEnabled = true;
    this.limitsEnabled = true;
    this.pelvisDragMove = false;
    this.selectedBoneName = null;
    this.poleAngles = { arm_l: 0, arm_r: 0, leg_l: 0, leg_r: 0 };

    this.transformControls = new TransformControls(studioScene.camera, studioScene.canvas);
    this.transformControls.setMode('rotate');
    this.transformControls.setSpace('local');
    this.transformControls.setSize(0.68);
    this.transformControls.visible = false;
    this.transformControls.enabled = false;
    studioScene.scene.add(this.transformControls);

    this.transformControls.addEventListener('dragging-changed', (e) => {
      this.studioScene.controls.enabled = !e.value;
      if (!e.value && this.onCommit) {
        this.onCommit();
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig || !this.selectedBoneName) return;
      if (this.limitsEnabled && this.transformControls.mode === 'rotate') {
        this.clampBoneSwingTwist(fig, this.selectedBoneName);
      } else {
        this.mannequinMgr.updateTwistBones(fig);
      }
      fig.rootGroup.updateMatrixWorld(true);
      if (this.onTransform) this.onTransform(this.selectedBoneName);
    });

    this._buildOverlayHandles();
    this._bindCanvasPick();
  }

  _buildOverlayHandles() {
    this.handleMap = new Map();
    for (const def of HANDLE_DEFS) {
      const el = document.createElement('div');
      el.className = `joint-handle ${def.shape}${def.detail ? ' detail' : ''}`;
      el.dataset.bone = def.bone;

      const tag = document.createElement('span');
      tag.className = 'joint-tag';
      tag.textContent = def.label;
      el.appendChild(tag);

      this._attachHandleDrag(el, def);
      this.overlayEl.appendChild(el);
      this.handleMap.set(def.bone, { def, el });
    }
  }

  _attachHandleDrag(el, def) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    let ikPlane = new THREE.Plane();
    let ikStartTarget = new THREE.Vector3();
    let raycaster = new THREE.Raycaster();
    let ndc = new THREE.Vector2();

    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      if (e.button !== 0) return;
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig) return;

      this.selectJoint(def.bone);
      dragging = true;
      moved = false;
      startX = e.clientX;
      startY = e.clientY;
      lastX = e.clientX;
      lastY = e.clientY;
      this.studioScene.controls.enabled = false;
      el.setPointerCapture(e.pointerId);

      const bone = fig.bones[def.bone];
      if (bone) {
        bone.getWorldPosition(ikStartTarget);
        const camDir = new THREE.Vector3();
        this.studioScene.camera.getWorldDirection(camDir);
        ikPlane.setFromNormalAndCoplanarPoint(camDir, ikStartTarget);
      }
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 4) return;
      moved = true;
      lastX = e.clientX;
      lastY = e.clientY;

      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig) return;
      const bone = fig.bones[def.bone];
      if (!bone) return;

      if (def.ikChain && this.ikEnabled) {
        const rect = this.studioScene.canvas.getBoundingClientRect();
        ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
        raycaster.setFromCamera(ndc, this.studioScene.camera);
        const hitPt = new THREE.Vector3();
        if (raycaster.ray.intersectPlane(ikPlane, hitPt)) {
          this.solveTwoBoneIK(fig, def.ikChain, hitPt);
        }
      } else if (def.bone === 'pelvis' && this.pelvisDragMove) {
        const cam = this.studioScene.camera;
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
        const dist = cam.position.distanceTo(fig.rootGroup.position);
        const factor = dist * 0.0014;
        bone.position.addScaledVector(right, dx * factor);
        bone.position.addScaledVector(up, -dy * factor);
        fig.rootGroup.updateMatrixWorld(true);
      } else {
        this._rotateBoneScreenSpace(fig, def.bone, dx, dy);
      }

      if (this.onTransform) this.onTransform(def.bone);
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      this.studioScene.controls.enabled = true;
      if (moved && this.onCommit) {
        this.onCommit();
      }
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  _bindCanvasPick() {
    const canvas = this.studioScene.canvas;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    canvas.addEventListener('pointerdown', (e) => {
      downX = e.clientX;
      downY = e.clientY;
    });

    canvas.addEventListener('pointerup', (e) => {
      if (e.button !== 0) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      if (this.transformControls.dragging) return;

      const rect = canvas.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, this.studioScene.camera);

      const meshes = this.mannequinMgr.figures.map((f) => f.skinnedMesh);
      const hits = raycaster.intersectObjects(meshes, false);
      if (hits.length > 0) {
        const hitMesh = hits[0].object;
        const fig = this.mannequinMgr.figures.find((f) => f.skinnedMesh === hitMesh);
        if (fig && fig.id !== this.mannequinMgr.activeFigureId) {
          this.mannequinMgr.setActiveFigure(fig.id);
          this.deselectJoint();
          if (this.onSelect) this.onSelect(null);
        }
      }
    });
  }

  _rotateBoneScreenSpace(fig, boneName, dx, dy) {
    const lim = SWING_TWIST_LIMITS[boneName];

    // 1-DOF hinges (elbows & knees): map drag cleanly along flexion X, and horizontal drag on elbow to forearm twist
    if (lim && lim.hinge && this.limitsEnabled) {
      const bone = fig.bones[boneName];
      const restQ = fig.restQuats[boneName];
      if (!bone || !restQ) return;
      const dq = restQ.clone().invert().multiply(bone.quaternion).normalize();
      const st = decomposeSwingTwistY(dq);
      const flexDelta = (boneName.startsWith('calf_') ? dy : -dy) * 0.55;
      st.tx += flexDelta;
      bone.quaternion.copy(restQ).multiply(composeSwingTwistY(st.tx, 0, 0)).normalize();

      if (lim.twistTarget && fig.bones[lim.twistTarget]) {
        const tb = fig.bones[lim.twistTarget];
        const trq = fig.restQuats[lim.twistTarget];
        const tdq = trq.clone().invert().multiply(tb.quaternion).normalize();
        const tst = decomposeSwingTwistY(tdq);
        tst.ty += dx * 0.55;
        tb.quaternion.copy(trq).multiply(composeSwingTwistY(0, tst.ty, 0)).normalize();
      }
      this.clampBoneSwingTwist(fig, boneName);
      fig.rootGroup.updateMatrixWorld(true);
      return;
    }

    const cam = this.studioScene.camera;
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion).normalize();
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion).normalize();

    const angleY = dx * 0.0082;
    const angleX = dy * 0.0082;

    const worldDelta = new THREE.Quaternion()
      .setFromAxisAngle(camUp, angleY)
      .multiply(new THREE.Quaternion().setFromAxisAngle(camRight, angleX));

    if (boneName === 'spine_01' && fig.bones.spine_02) {
      const half = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), worldDelta, 0.52);
      this._applyWorldDeltaToBone(fig, 'spine_01', half);
      this._applyWorldDeltaToBone(fig, 'spine_02', half);
      return;
    }

    this._applyWorldDeltaToBone(fig, boneName, worldDelta);
  }

  _applyWorldDeltaToBone(fig, boneName, worldDelta) {
    const bone = fig.bones[boneName];
    if (!bone || !bone.parent) return;
    fig.rootGroup.updateMatrixWorld(true);

    const parentWorldQ = new THREE.Quaternion();
    bone.parent.getWorldQuaternion(parentWorldQ);
    const curWorldQ = new THREE.Quaternion();
    bone.getWorldQuaternion(curWorldQ);

    const nextWorldQ = worldDelta.clone().multiply(curWorldQ).normalize();
    const nextLocalQ = parentWorldQ.clone().invert().multiply(nextWorldQ).normalize();
    bone.quaternion.copy(nextLocalQ);

    if (this.limitsEnabled) {
      this.clampBoneSwingTwist(fig, boneName);
    } else {
      this.mannequinMgr.updateTwistBones(fig);
    }
    fig.rootGroup.updateMatrixWorld(true);
  }

  /**
   * True biomechanical Swing-Twist Cone & 1-DOF Hinge constraint + Scapulohumeral clavicle rhythm.
   */
  clampBoneSwingTwist(fig, boneName) {
    const lim = SWING_TWIST_LIMITS[boneName];
    const bone = fig.bones[boneName];
    const restQ = fig.restQuats[boneName];
    if (!lim || !bone || !restQ) {
      this.mannequinMgr.updateTwistBones(fig);
      return;
    }

    const deltaQ = restQ.clone().invert().multiply(bone.quaternion).normalize();
    let { tx, ty, tz } = decomposeSwingTwistY(deltaQ);

    // Route disallowed axial twist from hinge/wrist onto forearm pronation/supination
    if (lim.twistTarget && fig.bones[lim.twistTarget]) {
      const excessY = ty - Math.max(lim.y[0], Math.min(lim.y[1], ty));
      if (Math.abs(excessY) > 0.01) {
        const tb = fig.bones[lim.twistTarget];
        const trq = fig.restQuats[lim.twistTarget];
        const tdq = trq.clone().invert().multiply(tb.quaternion).normalize();
        const tst = decomposeSwingTwistY(tdq);
        const tLim = SWING_TWIST_LIMITS[lim.twistTarget];
        const nextTY = Math.max(tLim.y[0], Math.min(tLim.y[1], tst.ty + excessY));
        tb.quaternion.copy(trq).multiply(composeSwingTwistY(0, nextTY, 0)).normalize();
      }
    }

    // Clamp axial twist
    ty = Math.max(lim.y[0], Math.min(lim.y[1], ty));

    // Clamp swing (box + asymmetric elliptical cone so diagonal poses never exceed anatomical bounds)
    if (lim.hinge) {
      tx = Math.max(lim.x[0], Math.min(lim.x[1], tx));
      tz = Math.max(lim.z[0], Math.min(lim.z[1], tz));
    } else {
      tx = Math.max(lim.x[0], Math.min(lim.x[1], tx));
      tz = Math.max(lim.z[0], Math.min(lim.z[1], tz));
      if (lim.cone) {
        const rx = tx >= 0 ? Math.max(1, lim.x[1]) : Math.max(1, -lim.x[0]);
        const rz = tz >= 0 ? Math.max(1, lim.z[1]) : Math.max(1, -lim.z[0]);
        const ell = Math.hypot(tx / rx, tz / rz);
        if (ell > 1.0) {
          tx /= ell;
          tz /= ell;
        }
      }
    }

    bone.quaternion.copy(restQ).multiply(composeSwingTwistY(tx, ty, tz)).normalize();

    // Scapulohumeral rhythm: lifting upperarm naturally elevates clavicle
    if (boneName === 'upperarm_l' || boneName === 'upperarm_r') {
      const s = boneName.endsWith('_l') ? 'l' : 'r';
      const clav = fig.bones[`clavicle_${s}`];
      const clavRest = fig.restQuats[`clavicle_${s}`];
      if (clav && clavRest) {
        const elev = s === 'l' ? Math.max(0, tz - 10) : Math.max(0, -tz - 10);
        const fwd = Math.max(0, tx - 20);
        const clavZ = (s === 'l' ? 1 : -1) * Math.min(26, elev * 0.24);
        const clavY = (s === 'l' ? -1 : 1) * Math.min(12, fwd * 0.12);
        clav.quaternion.copy(clavRest).multiply(composeSwingTwistY(0, clavY, clavZ)).normalize();
      }
    }

    this.mannequinMgr.updateTwistBones(fig);
  }

  /**
   * Analytic 2-Bone Limb IK with biomechanical Swing-Twist clamping and natural wrist/ankle handling.
   */
  solveTwoBoneIK(fig, chainKey, targetWorldPos) {
    const spec = IK_CHAINS[chainKey];
    if (!spec) return;
    const rootBone = fig.bones[spec.root];
    const midBone = fig.bones[spec.mid];
    const endBone = fig.bones[spec.end];
    if (!rootBone || !midBone || !endBone) return;

    fig.rootGroup.updateMatrixWorld(true);
    const savedEndWorldQ = new THREE.Quaternion();
    endBone.getWorldQuaternion(savedEndWorldQ);

    const A = new THREE.Vector3();
    const B = new THREE.Vector3();
    const C = new THREE.Vector3();
    rootBone.getWorldPosition(A);
    midBone.getWorldPosition(B);
    endBone.getWorldPosition(C);

    const L1 = A.distanceTo(B);
    const L2 = B.distanceTo(C);
    const toTarget = targetWorldPos.clone().sub(A);
    const rawDist = toTarget.length();
    if (rawDist < 1e-4) return;

    const minDist = Math.abs(L1 - L2) + 0.03;
    const maxDist = L1 + L2 - 0.008;
    const d = Math.max(minDist, Math.min(maxDist, rawDist));
    const dirAT = toTarget.normalize();

    const pelvisWorldQ = new THREE.Quaternion();
    (fig.bones.pelvis || fig.rootGroup).getWorldQuaternion(pelvisWorldQ);
    const figFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(pelvisWorldQ).normalize();
    const figRight = new THREE.Vector3(1, 0, 0).applyQuaternion(pelvisWorldQ).normalize();

    let pole = spec.isArm
      ? figFwd.clone().multiplyScalar(-0.85).addScaledVector(figRight, spec.side * 0.45)
      : figFwd.clone();

    const poleDeg = this.poleAngles[chainKey] || 0;
    if (Math.abs(poleDeg) > 0.1) {
      pole.applyAxisAngle(dirAT, THREE.MathUtils.degToRad(poleDeg));
    }

    const polePerp = pole.clone().addScaledVector(dirAT, -pole.dot(dirAT));
    if (polePerp.lengthSq() < 1e-5) {
      polePerp.set(0, 0, spec.isArm ? -1 : 1);
      polePerp.addScaledVector(dirAT, -polePerp.dot(dirAT));
    }
    polePerp.normalize();

    const cosAlpha = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
    const sinAlpha = Math.sqrt(Math.max(0, 1 - cosAlpha * cosAlpha));

    const desiredB = A.clone()
      .addScaledVector(dirAT, L1 * cosAlpha)
      .addScaledVector(polePerp, L1 * sinAlpha);
    const desiredC = A.clone().addScaledVector(dirAT, d);

    // 1. Align upper segment (A -> B) to (A -> desiredB)
    const curAB = B.clone().sub(A).normalize();
    const newAB = desiredB.clone().sub(A).normalize();
    const q1 = new THREE.Quaternion().setFromUnitVectors(curAB, newAB);
    this._rotateWorldUnclamped(fig, rootBone, q1);
    fig.rootGroup.updateMatrixWorld(true);

    // 2. Align bend plane around newAB so mid-joint flexes along polePerp
    midBone.getWorldPosition(B);
    endBone.getWorldPosition(C);
    const curBC = C.clone().sub(B).normalize();
    const newBC = desiredC.clone().sub(B).normalize();

    const curPerp = curBC.clone().addScaledVector(newAB, -curBC.dot(newAB));
    const newPerp = newBC.clone().addScaledVector(newAB, -newBC.dot(newAB));
    if (curPerp.lengthSq() > 1e-5 && newPerp.lengthSq() > 1e-5) {
      curPerp.normalize();
      newPerp.normalize();
      const dot = Math.max(-1, Math.min(1, curPerp.dot(newPerp)));
      let twistAngle = Math.acos(dot);
      const cross = new THREE.Vector3().crossVectors(curPerp, newPerp);
      if (cross.dot(newAB) < 0) twistAngle = -twistAngle;
      const qTwist = new THREE.Quaternion().setFromAxisAngle(newAB, twistAngle);
      this._rotateWorldUnclamped(fig, rootBone, qTwist);
      fig.rootGroup.updateMatrixWorld(true);
    }

    // 3. Align lower segment (B -> C) to (B -> desiredC)
    midBone.getWorldPosition(B);
    endBone.getWorldPosition(C);
    const curBC2 = C.clone().sub(B).normalize();
    const newBC2 = desiredC.clone().sub(B).normalize();
    const q2 = new THREE.Quaternion().setFromUnitVectors(curBC2, newBC2);
    this._rotateWorldUnclamped(fig, midBone, q2);
    fig.rootGroup.updateMatrixWorld(true);

    // 4. Keep hand natural relative to forearm (never snap backwards); level foot softly only near floor
    if (!spec.isArm && C.y < 0.24 && endBone.parent) {
      const endParentWorldQ = new THREE.Quaternion();
      endBone.parent.getWorldQuaternion(endParentWorldQ);
      const curEndWQ = new THREE.Quaternion();
      endBone.getWorldQuaternion(curEndWQ);
      const blendedWQ = curEndWQ.slerp(savedEndWorldQ, 0.55).normalize();
      endBone.quaternion.copy(endParentWorldQ.invert().multiply(blendedWQ).normalize());
    }

    // 5. Enforce anatomical Swing-Twist limits & distribute twist to roll bones
    if (this.limitsEnabled) {
      this.clampBoneSwingTwist(fig, spec.root);
      this.clampBoneSwingTwist(fig, spec.mid);
      this.clampBoneSwingTwist(fig, spec.end);
    } else {
      this.mannequinMgr.updateTwistBones(fig);
    }

    fig.rootGroup.updateMatrixWorld(true);
  }

  _rotateWorldUnclamped(fig, bone, worldDelta) {
    if (!bone.parent) return;
    const pwq = new THREE.Quaternion();
    bone.parent.getWorldQuaternion(pwq);
    const cwq = new THREE.Quaternion();
    bone.getWorldQuaternion(cwq);
    bone.quaternion.copy(pwq.invert().multiply(worldDelta).multiply(cwq).normalize());
  }

  selectJoint(boneName) {
    const fig = this.mannequinMgr.getActiveFigure();
    this.selectedBoneName = boneName;

    for (const [b, item] of this.handleMap.entries()) {
      item.el.classList.toggle('active', b === boneName);
    }

    if (!boneName || !fig || !fig.bones[boneName]) {
      this.transformControls.detach();
      this.transformControls.visible = false;
      this.transformControls.enabled = false;
      if (this.onSelect) this.onSelect(null);
      return;
    }

    const bone = fig.bones[boneName];
    if (boneName !== 'pelvis') {
      this.transformControls.setMode('rotate');
    } else {
      this.transformControls.setMode(this.pelvisDragMove ? 'translate' : 'rotate');
    }
    this.transformControls.attach(bone);
    this.transformControls.visible = this.gizmoVisible;
    this.transformControls.enabled = this.gizmoVisible;

    if (this.onSelect) this.onSelect(boneName);
  }

  deselectJoint() {
    this.selectJoint(null);
  }

  togglePelvisMode() {
    this.pelvisDragMove = !this.pelvisDragMove;
    if (this.selectedBoneName === 'pelvis') {
      this.transformControls.setMode(this.pelvisDragMove ? 'translate' : 'rotate');
    }
    return this.pelvisDragMove;
  }

  getSelectedRelativeEulerDeg() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || !this.selectedBoneName) return { x: 0, y: 0, z: 0 };
    const bone = fig.bones[this.selectedBoneName];
    const restQ = fig.restQuats[this.selectedBoneName];
    if (!bone || !restQ) return { x: 0, y: 0, z: 0 };

    const deltaQ = restQ.clone().invert().multiply(bone.quaternion).normalize();
    const { tx, ty, tz } = decomposeSwingTwistY(deltaQ);
    return {
      x: Math.round(tx),
      y: Math.round(ty),
      z: Math.round(tz),
    };
  }

  setSelectedRelativeEulerDeg(xDeg, yDeg, zDeg) {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || !this.selectedBoneName) return;
    const bone = fig.bones[this.selectedBoneName];
    const restQ = fig.restQuats[this.selectedBoneName];
    if (!bone || !restQ) return;

    bone.quaternion.copy(restQ).multiply(composeSwingTwistY(xDeg, yDeg, zDeg)).normalize();
    if (this.limitsEnabled) {
      this.clampBoneSwingTwist(fig, this.selectedBoneName);
    } else {
      this.mannequinMgr.updateTwistBones(fig);
    }
    fig.rootGroup.updateMatrixWorld(true);
  }

  resetSelectedJoint() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || !this.selectedBoneName) return;
    const bone = fig.bones[this.selectedBoneName];
    if (!bone) return;
    bone.quaternion.copy(fig.restQuats[this.selectedBoneName]);
    bone.position.copy(fig.restPos[this.selectedBoneName]);
    if (this.selectedBoneName === 'spine_01' && fig.bones.spine_02) {
      fig.bones.spine_02.quaternion.copy(fig.restQuats.spine_02);
    }
    const lim = SWING_TWIST_LIMITS[this.selectedBoneName];
    if (lim && lim.twistTarget && fig.bones[lim.twistTarget]) {
      fig.bones[lim.twistTarget].quaternion.copy(fig.restQuats[lim.twistTarget]);
    }
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
  }

  mirrorSelectedToOpposite() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || !this.selectedBoneName) return false;
    const name = this.selectedBoneName;
    let opp = null;
    if (name.endsWith('_l')) opp = name.slice(0, -2) + '_r';
    else if (name.endsWith('_r')) opp = name.slice(0, -2) + '_l';
    if (!opp || !fig.bones[opp]) return false;

    this._mirrorBonePair(fig, name, opp);
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    return true;
  }

  flipEntirePose() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;
    fig.rootGroup.updateMatrixWorld(true);

    const worldDeltas = {};
    for (const [name, bone] of Object.entries(fig.bones)) {
      if (name === 'Root') continue;
      const curWQ = new THREE.Quaternion();
      bone.getWorldQuaternion(curWQ);
      worldDeltas[name] = curWQ.multiply(fig.restWorldQuats[name].clone().invert()).normalize();
    }

    for (const name of Object.keys(fig.bones)) {
      if (name === 'Root') continue;
      let srcName = name;
      if (name.endsWith('_l')) srcName = name.slice(0, -2) + '_r';
      else if (name.endsWith('_r')) srcName = name.slice(0, -2) + '_l';

      const srcD = worldDeltas[srcName];
      if (!srcD) continue;
      const mirroredD = new THREE.Quaternion(srcD.x, -srcD.y, -srcD.z, srcD.w).normalize();
      const targetWorldQ = mirroredD.multiply(fig.restWorldQuats[name]).normalize();

      const bone = fig.bones[name];
      if (bone.parent) {
        bone.parent.updateMatrixWorld(true);
        const pwq = new THREE.Quaternion();
        bone.parent.getWorldQuaternion(pwq);
        bone.quaternion.copy(pwq.invert().multiply(targetWorldQ).normalize());
        bone.updateMatrixWorld(true);
      }
    }
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
  }

  _mirrorBonePair(fig, srcName, dstName) {
    fig.rootGroup.updateMatrixWorld(true);
    const srcBone = fig.bones[srcName];
    const dstBone = fig.bones[dstName];
    const curWQ = new THREE.Quaternion();
    srcBone.getWorldQuaternion(curWQ);

    const deltaW = curWQ.multiply(fig.restWorldQuats[srcName].clone().invert()).normalize();
    const mirroredW = new THREE.Quaternion(deltaW.x, -deltaW.y, -deltaW.z, deltaW.w).normalize();
    const targetDstWQ = mirroredW.multiply(fig.restWorldQuats[dstName]).normalize();

    if (dstBone.parent) {
      const pwq = new THREE.Quaternion();
      dstBone.parent.getWorldQuaternion(pwq);
      dstBone.quaternion.copy(pwq.invert().multiply(targetDstWQ).normalize());
    }
  }

  setHandlesVisible(visible) {
    this.handlesVisible = visible;
    this.overlayEl.classList.toggle('hidden', !visible);
  }

  setDetailVisible(visible) {
    this.detailVisible = visible;
  }

  setGizmoVisible(visible) {
    this.gizmoVisible = visible;
    if (this.selectedBoneName) {
      this.transformControls.visible = visible;
      this.transformControls.enabled = visible;
    }
  }

  updateCameraReference() {
    this.transformControls.camera = this.studioScene.camera;
  }

  updateOverlay() {
    if (!this.handlesVisible) return;
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;

    const cam = this.studioScene.camera;
    const w = window.innerWidth;
    const h = window.innerHeight;
    fig.rootGroup.updateMatrixWorld(true);

    for (const [boneName, item] of this.handleMap.entries()) {
      const { def, el } = item;
      if (def.detail && !this.detailVisible) {
        el.style.display = 'none';
        continue;
      }
      const anchorBone = boneName === 'spine_01' && fig.bones.spine_02 ? fig.bones.spine_02 : fig.bones[boneName];
      if (!anchorBone) {
        el.style.display = 'none';
        continue;
      }

      _tmpV1.set(0, 0, 0);
      if (def.offsetLocal) {
        _tmpV1.set(def.offsetLocal[0], def.offsetLocal[1], def.offsetLocal[2]);
      }
      _tmpV1.applyMatrix4(anchorBone.matrixWorld);
      _tmpV1.project(cam);

      if (_tmpV1.z > 1.0 || _tmpV1.z < -1.0) {
        el.style.display = 'none';
        continue;
      }

      const sx = (_tmpV1.x * 0.5 + 0.5) * w;
      const sy = (-_tmpV1.y * 0.5 + 0.5) * h;
      el.style.display = 'block';
      el.style.left = `${sx.toFixed(1)}px`;
      el.style.top = `${sy.toFixed(1)}px`;
    }
  }
}
