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
  { bone: 'hand_r', label: '右手腕 R.Wrist', shape: 'circle', detail: false, ikChain: 'arm_r', pinnable: true },
  { bone: 'hand_l', label: '左手腕 L.Wrist', shape: 'circle', detail: false, ikChain: 'arm_l', pinnable: true },
  { bone: 'thigh_r', label: '右髋 R.Hip', shape: 'circle', detail: false, offsetLocal: [0, 0.01, 0.06] },
  { bone: 'thigh_l', label: '左髋 L.Hip', shape: 'circle', detail: false, offsetLocal: [0, 0.01, 0.06] },
  { bone: 'calf_r', label: '右膝 R.Knee', shape: 'circle', detail: false },
  { bone: 'calf_l', label: '左膝 L.Knee', shape: 'circle', detail: false },
  { bone: 'foot_r', label: '右踝 R.Ankle', shape: 'circle', detail: false, ikChain: 'leg_r', pinnable: true },
  { bone: 'foot_l', label: '左踝 L.Ankle', shape: 'circle', detail: false, ikChain: 'leg_l', pinnable: true },

  // Clavicles are default joints (shrug / protract the shoulder girdle); handle sits mid-clavicle
  // so it does not overlap the neck handle.
  { bone: 'clavicle_r', label: '右锁骨 R.Clavicle', shape: 'circle', detail: false, offsetLocal: [0, 0.085, 0.015] },
  { bone: 'clavicle_l', label: '左锁骨 L.Clavicle', shape: 'circle', detail: false, offsetLocal: [0, 0.085, 0.015] },

  // 3 Cyan Squares (Torso centerline: chest -> abs -> navel/pelvis)
  { bone: 'spine_03', label: '上胸腔 Chest', shape: 'square', detail: false, offsetLocal: [0, 0.145, 0.085] },
  { bone: 'spine_01', label: '腰腹部 Waist', shape: 'square', detail: false, offsetLocal: [0, 0.015, 0.095] },
  { bone: 'pelvis', label: '骨盆重心 Pelvis', shape: 'square', detail: false, offsetLocal: [0, 0.045, 0.105] },

  // 2 Optional Detail Handles
  { bone: 'ball_r', label: '右前脚掌 R.Toe', shape: 'circle', detail: true, offsetLocal: [0, 0.02, 0] },
  { bone: 'ball_l', label: '左前脚掌 L.Toe', shape: 'circle', detail: true, offsetLocal: [0, 0.02, 0] },
];

export const FINGER_HANDLE_DEFS = (() => {
  const defs = [];
  const fingers = [
    ['thumb', '拇指'],
    ['index', '食指'],
    ['middle', '中指'],
    ['ring', '无名指'],
    ['pinky', '小指'],
  ];
  for (const s of ['l', 'r']) {
    const sLabel = s === 'l' ? '左' : '右';
    for (const [fKey, fLabel] of fingers) {
      for (let seg = 1; seg <= 3; seg++) {
        defs.push({
          bone: `${fKey}_0${seg}_${s}`,
          fingerKey: fKey,
          seg,
          side: s,
          label: `${sLabel}${fLabel} ${seg}`,
        });
      }
    }
  }
  return defs;
})();

const FINGER_BONE_RE = /^(thumb|index|middle|ring|pinky)_0([123])_([lr])$/;

const IK_CHAINS = {
  arm_l: { root: 'upperarm_l', mid: 'lowerarm_l', end: 'hand_l', isArm: true, side: 1 },
  arm_r: { root: 'upperarm_r', mid: 'lowerarm_r', end: 'hand_r', isArm: true, side: -1 },
  leg_l: { root: 'thigh_l', mid: 'calf_l', end: 'foot_l', isArm: false, side: 1 },
  leg_r: { root: 'thigh_r', mid: 'calf_r', end: 'foot_r', isArm: false, side: -1 },
};

const LIMB_OF_END = { hand_l: 'arm_l', hand_r: 'arm_r', foot_l: 'leg_l', foot_r: 'leg_r' };

/**
 * Linked positional drag rigs (IK mode). Every handle follows the pointer; the listed
 * ancestor bones share the motion (weight = how eagerly each bone rotates per CCD pass).
 *  - free:      limbs whose pins are ignored while this handle is dragged (the handle's own limb)
 *  - stabilize: bone whose world orientation is partially kept (head stays level when moving chest)
 */
const DRAG_RIGS = {
  head: { chain: [['head', 0.5], ['neck_01', 0.45], ['spine_03', 0.18], ['spine_02', 0.12], ['spine_01', 0.08]] },
  neck_01: { chain: [['neck_01', 0.3], ['spine_03', 0.42], ['spine_02', 0.3], ['spine_01', 0.2]], stabilize: ['head', 0.65] },
  // hipHinge: once the spine is at its limit, the rest of the bend comes from the hips (pelvis tilts about
  // the femoral-head axis, thighs keep their world orientation, so pinned feet do not move).
  spine_03: { chain: [['spine_03', 0.32], ['spine_02', 0.45], ['spine_01', 0.35]], stabilize: ['head', 0.45], hipHinge: true },
  spine_01: { chain: [['spine_01', 0.75]], stabilize: ['head', 0.35], hipHinge: true },
  upperarm_l: { chain: [['clavicle_l', 0.75], ['spine_03', 0.12]] },
  upperarm_r: { chain: [['clavicle_r', 0.75], ['spine_03', 0.12]] },
  clavicle_l: { chain: [['clavicle_l', 0.8], ['spine_03', 0.1]] },
  clavicle_r: { chain: [['clavicle_r', 0.8], ['spine_03', 0.1]] },
  lowerarm_l: { chain: [['upperarm_l', 0.85], ['clavicle_l', 0.2], ['spine_03', 0.06]], free: ['arm_l'] },
  lowerarm_r: { chain: [['upperarm_r', 0.85], ['clavicle_r', 0.2], ['spine_03', 0.06]], free: ['arm_r'] },
  calf_l: { chain: [['thigh_l', 1.0]], free: ['leg_l'] },
  calf_r: { chain: [['thigh_r', 1.0]], free: ['leg_r'] },
  ball_l: { chain: [['foot_l', 0.9], ['calf_l', 0.25], ['thigh_l', 0.2]], free: ['leg_l'] },
  ball_r: { chain: [['foot_r', 0.9], ['calf_r', 0.25], ['thigh_r', 0.2]], free: ['leg_r'] },
};

/**
 * Biomechanical Swing-Twist Cone & 1-DOF Hinge Limits (degrees relative to bone rest frame).
 * x = flexion/pitch swing, z = abduction/lateral swing, y = axial twist around bone Y.
 * cone = superellipse exponent of the swing boundary (2 = ellipse, larger = squarer so that
 * combined motions like "flexed + adducted" hip stay reachable instead of being sucked back).
 */
export const SWING_TWIST_LIMITS = {
  spine_01: { x: [-22, 28], z: [-20, 20], y: [-20, 20], cone: 2.6 },
  spine_02: { x: [-20, 26], z: [-18, 18], y: [-20, 20], cone: 2.6 },
  spine_03: { x: [-22, 26], z: [-20, 20], y: [-22, 22], cone: 2.6 },
  neck_01: { x: [-32, 35], z: [-28, 28], y: [-38, 38], cone: 2.6 },
  head: { x: [-32, 38], z: [-26, 26], y: [-45, 45], cone: 2.6 },

  clavicle_l: { x: [-14, 28], z: [-10, 38], y: [-10, 10], cone: 3 },
  clavicle_r: { x: [-14, 28], z: [-38, 10], y: [-10, 10], cone: 3 },

  // flexAdduct: extra adduction unlocked as the arm flexes forward/up (horizontal adduction across
  // the chest, upper arm beside the head when overhead), with a squarer cone (flexAdductCone) so
  // "high + adducted" is not pulled back down; flexAdductMaxX caps flexion while adducting so a raised
  // arm stops beside the head instead of sweeping over it (the A-pose rest is ~22 deg abducted, so pure
  // flexion already drifts medially near the top). twistWide: humeral rotation range once elevated; the
  // external side is wide because reaching straight up needs ~90+ deg of it (Codman's paradox: swing
  // through abduction + external rotation), otherwise the elbow plane is forced and the hand falls short.
  upperarm_l: { x: [-58, 152], z: [-38, 125], y: [-48, 55], cone: 2.6, overheadCone: 2.15, side: 'l', flexAdduct: 58, flexAdductCone: 6, flexAdductMaxX: 140, twistWide: [-152, 90] },
  upperarm_r: { x: [-58, 152], z: [-125, 38], y: [-55, 48], cone: 2.6, overheadCone: 2.15, side: 'r', flexAdduct: 58, flexAdductCone: 6, flexAdductMaxX: 140, twistWide: [-90, 152] },

  // Elbows are strict 1-DOF hinges (+X flexes forearm onto bicep, -38 deg reaches straight arm)
  lowerarm_l: { x: [-38, 105], z: [-2, 2], y: [0, 0], hinge: true, twistTarget: 'lowerarm_twist_l' },
  lowerarm_r: { x: [-38, 105], z: [-2, 2], y: [0, 0], hinge: true, twistTarget: 'lowerarm_twist_r' },
  lowerarm_twist_l: { x: [0, 0], z: [0, 0], y: [-80, 85] },
  lowerarm_twist_r: { x: [0, 0], z: [0, 0], y: [-85, 80] },

  hand_l: { x: [-60, 65], z: [-22, 28], y: [-12, 12], cone: 2.4, twistTarget: 'lowerarm_twist_l' },
  hand_r: { x: [-60, 65], z: [-28, 22], y: [-12, 12], cone: 2.4, twistTarget: 'lowerarm_twist_r' },

  // Hips are limited in joint coordinates (hipJCSFromST): x = flexion(-)/extension(+); jcs.abd = abduction
  // (thigh_l: - outward, + across the midline; mirrored on thigh_r) and jcs.rot = femoral rotation
  // (thigh_l: - external, + internal; mirrored), each as [extended range] -> [range from ~75 deg flexion].
  // The flexed ranges are what a floor sit needs: cross-legged = flex ~45-90, abd ~40-50, ER ~70-85.
  // x/y/z below are kept only for tools that read a nominal range.
  thigh_l: { x: [-122, 34], z: [-58, 30], y: [-45, 40], jcs: { abd: [-58, 30], abdFlex: [-80, 36], rot: [-45, 40], rotFlex: [-88, 42] } },
  thigh_r: { x: [-122, 34], z: [-30, 58], y: [-40, 45], jcs: { abd: [-30, 58], abdFlex: [-36, 80], rot: [-40, 45], rotFlex: [-42, 88] } },

  // Knees are strict 1-DOF hinges (+X bends shin backward toward -Z); 148 = passive flexion with the calf
  // pressed on the thigh (cross-legged, sitting on the heels)
  calf_l: { x: [0, 148], z: [-2, 2], y: [-10, 10], hinge: true },
  calf_r: { x: [0, 148], z: [-2, 2], y: [-10, 10], hinge: true },

  foot_l: { x: [-40, 48], z: [-20, 20], y: [-18, 18], cone: 2.4 },
  foot_r: { x: [-40, 48], z: [-20, 20], y: [-18, 18], cone: 2.4 },
  ball_l: { x: [-45, 30], z: [-10, 10], y: [-8, 8], hinge: true },
  ball_r: { x: [-45, 30], z: [-10, 10], y: [-8, 8], hinge: true },
};

/**
 * Dynamic per-figure joint limits adapted to each model's rest pose (e.g. Blender Studio's ~18°
 * elbow bend vs MHR's ~35° vs MakeHuman's ~46°) so elbows never hyperextend backward.
 */
export function getLimitForBone(fig, boneName) {
  const fm = FINGER_BONE_RE.exec(boneName);
  if (fm) {
    const [, fKey, seg] = fm;
    if (fKey === 'thumb') {
      return seg === '1'
        ? { x: [-20, 68], z: [-28, 28], y: [-18, 18], cone: 2.5 }
        : { x: [-15, 78], z: [-8, 8], y: [-6, 6], cone: 2 };
    }
    return seg === '1'
      ? { x: [-16, 92], z: [-24, 24], y: [-6, 6], cone: 2.5 }
      : { x: [-8, 102], z: [-4, 4], y: [-4, 4], hinge: true };
  }
  const baseLim = SWING_TWIST_LIMITS[boneName];
  if (!baseLim) return null;
  const meta = fig && fig.restPoseMeta;
  if (!meta) return baseLim;
  if (boneName === 'lowerarm_l' || boneName === 'lowerarm_r') {
    const s = boneName.endsWith('_l') ? 'l' : 'r';
    const e0 = meta.elbowDeg && typeof meta.elbowDeg[s] === 'number' ? meta.elbowDeg[s] : 38;
    return { ...baseLim, x: [-(e0 + 1), 145 - e0] };
  }
  if (boneName === 'upperarm_l' || boneName === 'upperarm_r') {
    const s = boneName.endsWith('_l') ? 'l' : 'r';
    const a0 = meta.armDownDeg && typeof meta.armDownDeg[s] === 'number' ? meta.armDownDeg[s] : 44;
    const da = a0 - 44;
    return s === 'l'
      ? { ...baseLim, z: [Math.min(-24, -36 + da), 110 + da] }
      : { ...baseLim, z: [-(110 + da), -Math.min(-24, -36 + da)] };
  }
  return baseLim;
}

const _tmpV1 = new THREE.Vector3();
const _Y = new THREE.Vector3(0, 1, 0);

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

/** Clamp swing-twist degrees against a limit spec (pure, no side effects). */
const _smooth01 = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * Hip joint coordinates (Grood-Suntay style) from a swing-twist delta: flex = rotation about the
 * pelvis-fixed medio-lateral axis (local X, same sign as tx), abd = rotation about the floating axis
 * (same sign as tz), rot = axial rotation of the femur measured against that flex-then-abduct frame.
 * Swing-twist "twist" is relative to the shortest arc from the hanging thigh, which drifts by up to
 * ~70 deg once the thigh is both flexed and abducted (Codman's paradox), so a fixed twist range blocks a
 * cross-legged sit or a butterfly stretch while letting impossible rotations through elsewhere.
 */
export function hipJCSFromST({ tx, ty, tz }) {
  const S = composeSwingTwistY(tx, 0, tz);
  const d = _Y.clone().applyQuaternion(S);
  const flex = Math.atan2(d.z, d.y);
  const abd = Math.asin(Math.max(-1, Math.min(1, -d.x)));
  const R = _hipRef(flex, abd);
  const T = S.clone().invert().multiply(R);
  const delta = 2 * Math.atan2(T.y, T.w);
  let rot = ty - THREE.MathUtils.radToDeg(delta);
  rot = ((((rot + 180) % 360) + 360) % 360) - 180;
  return { flex: THREE.MathUtils.radToDeg(flex), abd: THREE.MathUtils.radToDeg(abd), rot };
}

function _hipRef(flexRad, abdRad) {
  return new THREE.Quaternion()
    .setFromAxisAngle(new THREE.Vector3(1, 0, 0), flexRad)
    .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), abdRad));
}

export function hipJCSToST({ flex, abd, rot }) {
  const deg = THREE.MathUtils.degToRad;
  const q = _hipRef(deg(flex), deg(abd)).multiply(new THREE.Quaternion().setFromAxisAngle(_Y, deg(rot)));
  return decomposeSwingTwistY(q);
}

/**
 * Hip limits in joint coordinates. Abduction and external rotation open up as the hip flexes (a flexed
 * hip clears the acetabular rim and the Y-ligament slackens: butterfly / cross-legged / frog), adduction
 * and internal rotation stay about the same. `lim.jcs` holds, per side, the extended and the flexed
 * ranges; flex uses lim.x.
 */
function clampHipJCS(lim, st) {
  const j = hipJCSFromST(st);
  const J = lim.jcs;
  const flex = Math.max(lim.x[0], Math.min(lim.x[1], j.flex));
  // 0 at neutral/extension, 1 from ~75 deg of flexion (flexion is negative tx)
  const w = _smooth01(10, 75, -flex);
  const lerp = (a, b) => a + (b - a) * w;
  const abd = Math.max(lerp(J.abd[0], J.abdFlex[0]), Math.min(lerp(J.abd[1], J.abdFlex[1]), j.abd));
  const rot = Math.max(lerp(J.rot[0], J.rotFlex[0]), Math.min(lerp(J.rot[1], J.rotFlex[1]), j.rot));
  if (flex === j.flex && abd === j.abd && rot === j.rot) return { ...st };
  return hipJCSToST({ flex, abd, rot });
}

function clampSwingTwist(lim, st) {
  if (lim.jcs) return clampHipJCS(lim, st);
  let { tx, ty, tz } = st;
  let yLo = lim.y[0];
  let yHi = lim.y[1];
  if (lim.twistWide) {
    // An elevated humerus rotates much further about its axis than a hanging one
    const w = _smooth01(35, 95, Math.hypot(tx, tz)); // the girdle takes part of an overhead raise
    yLo += (lim.twistWide[0] - yLo) * w;
    yHi += (lim.twistWide[1] - yHi) * w;
  }
  ty = Math.max(yLo, Math.min(yHi, ty));
  tx = Math.max(lim.x[0], Math.min(lim.x[1], tx));
  // Adduction side of z: -z on the left arm, +z on the right arm
  const adducting = lim.flexAdduct && ((lim.side === 'l' && tz < 0) || (lim.side === 'r' && tz > 0));
  let zLo = lim.z[0];
  let zHi = lim.z[1];
  if (adducting && tx > 0) {
    const extra = lim.flexAdduct * _smooth01(15, 90, tx);
    if (lim.side === 'l') zLo = Math.min(zLo, -extra);
    else zHi = Math.max(zHi, extra);
  }
  tz = Math.max(zLo, Math.min(zHi, tz));
  if (!lim.hinge && lim.cone) {
    let p = typeof lim.cone === 'number' ? lim.cone : 2;
    if (lim.overheadCone && ((lim.side === 'l' && tz > 0) || (lim.side === 'r' && tz < 0))) {
      p = lim.overheadCone;
    }
    if (adducting && tx > 0 && lim.flexAdductCone) p = lim.flexAdductCone;
    let rx = tx >= 0 ? Math.max(1, lim.x[1]) : Math.max(1, -lim.x[0]);
    if (adducting && tx > 0 && lim.flexAdductMaxX) {
      // blend in over the first 15 deg of adduction so crossing tz = 0 never jumps
      rx += (lim.flexAdductMaxX - rx) * _smooth01(0, 15, Math.abs(tz));
    }
    const rz = tz >= 0 ? Math.max(1, zHi) : Math.max(1, -zLo);
    const f = Math.pow(Math.abs(tx) / rx, p) + Math.pow(Math.abs(tz) / rz, p);
    if (f > 1.0) {
      const k = Math.pow(f, -1 / p);
      tx *= k;
      tz *= k;
    }
  }
  return { tx, ty, tz };
}

function quatAngle(a, b) {
  const d = Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
  return 2 * Math.acos(Math.min(1, d));
}

/** Signed rotation angle of a (world) quaternion about a unit axis (its twist component). */
function twistAngleAbout(q, axis) {
  const p = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  let a = 2 * Math.atan2(p, q.w);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

export class JointController {
  constructor(studioScene, mannequinMgr, overlayEl, { propMgr = null, lighting = null, onSelect, onTransform, onCommit } = {}) {
    this.studioScene = studioScene;
    this.mannequinMgr = mannequinMgr;
    this.propMgr = propMgr;
    this.lighting = lighting;
    this.overlayEl = overlayEl;
    this.onSelect = onSelect;
    this.onTransform = onTransform;
    this.onCommit = onCommit;

    this.handlesVisible = true;
    this.detailVisible = false;
    this.gizmoVisible = false;
    this.ikEnabled = true;
    this.limitsEnabled = true;
    this.pelvisDragMove = false;
    this.selectionMode = 'none'; // 'none' | 'joint' | 'figure' | 'prop' | 'multi'
    // v10.18 多选 / 成组：items = [{ kind: 'figure' | 'prop', id }]；group = 选中的正好是这个组时为组 id
    this.multi = null;
    this.multiPivot = new THREE.Object3D();
    this.multiPivot.name = 'MultiSelectPivot';
    studioScene.scene.add(this.multiPivot);
    this._multiBoxes = [];
    this._multiStart = null;
    this.wholeTransformMode = 'translate'; // 'translate' | 'rotate'
    this.propTransformMode = 'translate'; // 'translate' | 'rotate' | 'scale'
    this.handFocusSide = null; // null | 'l' | 'r'
    this._preHandCam = null;
    this.selectedBoneName = null;
    this.poleAngles = { arm_l: 0, arm_r: 0, leg_l: 0, leg_r: 0 };
    // Pinned end effectors stay put while OTHER joints are dragged in linked (IK) mode.
    this.pins = { hand_l: false, hand_r: false, foot_l: true, foot_r: true };
    this._drag = null;
    this.contactLocks = null; // v10.9：ContactTools（接触锁定），main.js 里接上

    this.transformControls = new TransformControls(studioScene.camera, studioScene.canvas);
    this.transformControls.setMode('rotate');
    this.transformControls.setSpace('local');
    this.transformControls.setSize(0.68);
    this.transformControls.visible = false;
    this.transformControls.enabled = false;
    studioScene.scene.add(this.transformControls);

    this._gizmoPrevQ = null;
    this.headNeckCoupling = true;
    this.transformControls.addEventListener('dragging-changed', (e) => {
      this.studioScene.controls.enabled = !e.value;
      const fig = this.mannequinMgr.getActiveFigure();
      const bone = fig && this.selectedBoneName ? fig.bones[this.selectedBoneName] : null;
      this._gizmoPrevQ = e.value && bone ? bone.quaternion.clone() : null;
      this._gizmoRawQ = e.value && bone ? bone.quaternion.clone() : null;
      if (e.value && this.selectionMode === 'multi') this._multiBegin();
      if (!e.value && this.onCommit) {
        this.onCommit();
      }
    });

    this.transformControls.addEventListener('objectChange', () => {
      if (this.selectionMode === 'multi') {
        this._multiApply();
        if (this.onTransform) this.onTransform('__figure__');
        return;
      }
      if (this.selectionMode === 'figure') {
        const fig = this.mannequinMgr.getActiveFigure();
        if (!fig) return;
        fig.rootGroup.updateMatrixWorld(true);
        this.propMgr?.updateAttachedProps(this.mannequinMgr);
        if (this.onTransform) this.onTransform('__figure__');
        return;
      }
      if (this.selectionMode === 'prop') {
        const prop = this.propMgr?.getSelectedProp();
        if (prop) {
          if (this.transformControls.mode === 'scale') this.propMgr.sanitizePropScale(prop.id);
          prop.mesh.updateMatrixWorld(true);
        }
        if (this.onTransform) this.onTransform('__prop__');
        return;
      }
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig || !this.selectedBoneName) return;
      if (this.limitsEnabled && this.transformControls.mode === 'rotate') {
        this.gizmoStep(fig, this.selectedBoneName, fig.bones[this.selectedBoneName].quaternion.clone());
      } else {
        this.mannequinMgr.updateTwistBones(fig);
      }
      fig.rootGroup.updateMatrixWorld(true);
      if (this.contactLocks?.isLocked(fig, this.selectedBoneName)) this.contactLocks.rebaseContactRotation(fig, this.selectedBoneName);
      this.propMgr?.updateAttachedProps(this.mannequinMgr);
      if (this.onTransform) this.onTransform(this.selectedBoneName);
    });

    this._buildOverlayHandles();
    this._bindCanvasPick();
  }

  /**
   * Rotation-ring step. TransformControls proposes an absolute rotation from the drag start, which
   * can wrap past 180deg while the bone is held at its limit. We apply only the incremental ring
   * motion to the last valid pose, so the limb stops at the limit and reverses immediately — it
   * never teleports to the opposite limit.
   */
  gizmoStep(fig, boneName, rawQ) {
    const bone = fig.bones[boneName];
    if (!bone) return;
    if (!this._gizmoPrevQ || !this._gizmoRawQ) {
      this._gizmoPrevQ = bone.quaternion.clone();
      this._gizmoRawQ = rawQ.clone();
    }
    const inc = this._gizmoRawQ.clone().invert().multiply(rawQ).normalize();
    this._gizmoRawQ = rawQ.clone();
    if ((boneName === 'spine_01' || boneName === 'spine_02' || boneName === 'spine_03') && bone.parent && this.limitsEnabled) {
      // Trunk ring: hips unfold first when straightening, and take over past the spine's limit
      bone.quaternion.copy(this._gizmoPrevQ);
      fig.rootGroup.updateMatrixWorld(true);
      const bw = bone.getWorldQuaternion(new THREE.Quaternion());
      const worldInc = bw.clone().multiply(inc).multiply(bw.clone().invert()).normalize();
      this._trunkDeltaWithHips(fig, worldInc, (d) => {
        fig.rootGroup.updateMatrixWorld(true);
        const bw2 = bone.getWorldQuaternion(new THREE.Quaternion());
        const prev = bone.quaternion.clone();
        bone.quaternion.multiply(bw2.clone().invert().multiply(d).multiply(bw2)).normalize();
        this.clampBoneSwingTwist(fig, boneName, prev);
        fig.rootGroup.updateMatrixWorld(true);
      });
      this.mannequinMgr.updateTwistBones(fig);
      this._gizmoPrevQ = bone.quaternion.clone();
      return;
    }
    bone.quaternion.copy(this._gizmoPrevQ).multiply(inc).normalize();
    this.clampBoneSwingTwist(fig, boneName, this._gizmoPrevQ);
    if (boneName === 'head' && this.headNeckCoupling && fig.bones.neck_01) {
      // Re-express this step as a world rotation of the head and share it with the neck
      fig.rootGroup.updateMatrixWorld(true);
      const neckW = fig.bones.neck_01.getWorldQuaternion(new THREE.Quaternion());
      const before = neckW.clone().multiply(this._gizmoPrevQ);
      const after = neckW.clone().multiply(bone.quaternion);
      const worldDelta = after.multiply(before.invert()).normalize();
      bone.quaternion.copy(this._gizmoPrevQ);
      fig.rootGroup.updateMatrixWorld(true);
      this._rotateHeadWithNeck(fig, worldDelta);
    }
    this._gizmoPrevQ = bone.quaternion.clone();
  }

  /**
   * Head-neck rhythm: the atlanto-occipital joint only flexes ~15-20 deg; a bigger nod comes from
   * the cervical spine. A head rotation is therefore shared: 45 % goes to neck_01, the rest to the
   * head, and the head still ends at exactly the requested world orientation (limits permitting).
   * Without this, a 38 deg nod pivots only at the skull and drives the chin into the throat.
   */
  _rotateHeadWithNeck(fig, worldDelta, share = 0.45) {
    const head = fig.bones.head;
    fig.rootGroup.updateMatrixWorld(true);
    const target = worldDelta.clone().multiply(head.getWorldQuaternion(new THREE.Quaternion())).normalize();
    const part = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), worldDelta, share);
    this._applyWorldDeltaToBone(fig, 'neck_01', part, { preserveTwist: true, skipTwistBones: true });
    const now = head.getWorldQuaternion(new THREE.Quaternion());
    const rest = target.multiply(now.invert()).normalize();
    this._applyWorldDeltaToBone(fig, 'head', rest, { preserveTwist: true });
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

    this.fingerHandleMap = new Map();
    for (const def of FINGER_HANDLE_DEFS) {
      const el = document.createElement('div');
      el.className = 'joint-handle circle finger-handle';
      el.dataset.bone = def.bone;
      el.style.display = 'none';

      const tag = document.createElement('span');
      tag.className = 'joint-tag';
      tag.textContent = def.label;
      el.appendChild(tag);

      this._attachFingerHandleDrag(el, def);
      this.overlayEl.appendChild(el);
      this.fingerHandleMap.set(def.bone, { def, el });
    }
    this._syncPinClasses();
  }

  _attachFingerHandleDrag(el, def) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;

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
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) < 3) return;
      moved = true;
      lastX = e.clientX;
      lastY = e.clientY;

      const fig = this.mannequinMgr.getActiveFigure();
      const bone = fig && fig.bones[def.bone];
      const restQ = fig && fig.restQuats[def.bone];
      if (!bone || !restQ) return;

      // Project bone's +Z (into-palm flexion) and +X (spread) onto screen space so dragging
      // toward the palm ALWAYS curls the finger naturally from any viewing angle.
      fig.rootGroup.updateMatrixWorld(true);
      const cam = this.studioScene.camera;
      const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
      const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
      const bwq = bone.getWorldQuaternion(new THREE.Quaternion());
      const palmInW = new THREE.Vector3(0, 0, 1).applyQuaternion(bwq);
      const spreadW = new THREE.Vector3(1, 0, 0).applyQuaternion(bwq);

      const palmScreenX = palmInW.dot(camRight);
      const palmScreenY = palmInW.dot(camUp);
      const spreadScreenX = spreadW.dot(camRight);
      const spreadScreenY = spreadW.dot(camUp);

      const moveVecX = dx;
      const moveVecY = -dy;
      const curlDot = moveVecX * palmScreenX + moveVecY * palmScreenY;
      const spreadDot = moveVecX * spreadScreenX + moveVecY * spreadScreenY;
      const curlStep = (Math.abs(palmScreenX) + Math.abs(palmScreenY) > 0.15 ? curlDot : -dy) * 0.72;

      const prevQ = bone.quaternion.clone();
      const st = decomposeSwingTwistY(restQ.clone().invert().multiply(bone.quaternion).normalize());
      st.tx += curlStep;
      if (def.seg === 1) {
        st.tz += spreadDot * 0.38;
      }
      bone.quaternion.copy(restQ).multiply(composeSwingTwistY(st.tx, st.ty, st.tz)).normalize();
      if (this.limitsEnabled) this.clampBoneSwingTwist(fig, def.bone, prevQ, { skipTwistBones: true });
      fig.rootGroup.updateMatrixWorld(true);
      this.propMgr?.updateAttachedProps(this.mannequinMgr);
      if (this.onTransform) this.onTransform(def.bone);
    });

    const endDrag = () => {
      if (!dragging) return;
      dragging = false;
      this.studioScene.controls.enabled = true;
      if (moved && this.onCommit) this.onCommit();
    };
    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);
  }

  _attachHandleDrag(el, def) {
    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastY = 0;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();

    const pointerToTarget = (e) => {
      if (!this._drag) return null;
      const rect = this.studioScene.canvas.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, this.studioScene.camera);
      const hit = new THREE.Vector3();
      if (!raycaster.ray.intersectPlane(this._drag.plane, hit)) return null;
      return hit.add(this._drag.grabOffset);
    };

    el.addEventListener('pointerdown', (e) => {
      // v10.18: on touch the name tag lifts above the finger while dragging
      el.classList.toggle('touch-drag', e.pointerType === 'touch' || e.pointerType === 'pen');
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

      this.beginHandleDrag(fig, def.bone);
      if (this.contactLocks?.isLocked(fig, def.bone)) this.contactLocks.beginSlide(fig, def.bone, e.clientX, e.clientY);
      // Grab offset so the joint does not jump to the exact pointer position on the first move
      const rect = this.studioScene.canvas.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, this.studioScene.camera);
      const hit = new THREE.Vector3();
      if (this._drag && raycaster.ray.intersectPlane(this._drag.plane, hit)) {
        this._drag.grabOffset.copy(this._drag.startPoint).sub(hit);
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
      if (!fig || !fig.bones[def.bone]) return;
      // v10.9 被锁定接触的手 / 脚：IK 拖动 = 沿目标表面滑动；单关节旋转 = 绕接触点转（js/contact.js）
      const locks = this.contactLocks;
      const lockedEnd = !!(locks && locks.isLocked(fig, def.bone));

      if (this.ikEnabled && lockedEnd) {
        locks.slideContact(fig, def.bone, e.clientX, e.clientY);
      } else if (this.ikEnabled) {
        const target = pointerToTarget(e);
        if (target) this.dragHandleTo(fig, def.bone, target);
      } else if (def.bone === 'pelvis' && this.pelvisDragMove) {
        const cam = this.studioScene.camera;
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
        const dist = cam.position.distanceTo(fig.rootGroup.position);
        const factor = dist * 0.0014;
        const worldDelta = right.multiplyScalar(dx * factor).addScaledVector(up, -dy * factor);
        this._translatePelvisWorld(fig, worldDelta);
      } else {
        this._rotateBoneScreenSpace(fig, def.bone, dx, dy);
        if (lockedEnd) locks.rebaseContactRotation(fig, def.bone);
      }

      if (this.onTransform) this.onTransform(def.bone);
    });

    const endDrag = () => {
      el.classList.remove('touch-drag');
      if (!dragging) return;
      dragging = false;
      this._drag = null;
      this.studioScene.controls.enabled = true;
      if (moved && this.onCommit) {
        this.onCommit();
      }
    };

    el.addEventListener('pointerup', endDrag);
    el.addEventListener('pointercancel', endDrag);

    if (def.pinnable) {
      el.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        this.togglePin(def.bone);
      });
    }
  }

  _bindCanvasPick() {
    const canvas = this.studioScene.canvas;
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const tmpBox = new THREE.Box3();
    let downX = 0;
    let downY = 0;

    canvas.addEventListener('pointerdown', (e) => {
      downX = e.clientX;
      downY = e.clientY;
    });

    this._bindDirectDragMove(canvas);

    canvas.addEventListener('pointerup', (e) => {
      if (e.button !== 0) return;
      if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) return;
      if (this.transformControls.dragging) return;
      if (this.lighting && this.lighting.hitTest && this.lighting.hitTest(e.clientX, e.clientY)) return;

      const rect = canvas.getBoundingClientRect();
      ndc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      ndc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(ndc, this.studioScene.camera);

      // v10.18: find what was tapped first, then decide (multi-select / groups / plain select)
      const additive = e.shiftKey || e.ctrlKey || e.metaKey;
      if (!this.handFocusSide && (additive || this.selectionMode === 'multi' || this._groupedThingsExist())) {
        const hit = this._pickObject(raycaster, tmpBox);
        if (this._handleMultiPick(hit, additive)) return;
      }

      // 1. Check visible 3D props first
      if (this.propMgr && this.propMgr.props.length > 0) {
        const propMeshes = this.propMgr.props.filter((p) => p.visible).map((p) => p.mesh);
        if (propMeshes.length) {
          const propHits = raycaster.intersectObjects(propMeshes, false);
          if (propHits.length > 0) {
            const propId = propHits[0].object.userData.propId;
            if (propId) {
              this.selectProp(propId);
              return;
            }
          }
        }
      }

      // 2. Fast bounding-box pre-filter before expensive CPU-skinned raycast
      const candidates = [];
      for (const fig of this.mannequinMgr.figures) {
        if (fig.visible === false) continue;
        tmpBox.setFromObject(fig.skinnedMesh);
        tmpBox.expandByScalar(0.28);
        if (raycaster.ray.intersectsBox(tmpBox)) {
          candidates.push(fig.skinnedMesh);
        }
      }

      if (candidates.length > 0) {
        const hits = raycaster.intersectObjects(candidates, false);
        if (hits.length > 0) {
          const hitMesh = hits[0].object;
          const fig = this.mannequinMgr.figures.find((f) => f.skinnedMesh === hitMesh);
          if (fig) {
            if (this.handFocusSide) {
              this.selectJoint(null);
            } else {
              this.selectWholeFigure(fig.id);
            }
            return;
          }
        }
      }

      // 3. Clicked empty space -> clear selection
      if (this.handFocusSide) {
        this.selectJoint(null);
      } else {
        this.clearSelection();
      }
    });
  }

  /**
   * Direct drag-to-move: press on the SELECTED figure or free prop and drag to slide it across the
   * floor (height stays; use the gizmo for Y). Horizontal mouse motion moves it sideways on screen at
   * exactly the grabbed point's depth; vertical motion pushes it away / pulls it closer. Depth gain
   * matches a floor-plane drag when looking down, but is capped near eye level, where a plane
   * through the grab point would be edge-on and turn a few pixels into metres.
   * Pressing on anything unselected, or with Shift/Ctrl/right button / pan mode, still orbits or
   * pans the camera as before. Registered in the capture phase so it runs before OrbitControls and
   * can disable it for the duration of the drag.
   */
  _bindDirectDragMove(canvas) {
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const tmpBox = new THREE.Box3();
    let drag = null;

    const toNdc = (e) => {
      const rect = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(ndc, this.studioScene.camera);
    };

    /** The object the press grabbed: { obj, kind, point } for the selected figure / free prop, else null. */
    const grabTarget = () => {
      if (this.selectionMode === 'multi') {
        // press on any selected figure / prop drags the whole selection (through the pivot)
        const hit = this._pickObject(raycaster, tmpBox);
        if (!hit || !this._isMultiMember(hit.kind, hit.id)) return null;
        return { obj: this.multiPivot, kind: 'multi', point: hit.point };
      }
      if (this.selectionMode === 'figure' && !this.handFocusSide) {
        const fig = this.mannequinMgr.getActiveFigure();
        if (!fig || fig.visible === false) return null;
        tmpBox.setFromObject(fig.skinnedMesh).expandByScalar(0.05);
        if (!raycaster.ray.intersectsBox(tmpBox)) return null;
        const hit = raycaster.intersectObject(fig.skinnedMesh, false)[0];
        return hit ? { obj: fig.rootGroup, kind: 'figure', point: hit.point } : null;
      }
      if (this.selectionMode === 'prop') {
        const prop = this.propMgr?.getSelectedProp();
        if (!prop || prop.attachTo || !prop.visible) return null;
        const hit = raycaster.intersectObject(prop.mesh, true)[0];
        return hit ? { obj: prop.mesh, kind: 'prop', point: hit.point } : null;
      }
      return null;
    };

    /** Ground-plane axes for screen-right / screen-up and metres per pixel at the grab point. */
    const dragFrame = (point) => {
      const cam = this.studioScene.camera;
      cam.updateMatrixWorld();
      const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0).setY(0);
      const camUp = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1).setY(0);
      const fwd = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate().setY(0);
      // screen-up on the floor = "away from the camera" whether looking level (fwd) or top-down (camUp)
      const away = camUp.add(fwd);
      if (right.lengthSq() < 1e-8 || away.lengthSq() < 1e-8) return null;
      right.normalize();
      away.normalize();
      const h = canvas.getBoundingClientRect().height || 1;
      let mpp;
      if (cam.isOrthographicCamera) {
        mpp = (cam.top - cam.bottom) / (cam.zoom || 1) / h;
      } else {
        const depth = point.clone().sub(cam.position).dot(new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 2).negate());
        mpp = (2 * Math.max(depth, 0.05) * Math.tan(THREE.MathUtils.degToRad(cam.fov) / 2)) / (cam.zoom || 1) / h;
      }
      const viewDir = point.clone().sub(cam.position).normalize();
      const depthGain = 1 / Math.max(Math.abs(viewDir.y), 0.35); // floor foreshortening, capped at ~2.9x
      return { right, away, mpp, depthGain };
    };

    canvas.addEventListener(
      'pointerdown',
      (e) => {
        if (drag || e.button !== 0 || !e.isPrimary) return;
        if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || this.studioScene.panMode) return;
        if (this.selectionMode !== 'figure' && this.selectionMode !== 'prop' && this.selectionMode !== 'multi') return;
        if (this.lighting?.hitTest && this.lighting.hitTest(e.clientX, e.clientY)) return;
        toNdc(e);
        // Gizmo handles win: let TransformControls take presses on its arrows / rings
        const tc = this.transformControls;
        if (tc.visible && tc.enabled && tc.object) {
          tc.pointerHover({ x: ndc.x, y: ndc.y, button: 0 });
          if (tc.axis !== null) return;
        }
        const target = grabTarget();
        if (!target) return;
        const frame = dragFrame(target.point);
        if (!frame) return;
        if (target.kind === 'multi') this._multiBegin();

        drag = {
          ...target,
          ...frame,
          pointerId: e.pointerId,
          startPos: target.obj.position.clone(),
          moved: false,
          x0: e.clientX,
          y0: e.clientY,
          orbitWasEnabled: this.studioScene.controls.enabled,
        };
        this.studioScene.controls.enabled = false; // OrbitControls' own pointerdown now ignores this press
        try {
          canvas.setPointerCapture(e.pointerId);
        } catch (_) {
          /* synthetic events have no capturable pointer */
        }
        canvas.style.cursor = 'grabbing';
      },
      { capture: true }
    );

    canvas.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.pointerId) return;
      const dx = e.clientX - drag.x0;
      const dy = e.clientY - drag.y0;
      if (!drag.moved && Math.hypot(dx, dy) < 3) return;
      drag.moved = true;
      const p = drag.startPos.clone()
        .addScaledVector(drag.right, dx * drag.mpp)
        .addScaledVector(drag.away, -dy * drag.mpp * drag.depthGain);
      drag.obj.position.set(p.x, drag.startPos.y, p.z);
      drag.obj.updateMatrixWorld(true);
      if (drag.kind === 'multi') this._multiApply();
      this.propMgr?.updateAttachedProps(this.mannequinMgr);
      this.studioScene.requestRender?.();
      if (this.onTransform) this.onTransform(drag.kind === 'figure' ? '__figure__' : '__prop__');
    });

    const endDrag = (e) => {
      if (!drag || (e && e.pointerId !== drag.pointerId)) return;
      const d = drag;
      drag = null;
      this.studioScene.controls.enabled = d.orbitWasEnabled;
      canvas.style.cursor = '';
      try {
        canvas.releasePointerCapture(d.pointerId);
      } catch (_) {
        /* already released */
      }
      if (d.moved && this.onCommit) this.onCommit();
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('lostpointercapture', endDrag);
  }

  // ---------------------------------------------------------------------------
  // Pins
  // ---------------------------------------------------------------------------

  togglePin(boneName) {
    if (!(boneName in this.pins)) return false;
    this.pins[boneName] = !this.pins[boneName];
    this._syncPinClasses();
    if (this.onSelect) this.onSelect(this.selectedBoneName);
    return this.pins[boneName];
  }

  _syncPinClasses() {
    if (!this.handleMap) return;
    for (const [b, item] of this.handleMap.entries()) {
      item.el.classList.toggle('pinned', !!this.pins[b]);
    }
  }

  // ---------------------------------------------------------------------------
  // Linked positional drag (IK mode) — every handle follows the pointer
  // ---------------------------------------------------------------------------

  _handleDef(boneName) {
    return HANDLE_DEFS.find((d) => d.bone === boneName) || { bone: boneName };
  }

  _handleAnchorBone(fig, boneName) {
    return boneName === 'spine_01' && fig.bones.spine_02 ? fig.bones.spine_02 : fig.bones[boneName];
  }

  /**
   * Point the solver actually drives: the handle offset projected onto the bone axis. Keeping the
   * effector on the axis means sideways drags bend/swing joints instead of secretly twisting them.
   */
  effectorWorldPosition(fig, boneName, out = new THREE.Vector3()) {
    const def = this._handleDef(boneName);
    const anchor = this._handleAnchorBone(fig, boneName);
    if (!anchor) return out.set(0, 0, 0);
    out.set(0, def.offsetLocal ? def.offsetLocal[1] : 0, 0);
    return out.applyMatrix4(anchor.matrixWorld);
  }

  /** World position of the visible handle (bone origin + its local display offset). */
  handleWorldPosition(fig, boneName, out = new THREE.Vector3()) {
    const def = this._handleDef(boneName);
    const anchor = this._handleAnchorBone(fig, boneName);
    if (!anchor) return out.set(0, 0, 0);
    if (def.offsetLocal) out.set(def.offsetLocal[0], def.offsetLocal[1], def.offsetLocal[2]);
    else out.set(0, 0, 0);
    // e.g. the head joint was moved back to the real pivot: keep the handle on the forehead
    const fix = fig.handleOffsetFix && fig.handleOffsetFix[boneName];
    if (fix) out.add(fix);
    return out.applyMatrix4(anchor.matrixWorld);
  }

  /** Start a linked drag: remembers drag plane and the world placement of all pinned effectors. */
  beginHandleDrag(fig, boneName) {
    fig.rootGroup.updateMatrixWorld(true);
    const startPoint = this.handleWorldPosition(fig, boneName);
    const camDir = new THREE.Vector3();
    this.studioScene.camera.getWorldDirection(camDir);
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, startPoint);

    const rig = DRAG_RIGS[boneName] || {};
    const free = new Set(rig.free || []);
    if (LIMB_OF_END[boneName]) free.add(LIMB_OF_END[boneName]);
    const pinTargets = [];
    for (const [endName, on] of Object.entries(this.pins)) {
      if (!on || !fig.bones[endName]) continue;
      const limb = LIMB_OF_END[endName];
      if (free.has(limb)) continue;
      const pos = new THREE.Vector3();
      const q = new THREE.Quaternion();
      fig.bones[endName].getWorldPosition(pos);
      fig.bones[endName].getWorldQuaternion(q);
      pinTargets.push({ limb, endName, pos, q });
    }
    const effStart = this.effectorWorldPosition(fig, boneName);
    const pelvis = fig.bones.pelvis;
    const startPose = pelvis
      ? {
          pelvisPos: pelvis.position.clone(),
          pelvisQ: pelvis.quaternion.clone(),
          spine01Q: fig.bones.spine_01 ? fig.bones.spine_01.quaternion.clone() : null,
          handle: startPoint.clone(),
          otherHip: (() => {
            const o = boneName === 'thigh_l' ? fig.bones.thigh_r : fig.bones.thigh_l;
            return o ? o.getWorldPosition(new THREE.Vector3()) : new THREE.Vector3();
          })(),
        }
      : null;
    this._drag = {
      startPose,
      fig,
      boneName,
      plane,
      effOffset: startPoint.clone().sub(effStart),
      startPoint: startPoint.clone(),
      grabOffset: new THREE.Vector3(),
      pinTargets,
    };
    return this._drag;
  }

  /** Move the given handle toward a world-space target, letting the upstream joints follow. */
  dragHandleTo(fig, boneName, target) {
    if (!this._drag || this._drag.fig !== fig || this._drag.boneName !== boneName) {
      this.beginHandleDrag(fig, boneName);
    }
    const drag = this._drag;
    // Solve for the on-axis effector; the visible handle keeps its constant offset from it
    const effTarget = target.clone().sub(drag.effOffset);

    if (IK_CHAINS[LIMB_OF_END[boneName]]) {
      const chainKey = LIMB_OF_END[boneName];
      // Measured before anything moves (the reach assist below can shift the shoulder)
      if (drag.poleOffset === undefined) drag.poleOffset = this._limbPoleOffset(fig, chainKey);
      if (IK_CHAINS[chainKey].isArm) this._reachAssist(fig, chainKey, target);
      this.solveTwoBoneIK(fig, chainKey, target, { poleOffset: drag.poleOffset });
    } else if (boneName === 'pelvis' && drag.startPose) {
      // Absolute from drag start (stable even when pinned legs pull the pelvis back)
      fig.bones.pelvis.position.copy(drag.startPose.pelvisPos);
      this._translatePelvisWorld(fig, target.clone().sub(drag.startPose.handle));
    } else if ((boneName === 'thigh_l' || boneName === 'thigh_r') && drag.startPose) {
      this._dragHip(fig, boneName, target, drag.startPose);
    } else if (DRAG_RIGS[boneName]) {
      this._solveCCD(fig, boneName, effTarget, DRAG_RIGS[boneName]);
    }

    this._applyPins(fig, drag.pinTargets);
    if (boneName === 'pelvis' || boneName === 'thigh_l' || boneName === 'thigh_r') {
      this._settlePelvisForPins(fig, drag.pinTargets);
    }
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
  }

  _solveCCD(fig, boneName, target, rig) {
    const eff = new THREE.Vector3();
    const jp = new THREE.Vector3();
    const toE = new THREE.Vector3();
    const toT = new THREE.Vector3();
    const stab = rig.stabilize && fig.bones[rig.stabilize[0]] ? rig.stabilize : null;
    const stabWQ = new THREE.Quaternion();
    if (stab) fig.bones[stab[0]].getWorldQuaternion(stabWQ);
    const startQ = rig.chain.map(([bname]) => (fig.bones[bname] ? fig.bones[bname].quaternion.clone() : null));
    if (rig.hipHinge && this.limitsEnabled) this._hipHingeTowards(fig, boneName, target, { unwindOnly: true });

    // 循环里每次只改一根骨：开始前整体刷新一次，之后只刷新改过的那一段（v10.11）
    fig.rootGroup.updateMatrixWorld(true);
    for (let iter = 0; iter < 14; iter++) {
      for (const [bname, weight] of rig.chain) {
        const bone = fig.bones[bname];
        if (!bone) continue;
        this.effectorWorldPosition(fig, boneName, eff);
        if (eff.distanceToSquared(target) < 1e-7) break;
        bone.getWorldPosition(jp);
        toE.copy(eff).sub(jp);
        if (toE.lengthSq() < 1e-6) continue;
        // Tangential linearisation: only the part of (target - effector) that this joint can produce
        // by rotating is used, so targets "behind" the joint never cause 180deg flips.
        const dir = toE.clone().normalize();
        const err = target.clone().sub(eff);
        err.addScaledVector(dir, -err.dot(dir));
        toT.copy(toE).add(err);
        if (toT.lengthSq() < 1e-6) continue;
        const full = new THREE.Quaternion().setFromUnitVectors(dir, toT.normalize());
        // Cap the per-pass rotation so unreachable targets never make a joint whip around
        const ang = quatAngle(full, new THREE.Quaternion());
        const maxStep = THREE.MathUtils.degToRad(10);
        const t = Math.min(weight, ang > 1e-6 ? maxStep / ang : weight);
        const part = new THREE.Quaternion().slerp(full, t);
        this._applyWorldDeltaToBone(fig, bname, part, { preserveTwist: 'keep', skipTwistBones: true, fresh: true });
        this._refreshFrom(fig, bname);
      }
    }

    if (rig.hipHinge && this.limitsEnabled) this._hipHingeTowards(fig, boneName, target);

    // Per-event damping: when the target is unreachable the best pose can slide quickly around the
    // limit boundary; cap each bone's change per pointer event so it glides instead of snapping.
    const maxPerEvent = THREE.MathUtils.degToRad(rig.maxPerEventDeg || 7);
    rig.chain.forEach(([bname], k) => {
      const bone = fig.bones[bname];
      if (!bone || !startQ[k]) return;
      const ang = quatAngle(startQ[k], bone.quaternion);
      if (ang > maxPerEvent) {
        bone.quaternion.slerpQuaternions(startQ[k], bone.quaternion.clone(), maxPerEvent / ang);
        if (this.limitsEnabled) this.clampBoneSwingTwist(fig, bname, startQ[k], { skipTwistBones: true });
      }
    });

    if (stab) {
      const sb = fig.bones[stab[0]];
      fig.rootGroup.updateMatrixWorld(true);
      const pwq = new THREE.Quaternion();
      sb.parent.getWorldQuaternion(pwq);
      const wantLocal = pwq.invert().multiply(stabWQ).normalize();
      const prev = sb.quaternion.clone();
      sb.quaternion.slerp(wantLocal, stab[1]);
      if (this.limitsEnabled) this.clampBoneSwingTwist(fig, stab[0], prev, { skipTwistBones: true });
    }
    fig.rootGroup.updateMatrixWorld(true);
  }

  /** Hip joint centres' midpoint (hinge pivot) and the unit hinge axis (right hip -> left hip). */
  _hipAxis(fig) {
    const tl = fig.bones.thigh_l, tr = fig.bones.thigh_r;
    if (!tl || !tr || !fig.bones.pelvis) return null;
    fig.rootGroup.updateMatrixWorld(true);
    const L = tl.getWorldPosition(new THREE.Vector3());
    const R = tr.getWorldPosition(new THREE.Vector3());
    const axis = L.clone().sub(R);
    if (axis.lengthSq() < 1e-8) return null;
    return { pivot: L.add(R).multiplyScalar(0.5), axis: axis.normalize() };
  }

  /**
   * Tilt the pelvis by `angle` (radians, right-handed about the hip axis) around the hip-joint centres while
   * both thighs keep their world orientation: the trunk folds at the hips and the legs (and pinned feet) stay
   * exactly where they are. The step is shortened if a thigh would leave its flexion/extension range.
   * Returns the angle actually applied.
   */
  _hipHingeRotate(fig, angle) {
    const pelvis = fig.bones.pelvis;
    const hip = this._hipAxis(fig);
    if (!hip || !pelvis.parent || Math.abs(angle) < 1e-6) return 0;
    const thighs = ['thigh_l', 'thigh_r'].map((n) => fig.bones[n]);
    const thighW = thighs.map((t) => t.getWorldQuaternion(new THREE.Quaternion()));
    const pelvisW = pelvis.getWorldQuaternion(new THREE.Quaternion());
    const pelvisP = pelvis.getWorldPosition(new THREE.Vector3());
    const parentW = pelvis.parent.getWorldQuaternion(new THREE.Quaternion());
    const startPos = pelvis.position.clone();
    const startQ = pelvis.quaternion.clone();
    const startThighQ = thighs.map((t) => t.quaternion.clone());
    const tol = THREE.MathUtils.degToRad(0.5);
    // A thigh already outside its range (e.g. limits were off) only has to not get worse
    const startExcess = thighs.map((t) => quatAngle(this._clampedLocal(fig, t.name, t.quaternion).q, t.quaternion));

    const apply = (a) => {
      const R = new THREE.Quaternion().setFromAxisAngle(hip.axis, a);
      const P = pelvisP.clone().sub(hip.pivot).applyQuaternion(R).add(hip.pivot);
      pelvis.position.copy(pelvis.parent.worldToLocal(P));
      pelvis.quaternion.copy(parentW.clone().invert().multiply(R.multiply(pelvisW))).normalize();
      fig.rootGroup.updateMatrixWorld(true);
      let ok = true;
      thighs.forEach((t, k) => {
        const tp = t.parent.getWorldQuaternion(new THREE.Quaternion()).invert();
        t.quaternion.copy(tp.multiply(thighW[k])).normalize();
        const c = this._clampedLocal(fig, t.name, t.quaternion);
        if (quatAngle(c.q, t.quaternion) > Math.max(tol, startExcess[k] + 1e-4)) ok = false;
      });
      fig.rootGroup.updateMatrixWorld(true);
      return ok;
    };
    const restore = () => {
      pelvis.position.copy(startPos);
      pelvis.quaternion.copy(startQ);
      thighs.forEach((t, k) => t.quaternion.copy(startThighQ[k]));
      fig.rootGroup.updateMatrixWorld(true);
    };

    if (apply(angle)) return angle;
    // A thigh reaches its range part-way: bisect for the largest legal step
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 10; i++) {
      const mid = 0.5 * (lo + hi);
      restore();
      if (apply(angle * mid)) lo = mid;
      else hi = mid;
    }
    restore();
    if (lo > 1e-3) apply(angle * lo);
    return lo > 1e-3 ? angle * lo : 0;
  }

  /** Current pelvis tilt about the hip axis relative to its rest orientation (radians, same sign as hinging). */
  _hipHingeAngle(fig, hip = this._hipAxis(fig)) {
    const restW = fig.restWorldQuats && fig.restWorldQuats.pelvis;
    if (!hip || !restW) return 0;
    const rootW = fig.rootGroup.getWorldQuaternion(new THREE.Quaternion());
    const d = fig.bones.pelvis.getWorldQuaternion(new THREE.Quaternion()).multiply(rootW.multiply(restW).invert()).normalize();
    if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w);
    return 2 * Math.atan2(d.x * hip.axis.x + d.y * hip.axis.y + d.z * hip.axis.z, d.w);
  }

  /** How far the lumbar/thoracic spine is bent about the hip axis (chest relative to pelvis vs rest). */
  _spineBendAngle(fig, hip = this._hipAxis(fig)) {
    const top = fig.bones.spine_03 || fig.bones.spine_02;
    const rw = fig.restWorldQuats;
    if (!hip || !top || !rw || !rw[top.name] || !rw.pelvis) return 0;
    const rel = fig.bones.pelvis.getWorldQuaternion(new THREE.Quaternion()).invert().multiply(top.getWorldQuaternion(new THREE.Quaternion()));
    const relRest = rw.pelvis.clone().invert().multiply(rw[top.name]);
    // Bend expressed in world: pelvisW * (rel * relRest^-1) * pelvisW^-1
    const pw = fig.bones.pelvis.getWorldQuaternion(new THREE.Quaternion());
    const d = pw.clone().multiply(rel.multiply(relRest.invert())).multiply(pw.invert()).normalize();
    if (d.w < 0) d.set(-d.x, -d.y, -d.z, -d.w);
    return 2 * Math.atan2(d.x * hip.axis.x + d.y * hip.axis.y + d.z * hip.axis.z, d.w);
  }

  /**
   * Positional drag: after the spine has done what it can, hinge at the hips to bring the handle on.
   * unwindOnly: only fold the hips back toward their rest tilt (used first when straightening up, so
   * coming out of a deep bend unfolds the hips instead of arching the spine over still-folded hips).
   */
  _hipHingeTowards(fig, boneName, target, { unwindOnly = false } = {}) {
    const eff = new THREE.Vector3();
    const maxStep = THREE.MathUtils.degToRad(8);
    for (let iter = 0; iter < 6; iter++) {
      const hip = this._hipAxis(fig);
      if (!hip) return;
      this.effectorWorldPosition(fig, boneName, eff);
      const err = target.clone().sub(eff);
      if (err.lengthSq() < 1e-7) return;
      const r = eff.clone().sub(hip.pivot);
      r.addScaledVector(hip.axis, -r.dot(hip.axis));
      const rl = r.length();
      if (rl < 0.03) return;
      // Tangent of the handle's circle about the hinge; only that part of the error is reachable here
      const tangent = hip.axis.clone().cross(r).normalize();
      let ang = THREE.MathUtils.clamp(err.dot(tangent) / rl, -maxStep, maxStep);
      if (unwindOnly) {
        const cur = this._hipHingeAngle(fig, hip);
        if (ang * cur >= 0) return;
        ang = Math.sign(ang) * Math.min(Math.abs(ang), Math.abs(cur));
      } else {
        // The hips only carry on the spine's own bend (forward fold past flexion, backbend past extension);
        // they never tip the other way to compensate an over-bent spine.
        const bend = this._spineBendAngle(fig, hip);
        if (Math.abs(bend) < THREE.MathUtils.degToRad(8) || ang * bend <= 0) return;
      }
      if (Math.abs(ang) < 1e-4) return;
      if (Math.abs(this._hipHingeRotate(fig, ang)) < 1e-5) return;
    }
  }

  /** Signed rotation angle of a world delta about the hip axis (its swing-twist "twist" part). */
  _pitchAbout(q, axis) {
    const w = q.w < 0 ? -1 : 1;
    return 2 * Math.atan2(w * (q.x * axis.x + q.y * axis.y + q.z * axis.z), w * q.w);
  }

  /**
   * FK drag / rotation ring on the trunk. applySpine(worldDelta) rotates the spine (with its limits);
   * the hips take part of the pitch about the hip axis:
   *  - straightening out of a hinge, the hips unfold first and the spine gets the remainder;
   *  - bending on past the spine's limit, the pitch the spine could not take continues at the hips.
   * Only the pitch component is ever handed over, so side bends / twists clamped at their limits never
   * leak into the hips.
   */
  _trunkDeltaWithHips(fig, worldDelta, applySpine) {
    const hip = this.limitsEnabled ? this._hipAxis(fig) : null;
    if (!hip) {
      applySpine(worldDelta);
      return;
    }
    let delta = worldDelta.clone().normalize();
    const cur = this._hipHingeAngle(fig, hip);
    const pitch = this._pitchAbout(delta, hip.axis);
    if (Math.abs(cur) > 1e-4 && pitch * cur < 0) {
      const h = this._hipHingeRotate(fig, Math.sign(pitch) * Math.min(Math.abs(pitch), Math.abs(cur)));
      delta = new THREE.Quaternion().setFromAxisAngle(hip.axis, -h).multiply(delta).normalize();
    }
    const top = fig.bones.spine_03 || fig.bones.spine_02;
    const before = top.getWorldQuaternion(new THREE.Quaternion());
    applySpine(delta);
    const achieved = top.getWorldQuaternion(new THREE.Quaternion()).multiply(before.invert()).normalize();
    const want = this._pitchAbout(delta, hip.axis);
    const over = want - this._pitchAbout(achieved, hip.axis);
    if (Math.abs(over) < THREE.MathUtils.degToRad(0.05) || over * want <= 0) return;
    const bend = this._spineBendAngle(fig, hip);
    if (Math.abs(bend) < THREE.MathUtils.degToRad(8) || over * bend <= 0) return;
    this._hipHingeRotate(fig, Math.sign(over) * Math.min(Math.abs(over), Math.abs(want)));
  }

  /** When the wrist target is beyond arm reach, let clavicle + spine lean toward it. */
  _reachAssist(fig, chainKey, target) {
    const spec = IK_CHAINS[chainKey];
    const A = new THREE.Vector3();
    const B = new THREE.Vector3();
    const C = new THREE.Vector3();
    fig.rootGroup.updateMatrixWorld(true);
    fig.bones[spec.root].getWorldPosition(A);
    fig.bones[spec.mid].getWorldPosition(B);
    fig.bones[spec.end].getWorldPosition(C);
    // An arm already straighter than the margin (T-pose) only gets help beyond its current reach, or merely
    // grabbing the wrist would lean the chest and drop the elbow (v8.6)
    const reach = Math.max((A.distanceTo(B) + B.distanceTo(C)) * 0.985, A.distanceTo(C));
    const dist = A.distanceTo(target);
    if (dist <= reach) return;
    const s = chainKey.endsWith('_l') ? 'l' : 'r';
    const shoulderTarget = A.clone().add(target.clone().sub(A).normalize().multiplyScalar(dist - reach));
    this._solveCCD(fig, `upperarm_${s}`, shoulderTarget, {
      chain: [[`clavicle_${s}`, 0.6], ['spine_03', 0.35], ['spine_02', 0.3], ['spine_01', 0.2]],
      stabilize: ['head', 0.4],
    });
  }

  /**
   * Hip handle: hip hike (tilt about the other hip) + hip shift (pelvis translate); the lower spine
   * counter-rotates so the chest stays upright (contrapposto). Solved absolutely from the drag start.
   */
  _dragHip(fig, boneName, target, start) {
    const pelvis = fig.bones.pelvis;
    if (!pelvis || !pelvis.parent) return;
    pelvis.position.copy(start.pelvisPos);
    pelvis.quaternion.copy(start.pelvisQ);
    if (start.spine01Q && fig.bones.spine_01) fig.bones.spine_01.quaternion.copy(start.spine01Q);
    fig.rootGroup.updateMatrixWorld(true);

    const O = start.otherHip;
    const from = start.handle.clone().sub(O);
    const to = target.clone().sub(O);
    if (from.lengthSq() > 1e-6 && to.lengthSq() > 1e-6) {
      const full = new THREE.Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
      const ang = quatAngle(full, new THREE.Quaternion());
      const maxTilt = THREE.MathUtils.degToRad(18);
      const tilt = new THREE.Quaternion().slerp(full, Math.min(0.6, ang > 1e-6 ? maxTilt / ang : 0.6));
      const P = new THREE.Vector3();
      pelvis.getWorldPosition(P);
      const newP = P.clone().sub(O).applyQuaternion(tilt).add(O);
      this._translatePelvisWorld(fig, newP.sub(P), { skipUpdate: true });
      this._applyWorldDeltaToBone(fig, 'pelvis', tilt, { noLimit: true, skipTwistBones: true });
      const counter = new THREE.Quaternion().slerp(tilt.clone().invert(), 0.8);
      this._applyWorldDeltaToBone(fig, 'spine_01', counter, { skipTwistBones: true });
    }
    fig.rootGroup.updateMatrixWorld(true);
    const H2 = this.handleWorldPosition(fig, boneName);
    this._translatePelvisWorld(fig, target.clone().sub(H2));
  }

  _translatePelvisWorld(fig, worldDelta, { skipUpdate = false } = {}) {
    const pelvis = fig.bones.pelvis;
    if (!pelvis || !pelvis.parent) return;
    fig.rootGroup.updateMatrixWorld(true);
    const P = new THREE.Vector3();
    pelvis.getWorldPosition(P);
    P.add(worldDelta);
    pelvis.parent.worldToLocal(P);
    pelvis.position.copy(P);
    if (!skipUpdate) fig.rootGroup.updateMatrixWorld(true);
  }

  /** Re-solve pinned limbs so their hands/feet keep world position and orientation. */
  _applyPins(fig, pinTargets) {
    if (!pinTargets || !pinTargets.length) return;
    const cur = new THREE.Vector3();
    const curQ = new THREE.Quaternion();
    for (const pin of pinTargets) {
      fig.rootGroup.updateMatrixWorld(true);
      fig.bones[pin.endName].getWorldPosition(cur);
      fig.bones[pin.endName].getWorldQuaternion(curQ);
      // Already in place (e.g. torso drag did not affect this limb): don't touch it, so a straight
      // leg is not bent by the IK reach margin.
      if (cur.distanceToSquared(pin.pos) < 1e-8 && quatAngle(curQ, pin.q) < 1e-3) continue;
      this.solveTwoBoneIK(fig, pin.limb, pin.pos, { poleMode: 'current', endWorldQ: pin.q, skipTwistBones: true });
    }
  }

  /** If a pinned leg cannot reach its foot (pelvis pulled too far), pull the pelvis back. */
  _settlePelvisForPins(fig, pinTargets) {
    const legs = (pinTargets || []).filter((p) => p.limb.startsWith('leg'));
    if (!legs.length) return;
    const cur = new THREE.Vector3();
    for (let i = 0; i < 4; i++) {
      fig.rootGroup.updateMatrixWorld(true);
      const corr = new THREE.Vector3();
      let n = 0;
      for (const pin of legs) {
        fig.bones[pin.endName].getWorldPosition(cur);
        const miss = pin.pos.clone().sub(cur);
        if (miss.length() > 0.003) {
          corr.add(miss);
          n++;
        }
      }
      if (!n) break;
      this._translatePelvisWorld(fig, corr.multiplyScalar(1 / legs.length));
      this._applyPins(fig, pinTargets);
    }
  }

  // ---------------------------------------------------------------------------
  // FK screen-space rotation (IK mode off)
  // ---------------------------------------------------------------------------

  _rotateBoneScreenSpace(fig, boneName, dx, dy) {
    const lim = getLimitForBone(fig, boneName);

    // 1-DOF hinges (elbows & knees): map drag cleanly along flexion X, and horizontal drag on elbow to forearm twist
    if (lim && lim.hinge && this.limitsEnabled) {
      const bone = fig.bones[boneName];
      const restQ = fig.restQuats[boneName];
      if (!bone || !restQ) return;
      const prev = bone.quaternion.clone();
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
      this.clampBoneSwingTwist(fig, boneName, prev);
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

    if (boneName === 'head' && this.headNeckCoupling && fig.bones.neck_01) {
      this._rotateHeadWithNeck(fig, worldDelta);
      return;
    }

    if (boneName === 'spine_01' && fig.bones.spine_02) {
      // Past the spine's flexion/extension limit the bend continues at the hips (and unfolds there first)
      this._trunkDeltaWithHips(fig, worldDelta, (d) => {
        const half = new THREE.Quaternion().slerpQuaternions(new THREE.Quaternion(), d, 0.52);
        this._applyWorldDeltaToBone(fig, 'spine_01', half, { preserveTwist: true });
        this._applyWorldDeltaToBone(fig, 'spine_02', half, { preserveTwist: true });
      });
      this.mannequinMgr.updateTwistBones(fig);
      fig.rootGroup.updateMatrixWorld(true);
      return;
    }

    this._applyWorldDeltaToBone(fig, boneName, worldDelta, { preserveTwist: true });
  }

  /**
   * Apply a world-space rotation delta to a bone.
   * preserveTwist: only the component of the delta about the bone's own axis changes its twist,
   * so dragging a raised limb around never secretly accumulates axial twist (swing-twist holonomy).
   */
  _applyWorldDeltaToBone(fig, boneName, worldDelta, { preserveTwist = false, noLimit = false, skipTwistBones = false, fresh = false } = {}) {
    const bone = fig.bones[boneName];
    if (!bone || !bone.parent) return;
    // fresh：调用方保证矩阵已是最新（CCD 循环），省掉整个人偶的刷新
    if (!fresh) fig.rootGroup.updateMatrixWorld(true);

    const parentWorldQ = new THREE.Quaternion();
    bone.parent.getWorldQuaternion(parentWorldQ);
    const curWorldQ = new THREE.Quaternion();
    bone.getWorldQuaternion(curWorldQ);
    const prevLocal = bone.quaternion.clone();

    const nextWorldQ = worldDelta.clone().multiply(curWorldQ).normalize();
    const nextLocalQ = parentWorldQ.clone().invert().multiply(nextWorldQ).normalize();

    const restQ = fig.restQuats[boneName];
    const lim = getLimitForBone(fig, boneName);
    if (preserveTwist && restQ && lim && !lim.hinge) {
      const boneAxisW = _Y.clone().applyQuaternion(curWorldQ).normalize();
      const explicitTwistDeg = preserveTwist === 'keep' ? 0 : THREE.MathUtils.radToDeg(twistAngleAbout(worldDelta, boneAxisW));
      const prevST = decomposeSwingTwistY(restQ.clone().invert().multiply(prevLocal));
      const nextST = decomposeSwingTwistY(restQ.clone().invert().multiply(nextLocalQ));
      if (lim.jcs) {
        // Hips keep their anatomical (joint-coordinate) rotation instead: swinging a flexed thigh out
        // to the side then leaves the knee pointing where it pointed, rather than rolling it inward
        const pj = hipJCSFromST(prevST);
        const nj = hipJCSFromST(nextST);
        const st = hipJCSToST({ flex: nj.flex, abd: nj.abd, rot: pj.rot + explicitTwistDeg });
        bone.quaternion.copy(restQ).multiply(composeSwingTwistY(st.tx, st.ty, st.tz)).normalize();
      } else {
        bone.quaternion
          .copy(restQ)
          .multiply(composeSwingTwistY(nextST.tx, prevST.ty + explicitTwistDeg, nextST.tz))
          .normalize();
      }
    } else {
      bone.quaternion.copy(nextLocalQ);
    }

    if (this.limitsEnabled && !noLimit) {
      this.clampBoneSwingTwist(fig, boneName, prevLocal, { skipTwistBones });
    } else if (!skipTwistBones) {
      this.mannequinMgr.updateTwistBones(fig);
    }
    fig.rootGroup.updateMatrixWorld(true);
  }

  // ---------------------------------------------------------------------------
  // Limits
  // ---------------------------------------------------------------------------

  _clampedLocal(fig, boneName, localQ) {
    const lim = getLimitForBone(fig, boneName);
    const restQ = fig.restQuats[boneName];
    const st = decomposeSwingTwistY(restQ.clone().invert().multiply(localQ).normalize());
    const c = clampSwingTwist(lim, st);
    return {
      q: restQ.clone().multiply(composeSwingTwistY(c.tx, c.ty, c.tz)).normalize(),
      excessY: st.ty - c.ty,
    };
  }

  /**
   * True biomechanical Swing-Twist Cone & 1-DOF Hinge constraint + Scapulohumeral clavicle rhythm.
   * prevQ (optional): last valid local rotation. When the plain clamp would teleport the bone
   * (e.g. a rotation that wrapped past 180deg flips to the opposite limit), we instead stop at the
   * last valid point on the path from prevQ, so joints never jump.
   */
  clampBoneSwingTwist(fig, boneName, prevQ = null, { skipTwistBones = false } = {}) {
    const lim = getLimitForBone(fig, boneName);
    const bone = fig.bones[boneName];
    const restQ = fig.restQuats[boneName];
    if (!lim || !bone || !restQ) {
      if (!skipTwistBones) this.mannequinMgr.updateTwistBones(fig);
      return;
    }

    const proposed = bone.quaternion.clone();
    let result = this._clampedLocal(fig, boneName, proposed);

    if (prevQ) {
      const angProp = quatAngle(prevQ, proposed);
      const angClamp = quatAngle(prevQ, result.q);
      // A clamp may slide along the boundary a little, but never much further than the input moved
      // (wrapping past 180deg jumps >20deg beyond angProp).
      if (angClamp > Math.max(angProp + THREE.MathUtils.degToRad(2.5), THREE.MathUtils.degToRad(20))) {
        // Discontinuous clamp: walk the path prev -> proposed and keep the furthest valid point
        const within = (q) => quatAngle(this._clampedLocal(fig, boneName, q).q, q) < THREE.MathUtils.degToRad(0.4);
        let lo = 0;
        let hi = 1;
        const tmp = new THREE.Quaternion();
        for (let i = 0; i < 14; i++) {
          const mid = (lo + hi) * 0.5;
          tmp.slerpQuaternions(prevQ, proposed, mid);
          if (within(tmp)) lo = mid;
          else hi = mid;
        }
        tmp.slerpQuaternions(prevQ, proposed, lo);
        result = this._clampedLocal(fig, boneName, tmp);
        result.excessY = 0;
      }
    }

    // Route disallowed axial twist from hinge/wrist onto forearm pronation/supination
    if (lim.twistTarget && fig.bones[lim.twistTarget] && Math.abs(result.excessY) > 0.01) {
      const tb = fig.bones[lim.twistTarget];
      const trq = fig.restQuats[lim.twistTarget];
      const tst = decomposeSwingTwistY(trq.clone().invert().multiply(tb.quaternion).normalize());
      const tLim = getLimitForBone(fig, lim.twistTarget);
      const nextTY = Math.max(tLim.y[0], Math.min(tLim.y[1], tst.ty + result.excessY));
      tb.quaternion.copy(trq).multiply(composeSwingTwistY(0, nextTY, 0)).normalize();
    }

    bone.quaternion.copy(result.q);

    // Scapulohumeral rhythm: lifting upperarm naturally elevates clavicle (applied incrementally
    // so manual clavicle edits are preserved). Interactive edits (prevQ given: drag, ring, IK) keep the
    // arm pointing where the user put it -- the girdle only lifts the shoulder; presets and numeric
    // sliders keep their exact local angles.
    if (boneName === 'upperarm_l' || boneName === 'upperarm_r') {
      this._applyClavicleRhythm(fig, boneName.endsWith('_l') ? 'l' : 'r', { compensate: !!prevQ });
    }

    if (!skipTwistBones) this.mannequinMgr.updateTwistBones(fig);
  }

  /** armLocalQ: upper-arm rotation in the rhythm-free clavicle frame (defaults to the bone's own). */
  _rhythmQuat(fig, s, armLocalQ = null) {
    const ua = fig.bones[`upperarm_${s}`];
    const la = fig.bones[`lowerarm_${s}`];
    const clavRest = fig.restQuats[`clavicle_${s}`];
    const clavParent = fig.bones[`clavicle_${s}`]?.parent?.name;
    const k = s === 'l' ? 1 : -1;
    // Arm direction in the thorax frame (clavicle at rest), and the same at the rest pose. Using the real
    // humeral elevation makes the girdle respond the same in every plane.
    const unit = la.position.clone().normalize();
    const dir = unit.clone().applyQuaternion(armLocalQ || ua.quaternion).applyQuaternion(clavRest);
    const dir0 = unit.clone().applyQuaternion(fig.restQuats[`upperarm_${s}`]).applyQuaternion(clavRest);
    const deg = (v) => THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(-v.y, -1, 1)));
    const elev = deg(dir);
    const e = Math.max(0, elev - Math.max(deg(dir0), 24));
    if (!fig.shoulderFixed) {
      // Legacy non-relocated clavicles slope downward; cap rhythm elevation so they never over-flare
      return composeSwingTwistY(0, 0, k * Math.min(24, e * 0.20));
    }
    // Elevation in an upright chest frame. The thorax bone's rest frame is pitched (~16 deg on the studio
    // rigs), so `elev` under-reads a forward-raised arm by that much and the overhead terms below never
    // engaged for arms raised in front of the face.
    const thoraxRestW = (clavParent && fig.restWorldQuats && fig.restWorldQuats[clavParent]) || null;
    const elevA = thoraxRestW ? deg(dir.clone().applyQuaternion(thoraxRestW)) : elev;
    // v8.0: overhead the girdle keeps rising (Magic Poser Untitled (1).obj: the raised arm leaves a shoulder
    // that sits level with the ear lobe, upper arm near vertical, elbow only slightly bent).
    const clavZ = k * Math.min(36, e * 0.27 + 0.05 * Math.max(0, elev - 95) + 0.25 * Math.max(0, elevA - 105));
    // Reaching forward / across midline protracts the scapula along canonical +tx (for both L and R)
    const fwdReach = Math.max(0, dir.z - dir0.z) * 22 + Math.max(0, -dir.x * k) * 16 * _smooth01(-0.02, 0.35, dir.z);
    const backReach = Math.max(0, dir0.z - dir.z - 0.1) * 10;
    // Protraction belongs to forward reaching at chest/shoulder height. Past ~100 deg the scapula rotates
    // upward and the clavicle retracts instead of sliding forward round the ribs; full protraction overhead
    // put the shoulder 7-10 cm in front of the reference, the elbow ~9 cm in front, and turned the upper
    // back into a flat slope with the arm sprouting from the chest (v7.9 back / side views).
    const ohFade = 1 - 0.95 * _smooth01(95, 135, elevA);
    const ohRetract = 12 * _smooth01(105, 155, elevA);
    const clavX = Math.min(26, fwdReach * ohFade) - Math.min(10, backReach) - ohRetract;
    return composeSwingTwistY(clavX, 0, clavZ);
  }

  _applyClavicleRhythm(fig, s, { compensate = false } = {}) {
    const clav = fig.bones[`clavicle_${s}`];
    if (!clav || !fig.restQuats[`clavicle_${s}`]) return;
    if (!fig._clavRhythm) fig._clavRhythm = {};
    const ua = fig.bones[`upperarm_${s}`];
    if (compensate && ua) {
      // clavicle = base * last. Arm orientation in the base frame: total = last * ua. Re-derive the
      // rhythm from that, swap it into the clavicle, and give the arm next^-1 * total so
      // clavicle * upperarm (the arm's world direction) is unchanged.
      let last = fig._clavRhythm[s];
      if (!last) {
        // 没有记录（套姿势、撤销 / 重做、读工程、镜像后都会清掉）：锁骨在静止位 = 还没有节律；否则认为锁骨里
        // 已含当前手臂对应的节律（与下面非交互分支同一假设），用不动点反推。v10.10 之前这里当作"没有节律"，
        // 已经抬起 / 前伸的锁骨被当成基准再叠一层，每次撤销后第一次拖手腕肩膀就多前伸约 12°，手臂越来越内收。
        last = new THREE.Quaternion();
        if (quatAngle(clav.quaternion, fig.restQuats[`clavicle_${s}`]) > 1e-3) {
          for (let it = 0; it < 4; it++) last = this._rhythmQuat(fig, s, last.clone().multiply(ua.quaternion));
        }
      }
      const total = last.clone().multiply(ua.quaternion);
      const base = clav.quaternion.clone().multiply(last.clone().invert());
      let clavNew = base.clone().multiply(this._rhythmQuat(fig, s, total)).normalize();
      if (this.limitsEnabled) clavNew = this._clampedLocal(fig, `clavicle_${s}`, clavNew).q;
      const nextEff = base.clone().invert().multiply(clavNew).normalize();
      clav.quaternion.copy(clavNew);
      ua.quaternion.copy(nextEff.clone().invert().multiply(total)).normalize();
      if (this.limitsEnabled) ua.quaternion.copy(this._clampedLocal(fig, `upperarm_${s}`, ua.quaternion).q);
      fig._clavRhythm[s] = nextEff;
      return;
    }
    const next = this._rhythmQuat(fig, s);
    const last = fig._clavRhythm[s];
    if (!last) {
      // Legacy behaviour on first use: rhythm is absolute relative to the clavicle rest pose
      // only if the clavicle is still at rest; otherwise assume current clavicle already contains it.
      const atRest = quatAngle(clav.quaternion, fig.restQuats[`clavicle_${s}`]) < 1e-3;
      if (atRest) clav.quaternion.copy(fig.restQuats[`clavicle_${s}`]).multiply(next).normalize();
      if (this.limitsEnabled) {
        clav.quaternion.copy(this._clampedLocal(fig, `clavicle_${s}`, clav.quaternion).q);
      }
      fig._clavRhythm[s] = next.clone();
      return;
    }
    clav.quaternion.multiply(last.clone().invert()).multiply(next).normalize();
    if (this.limitsEnabled) {
      clav.quaternion.copy(this._clampedLocal(fig, `clavicle_${s}`, clav.quaternion).q);
    }
    fig._clavRhythm[s] = next.clone();
  }

  // ---------------------------------------------------------------------------
  // 2-bone IK
  // ---------------------------------------------------------------------------

  /**
   * Analytic 2-Bone Limb IK with biomechanical Swing-Twist clamping and natural wrist/ankle handling.
   * opts.poleMode: 'anatomical' (default, + pole slider) or 'current' (keep the limb's present bend plane)
   * opts.endWorldQ: restore this world orientation on the hand/foot (used by pins)
   */
  /**
   * Natural knee direction for a foot target (v8.4). The knee points forward while the foot is below the
   * hip (standing, stepping, chair sitting, kneeling). When the leg is folded and the foot comes up to
   * about hip level in front of the body and toward / across the midline (cross-legged, butterfly,
   * figure-4), a real hip externally rotates and the knee falls open outward and a little up. Every factor
   * is a smoothstep of the target, so the knee swings out continuously while the foot is dragged in.
   * rel = target - hip; legLen = thigh + shin.
   */
  _legNaturalPole(spec, rel, legLen, figFwd, figRight, figUp) {
    const dist = Math.max(1e-4, rel.length());
    const ss = THREE.MathUtils.smoothstep;
    const lateral = figRight.clone().multiplyScalar(spec.side);
    const below = -rel.dot(figUp) / dist; // 1 = foot straight below the hip
    const medial = -rel.dot(lateral) / dist; // > 0 = foot inside the hip line
    const front = rel.dot(figFwd) / dist;
    const foldUp = 1 - ss(below, 0.3, 0.72);
    const folded = 1 - ss(dist / legLen, 0.5, 0.85);
    const inward = ss(medial, -0.15, 0.3);
    const inFront = ss(front, -0.1, 0.3);
    const open = foldUp * folded * inward * inFront;
    if (open < 1e-3) return figFwd.clone();
    const outPole = lateral.addScaledVector(figUp, -0.1).addScaledVector(figFwd, 0.1).normalize();
    return figFwd.clone().multiplyScalar(1 - open).addScaledVector(outPole, open).normalize();
  }

  /**
   * The natural knee direction may ask the hip for more rotation than it has (leg proportions differ
   * between models). Rotate the pole about the hip->foot line to the nearest direction whose thigh
   * orientation is inside the hip limits, so the foot still reaches its target and the knee moves
   * continuously. The thigh orientation for a pole is built directly from the thigh direction and the
   * knee hinge axis (thigh x shin), without touching the bones.
   */
  _legPoleWithinLimits(fig, spec, rootBone, midBone, endBone, dirAT, d, L1, L2, pole) {
    const parentW = rootBone.parent.getWorldQuaternion(new THREE.Quaternion());
    const parentInv = parentW.clone().invert();
    const e2 = midBone.position.clone().normalize();
    const e1 = new THREE.Vector3(1, 0, 0).applyQuaternion(midBone.quaternion);
    e1.addScaledVector(e2, -e1.dot(e2)).normalize();
    const localBasis = new THREE.Matrix4().makeBasis(e1, e2, new THREE.Vector3().crossVectors(e1, e2));
    const localInv = localBasis.clone().transpose();
    const cosA = Math.max(-1, Math.min(1, (L1 * L1 + d * d - L2 * L2) / (2 * L1 * d)));
    const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
    const C = dirAT.clone().multiplyScalar(d);
    const u = new THREE.Vector3();
    const v = new THREE.Vector3();
    const n = new THREE.Vector3();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    let best = null;
    for (let i = 0; i <= 48; i++) {
      const k = (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 2.5;
      p.copy(pole).applyAxisAngle(dirAT, THREE.MathUtils.degToRad(k));
      p.addScaledVector(dirAT, -p.dot(dirAT));
      if (p.lengthSq() < 1e-8) continue;
      p.normalize();
      u.copy(dirAT).multiplyScalar(cosA).addScaledVector(p, sinA); // thigh direction (unit)
      v.copy(C).addScaledVector(u, -L1).normalize(); // shin direction
      n.crossVectors(u, v);
      if (n.lengthSq() < 1e-8) return pole; // straight leg: the pole does not change the hip
      n.normalize();
      m.makeBasis(n, u, new THREE.Vector3().crossVectors(n, u)).multiply(localInv);
      q.setFromRotationMatrix(m).premultiply(parentInv);
      const c = this._clampedLocal(fig, rootBone.name, q).q;
      const loss = quatAngle(c, q);
      if (loss < THREE.MathUtils.degToRad(0.5)) return p.clone();
      if (!best || loss < best.loss) best = { loss, p: p.clone() };
    }
    return best ? best.p : pole;
  }

  /**
   * Default bend direction (unit, not yet perpendicular to A->target) of a limb for a wrist / ankle target:
   * the anatomical elbow pole (down-back-out low, forward when reaching up / across) or the natural knee pole
   * (v8.4), plus the manual pole angle. Shared by the solver and _limbPoleOffset so both agree exactly.
   */
  _defaultPole(fig, chainKey, A, target, L1, L2) {
    const spec = IK_CHAINS[chainKey];
    const pq = (fig.bones.pelvis || fig.rootGroup).getWorldQuaternion(new THREE.Quaternion());
    const figFwd = new THREE.Vector3(0, 0, 1).applyQuaternion(pq).normalize();
    const figRight = new THREE.Vector3(1, 0, 0).applyQuaternion(pq).normalize();
    const figUp = new THREE.Vector3(0, 1, 0).applyQuaternion(pq).normalize();
    const rel = target.clone().sub(A);
    const dir = rel.clone().normalize();
    let pole;
    if (spec.isArm) {
      const poleLow = figUp.clone().multiplyScalar(-0.80).addScaledVector(figFwd, -0.35).addScaledVector(figRight, spec.side * 0.50);
      // Reaching up / medially: the elbow points cleanly forward so the upper arm tucks beside the head
      const medial = THREE.MathUtils.clamp(-rel.dot(figRight) * spec.side / 0.16, 0, 1);
      const poleHigh = figRight.clone().multiplyScalar(spec.side * 0.42 * (1 - 0.82 * medial)).addScaledVector(figFwd, 0.90).addScaledVector(figUp, -0.06);
      const elev = THREE.MathUtils.smoothstep(dir.dot(figUp), 0.20, 0.75);
      pole = poleLow.lerp(poleHigh, elev).normalize();
    } else {
      pole = this._legNaturalPole(spec, rel, L1 + L2, figFwd, figRight, figUp);
    }
    const poleDeg = this.poleAngles[chainKey] || 0;
    if (Math.abs(poleDeg) > 0.1) pole.applyAxisAngle(dir, THREE.MathUtils.degToRad(poleDeg));
    return pole;
  }

  /**
   * Signed angle (rad, about the root->end line) from the limb's default bend direction (_defaultPole) to
   * where the knee / elbow points now, weighted by how bent the limb is (a straight limb has no defined bend
   * direction). Taken once per wrist / ankle drag and kept for the whole drag, so grabbing the hand or foot
   * never snaps a knee (v8.5) or an elbow (v8.6) the user turned out or in back to the default.
   */
  _limbPoleOffset(fig, chainKey) {
    const spec = IK_CHAINS[chainKey];
    fig.rootGroup.updateMatrixWorld(true);
    const A = fig.bones[spec.root].getWorldPosition(new THREE.Vector3());
    const B = fig.bones[spec.mid].getWorldPosition(new THREE.Vector3());
    const C = fig.bones[spec.end].getWorldPosition(new THREE.Vector3());
    const L1 = A.distanceTo(B);
    const rel = C.clone().sub(A);
    if (rel.lengthSq() < 1e-8) return 0;
    const dir = rel.clone().normalize();
    const nat = this._defaultPole(fig, chainKey, A, C, L1, B.distanceTo(C));
    nat.addScaledVector(dir, -nat.dot(dir));
    const bend = B.clone().sub(A);
    bend.addScaledVector(dir, -bend.dot(dir));
    const amt = Math.min(1, bend.length() / (0.12 * L1));
    if (amt < 1e-3 || nat.lengthSq() < 1e-8) return 0;
    nat.normalize();
    bend.normalize();
    const ang = Math.atan2(dir.dot(new THREE.Vector3().crossVectors(nat, bend)), nat.dot(bend));
    return ang * amt;
  }

  /** v8.5 name, kept for probes / tests. */
  _kneePoleOffset(fig, chainKey) {
    return this._limbPoleOffset(fig, chainKey);
  }

  solveTwoBoneIK(fig, chainKey, targetWorldPos, opts = {}) {
    const spec = IK_CHAINS[chainKey];
    if (!spec) return;
    const rootBone = fig.bones[spec.root];
    const midBone = fig.bones[spec.mid];
    const endBone = fig.bones[spec.end];
    if (!rootBone || !midBone || !endBone) return;

    fig.rootGroup.updateMatrixWorld(true);
    const savedEndWorldQ = new THREE.Quaternion();
    endBone.getWorldQuaternion(savedEndWorldQ);
    const prevRoot = rootBone.quaternion.clone();
    const prevMid = midBone.quaternion.clone();
    const prevEnd = endBone.quaternion.clone();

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
    // The reach margin keeps the bend plane defined, but a limb that is already straighter than that must not
    // be bent by merely grabbing it (v8.6: holding a standing ankle popped the knee 4.3 cm forward and pulled
    // the foot 8 mm off its spot; a T-pose wrist dropped the elbow 3.9 cm). Never shorten past the current reach.
    const maxDist = Math.max(L1 + L2 - 0.008, Math.min(A.distanceTo(C), L1 + L2 - 1e-4));
    const d = Math.max(minDist, Math.min(maxDist, rawDist));
    const dirAT = toTarget.normalize();

    let pole = this._defaultPole(fig, chainKey, A, targetWorldPos, L1, L2);
    // Wrist / ankle drag: keep the elbow's / knee's angle to the default direction it had when the drag
    // started, so grabbing the hand or foot never snaps a limb the user turned back to the default
    if (opts.poleOffset) pole.applyAxisAngle(dirAT, opts.poleOffset);
    if (!spec.isArm && this.limitsEnabled && !opts.poleDir && !opts.poleMode) {
      pole = this._legPoleWithinLimits(fig, spec, rootBone, midBone, endBone, dirAT, d, L1, L2, pole);
    }

    if (opts.poleDir) {
      pole = opts.poleDir.clone();
    } else if (opts.poleMode === 'current') {
      // Keep the present elbow/knee direction; fall back to anatomical pole when the limb is straight
      const acDir = C.clone().sub(A).normalize();
      const bendVec = B.clone().sub(A);
      bendVec.addScaledVector(acDir, -bendVec.dot(acDir));
      const bendAmt = Math.min(1, bendVec.length() / (0.12 * L1));
      if (bendVec.lengthSq() > 1e-8) {
        pole = pole.normalize().multiplyScalar(1 - bendAmt).addScaledVector(bendVec.normalize(), bendAmt);
      }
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
    rootBone.updateMatrixWorld(true);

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
      rootBone.updateMatrixWorld(true);
    }

    // 3. Align lower segment (B -> C) to (B -> desiredC)
    midBone.getWorldPosition(B);
    endBone.getWorldPosition(C);
    const curBC2 = C.clone().sub(B).normalize();
    const newBC2 = desiredC.clone().sub(B).normalize();
    const q2 = new THREE.Quaternion().setFromUnitVectors(curBC2, newBC2);
    this._rotateWorldUnclamped(fig, midBone, q2);
    midBone.updateMatrixWorld(true);

    // 4. Enforce Swing-Twist limits on rootBone first, then re-aim & clamp midBone so
    // shoulder/hip clamping never leaves the elbow/wrist or knee/ankle skewed off-target
    if (this.limitsEnabled) {
      this.clampBoneSwingTwist(fig, spec.root, prevRoot, { skipTwistBones: true });
      this._refreshFrom(fig, spec.root);
      midBone.getWorldPosition(B);
      endBone.getWorldPosition(C);
      const curBC3 = C.clone().sub(B);
      const newBC3 = desiredC.clone().sub(B);
      if (curBC3.lengthSq() > 1e-6 && newBC3.lengthSq() > 1e-6) {
        const q2Fix = new THREE.Quaternion().setFromUnitVectors(curBC3.normalize(), newBC3.normalize());
        this._rotateWorldUnclamped(fig, midBone, q2Fix);
        midBone.updateMatrixWorld(true);
      }
      this.clampBoneSwingTwist(fig, spec.mid, prevMid, { skipTwistBones: true });
      this._refreshFrom(fig, spec.mid);
    }

    // 5. End effector orientation: pinned -> restore exactly; foot near floor -> level softly
    endBone.getWorldPosition(C);
    if (opts.endWorldQ && endBone.parent) {
      const endParentWorldQ = new THREE.Quaternion();
      endBone.parent.getWorldQuaternion(endParentWorldQ);
      endBone.quaternion.copy(endParentWorldQ.invert().multiply(opts.endWorldQ).normalize());
    } else if (!spec.isArm && C.y < 0.24 && endBone.parent) {
      const endParentWorldQ = new THREE.Quaternion();
      endBone.parent.getWorldQuaternion(endParentWorldQ);
      const curEndWQ = new THREE.Quaternion();
      endBone.getWorldQuaternion(curEndWQ);
      const blendedWQ = curEndWQ.slerp(savedEndWorldQ, 0.55).normalize();
      endBone.quaternion.copy(endParentWorldQ.invert().multiply(blendedWQ).normalize());
    }

    if (this.limitsEnabled) {
      this.clampBoneSwingTwist(fig, spec.end, opts.endWorldQ ? null : prevEnd, { skipTwistBones: true });
    }
    if (!opts.skipTwistBones) {
      this.mannequinMgr.updateTwistBones(fig);
      this.propMgr?.updateAttachedProps(this.mannequinMgr);
    }

    fig.rootGroup.updateMatrixWorld(true);
  }

  /**
   * v10.11 只重算一根骨及其子孙的世界矩阵（祖先沿链先刷新）。IK / CCD 内部每改一根骨就整个人偶
   * updateMatrixWorld(true)（66 个节点）是接触求解的大头；改一根骨只影响它下面这一段。
   * 上臂的限位会顺带改锁骨（肩胛节律），手的限位会改前臂扭转骨，所以从它们的父骨开始刷新。
   */
  _refreshFrom(fig, boneName) {
    const s = boneName.slice(-1);
    let b = fig.bones[boneName];
    if (boneName.startsWith('upperarm_')) b = fig.bones[`clavicle_${s}`] || b;
    else if (boneName.startsWith('hand_')) b = fig.bones[`lowerarm_${s}`] || b;
    if (!b) return;
    if (b.parent) b.parent.updateWorldMatrix(true, false);
    b.updateMatrixWorld(true);
  }

  _rotateWorldUnclamped(fig, bone, worldDelta) {
    if (!bone.parent) return;
    const pwq = new THREE.Quaternion();
    bone.parent.getWorldQuaternion(pwq);
    const cwq = new THREE.Quaternion();
    bone.getWorldQuaternion(cwq);
    bone.quaternion.copy(pwq.invert().multiply(worldDelta).multiply(cwq).normalize());
  }

  _resetGizmoAxes() {
    this.transformControls.showX = true;
    this.transformControls.showY = true;
    this.transformControls.showZ = true;
  }

  selectJoint(boneName) {
    this._clearMultiState();
    const fig = this.mannequinMgr.getActiveFigure();
    this.selectedBoneName = boneName;
    this.selectionMode = boneName ? 'joint' : 'none';
    this.mannequinMgr.updateSelectionHighlight(null);

    for (const [b, item] of this.handleMap.entries()) {
      item.el.classList.toggle('active', b === boneName);
    }
    for (const [b, item] of this.fingerHandleMap.entries()) {
      item.el.classList.toggle('active', b === boneName);
    }

    if (!boneName || !fig || !fig.bones[boneName]) {
      this.transformControls.detach();
      this.transformControls.visible = false;
      this.transformControls.enabled = false;
      this._resetGizmoAxes();
      if (this.onSelect) this.onSelect(null);
      return;
    }

    const bone = fig.bones[boneName];
    this._resetGizmoAxes();
    this.transformControls.setSpace('local');
    this.transformControls.setSize(FINGER_BONE_RE.test(boneName) ? 0.34 : 0.68);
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

  selectWholeFigure(figId = null, mode = this.wholeTransformMode) {
    this._clearMultiState();
    if (figId) this.mannequinMgr.setActiveFigure(figId);
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig) return;
    this.selectedBoneName = null;
    this.selectionMode = 'figure';
    this.wholeTransformMode = mode === 'rotate' ? 'rotate' : 'translate';
    this.mannequinMgr.updateSelectionHighlight(fig.id);

    for (const item of this.handleMap.values()) item.el.classList.remove('active');
    for (const item of this.fingerHandleMap.values()) item.el.classList.remove('active');

    if (fig.visible === false) {
      this.transformControls.detach();
      this.transformControls.visible = false;
      this.transformControls.enabled = false;
    } else {
      this.transformControls.attach(fig.rootGroup);
      this.transformControls.setSize(0.76);
      if (this.wholeTransformMode === 'rotate') {
        this.transformControls.setMode('rotate');
        this.transformControls.setSpace('local');
        this.transformControls.showX = false;
        this.transformControls.showZ = false;
        this.transformControls.showY = true;
      } else {
        this.transformControls.setMode('translate');
        this.transformControls.setSpace('world');
        this._resetGizmoAxes();
      }
      this.transformControls.visible = true;
      this.transformControls.enabled = true;
    }
    if (this.onSelect) this.onSelect('__figure__');
  }

  selectProp(propId, mode = this.propTransformMode) {
    this._clearMultiState();
    const prop = this.propMgr ? this.propMgr.selectProp(propId) : null;
    this.selectedBoneName = null;
    this.mannequinMgr.updateSelectionHighlight(null);
    for (const item of this.handleMap.values()) item.el.classList.remove('active');
    for (const item of this.fingerHandleMap.values()) item.el.classList.remove('active');

    if (!prop) {
      this.selectionMode = 'none';
      this.transformControls.detach();
      this.transformControls.visible = false;
      this.transformControls.enabled = false;
      this._resetGizmoAxes();
      if (this.onSelect) this.onSelect(null);
      return;
    }

    this.selectionMode = 'prop';
    this.propTransformMode = ['translate', 'rotate', 'scale'].includes(mode) ? mode : 'translate';
    this._resetGizmoAxes();
    if (prop.attachTo || !prop.visible) {
      this.transformControls.detach();
      this.transformControls.visible = false;
      this.transformControls.enabled = false;
    } else {
      this.transformControls.attach(prop.mesh);
      this.transformControls.setSize(0.62);
      this.transformControls.setMode(this.propTransformMode);
      this.transformControls.setSpace(this.propTransformMode === 'translate' ? 'world' : 'local');
      this.transformControls.visible = true;
      this.transformControls.enabled = true;
    }
    if (this.onSelect) this.onSelect('__prop__');
  }

  // ---------------------------------------------------------------------------
  // v10.18 多选与成组
  //   - iPad：选中人偶 / 道具后点按键行的「多选」，之后点别的人偶 / 道具 = 加入 / 移出选择；
  //     桌面：Shift / Ctrl / ⌘ + 点击同样加入 / 移出。
  //   - 拖动任一选中对象的身体 / 拖轴心手柄 = 整组平移；旋转 = 绕轴心水平转。
  //   - 成组后：点组里任何一个 = 选中整组；整组选中时再点其中一个 = 只选它（单独调整）。
  // ---------------------------------------------------------------------------

  _groupedThingsExist() {
    return this.mannequinMgr.figures.some((f) => f.groupId) || !!this.propMgr?.props.some((p) => p.groupId);
  }

  /** What a ray hits first: { kind: 'figure' | 'prop', id, point } or null (props are tested first, as in a plain tap). */
  _pickObject(raycaster, tmpBox) {
    if (this.propMgr && this.propMgr.props.length) {
      const meshes = this.propMgr.props.filter((p) => p.visible && !p.attachTo).map((p) => p.mesh);
      const h = meshes.length ? raycaster.intersectObjects(meshes, true)[0] : null;
      if (h) {
        let o = h.object;
        while (o && !o.userData.propId) o = o.parent;
        if (o) return { kind: 'prop', id: o.userData.propId, point: h.point };
      }
    }
    const cands = [];
    for (const fig of this.mannequinMgr.figures) {
      if (fig.visible === false) continue;
      tmpBox.setFromObject(fig.skinnedMesh).expandByScalar(0.28);
      if (raycaster.ray.intersectsBox(tmpBox)) cands.push(fig.skinnedMesh);
    }
    const h = cands.length ? raycaster.intersectObjects(cands, false)[0] : null;
    if (h) {
      const fig = this.mannequinMgr.figures.find((f) => f.skinnedMesh === h.object);
      if (fig) return { kind: 'figure', id: fig.id, point: h.point };
    }
    return null;
  }

  _thing(kind, id) {
    return kind === 'figure' ? this.mannequinMgr.getFigure(id) : this.propMgr?.getProp(id);
  }

  _thingObject(kind, id) {
    const t = this._thing(kind, id);
    if (!t) return null;
    return kind === 'figure' ? t.rootGroup : t.attachTo ? null : t.mesh;
  }

  groupOf(kind, id) {
    const t = this._thing(kind, id);
    return (t && t.groupId) || null;
  }

  groupMembers(gid) {
    if (!gid) return [];
    return [
      ...this.mannequinMgr.figures.filter((f) => f.groupId === gid).map((f) => ({ kind: 'figure', id: f.id })),
      ...(this.propMgr?.props || []).filter((p) => p.groupId === gid && !p.attachTo).map((p) => ({ kind: 'prop', id: p.id })),
    ];
  }

  _isMultiMember(kind, id) {
    return !!this.multi && this.multi.items.some((it) => it.kind === kind && it.id === id);
  }

  /** The current single selection as a multi item list (empty when nothing whole is selected). */
  _currentItems() {
    if (this.selectionMode === 'multi' && this.multi) return this.multi.items.slice();
    if (this.selectionMode === 'figure') {
      const f = this.mannequinMgr.getActiveFigure();
      return f ? [{ kind: 'figure', id: f.id }] : [];
    }
    if (this.selectionMode === 'prop') {
      const p = this.propMgr?.getSelectedProp();
      return p && !p.attachTo ? [{ kind: 'prop', id: p.id }] : [];
    }
    return [];
  }

  /** Returns true when the tap was consumed by multi-select / group logic. */
  _handleMultiPick(hit, additive) {
    if (!hit) return false; // empty space: the plain handler clears the selection
    if (this.selectionMode === 'multi' && this.multi) {
      const member = this._isMultiMember(hit.kind, hit.id);
      // a whole group is selected and one of its members is tapped: drill in to just that one
      if (this.multi.group && member && !additive && !this.multi.picking) {
        this._selectSingle(hit.kind, hit.id);
        return true;
      }
      this.toggleMultiItem(hit.kind, hit.id);
      return true;
    }
    if (additive && (this.selectionMode === 'figure' || this.selectionMode === 'prop')) {
      const items = this._currentItems();
      if (items.length) {
        this.selectMulti(items, { picking: true });
        this.toggleMultiItem(hit.kind, hit.id);
        return true;
      }
    }
    const gid = this.groupOf(hit.kind, hit.id);
    if (gid) {
      // already showing that single member (drilled in): keep the plain single selection
      const cur = this._currentItems();
      if (cur.length === 1 && cur[0].kind === hit.kind && cur[0].id === hit.id) return false;
      this.selectGroup(gid);
      return true;
    }
    return false;
  }

  _selectSingle(kind, id) {
    if (kind === 'figure') this.selectWholeFigure(id);
    else this.selectProp(id);
  }

  /** 「多选」button: turn the current single selection into a multi-selection that taps add to. */
  startMultiPick() {
    const items = this._currentItems();
    if (!items.length) return false;
    this.selectMulti(items, { picking: true });
    return true;
  }

  selectGroup(gid) {
    const items = this.groupMembers(gid);
    if (!items.length) return false;
    this.selectMulti(items, { group: gid });
    return true;
  }

  toggleMultiItem(kind, id) {
    const items = this._currentItems();
    const i = items.findIndex((it) => it.kind === kind && it.id === id);
    if (i >= 0) items.splice(i, 1);
    else if (this._thingObject(kind, id)) items.push({ kind, id });
    if (!items.length) {
      this.clearSelection();
      return;
    }
    this.selectMulti(items, { picking: true });
  }

  selectAllForMulti() {
    const items = [
      ...this.mannequinMgr.figures.filter((f) => f.visible !== false).map((f) => ({ kind: 'figure', id: f.id })),
      ...(this.propMgr?.props || []).filter((p) => p.visible && !p.attachTo).map((p) => ({ kind: 'prop', id: p.id })),
    ];
    if (items.length) this.selectMulti(items, { picking: true });
  }

  /**
   * Select several figures / free props. opts.group: the selection is exactly that group;
   * opts.picking: taps add / remove (set by 「多选」 and by Shift-click).
   */
  selectMulti(items, { group = null, picking = false, mode = this.wholeTransformMode } = {}) {
    const clean = items.filter((it) => this._thingObject(it.kind, it.id));
    if (!clean.length) {
      this.clearSelection();
      return;
    }
    if (this.propMgr) this.propMgr.selectProp(null);
    this.selectedBoneName = null;
    for (const item of this.handleMap.values()) item.el.classList.remove('active');
    for (const item of this.fingerHandleMap.values()) item.el.classList.remove('active');
    // a list that is exactly one group keeps that group's identity
    let gid = group;
    if (!gid) {
      const g0 = this.groupOf(clean[0].kind, clean[0].id);
      const members = g0 ? this.groupMembers(g0) : [];
      if (g0 && members.length === clean.length && clean.every((it) => this.groupOf(it.kind, it.id) === g0)) gid = g0;
    }
    this.selectionMode = 'multi';
    this.multi = { items: clean, group: gid, picking: !!picking || (this.multi && this.multi.picking) || false };
    const firstFig = clean.find((it) => it.kind === 'figure');
    if (firstFig) this.mannequinMgr.setActiveFigure(firstFig.id);
    this.wholeTransformMode = mode === 'rotate' ? 'rotate' : 'translate';
    this._placeMultiPivot();
    this._syncMultiHighlight();
    const tc = this.transformControls;
    tc.attach(this.multiPivot);
    tc.setSize(0.8);
    if (this.wholeTransformMode === 'rotate') {
      tc.setMode('rotate');
      tc.setSpace('local');
      tc.showX = false;
      tc.showZ = false;
      tc.showY = true;
    } else {
      tc.setMode('translate');
      tc.setSpace('world');
      this._resetGizmoAxes();
    }
    tc.visible = true;
    tc.enabled = true;
    if (this.onSelect) this.onSelect('__multi__');
  }

  /** Objects of the multi-selection: [{ kind, id, obj }]. */
  multiObjects() {
    if (!this.multi) return [];
    return this.multi.items.map((it) => ({ ...it, obj: this._thingObject(it.kind, it.id) })).filter((o) => o.obj);
  }

  _placeMultiPivot() {
    const objs = this.multiObjects();
    const c = new THREE.Vector3();
    let minY = Infinity;
    const p = new THREE.Vector3();
    for (const o of objs) {
      o.obj.updateMatrixWorld(true);
      o.obj.getWorldPosition(p);
      c.add(p);
      minY = Math.min(minY, p.y);
    }
    if (objs.length) c.divideScalar(objs.length);
    this.multiPivot.position.set(c.x, Number.isFinite(minY) ? minY : 0, c.z);
    this.multiPivot.quaternion.identity();
    this.multiPivot.scale.set(1, 1, 1);
    this.multiPivot.updateMatrixWorld(true);
  }

  _multiBegin() {
    this.multiPivot.updateMatrixWorld(true);
    this._multiStart = {
      pivotInv: this.multiPivot.matrixWorld.clone().invert(),
      objs: this.multiObjects().map((o) => {
        o.obj.updateMatrixWorld(true);
        return { obj: o.obj, m: o.obj.matrixWorld.clone() };
      }),
    };
  }

  /** Move every selected object by the pivot's motion since _multiBegin. */
  _multiApply() {
    if (!this._multiStart) this._multiBegin();
    this.multiPivot.updateMatrixWorld(true);
    const delta = this.multiPivot.matrixWorld.clone().multiply(this._multiStart.pivotInv);
    const m = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    for (const s of this._multiStart.objs) {
      m.multiplyMatrices(delta, s.m);
      m.decompose(pos, quat, scl);
      s.obj.position.copy(pos);
      s.obj.quaternion.copy(quat); // figures stay upright: the pivot only turns about Y
      s.obj.updateMatrixWorld(true);
    }
    for (const b of this._multiBoxes) b.update();
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
    this.studioScene.requestRender?.();
  }

  _syncMultiHighlight() {
    for (const b of this._multiBoxes) {
      this.studioScene.scene.remove(b);
      b.geometry.dispose();
      b.material.dispose();
    }
    this._multiBoxes = [];
    if (!this.multi) {
      this.mannequinMgr.updateSelectionHighlight(null);
      return;
    }
    this.mannequinMgr.updateSelectionHighlight(new Set(this.multi.items.filter((it) => it.kind === 'figure').map((it) => it.id)));
    for (const it of this.multi.items) {
      if (it.kind !== 'prop') continue;
      const obj = this._thingObject('prop', it.id);
      if (!obj) continue;
      const box = new THREE.BoxHelper(obj, 0xf59b23);
      box.material.depthTest = false;
      box.material.transparent = true;
      box.renderOrder = 10;
      box.raycast = () => {};
      this.studioScene.scene.add(box);
      this._multiBoxes.push(box);
    }
  }

  _clearMultiState() {
    if (!this.multi && !this._multiBoxes.length) return;
    this.multi = null;
    this._multiStart = null;
    for (const b of this._multiBoxes) {
      this.studioScene.scene.remove(b);
      b.geometry.dispose();
      b.material.dispose();
    }
    this._multiBoxes = [];
    if (this.transformControls.object === this.multiPivot) this.transformControls.detach();
    this.mannequinMgr.updateSelectionHighlight(null);
  }

  /** Re-place the pivot and outlines after objects of the selection changed outside a drag (ground, undo...). */
  refreshMulti() {
    if (this.selectionMode !== 'multi' || !this.multi) return;
    this.selectMulti(this.multi.items, { group: this.multi.group, picking: this.multi.picking });
  }

  /**
   * v10.18 人偶编号牌：两个以上人偶时，每个头顶浮一个编号（与选中描边同色 = 选中；灰 = 已隐藏）。
   * 点编号 = 选中那个人偶（多选中 = 加入 / 移出），隐藏的人偶也能这样找到再「显示」。
   */
  _updateFigureBadges() {
    if (!this._figBadges) this._figBadges = new Map();
    const figs = this.mannequinMgr.figures;
    const show = figs.length >= 2 && !this.handFocusSide;
    const alive = new Set();
    if (show) {
      const cam = this.studioScene.camera;
      const w = window.innerWidth;
      const h = window.innerHeight;
      const multiIds = this.selectionMode === 'multi' && this.multi ? new Set(this.multi.items.filter((it) => it.kind === 'figure').map((it) => it.id)) : null;
      const active = this.mannequinMgr.getActiveFigure();
      figs.forEach((fig, i) => {
        alive.add(fig.id);
        let el = this._figBadges.get(fig.id);
        if (!el) {
          el = document.createElement('button');
          el.className = 'fig-badge';
          el.type = 'button';
          el.addEventListener('pointerdown', (e) => e.stopPropagation());
          el.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = el.dataset.figId;
            const additive = e.shiftKey || e.ctrlKey || e.metaKey;
            if (this._handleMultiPick({ kind: 'figure', id, point: null }, additive)) return;
            this.selectWholeFigure(id);
          });
          this.overlayEl.appendChild(el);
          this._figBadges.set(fig.id, el);
        }
        el.dataset.figId = fig.id;
        el.textContent = String(i + 1);
        const hidden = fig.visible === false;
        el.title = `${i + 1} 号人偶${hidden ? '（已隐藏，点一下选中后可「显示」）' : ''}`;
        const sel = multiIds ? multiIds.has(fig.id) : this.selectionMode === 'figure' && active === fig;
        el.classList.toggle('sel', !!sel);
        el.classList.toggle('cur', !sel && active === fig && this.selectionMode === 'joint');
        el.classList.toggle('hidden-fig', hidden);
        el.classList.toggle('grouped', !!fig.groupId);
        const head = fig.bones.head || fig.bones.neck_01 || fig.bones.pelvis;
        fig.rootGroup.updateMatrixWorld(true);
        head.getWorldPosition(_tmpV1);
        _tmpV1.y += 0.2 * (fig.scale || 1);
        _tmpV1.project(cam);
        if (_tmpV1.z > 1 || _tmpV1.z < -1) {
          el.style.display = 'none';
          return;
        }
        el.style.display = 'flex';
        el.style.left = `${((_tmpV1.x * 0.5 + 0.5) * w).toFixed(1)}px`;
        el.style.top = `${((-_tmpV1.y * 0.5 + 0.5) * h).toFixed(1)}px`;
      });
    }
    for (const [id, el] of this._figBadges) {
      if (!alive.has(id)) {
        el.remove();
        this._figBadges.delete(id);
      }
    }
  }

  /** Re-sync gizmo & handles after toggling visibility of a figure or prop. */
  syncVisibilityState() {
    if (this.selectionMode === 'figure') {
      const fig = this.mannequinMgr.getActiveFigure();
      if (fig) this.selectWholeFigure(fig.id, this.wholeTransformMode);
    } else if (this.selectionMode === 'prop') {
      const prop = this.propMgr?.getSelectedProp();
      if (prop) this.selectProp(prop.id, this.propTransformMode);
    } else if (this.selectedBoneName) {
      const fig = this.mannequinMgr.getActiveFigure();
      if (!fig || fig.visible === false) {
        this.transformControls.visible = false;
        this.transformControls.enabled = false;
      } else {
        this.transformControls.visible = this.gizmoVisible;
        this.transformControls.enabled = this.gizmoVisible;
      }
    }
    this.updateOverlay();
  }

  clearSelection() {
    this.selectedBoneName = null;
    this.selectionMode = 'none';
    this._clearMultiState();
    this.mannequinMgr.updateSelectionHighlight(null);
    if (this.propMgr) this.propMgr.selectProp(null);
    for (const item of this.handleMap.values()) item.el.classList.remove('active');
    for (const item of this.fingerHandleMap.values()) item.el.classList.remove('active');
    this.transformControls.detach();
    this.transformControls.visible = false;
    this.transformControls.enabled = false;
    this._resetGizmoAxes();
    if (this.onSelect) this.onSelect(null);
  }

  deselectJoint() {
    this.clearSelection();
  }

  enterHandFocus(side = 'l') {
    const s = side === 'r' ? 'r' : 'l';
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || !fig.bones[`hand_${s}`]) return false;
    if (!this.handFocusSide) {
      this._preHandCam = {
        pos: this.studioScene.camera.position.clone(),
        target: this.studioScene.controls.target.clone(),
      };
    }
    this.handFocusSide = s;
    this.selectedBoneName = null;
    this.selectionMode = 'joint';
    this.mannequinMgr.updateSelectionHighlight(null);
    this.transformControls.detach();
    this.transformControls.visible = false;
    this.transformControls.enabled = false;

    fig.rootGroup.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const wp = new THREE.Vector3();
    fig.bones[`hand_${s}`].getWorldPosition(wp);
    box.expandByPoint(wp);
    for (const def of FINGER_HANDLE_DEFS) {
      if (def.side !== s || !fig.bones[def.bone]) continue;
      fig.bones[def.bone].getWorldPosition(wp);
      box.expandByPoint(wp);
    }
    box.expandByScalar(0.085);
    this.studioScene.frameBox(box, 260);
    this.updateOverlay();
    if (this.onSelect) this.onSelect(null);
    return true;
  }

  exitHandFocus() {
    if (!this.handFocusSide) return false;
    this.handFocusSide = null;
    this.selectedBoneName = null;
    this.selectionMode = 'none';
    this.transformControls.detach();
    this.transformControls.visible = false;
    this.transformControls.enabled = false;
    if (this._preHandCam) {
      this.studioScene.tweenState = {
        kind: 'frame',
        startTime: performance.now(),
        duration: 280,
        startTarget: this.studioScene.controls.target.clone(),
        endTarget: this._preHandCam.target.clone(),
        startPos: this.studioScene.camera.position.clone(),
        endPos: this._preHandCam.pos.clone(),
      };
      this._preHandCam = null;
    }
    this.updateOverlay();
    if (this.onSelect) this.onSelect(null);
    return true;
  }

  togglePelvisMode() {
    this.pelvisDragMove = !this.pelvisDragMove;
    if (this.selectionMode === 'joint' && this.selectedBoneName === 'pelvis') {
      this.transformControls.setMode(this.pelvisDragMove ? 'translate' : 'rotate');
    }
    return this.pelvisDragMove;
  }

  setWholeTransformMode(mode) {
    this.wholeTransformMode = mode === 'rotate' ? 'rotate' : 'translate';
    if (this.selectionMode === 'figure') {
      this.selectWholeFigure(null, this.wholeTransformMode);
    }
    if (this.selectionMode === 'multi' && this.multi) {
      this.selectMulti(this.multi.items, { group: this.multi.group, picking: this.multi.picking, mode: this.wholeTransformMode });
    }
    return this.wholeTransformMode;
  }

  setPropTransformMode(mode) {
    this.propTransformMode = ['translate', 'rotate', 'scale'].includes(mode) ? mode : 'translate';
    if (this.selectionMode === 'prop' && this.propMgr?.selectedPropId) {
      this.selectProp(this.propMgr.selectedPropId, this.propTransformMode);
    }
    return this.propTransformMode;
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
    if (this.contactLocks?.isLocked(fig, this.selectedBoneName)) this.contactLocks.rebaseContactRotation(fig, this.selectedBoneName);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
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
    const lim = getLimitForBone(fig, this.selectedBoneName);
    if (lim && lim.twistTarget && fig.bones[lim.twistTarget]) {
      fig.bones[lim.twistTarget].quaternion.copy(fig.restQuats[lim.twistTarget]);
    }
    if (this.selectedBoneName.startsWith('clavicle_') || this.selectedBoneName.startsWith('upperarm_')) {
      fig._clavRhythm = undefined;
    }
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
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
    fig._clavRhythm = undefined;
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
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
    fig._clavRhythm = undefined;
    this.mannequinMgr.updateTwistBones(fig);
    fig.rootGroup.updateMatrixWorld(true);
    this.propMgr?.updateAttachedProps(this.mannequinMgr);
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
    this.gizmoVisible = !!visible;
    if (this.selectionMode === 'joint' && this.selectedBoneName) {
      this.transformControls.visible = this.gizmoVisible;
      this.transformControls.enabled = this.gizmoVisible;
    }
  }

  updateCameraReference() {
    this.transformControls.camera = this.studioScene.camera;
  }

  updateOverlay() {
    if (!this.handlesVisible) return;
    this._updateFigureBadges();
    const fig = this.mannequinMgr.getActiveFigure();
    if (!fig || fig.visible === false) {
      for (const item of this.handleMap.values()) item.el.style.display = 'none';
      for (const item of this.fingerHandleMap.values()) item.el.style.display = 'none';
      return;
    }

    const cam = this.studioScene.camera;
    const w = window.innerWidth;
    const h = window.innerHeight;
    fig.rootGroup.updateMatrixWorld(true);

    if (this.handFocusSide) {
      for (const item of this.handleMap.values()) {
        item.el.style.display = 'none';
      }
      for (const [boneName, item] of this.fingerHandleMap.entries()) {
        const { def, el } = item;
        if (def.side !== this.handFocusSide || !fig.bones[boneName]) {
          el.style.display = 'none';
          continue;
        }
        // Position handle slightly toward the distal end of the phalanx (along bone +Y ~ 1.2 cm)
        _tmpV1.set(0, def.seg === 3 ? 0.015 : 0.008, 0).applyMatrix4(fig.bones[boneName].matrixWorld);
        _tmpV1.project(cam);
        if (_tmpV1.z > 1.0 || _tmpV1.z < -1.0) {
          el.style.display = 'none';
          continue;
        }
        el.style.display = 'block';
        el.style.left = `${((_tmpV1.x * 0.5 + 0.5) * w).toFixed(1)}px`;
        el.style.top = `${((-_tmpV1.y * 0.5 + 0.5) * h).toFixed(1)}px`;
      }
      return;
    }

    for (const item of this.fingerHandleMap.values()) {
      item.el.style.display = 'none';
    }

    // v10.9 接触锁定的手 / 脚：青色链环；够不到时红色
    const locked = {};
    for (const c of fig.contacts || []) locked[c.bone] = c;

    for (const [boneName, item] of this.handleMap.entries()) {
      const { def, el } = item;
      const lc = locked[boneName];
      el.classList.toggle('contact-locked', !!lc);
      el.classList.toggle('contact-miss', !!(lc && lc._state && lc._state.miss));
      if (def.detail && !this.detailVisible) {
        el.style.display = 'none';
        continue;
      }
      const anchorBone = this._handleAnchorBone(fig, boneName);
      if (!anchorBone) {
        el.style.display = 'none';
        continue;
      }

      this.handleWorldPosition(fig, boneName, _tmpV1);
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
