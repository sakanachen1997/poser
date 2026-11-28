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

// Anatomical relative limits (degrees around bone rest local axes)
const BONE_LIMITS_DEG = {
  neck_01: { x: [-55, 55], y: [-65, 65], z: [-42, 42] },
  head: { x: [-48, 52], y: [-70, 70], z: [-40, 40] },
  spine_01: { x: [-40, 65], y: [-45, 45], z: [-35, 35] },
  spine_03: { x: [-35, 55], y: [-45, 45], z: [-35, 35] },
  clavicle_l: { x: [-25, 25], y: [-25, 25], z: [-30, 40] },
  clavicle_r: { x: [-25, 25], y: [-25, 25], z: [-40, 30] },
  upperarm_l: { x: [-165, 165], y: [-120, 120], z: [-95, 165] },
  upperarm_r: { x: [-165, 165], y: [-120, 120], z: [-165, 95] },
  lowerarm_l: { x: [-12, 148], y: [-90, 90], z: [-30, 30] },
  lowerarm_r: { x: [-12, 148], y: [-90, 90], z: [-30, 30] },
  hand_l: { x: [-85, 85], y: [-70, 70], z: [-55, 55] },
  hand_r: { x: [-85, 85], y: [-70, 70], z: [-55, 55] },
  thigh_l: { x: [-130, 85], y: [-75, 75], z: [-65, 90] },
  thigh_r: { x: [-130, 85], y: [-75, 75], z: [-90, 65] },
  calf_l: { x: [-148, 6], y: [-22, 22], z: [-15, 15] },
  calf_r: { x: [-148, 6], y: [-22, 22], z: [-15, 15] },
  foot_l: { x: [-65, 55], y: [-40, 40], z: [-35, 35] },
  foot_r: { x: [-65, 55], y: [-40, 40], z: [-35, 35] },
  ball_l: { x: [-55, 65], y: [-20, 20], z: [-20, 20] },
  ball_r: { x: [-55, 65], y: [-20, 20], z: [-20, 20] },
};

const _tmpV1 = new THREE.Vector3();
const _tmpV2 = new THREE.Vector3();
const _tmpV3 = new THREE.Vector3();
const _tmpQ1 = new THREE.Quaternion();
const _tmpQ2 = new THREE.Quaternion();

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
      const bone = fig.bones[this.selectedBoneName];
      if (!bone) return;
      if (this.limitsEnabled && this.transformControls.mode === 'rotate') {
        this._clampBoneToLimit(fig, this.selectedBoneName);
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

      // Allow switching between multiple figures by clicking their mesh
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
    const cam = this.studioScene.camera;
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion).normalize();
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion).normalize();

    const angleY = dx * 0.0085;
    const angleX = dy * 0.0085;

    const worldDelta = new THREE.Quaternion()
      .setFromAxisAngle(camUp, angleY)
      .multiply(new THREE.Quaternion().setFromAxisAngle(camRight, angleX));

    if (boneName === 'spine_01' && fig.bones.spine_02) {
      // Smoothly split waist bend across lumbar and lower thoracic spine
      const half = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), worldDelta, 0.55);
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
      this._clampBoneToLimit(fig, boneName);
    }
    fig.rootGroup.updateMatrixWorld(true);
  }

  _clampBoneToLimit(fig, boneName) {
    const lim = BONE_LIMITS_DEG[boneName];
    const bone = fig.bones[boneName];
    const restQ = fig.restQuats[boneName];
    if (!lim || !bone || !restQ) return;

    const deltaQ = restQ.clone().invert().multiply(bone.quaternion).normalize();
    const euler = new THREE.Euler().setFromQuaternion(deltaQ, 'XYZ');
    const deg = THREE.MathUtils.radToDeg;
    const rad = THREE.MathUtils.degToRad;

    const cx = Math.max(lim.x[0], Math.min(lim.x[1], deg(euler.x)));
    const cy = Math.max(lim.y[0], Math.min(lim.y[1], deg(euler.y)));
    const cz = Math.max(lim.z[0], Math.min(lim.z[1], deg(euler.z)));

    euler.set(rad(cx), rad(cy), rad(cz), 'XYZ');
    bone.quaternion.copy(restQ).multiply(new THREE.Quaternion().setFromEuler(euler)).normalize();
  }

  /**
   * Analytic 2-Bone Limb IK keeping anatomically natural elbow/knee bend planes.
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

    const minDist = Math.abs(L1 - L2) + 0.025;
    const maxDist = L1 + L2 - 0.004;
    const d = Math.max(minDist, Math.min(maxDist, rawDist));
    const dirAT = toTarget.normalize();

    // Determine anatomical pole direction (knees forward, elbows backward + slightly outward)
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

    // Orthonormal perpendicular bend direction in target plane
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

    // 2. Twist upper segment around newAB so mid-joint bends cleanly toward polePerp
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

    // 4. Preserve hand/foot orientation cleanly
    if (endBone.parent) {
      const endParentWorldQ = new THREE.Quaternion();
      endBone.parent.getWorldQuaternion(endParentWorldQ);
      endBone.quaternion.copy(endParentWorldQ.invert().multiply(savedEndWorldQ).normalize());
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
    const euler = new THREE.Euler().setFromQuaternion(deltaQ, 'XYZ');
    return {
      x: Math.round(THREE.MathUtils.radToDeg(euler.x)),
      y: Math.round(THREE.MathUtils.radToDeg(euler.y)),
      z: Math.round(THREE.MathUtils.radToDeg(euler.z)),
    };
  }

  setSelectedRelativeEulerDeg(xDeg, yDeg, zDeg) {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || !this.selectedBoneName) return;
    const bone = fig.bones[this.selectedBoneName];
    const restQ = fig.restQuats[this.selectedBoneName];
    if (!bone || !restQ) return;

    const euler = new THREE.Euler(
      THREE.MathUtils.degToRad(xDeg),
      THREE.MathUtils.degToRad(yDeg),
      THREE.MathUtils.degToRad(zDeg),
      'XYZ'
    );
    bone.quaternion.copy(restQ).multiply(new THREE.Quaternion().setFromEuler(euler)).normalize();
    if (this.limitsEnabled) {
      this._clampBoneToLimit(fig, this.selectedBoneName);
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

    this._mirrorBonePair(fig, name, opp, false);
    fig.rootGroup.updateMatrixWorld(true);
    return true;
  }

  flipEntirePose() {
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;
    fig.rootGroup.updateMatrixWorld(true);

    // Capture current world deltas of all bones
    const worldDeltas = {};
    for (const [name, bone] of Object.entries(fig.bones)) {
      if (name === 'Root') continue;
      const curWQ = new THREE.Quaternion();
      bone.getWorldQuaternion(curWQ);
      worldDeltas[name] = curWQ.multiply(fig.restWorldQuats[name].clone().invert()).normalize();
    }

    // Apply mirrored world deltas across X=0 plane
    const ordered = Object.keys(fig.bones);
    for (const name of ordered) {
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
    fig.rootGroup.updateMatrixWorld(true);
  }

  _mirrorBonePair(fig, srcName, dstName, swap = false) {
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
